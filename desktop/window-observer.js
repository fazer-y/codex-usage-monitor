'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

function observeCodexWindow(onChange, onError, { start = spawn, retryMs = 300 } = {}) {
  if (process.platform !== 'win32' && start === spawn) return { close() {} };
  let current = null;
  let timer = null;
  let backoff = retryMs;
  let closing = false;

  function launch() {
    if (closing) return;
    const child = current = start(path.join(__dirname, 'native', 'bin', 'window-observer.exe'), [], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (closing) return;
      try { onChange(JSON.parse(line)); } catch (error) { onError(error); }
    });
    child.on('error', error => { if (!closing) onError(error); });
    child.stderr.on('data', value => onError(new Error(value.toString().trim())));
    const started = Date.now();
    child.once('close', code => {
      lines.close();
      current = null;
      if (closing) return;
      onError(new Error('Window observer exited (' + code + ').'));
      onChange({ found: false, unavailable: true });
      if (Date.now() - started >= 30000) backoff = retryMs;
      timer = setTimeout(launch, backoff);
      backoff = Math.min(10000, backoff * 2);
    });
  }
  launch();
  return { close() {
    closing = true;
    clearTimeout(timer);
    current?.stdin.end();
    current?.kill();
  } };
}

module.exports = { observeCodexWindow };
