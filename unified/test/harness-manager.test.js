'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  HarnessManager,
  parseCodexTomlPluginStatus,
  toggleCodexTomlEnabled,
} = require('../lib/harness-manager');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createIsolatedManager(tmp, extra = {}) {
  const codexHome = path.join(tmp, 'codex-home');
  const codexUserData = path.join(tmp, 'codex-appdata');
  const claudeAppData = path.join(tmp, 'claude-appdata');
  const claudeHome = path.join(tmp, 'claude-home');
  const claudeUserData = path.join(tmp, 'claude-monitor-local');
  const claudeInstallRoot = path.join(tmp, 'local-appdata');
  const agDataDir = path.join(tmp, 'ag-data');
  const agUserData = path.join(tmp, 'ag-monitor-local');
  const geminiConfigDir = path.join(tmp, 'gemini-config');
  const binDir = path.join(tmp, 'fake-bins');

  for (const d of [codexHome, codexUserData, claudeAppData, claudeHome, claudeUserData, claudeInstallRoot, agDataDir, agUserData, geminiConfigDir, binDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const codexExe = path.join(binDir, 'Codex Usage Monitor.exe');
  const claudeExe = path.join(binDir, 'Claude Usage Monitor.exe');
  const agExe = path.join(binDir, 'Antigravity Usage Monitor.exe');
  fs.writeFileSync(codexExe, 'stub');
  fs.writeFileSync(claudeExe, 'stub');
  fs.writeFileSync(agExe, 'stub');

  const killed = [];
  const spawned = [];
  const openedDirs = [];
  let processes = extra.processes || [];

  const manager = new HarnessManager({
    restartDelayMs: 0,
    processInspector: async () => processes,
    processSpawner: (cmd, args) => {
      spawned.push({ cmd, args });
      return { pid: 50000 + spawned.length };
    },
    processKiller: async (pid, proc) => {
      killed.push({ pid, name: proc?.name });
      return true;
    },
    dirOpener: async dir => {
      openedDirs.push(dir);
      return true;
    },
    paths: {
      codex: {
        dataDir: codexHome,
        stripExe: codexExe,
        observerExe: path.join(binDir, 'codex-window-observer.exe'),
        userDataDir: codexUserData,
        windowStateFile: path.join(codexUserData, 'window-state.json'),
        pluginConfigPath: path.join(codexHome, 'config.toml'),
        hostHints: [],
      },
      claude: {
        dataDir: claudeAppData,
        claudeHome,
        stripExe: claudeExe,
        observerExe: path.join(binDir, 'claude-window-observer.exe'),
        launchScript: path.join(tmp, 'claude', 'desktop', 'run.js'),
        mcpServerScript: path.join(tmp, 'claude', 'desktop', 'mcp-server.js'),
        userDataDir: claudeUserData,
        windowStateFile: path.join(claudeUserData, 'window-state.json'),
        runtimeFile: path.join(claudeUserData, 'runtime.json'),
        pluginConfigPath: path.join(claudeAppData, 'claude_desktop_config.json'),
        pluginStatePath: path.join(claudeUserData, 'plugin-state.json'),
        localAppData: claudeInstallRoot,
      },
      antigravity: {
        dataDir: agDataDir,
        stripExe: agExe,
        observerExe: path.join(binDir, 'ag-window-observer.exe'),
        launchScript: path.join(tmp, 'antigravity', 'desktop', 'run.js'),
        userDataDir: agUserData,
        windowStateFile: path.join(agUserData, 'window-state.json'),
        geminiConfigDir,
        pluginConfigPath: path.join(geminiConfigDir, 'config.json'),
        hostHints: [],
      },
    },
    ...(extra.managerOptions || {}),
  });

  return {
    manager,
    killed,
    spawned,
    openedDirs,
    setProcesses(next) { processes = next; },
    paths: { codexHome, codexUserData, claudeAppData, claudeUserData, claudeInstallRoot, agDataDir, agUserData, geminiConfigDir, binDir },
  };
}

test('Claude host detection requires resources/app.asar and rejects CLI & Squirrel stub binaries', async () => {
  const tmp = makeTempDir('unified-hm-host-');
  try {
    const cliDir = path.join(tmp, 'claude-code', '2.1.353');
    const stubDir = path.join(tmp, 'AnthropicClaude');
    const desktopDir = path.join(tmp, 'AnthropicClaude', 'app-19.39161.4');
    fs.mkdirSync(cliDir, { recursive: true });
    fs.mkdirSync(path.join(desktopDir, 'resources'), { recursive: true });

    const cliExe = path.join(cliDir, 'claude.exe');
    const stubExe = path.join(stubDir, 'claude.exe');
    const desktopExe = path.join(desktopDir, 'claude.exe');
    fs.writeFileSync(cliExe, 'cli');
    fs.writeFileSync(stubExe, 'stub');
    fs.writeFileSync(desktopExe, 'desktop');

    // Without app.asar -> NOT detected as running Claude Desktop!
    const ctx = createIsolatedManager(tmp, {
      processes: [
        { pid: 1001, name: 'claude.exe', executablePath: cliExe, commandLine: cliExe },
        { pid: 1002, name: 'claude.exe', executablePath: stubExe, commandLine: stubExe },
      ],
    });
    let statuses = await ctx.manager.getHarnessesStatus();
    let claude = statuses.find(h => h.id === 'claude');
    assert.equal(claude.hostApp.running, false);
    assert.deepEqual(claude.hostApp.pids, []);

    // Add resources/app.asar next to desktopExe -> NOW detected as Claude Desktop!
    fs.writeFileSync(path.join(desktopDir, 'resources', 'app.asar'), 'asar');
    ctx.setProcesses([
      { pid: 1001, name: 'claude.exe', executablePath: cliExe, commandLine: cliExe },
      { pid: 2001, name: 'claude.exe', executablePath: desktopExe, commandLine: desktopExe },
      { pid: 2002, name: 'claude.exe', executablePath: desktopExe, commandLine: `${desktopExe} --type=renderer` },
      { pid: 3010, name: 'Antigravity.exe', executablePath: 'C:\\Apps\\Antigravity\\Antigravity.exe', commandLine: '"C:\\Apps\\Antigravity\\Antigravity.exe"' },
      { pid: 3011, name: 'Antigravity.exe', executablePath: 'C:\\Apps\\Antigravity\\Antigravity.exe', commandLine: '"C:\\Apps\\Antigravity\\Antigravity.exe" --type=gpu-process' },
      { pid: 3012, name: 'Antigravity.exe', executablePath: 'C:\\Apps\\Antigravity\\Antigravity.exe', commandLine: '"C:\\Apps\\Antigravity\\Antigravity.exe" --type=renderer' },
      { pid: 3013, name: 'Antigravity.exe', executablePath: 'C:\\Apps\\Antigravity\\Antigravity.exe', commandLine: '"C:\\Apps\\Antigravity\\Antigravity.exe" --type=utility' },
      { pid: 4010, name: 'codex.exe', executablePath: 'C:\\Apps\\Codex\\codex.exe', commandLine: '"C:\\Apps\\Codex\\codex.exe"' },
      { pid: 4011, name: 'codex.exe', executablePath: 'C:\\Apps\\Codex\\codex.exe', commandLine: '"C:\\Apps\\Codex\\codex.exe" --type=renderer' },
    ]);
    statuses = await ctx.manager.getHarnessesStatus();
    claude = statuses.find(h => h.id === 'claude');
    assert.equal(claude.hostApp.running, true);
    assert.deepEqual(claude.hostApp.pids, [2001]);

    // Electron helper processes must also be filtered for Antigravity and Codex.
    const ag = statuses.find(h => h.id === 'antigravity');
    assert.equal(ag.hostApp.running, true);
    assert.deepEqual(ag.hostApp.pids, [3010]);
    const codex = statuses.find(h => h.id === 'codex');
    assert.equal(codex.hostApp.running, true);
    assert.deepEqual(codex.hostApp.pids, [4010]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('stop and restart ONLY kill usage monitor strip processes and NEVER host IDEs or self', async () => {
  const tmp = makeTempDir('unified-hm-safety-');
  try {
    const ctx = createIsolatedManager(tmp);
    const { codexExe, claudeExe, agExe } = {
      codexExe: ctx.manager.paths.codex.stripExe,
      claudeExe: ctx.manager.paths.claude.stripExe,
      agExe: ctx.manager.paths.antigravity.stripExe,
    };

    // Spoof a host IDE PID inside Claude's runtime.json to test defense-in-depth!
    fs.writeFileSync(ctx.manager.paths.claude.runtimeFile, JSON.stringify({ pid: 3002 }));

    ctx.setProcesses([
      { pid: 3001, name: 'codex.exe', executablePath: 'C:\\Apps\\Codex\\codex.exe', commandLine: 'codex.exe' },
      { pid: 3002, name: 'claude.exe', executablePath: 'C:\\Apps\\Claude\\claude.exe', commandLine: 'claude.exe' },
      { pid: 3003, name: 'Antigravity.exe', executablePath: 'C:\\Apps\\Antigravity\\Antigravity.exe', commandLine: 'Antigravity.exe' },
      { pid: process.pid, name: 'node.exe', executablePath: process.execPath, commandLine: 'node unified\\server\\launch.js' },
      { pid: 4001, name: 'Codex Usage Monitor.exe', executablePath: codexExe, commandLine: codexExe },
      { pid: 4002, name: 'Claude Usage Monitor.exe', executablePath: claudeExe, commandLine: claudeExe },
      { pid: 4003, name: 'Antigravity Usage Monitor.exe', executablePath: agExe, commandLine: agExe },
      { pid: 4004, name: 'node.exe', executablePath: process.execPath, commandLine: 'node E:\\repo\\claude\\desktop\\run.js' },
    ]);

    await ctx.manager.runAll('stop');
    const killedPids = ctx.killed.map(k => k.pid).sort((a, b) => a - b);
    assert.deepEqual(killedPids, [4001, 4002, 4003, 4004]);
    assert.ok(!killedPids.includes(3001), 'MUST NEVER kill codex.exe');
    assert.ok(!killedPids.includes(3002), 'MUST NEVER kill claude.exe');
    assert.ok(!killedPids.includes(3003), 'MUST NEVER kill Antigravity.exe');
    assert.ok(!killedPids.includes(process.pid), 'MUST NEVER kill self');

    // Restart codex after stopping -> spawns Codex Usage Monitor.exe
    ctx.setProcesses([]);
    const res = await ctx.manager.runAction('codex', 'restart');
    assert.equal(res.ok, true);
    assert.ok(ctx.spawned.some(s => s.cmd === codexExe));

    // open-dir invokes dirOpener safely
    const openRes = await ctx.manager.runAction('antigravity', 'open-dir');
    assert.equal(openRes.ok, true);
    assert.equal(ctx.openedDirs[0], ctx.paths.agDataDir);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('unified plugin management atomically installs, toggles, and uninstalls across Codex, Antigravity, and Claude preserving unrelated configs', async () => {
  const tmp = makeTempDir('unified-hm-plugins-');
  try {
    let codexInstalled = false;
    const ctx = createIsolatedManager(tmp, {
      managerOptions: {
        pluginHandlers: {
          codex: {
            install() {
              codexInstalled = true;
              const toml = [
                '# User top comment',
                'model = "gpt-5"',
                '',
                '[plugins."other-plugin@local"]',
                'enabled = true',
                '',
                '[plugins."codex-usage-monitor@codex-usage-monitor-local"]',
                'enabled = true',
                '',
              ].join('\n');
              fs.writeFileSync(ctx.manager.paths.codex.pluginConfigPath, toml, 'utf8');
            },
            uninstall() {
              codexInstalled = false;
              fs.writeFileSync(ctx.manager.paths.codex.pluginConfigPath, 'model = "gpt-5"\n', 'utf8');
            },
          },
        },
      },
    });

    // 1. Codex: install -> toggle off -> toggle on -> preserve unrelated plugin & comments
    let codexStatus = await ctx.manager.pluginAction('codex', 'install');
    assert.equal(codexInstalled, true);
    assert.equal(codexStatus.installed, true);
    assert.equal(codexStatus.enabled, true);

    codexStatus = await ctx.manager.pluginAction('codex', 'toggle');
    assert.equal(codexStatus.installed, true);
    assert.equal(codexStatus.enabled, false);
    const tomlAfterOff = fs.readFileSync(ctx.manager.paths.codex.pluginConfigPath, 'utf8');
    assert.ok(tomlAfterOff.includes('# User top comment'));
    assert.ok(tomlAfterOff.includes('[plugins."other-plugin@local"]\nenabled = true'));
    assert.equal(parseCodexTomlPluginStatus(tomlAfterOff).enabled, false);
    assert.equal(parseCodexTomlPluginStatus(toggleCodexTomlEnabled(tomlAfterOff, true)).enabled, true);

    codexStatus = await ctx.manager.pluginAction('codex', 'toggle');
    assert.equal(codexStatus.enabled, true);

    // 2. Antigravity: atomic toggle & uninstall preserving unrelated plugins/sidecars
    const agConfigPath = ctx.manager.paths.antigravity.pluginConfigPath;
    fs.writeFileSync(agConfigPath, JSON.stringify({
      theme: 'dark',
      plugins: {
        'unrelated-plugin': { enabled: true },
        'antigravity-usage-monitor': { enabled: true },
      },
      sidecars: {
        'unrelated-plugin/panel': { enabled: true },
        'antigravity-usage-monitor/usage_bar': { enabled: true },
      },
    }, null, 2));

    let agStatus = ctx.manager.getPluginStatus('antigravity');
    assert.equal(agStatus.installed, true);
    assert.equal(agStatus.enabled, true);

    agStatus = await ctx.manager.pluginAction('antigravity', 'toggle');
    assert.equal(agStatus.enabled, false);
    let agDisk = JSON.parse(fs.readFileSync(agConfigPath, 'utf8'));
    assert.equal(agDisk.plugins['unrelated-plugin'].enabled, true);
    assert.equal(agDisk.sidecars['unrelated-plugin/panel'].enabled, true);
    assert.equal(agDisk.plugins['antigravity-usage-monitor'].enabled, false);
    assert.equal(agDisk.sidecars['antigravity-usage-monitor/usage_bar'].enabled, false);

    agStatus = await ctx.manager.pluginAction('antigravity', 'uninstall');
    assert.equal(agStatus.installed, false);
    agDisk = JSON.parse(fs.readFileSync(agConfigPath, 'utf8'));
    assert.equal(agDisk.theme, 'dark');
    assert.equal(agDisk.plugins['unrelated-plugin'].enabled, true);
    assert.equal(agDisk.plugins['antigravity-usage-monitor'], undefined);
    assert.equal(agDisk.sidecars['antigravity-usage-monitor/usage_bar'], undefined);

    // 3. Claude: real claude/desktop/install-plugin.js wrapped against isolated temp config!
    const claudeConfigPath = ctx.manager.paths.claude.pluginConfigPath;
    fs.writeFileSync(claudeConfigPath, JSON.stringify({
      coworkUserFilesPath: 'E:\\Docs',
      preferences: { quickEntryShortcut: 'Alt+Space' },
      mcpServers: {
        filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'] },
      },
    }, null, 2));

    let claudeStatus = await ctx.manager.pluginAction('claude', 'install');
    assert.equal(claudeStatus.mechanism, 'claude-desktop-mcp');
    assert.equal(claudeStatus.installed, true);
    assert.equal(claudeStatus.enabled, true);
    assert.match(claudeStatus.notes, /restart claude desktop/i);

    let claudeDisk = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8'));
    assert.equal(claudeDisk.coworkUserFilesPath, 'E:\\Docs');
    assert.deepEqual(claudeDisk.preferences, { quickEntryShortcut: 'Alt+Space' });
    assert.ok(claudeDisk.mcpServers.filesystem);
    assert.ok(claudeDisk.mcpServers['claude-usage-monitor']);

    // Toggle disabled: removes from mcpServers, preserves savedEntry in plugin-state.json & unrelated entries.
    claudeStatus = await ctx.manager.pluginAction('claude', 'toggle', { enabled: false });
    assert.equal(claudeStatus.installed, true);
    assert.equal(claudeStatus.enabled, false);
    claudeDisk = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8'));
    assert.equal(claudeDisk.mcpServers['claude-usage-monitor'], undefined);
    assert.ok(claudeDisk.mcpServers.filesystem);

    // Toggle back on: restores entry!
    claudeStatus = await ctx.manager.pluginAction('claude', 'toggle', { enabled: true });
    assert.equal(claudeStatus.installed, true);
    assert.equal(claudeStatus.enabled, true);
    claudeDisk = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8'));
    assert.ok(claudeDisk.mcpServers['claude-usage-monitor']);

    // Uninstall: removes entry cleanly and preserves unrelated servers.
    claudeStatus = await ctx.manager.pluginAction('claude', 'uninstall');
    assert.equal(claudeStatus.installed, false);
    assert.equal(claudeStatus.enabled, false);
    claudeDisk = JSON.parse(fs.readFileSync(claudeConfigPath, 'utf8'));
    assert.ok(claudeDisk.mcpServers.filesystem);
    assert.equal(claudeDisk.mcpServers['claude-usage-monitor'], undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('strip preferences validation, atomic window-state preservation, and applyPresetAll across all 3 harnesses', () => {
  const tmp = makeTempDir('unified-hm-prefs-');
  try {
    const ctx = createIsolatedManager(tmp);

    // Seed Codex window-state.json with version 2 and custom docking state.
    fs.writeFileSync(ctx.manager.paths.codex.windowStateFile, JSON.stringify({
      version: 2,
      docked: true,
      folded: false,
      placement: { edge: 'top', side: 'inside', offset: 0.5 },
    }));

    const codexPrefs = ctx.manager.getStripPreferences('codex', 'en');
    assert.ok(codexPrefs.items.length >= 10);

    // Reject invalid stripMetrics (empty array or all disabled).
    assert.throws(() => ctx.manager.updateStripPreferences('codex', []), { statusCode: 400 });
    assert.throws(
      () => ctx.manager.updateStripPreferences('codex', codexPrefs.items.map(i => ({ kind: i.kind, enabled: false }))),
      { statusCode: 400 },
    );

    // Apply each preset across all 3 harnesses.
    for (const preset of ['compact', 'balanced', 'full', 'default']) {
      const applied = ctx.manager.applyPresetAll(preset, 'en');
      assert.equal(applied.preset, preset);
      for (const id of ['codex', 'claude', 'antigravity']) {
        const enabledCount = applied.results[id].items.filter(i => i.enabled).length;
        assert.ok(enabledCount >= 1, `${id} preset ${preset} must enable at least 1 metric`);
        if (preset === 'full') assert.equal(enabledCount, applied.results[id].items.length);
        if (preset === 'compact') assert.ok(enabledCount <= 5);
      }
    }

    // Verify Codex window-state.json kept version: 2 and placement intact!
    const savedCodex = JSON.parse(fs.readFileSync(ctx.manager.paths.codex.windowStateFile, 'utf8'));
    assert.equal(savedCodex.version, 2);
    assert.equal(savedCodex.docked, true);
    assert.equal(savedCodex.placement.edge, 'top');
    assert.ok(Array.isArray(savedCodex.stripMetrics));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('source-checkout Codex plugin/install stages manifests & mcp.json without ENOENT and calls Codex CLI', async () => {
  const tmp = makeTempDir('unified-hm-codex-src-');
  try {
    const cliCalls = [];
    const ctx = createIsolatedManager(tmp, {
      managerOptions: {
        codexCli: 'C:\\Fake\\codex.exe',
        syncRunner: (exe, args) => {
          cliCalls.push({ exe, args });
          // Simulate Codex CLI registering plugin in config.toml.
          if (args[0] === 'plugin' && args[1] === 'add') {
            fs.writeFileSync(
              ctx.manager.paths.codex.pluginConfigPath,
              '[plugins."codex-usage-monitor@codex-usage-monitor-local"]\nenabled = true\n',
              'utf8',
            );
          }
          return { status: 0, stdout: '{}', stderr: '' };
        },
      },
    });

    const status = await ctx.manager.pluginAction('codex', 'install');
    assert.equal(status.installed, true);
    assert.equal(status.enabled, true);
    assert.equal(cliCalls.length, 2);
    assert.equal(cliCalls[0].exe, 'C:\\Fake\\codex.exe');
    assert.equal(cliCalls[0].args[0], 'plugin');
    assert.equal(cliCalls[0].args[1], 'marketplace');
    assert.equal(cliCalls[0].args[2], 'add');
    assert.equal(cliCalls[1].args[1], 'add');
    assert.equal(cliCalls[1].args[2], 'codex-usage-monitor@codex-usage-monitor-local');

    // Verify staged files exist in userData/codex-plugin.
    const stagedRoot = path.join(ctx.paths.codexUserData, 'codex-plugin');
    const stagedMcp = JSON.parse(fs.readFileSync(path.join(stagedRoot, 'plugin', 'mcp.json'), 'utf8'));
    assert.equal(stagedMcp.mcpServers.usage.command, 'Codex Usage Monitor.exe');
    assert.deepEqual(stagedMcp.mcpServers.usage.args, ['--mcp']);
    assert.ok(stagedMcp.mcpServers.usage.env.PATH.startsWith(ctx.paths.binDir + path.delimiter));
    assert.ok(fs.existsSync(path.join(stagedRoot, 'plugin', 'plugin.json')));
    assert.ok(fs.existsSync(path.join(stagedRoot, 'plugin', '.codex-plugin', 'plugin.json')));
    assert.ok(fs.existsSync(path.join(stagedRoot, '.agents', 'plugins', 'marketplace.json')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('source-checkout Antigravity plugin/install installs cleanly into isolated temp gemini config without ENOENT', async () => {
  const tmp = makeTempDir('unified-hm-ag-src-');
  try {
    const ctx = createIsolatedManager(tmp);
    const agConfigPath = ctx.manager.paths.antigravity.pluginConfigPath;
    fs.writeFileSync(agConfigPath, JSON.stringify({ theme: 'dark', plugins: { other: { enabled: true } } }, null, 2));

    // Point strip/observer paths to real built binaries in repoRoot (still writes ONLY to temp geminiConfigDir!).
    const realAgBin = path.join(ctx.manager.repoRoot, 'antigravity', 'desktop', 'native', 'bin');
    ctx.manager.paths.antigravity.stripExe = path.join(realAgBin, 'Antigravity Usage Monitor.exe');
    ctx.manager.paths.antigravity.observerExe = path.join(realAgBin, 'window-observer.exe');

    const status = await ctx.manager.pluginAction('antigravity', 'install');
    assert.equal(status.installed, true);
    assert.equal(status.enabled, true);

    const saved = JSON.parse(fs.readFileSync(agConfigPath, 'utf8'));
    assert.equal(saved.plugins.other.enabled, true);
    assert.equal(saved.plugins['usage-monitor-desktop'].enabled, true);
    assert.equal(saved.sidecars['usage-monitor-desktop/usage_bar'].enabled, true);
    assert.ok(fs.existsSync(path.join(ctx.paths.geminiConfigDir, 'plugins', 'usage-monitor-desktop', 'sidecars', 'usage_bar', 'sidecar.json')));

    // Verify toggle & uninstall cleanly operate on usage-monitor-desktop too!
    const toggled = await ctx.manager.pluginAction('antigravity', 'toggle', { enabled: false });
    assert.equal(toggled.installed, true);
    assert.equal(toggled.enabled, false);
    const uninstalled = await ctx.manager.pluginAction('antigravity', 'uninstall');
    assert.equal(uninstalled.installed, false);
    assert.equal(fs.existsSync(path.join(ctx.paths.geminiConfigDir, 'plugins', 'usage-monitor-desktop')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
