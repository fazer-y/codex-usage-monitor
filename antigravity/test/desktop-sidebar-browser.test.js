'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { registerSidebar } = require('../desktop/sidebar');

const browser = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
  .filter(Boolean)
  .flatMap(base => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
    .map(file => path.join(base, file)))
  .find(file => fs.existsSync(file));

// Run the production page with a small, local substitute for the host bridge.
function preload() {
  const sessions = ['Report', 'Notes', 'Report draft'].map((title, i) => ({
    id: String(i), title, projectKey: String(i), projectName: title, kind: 'chat',
    rows: [{ model: title, label: title, day: '2026-03-15', requests: 1, input: 80, output: 20, tokens: 100 }],
  }));
  window.sidecar = {
    async fetch(url, options) {
      const result = url.endsWith('/snapshot') ? { lang: 'en', groups: [] }
        : JSON.parse(options.body).ids ? { results: sessions } : { sessions, timeZone: 'UTC' };
      return { ok: true, json: async () => result };
    },
  };
}

function checkPage() {
  const el = selector => document.querySelector(selector);
  const click = selector => el(selector).click();
  const check = (ok, description) => { if (!ok) throw Error(description); };
  const count = () => document.querySelectorAll('#options input:checked').length;
  function search(value) {
    el('#find').value = value;
    el('#find').dispatchEvent(new Event('input'));
  }
  function luminance(color) {
    const [r, g, b] = color.match(/\d+/g).map(x => x / 255)
      .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
  }
  try {
    check(el('#cards .value')?.textContent === '300', 'History did not load');
    const html = document.documentElement;
    for (const mode of ['dark', 'light']) {
      html.dataset.theme = mode;
      // The SDK sets --muted to a background color directly on the root element.
      html.style.setProperty('--muted', mode === 'light' ? '#f1f2f4' : '#20222a');
      for (const selector of ['#stamp', '#cards .sub', '#period button:not(.active)', '#graph text',
        '#legend button', 'th button:not(.active)', '#rows']) {
        const node = el(selector);
        const fg = luminance(getComputedStyle(node)[node.tagName === 'text' ? 'fill' : 'color']);
        let parent = node;
        while (getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement;
        const bg = luminance(getComputedStyle(parent).backgroundColor);
        check((Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05) >= 4.5, mode + ' contrast ' + selector);
      }
    }
    for (const facet of ['#chats', '#projects', '#models']) {
      click(facet);
      click('#scope');
      check(count() === 3, 'Select all ' + facet);
      click('#apply');
      click(facet);
      check(count() === 3, 'Reopen ' + facet);
      click('#clear');
      check(count() === 0, 'Clear ' + facet);
      click('#options label');
      check(el('#select-all').indeterminate, 'Mixed selection ' + facet);
      search('notes');
      click('#select-all');
      search('');
      check(count() === 2, 'Preserve hidden selections ' + facet);
      search('no results');
      check(el('#select-all').disabled, 'Empty search ' + facet);
      click('#apply');
      check(el('#cards .value').textContent === '200', 'Filter totals ' + facet);
      click(facet);
      click('#clear');
      click('#cancel');
      check(el('#cards .value').textContent === '200', 'Cancel ' + facet);
      click('#reset');
    }
    document.body.textContent = 'sidebar checks passed';
  } catch (error) {
    document.body.textContent = 'sidebar check failed: ' + error.message;
  }
}

test('the sidebar preserves text contrast and applies multi-select filters in Chromium',
  { skip: !browser && 'Requires Chrome or Edge on Windows' }, () => {
    const pages = new Map();
    class Reply { constructor(body) { this.body = body; } }
    registerSidebar({ page(key, load) { pages.set(key, load().body); }, api() {} }, Reply, {});
    const temp = fs.realpathSync(os.tmpdir());
    const dir = fs.mkdtempSync(path.join(temp, 'usage-sidebar-'));
    try {
      const file = path.join(dir, 'index.html');
      for (const asset of ['style.css', 'details.js']) fs.writeFileSync(path.join(dir, asset), pages.get('/' + asset));
      fs.writeFileSync(path.join(dir, 'preload.js'), '(' + preload + ')();');
      const run = `<script>
        const ready = new MutationObserver(() => {
          if (!document.querySelector('#graph text')) return;
          ready.disconnect();
          (${checkPage})();
        });
        ready.observe(document.body, { childList: true, subtree: true });
      </script>`;
      const html = pages.get('/').replace(/(src|href)="\//g, '$1="')
        .replace('</body>', () => run + '</body>');
      fs.writeFileSync(file, html);
      const result = spawnSync(browser, ['--headless', '--no-first-run', '--disable-background-networking',
        '--user-data-dir=' + path.join(dir, 'profile'), '--dump-dom', '--virtual-time-budget=1500',
        pathToFileURL(file).href], { windowsHide: true, timeout: 30000, encoding: 'utf8' });
      if (result.error) throw result.error;
      assert.equal(result.status, 0);
      assert.match(result.stdout, /<body[^>]*>sidebar checks passed<\/body>/);
    } finally {
      if (path.dirname(fs.realpathSync(dir)) === temp) fs.rmSync(dir, { recursive: true, maxRetries: 5 });
    }
  });
