'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const name = 'usage-monitor-desktop';
const id = name + '/usage_bar';
const installation = (title, run) => test(title, { skip: process.platform !== 'win32' }, run);
const read = file => fs.readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));

function fixture(t, { prebuilt = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-install-'));
  t.after(() => {
    if (path.dirname(fs.realpathSync(root)) === fs.realpathSync(os.tmpdir())) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  const project = path.join(root, 'payload');
  const profile = path.join(root, 'profile');
  const config = path.join(profile, 'config.json');
  const plugin = path.join(profile, 'plugins', name);
  const sidecar = path.join(plugin, 'sidecars', 'usage_bar');
  const manifest = path.join(plugin, 'plugin.json');
  const descriptor = path.join(sidecar, 'sidecar.json');
  const script = path.join(project, 'desktop', 'install-plugin.js');
  const sourceManifest = path.join(project, 'plugin', 'plugin.json');
  for (const dir of [profile, path.dirname(script), path.dirname(sourceManifest)]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(config, '{}');
  fs.writeFileSync(sourceManifest, JSON.stringify({ name, version: '1.0.0' }));
  fs.copyFileSync(require.resolve('../desktop/install-plugin'), script);
  if (!prebuilt) fs.writeFileSync(path.join(project, 'desktop', 'build-native.js'), 'exports.buildNative = () => {};');
  const { install, runtimeFiles, dashboardFiles } = require(script);
  const files = [...runtimeFiles, ...dashboardFiles];
  for (const file of files) {
    const target = path.join(!prebuilt && dashboardFiles.includes(file) ? root : project, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'Fixture: ' + file);
  }
  const runtime = () => path.join(sidecar, json(descriptor).args[0].split('/')[0]);
  return { project, profile, config, plugin, sidecar, manifest, sourceManifest, descriptor,
    files, runtime, install: () => install(prebuilt, profile) };
}

installation('source installs include the shared dashboard from the parent project', t => {
  const app = fixture(t, { prebuilt: false });
  app.install();
  for (const file of ['stats.js', 'calendar.js', 'calendar.css']) {
    assert.equal(read(path.join(app.runtime(), 'desktop/dashboard', file)), 'Fixture: desktop/dashboard/' + file);
  }
});

installation('a fresh prebuilt install enables both entries and a repeat preserves the entire configuration', t => {
  const app = fixture(t);
  const config = {
    plugins: { other: { enabled: false }, [name]: { enabled: false, settings: { compact: true } } },
    sidecars: { other: { enabled: true }, [id]: { enabled: false, projectId: 'fixture' } },
    auxiliary: ['unchanged'],
  };
  fs.writeFileSync(app.config, '\uFEFF' + JSON.stringify(config));
  app.install();
  config.plugins[name].enabled = true;
  config.sidecars[id].enabled = true;
  assert.deepEqual(json(app.config), config);
  const runtime = app.runtime();
  for (const file of app.files) assert.equal(read(path.join(runtime, file)), 'Fixture: ' + file);
  assert.equal(json(app.descriptor).command, 'node');
  assert.equal(json(app.descriptor).args[0], path.basename(runtime) + '/desktop/run.js');
  assert.equal(read(app.manifest), read(app.sourceManifest));
  const formatted = '\uFEFF' + JSON.stringify(config) + '\r\n';
  fs.writeFileSync(app.config, formatted);
  const rename = t.mock.method(fs, 'renameSync');
  app.install();
  assert.equal(rename.mock.callCount(), 0);
  assert.equal(app.runtime(), runtime);
  assert.equal(read(app.config), formatted);
});

installation('repairs missing, modified and busy files without touching any older revision', t => {
  const app = fixture(t);
  app.install();
  for (const kind of ['missing', 'modified', 'busy']) {
    const old = app.runtime();
    const target = path.join(old, 'desktop/native/bin/window-observer.exe');
    const marker = path.join(old, 'keep.txt');
    fs.writeFileSync(marker, 'untouched');
    if (kind === 'missing') fs.unlinkSync(target);
    if (kind === 'modified') fs.writeFileSync(target, 'damaged');
    const readFile = fs.readFileSync;
    const lock = kind === 'busy' && t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file === target) throw Object.assign(new Error('Busy'), { code: 'EBUSY' });
      return readFile(file, ...args);
    });
    app.install();
    const fresh = app.runtime();
    assert.notEqual(fresh, old);
    assert.equal(read(marker), 'untouched');
    if (kind === 'missing') assert.equal(fs.existsSync(target), false);
    if (kind === 'modified') assert.equal(read(target), 'damaged');
    assert.equal(read(path.join(fresh, 'desktop/native/bin/window-observer.exe')),
      'Fixture: desktop/native/bin/window-observer.exe');
    app.install();
    assert.equal(app.runtime(), fresh);
    if (lock) lock.mock.restore();
  }
});

installation('a first-install configuration conflict preserves the host edit and can be retried', t => {
  const app = fixture(t);
  const rename = fs.renameSync;
  const edit = t.mock.method(fs, 'renameSync', (from, to) => {
    rename(from, to);
    if (to === app.manifest) fs.writeFileSync(app.config, '{"hostEdit":true}');
  });
  assert.throws(app.install, /changed its configuration/);
  edit.mock.restore();
  assert.equal(read(app.config), '{"hostEdit":true}');
  assert.deepEqual(fs.readdirSync(app.profile), ['config.json']);
  app.install();
  assert.equal(json(app.config).hostEdit, true);
  assert.equal(json(app.config).sidecars[id].enabled, true);
});

installation('failed activation of an upgrade restores the old manifest, runtime and descriptor', t => {
  const app = fixture(t);
  app.install();
  const old = app.runtime();
  const manifest = read(app.manifest);
  const descriptor = read(app.descriptor);
  fs.writeFileSync(app.config, '{}');
  fs.writeFileSync(app.sourceManifest, JSON.stringify({ name, version: '2.0.0' }));
  fs.writeFileSync(path.join(app.project, 'desktop/dashboard/calendar.css'), 'Updated');
  const rename = fs.renameSync;
  const deny = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === app.config) throw new Error('Configuration is locked');
    rename(from, to);
  });
  assert.throws(app.install, /Configuration is locked/);
  deny.mock.restore();
  assert.equal(read(app.config), '{}');
  assert.equal(read(app.manifest), manifest);
  assert.equal(read(app.descriptor), descriptor);
  assert.equal(app.runtime(), old);
  assert.deepEqual(fs.readdirSync(app.sidecar).sort(), [path.basename(old), 'sidecar.json']);
  app.install();
  assert.notEqual(app.runtime(), old);
  assert.equal(json(app.manifest).version, '2.0.0');
  assert.equal(read(path.join(app.runtime(), 'desktop/dashboard/calendar.css')), 'Updated');
  assert.equal(read(path.join(old, 'desktop/dashboard/calendar.css')), 'Fixture: desktop/dashboard/calendar.css');
});

installation('invalid settings, incomplete payloads and foreign directories are left intact', t => {
  const app = fixture(t);
  fs.writeFileSync(app.config, '{"plugins":[]}');
  assert.throws(app.install, /Unexpected Antigravity/);
  assert.equal(read(app.config), '{"plugins":[]}');
  fs.writeFileSync(app.config, '{}');
  fs.unlinkSync(path.join(app.project, 'web/details.js'));
  assert.throws(app.install, { code: 'ENOENT' });
  assert.equal(fs.existsSync(app.plugin), false);
  fs.mkdirSync(app.plugin, { recursive: true });
  fs.writeFileSync(app.manifest, '{"name":"another-plugin"}');
  assert.throws(app.install, /already in use/);
  assert.equal(read(app.manifest), '{"name":"another-plugin"}');
  assert.equal(read(app.config), '{}');
});

installation('an interrupted payload write leaves a fresh installation retryable', t => {
  const app = fixture(t);
  const write = fs.writeFileSync;
  const interrupted = t.mock.method(fs, 'writeFileSync', (file, data, ...args) => {
    if (data.toString() === 'Fixture: desktop/run.js') {
      write(file, 'incomplete');
      throw new Error('Out of disk space');
    }
    write(file, data, ...args);
  });
  assert.throws(app.install, /Out of disk space/);
  interrupted.mock.restore();
  assert.deepEqual(fs.readdirSync(app.profile), ['config.json']);
  app.install();
  assert.equal(read(path.join(app.runtime(), 'desktop/run.js')), 'Fixture: desktop/run.js');
});

installation('a directory junction cannot redirect writes into another installation', t => {
  const app = fixture(t);
  const plugins = path.dirname(app.plugin);
  const another = path.join(app.profile, 'another');
  fs.mkdirSync(another);
  fs.symlinkSync(another, plugins, 'junction');
  assert.throws(app.install, /directory or link/);
  assert.deepEqual(fs.readdirSync(another), []);
  assert.equal(read(app.config), '{}');
});
