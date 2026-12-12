'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const manifest = require('../plugin/plugin.json');

const project = path.join(__dirname, '..');
const profile = path.join(os.homedir(), '.gemini', 'config');
const sidecarName = 'usage_bar';
const dashboardFiles = ['stats.js', 'calendar.js', 'calendar.css'].map(file => 'desktop/dashboard/' + file);
const runtimeFiles = [
  'desktop/native/bin/Antigravity Usage Monitor.exe',
  'desktop/native/bin/window-observer.exe',
  'desktop/run.js',
  'desktop/native-main.js',
  'desktop/docking.js',
  'desktop/window-observer.js',
  'desktop/presentation.js',
  'desktop/sidebar.js',
  'desktop/strip-preferences.js',
  'lib/protobuf.js',
  'lib/generation.js',
  'lib/window-selection.js',
  'lib/session-store.js',
  'lib/history.js',
  'web/index.html',
  'web/details.js',
  'web/messages.js',
  'web/style.css',
  'LICENSE',
];

function replaceFile(file, content, expected) {
  const temp = file + '.install-' + randomUUID();
  const fd = fs.openSync(temp, 'wx');
  try {
    try { fs.writeFileSync(fd, content); } finally { fs.closeSync(fd); }
    if (expected !== undefined && fs.readFileSync(file, 'utf8') !== expected) {
      throw new Error('Antigravity changed its configuration. Run the installer again.');
    }
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function prepareConfig(configPath) {
  const original = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(original.replace(/^\uFEFF/, ''));
  const id = manifest.name + '/' + sidecarName;
  const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!isRecord(config) || [config.plugins, config.sidecars, config.plugins?.[manifest.name], config.sidecars?.[id]]
    .some(value => value != null && !isRecord(value))) {
    throw new Error('Unexpected Antigravity plugin configuration.');
  }
  config.plugins ??= {};
  config.sidecars ??= {};
  if (config.plugins[manifest.name]?.enabled === true && config.sidecars[id]?.enabled === true) return () => {};
  config.plugins[manifest.name] = { ...config.plugins[manifest.name], enabled: true };
  config.sidecars[id] = { ...config.sidecars[id], enabled: true };
  return () => replaceFile(configPath, JSON.stringify(config, null, 2) + '\n', original);
}

function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function runtimeMatches(runtime, payload) {
  try {
    if (!stat(runtime)?.isDirectory()) return false;
    for (const [file, data] of payload) {
      let directory = runtime;
      for (const part of file.split('/').slice(0, -1)) {
        directory = path.join(directory, part);
        if (!stat(directory)?.isDirectory()) return false;
      }
      const target = path.join(runtime, file);
      if (!stat(target)?.isFile() || !fs.readFileSync(target).equals(data)) return false;
    }
    return true;
  } catch (error) {
    if (['EBUSY', 'EPERM', 'EACCES', 'ENOENT'].includes(error.code)) return false;
    throw error;
  }
}

// Only remove directories created by this attempt, and only while they are empty.
function createDirectory(directory, undo) {
  const info = stat(directory);
  if (info?.isDirectory()) return;
  if (info) throw new Error('Unexpected plugin directory or link.');
  createDirectory(path.dirname(directory), undo);
  fs.mkdirSync(directory);
  undo.push(() => fs.rmdirSync(directory));
}

function writeRuntime(runtime, payload, undo) {
  createDirectory(path.dirname(runtime), undo);
  fs.mkdirSync(runtime);
  undo.push(() => fs.rmdirSync(runtime));
  for (const [file, data] of payload) {
    const target = path.join(runtime, file);
    createDirectory(path.dirname(target), undo);
    const fd = fs.openSync(target, 'wx');
    let complete = false;
    undo.push(() => { if (!complete || fs.readFileSync(target).equals(data)) fs.unlinkSync(target); });
    try {
      fs.writeFileSync(fd, data);
      complete = true;
    } finally {
      fs.closeSync(fd);
    }
  }
}

function publish(file, data, undo) {
  const previous = stat(file) ? fs.readFileSync(file) : null;
  if (previous?.equals(data)) return;
  replaceFile(file, data);
  undo.push(() => {
    if (!fs.readFileSync(file).equals(data)) return;
    if (previous) replaceFile(file, previous);
    else fs.unlinkSync(file);
  });
}

function install(prebuilt, profileDir = profile) {
  if (process.platform !== 'win32') throw new Error('The native statistics bar requires Windows.');
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node.js 24 or later is required.');
  const configPath = path.join(profileDir, 'config.json');
  if (!fs.existsSync(configPath)) throw new Error('Open Antigravity Desktop once before installing.');
  const enablePlugin = prepareConfig(configPath);
  const plugins = path.join(profileDir, 'plugins');
  const destination = path.join(plugins, manifest.name);
  const originalManifest = path.join(destination, 'plugin.json');
  const sidecar = path.join(destination, 'sidecars', sidecarName);
  const descriptor = path.join(sidecar, 'sidecar.json');
  for (const directory of [plugins, destination, path.dirname(sidecar), sidecar]) {
    const info = stat(directory);
    if (info && !info.isDirectory()) throw new Error('Unexpected plugin directory or link.');
  }
  if (stat(destination) && (!stat(originalManifest)?.isFile() ||
      JSON.parse(fs.readFileSync(originalManifest, 'utf8')).name !== manifest.name)) {
    throw new Error('The plugin directory is already in use.');
  }
  if (stat(descriptor)?.isSymbolicLink()) throw new Error('Unexpected sidecar descriptor link.');
  if (!prebuilt) require('./build-native').buildNative();
  const files = [...runtimeFiles, ...dashboardFiles];
  const source = file => path.join(project, !prebuilt && dashboardFiles.includes(file) ? '..' : '', file);
  const payload = new Map(files.map(file => [file, fs.readFileSync(source(file))]));
  const hash = createHash('sha256');
  for (const [file, data] of payload) hash.update(file).update(data);
  const base = 'runtime-' + hash.digest('hex').slice(0, 12);
  let revision = base;
  let runtime = path.join(sidecar, revision);
  // Keep damaged or locked builds intact. Reuse a previously repaired copy on subsequent installs.
  for (let n = 1; stat(runtime) && !runtimeMatches(runtime, payload); n++) {
    revision = base + '-' + n;
    runtime = path.join(sidecar, revision);
  }
  const undo = [];
  try {
    if (!stat(runtime)) writeRuntime(runtime, payload, undo);
    publish(descriptor, Buffer.from(JSON.stringify({
      command: 'node',
      args: [revision + '/desktop/run.js'],
      display_name: 'Usage Monitor',
      description: 'Live counters, conversation usage, activity calendar and model performance.',
      restart_policy: 'on-failure',
      has_web_ui: true,
      agent_permissions: { allows_user_interactions: false },
      ui_config: { display_name: 'Usage Monitor', views: [
        { path: '/', entrypoint: 'SIDECAR_UI_ENTRYPOINT_SIDEBAR', title: 'Usage Monitor' },
        { path: '/', entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE', title: 'Usage Monitor' },
      ] },
    }, null, 2) + '\n'), undo);
    publish(originalManifest, fs.readFileSync(path.join(project, 'plugin', 'plugin.json')), undo);
    enablePlugin();
  } catch (error) {
    for (const restore of undo.reverse()) {
      try { restore(); } catch (failure) { console.warn('Could not undo installation step: ' + failure.code); }
    }
    throw error;
  }
}

if (require.main === module) {
  try {
    install(process.argv.includes('--prebuilt'));
    console.log('Installed Usage Monitor. Reopen Antigravity to start the bar.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { runtimeFiles, dashboardFiles, install };
