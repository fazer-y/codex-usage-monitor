'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { buildNative, executable, observerExecutable } = require('./build-native');
const { createController, DEFAULT_USER_DATA } = require('./native-main');

function writeRuntimeMetadata(runtimeFile, metadata) {
  try {
    fs.mkdirSync(path.dirname(runtimeFile), { recursive: true });
    const temp = runtimeFile + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(metadata, null, 2) + '\n');
    fs.renameSync(temp, runtimeFile);
    return true;
  } catch (error) {
    console.error('Runtime metadata: ' + (error.code || error.message));
    return false;
  }
}

function cleanRuntimeMetadata(runtimeFile, expectedPid) {
  try {
    if (!fs.existsSync(runtimeFile)) return;
    const current = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
    if (current && current.pid === expectedPid) {
      fs.unlinkSync(runtimeFile);
    }
  } catch {}
}

function ensureBuilt() {
  if (!fs.existsSync(executable) || !fs.existsSync(observerExecutable)) {
    buildNative();
  }
}

function run({
  reveal = true,
  autoBuild = true,
  userData = DEFAULT_USER_DATA,
  exePath = executable,
  store,
  readQuota,
  spawnProcess = spawn,
} = {}) {
  if (autoBuild && exePath === executable) ensureBuilt();
  const runtimeFile = path.join(userData, 'runtime.json');
  const args = [reveal ? '--show' : '--background'];
  const child = spawnProcess(exePath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const input = readline.createInterface({ input: child.stdout });

  let ending = false;
  let ready = false;
  let runtimeWritten = false;
  const startedAt = new Date().toISOString();

  function cleanupRuntime() {
    if (runtimeWritten && child.pid) {
      cleanRuntimeMetadata(runtimeFile, child.pid);
      runtimeWritten = false;
    }
  }

  const controller = createController({
    store,
    readQuota,
    userData,
    send: (value, after) => {
      if (child.stdin?.writable) child.stdin.write(JSON.stringify(value) + '\n', after);
      else after?.();
    },
    exit: () => {
      ending = true;
      cleanupRuntime();
      try { child.stdin?.end(); } catch {}
      input.close();
    },
  });

  child.stdin?.on('error', error => {
    if (error.code !== 'EPIPE') console.error('Native channel: ' + (error.code || error.message));
  });
  child.stderr?.pipe(process.stderr, { end: false });
  child.once('error', error => {
    console.error('Native window: ' + error.message);
    process.exitCode = 1;
    cleanupRuntime();
    controller.close();
  });
  child.once('exit', (code, signal) => {
    if (!ending && !ready && code !== 0) {
      console.error('Native window exited during startup (' + (signal || code) + ').');
    }
    if (code) process.exitCode = code;
    cleanupRuntime();
    controller.close();
  });

  input.on('line', line => {
    if (line.length > 65536 || !line.trim()) return;
    try {
      const message = JSON.parse(line);
      if (message.method === 'ready') {
        ready = true;
        if (child.pid) {
          runtimeWritten = writeRuntimeMetadata(runtimeFile, {
            pid: child.pid,
            controllerPid: process.pid,
            startedAt,
            exePath,
          });
        }
      }
      controller.receive(message);
    } catch (error) {
      console.error('Native command: ' + error.name);
    }
  });

  const onSignal = () => controller.close();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  process.once('exit', cleanupRuntime);

  return { child, controller, runtimeFile };
}

if (require.main === module) {
  run({ reveal: !process.argv.includes('--background') });
}

module.exports = { run, ensureBuilt, writeRuntimeMetadata, cleanRuntimeMetadata };
