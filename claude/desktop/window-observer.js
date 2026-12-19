'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const DEFAULT_OBSERVER = path.join(__dirname, 'native', 'bin', 'window-observer.exe');

function observeClaudeWindow(onChange, onError = () => {}, {
  start = spawn,
  retryMs = 300,
  maxRetryMs = 10000,
  exePath = DEFAULT_OBSERVER,
} = {}) {
  if (process.platform !== 'win32' && start === spawn) return { close() {} };

  let current = null;
  let currentLines = null;
  let timer = null;
  let backoff = retryMs;
  let closing = false;

  function launch() {
    if (closing) return;
    let child;
    try {
      child = current = start(exePath, [], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      onError(error);
      scheduleRestart();
      return;
    }

    const lines = currentLines = readline.createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (closing || !line.trim()) return;
      try {
        onChange(JSON.parse(line));
      } catch (error) {
        onError(error);
      }
    });

    child.on('error', error => {
      if (!closing) onError(error);
    });

    child.stderr?.on('data', chunk => {
      if (closing) return;
      const text = chunk.toString().trim();
      if (text) onError(new Error(text));
    });

    const started = Date.now();
    child.once('close', code => {
      lines.close();
      if (current === child) current = null;
      if (currentLines === lines) currentLines = null;
      if (closing) return;
      onError(new Error('Window observer exited (' + code + ').'));
      onChange({ found: false, unavailable: true });
      if (Date.now() - started >= 30000) backoff = retryMs;
      scheduleRestart();
    });
  }

  function scheduleRestart() {
    if (closing) return;
    clearTimeout(timer);
    const delay = backoff;
    backoff = Math.min(maxRetryMs, backoff * 2);
    timer = setTimeout(launch, delay);
  }

  launch();

  return {
    close() {
      closing = true;
      clearTimeout(timer);
      timer = null;
      currentLines?.close();
      currentLines = null;
      try { current?.stdin?.end(); } catch {}
      try { current?.kill(); } catch {}
      current = null;
    },
  };
}

module.exports = { observeClaudeWindow, observeWindow: observeClaudeWindow, DEFAULT_OBSERVER };
