'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { presentation } = require('../desktop/presentation');
const { parseStripMetrics, stripPreferences, stripSnapshot } = require('../desktop/strip-preferences');
const { frameworkDirectory } = require('../desktop/build-native');

test('the Claude WPF bar, detail popup, and editor align across 100-200% DPI in all three languages', {
  skip: process.platform !== 'win32',
  timeout: 30_000,
}, t => {
  const temp = fs.realpathSync(os.tmpdir());
  const folder = fs.mkdtempSync(path.join(temp, 'claude-monitor-layout-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(folder)), temp);
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const framework = frameworkDirectory();
  const wpf = ['PresentationFramework.dll', 'PresentationCore.dll', 'WindowsBase.dll']
    .map(name => '/r:' + path.join(framework, 'WPF', name));
  const root = path.join(__dirname, '..');
  const executable = path.join(folder, 'LayoutCheck.exe');
  const options = { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20_000 };

  const compiled = spawnSync(path.join(framework, 'csc.exe'), [
    '/nologo',
    '/utf8output',
    '/platform:x64',
    '/target:exe',
    '/main:LayoutCheck',
    '/out:' + executable,
    ...wpf,
    '/r:System.Web.Extensions.dll',
    '/r:System.Xaml.dll',
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    ...[
      'desktop/native/NativeLauncher.cs',
      'desktop/native/MonitorWindow.cs',
      'desktop/native/StripEditor.cs',
      'test/native/LayoutCheck.cs',
    ].map(file => path.join(root, file)),
  ], options);
  assert.equal(compiled.status, 0, compiled.error?.message || compiled.stdout + compiled.stderr);

  const stats = {
    model: 'claude-sonnet-4-6',
    effort: 'High',
    measuredCalls: 12,
    tokensPerSecond: 68.4,
    hitRate: 0.912,
    turnHitRate: 0.875,
    lastPromptTokens: 28400,
    promptTokens: 412000,
    cachedTokens: 375744,
    writtenTokens: 16200,
    outputTokens: 21500,
    turnOutputTokens: 1840,
    turnPromptTokens: 28400,
    turnCachedTokens: 24850,
    steps: 18,
    turns: 6,
    tools: 31,
    streamingSeconds: 5.4,
    costUsd: 0.62,
    cacheSavingsUsd: 0.95,
    quota: { fh: 8, sd: 24, sn: 12, t: 1797661615020 },
  };
  const defaults = parseStripMetrics('default');
  const fixtures = Object.fromEntries(['zh-CN', 'en', 'zh-TW'].map(locale => {
    const view = presentation(locale, false);
    const active = view.snapshot({
      id: 'sess-layout',
      title: 'Titlebar layout check',
      kind: 'code',
      projectName: 'codex-usage-monitor',
      stats,
    });
    const quotaOnly = view.snapshot(null, false, { t: 1797661615020, u: { fh: 0, sd: 22 } });
    return [locale, {
      theme: view.theme,
      preferences: stripPreferences(defaults, locale),
      snapshot: { ...stripSnapshot(active.bar, defaults), details: active.details },
      quotaSnapshot: { ...stripSnapshot(quotaOnly.bar, defaults), details: quotaOnly.details },
    }];
  }));

  const fixturePath = path.join(folder, 'bar.json');
  fs.writeFileSync(fixturePath, JSON.stringify(fixtures));
  const checked = spawnSync(executable, [fixturePath], options);
  assert.equal(checked.status, 0, checked.error?.message || checked.stdout + checked.stderr);
  t.diagnostic(checked.stdout.trim());
});
