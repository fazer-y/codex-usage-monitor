'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const {
  getPluginStatus,
  installPlugin,
  uninstallPlugin,
  togglePlugin,
  MCP_SERVER_NAME,
  DEFAULT_SERVER_SCRIPT,
} = require('../desktop/install-plugin');

function createFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-plugin-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const configPath = path.join(root, 'Claude', 'claude_desktop_config.json');
  const statePath = path.join(root, 'Claude Usage Monitor', 'plugin-state.json');
  return { root, configPath, statePath, options: { configPath, statePath } };
}

test('install, toggle disable/enable, and uninstall preserve all unrelated Claude Desktop settings', t => {
  const fx = createFixture(t);
  fs.mkdirSync(path.dirname(fx.configPath), { recursive: true });
  const initialConfig = {
    coworkUserFilesPath: 'C:\\Users\\demo\\Documents\\Claude',
    preferences: {
      quickEntryShortcut: 'Alt+Space',
      sidebarMode: 'chat',
      menuBarEnabled: true,
    },
    mcpServers: {
      filesystem: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:\\workspace'],
      },
      github: {
        command: 'node',
        args: ['C:\\tools\\github-mcp.js'],
        env: { GITHUB_TOKEN: 'placeholder' },
      },
    },
  };
  fs.writeFileSync(fx.configPath, '\uFEFF' + JSON.stringify(initialConfig, null, 2));

  // Initial status: not installed
  const before = getPluginStatus(fx.options);
  assert.equal(before.installed, false);
  assert.equal(before.enabled, false);
  assert.equal(before.mechanism, 'claude-desktop-mcp');

  // Install
  const installed = installPlugin(fx.options);
  assert.equal(installed.installed, true);
  assert.equal(installed.enabled, true);
  assert.equal(installed.restartRequired, true);

  const afterInstall = JSON.parse(fs.readFileSync(fx.configPath, 'utf8'));
  assert.equal(afterInstall.coworkUserFilesPath, initialConfig.coworkUserFilesPath);
  assert.deepEqual(afterInstall.preferences, initialConfig.preferences);
  assert.deepEqual(afterInstall.mcpServers.filesystem, initialConfig.mcpServers.filesystem);
  assert.deepEqual(afterInstall.mcpServers.github, initialConfig.mcpServers.github);
  assert.deepEqual(afterInstall.mcpServers[MCP_SERVER_NAME], {
    command: process.execPath,
    args: [DEFAULT_SERVER_SCRIPT],
  });
  assert.equal(fs.existsSync(fx.statePath), true);

  // Toggle disable: removes entry from claude_desktop_config.json, retains savedEntry in plugin-state.json
  const disabled = togglePlugin(false, fx.options);
  assert.equal(disabled.installed, true);
  assert.equal(disabled.enabled, false);
  assert.deepEqual(disabled.entry, { command: process.execPath, args: [DEFAULT_SERVER_SCRIPT] });

  const afterDisable = JSON.parse(fs.readFileSync(fx.configPath, 'utf8'));
  assert.equal(Object.prototype.hasOwnProperty.call(afterDisable.mcpServers, MCP_SERVER_NAME), false);
  assert.deepEqual(afterDisable.mcpServers.filesystem, initialConfig.mcpServers.filesystem);
  assert.deepEqual(afterDisable.mcpServers.github, initialConfig.mcpServers.github);
  assert.equal(afterDisable.coworkUserFilesPath, initialConfig.coworkUserFilesPath);
  assert.deepEqual(afterDisable.preferences, initialConfig.preferences);

  // Toggle flip (object options without explicit boolean) re-enables with saved entry
  const reenabled = togglePlugin(fx.options);
  assert.equal(reenabled.installed, true);
  assert.equal(reenabled.enabled, true);
  const afterReenable = JSON.parse(fs.readFileSync(fx.configPath, 'utf8'));
  assert.deepEqual(afterReenable.mcpServers[MCP_SERVER_NAME], {
    command: process.execPath,
    args: [DEFAULT_SERVER_SCRIPT],
  });

  // Uninstall removes only claude-usage-monitor and cleans state file
  const uninstalled = uninstallPlugin(fx.options);
  assert.equal(uninstalled.installed, false);
  assert.equal(uninstalled.enabled, false);
  assert.equal(fs.existsSync(fx.statePath), false);

  const afterUninstall = JSON.parse(fs.readFileSync(fx.configPath, 'utf8'));
  assert.deepEqual(afterUninstall, initialConfig);
});

test('install creates claude_desktop_config.json cleanly when absent and leaves no tmp files', t => {
  const fx = createFixture(t);
  const status = installPlugin({
    ...fx.options,
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    serverScript: 'E:\\Work\\custom\\mcp-server.js',
  });
  assert.equal(status.installed, true);
  assert.equal(status.enabled, true);
  const config = JSON.parse(fs.readFileSync(fx.configPath, 'utf8'));
  assert.deepEqual(config, {
    mcpServers: {
      [MCP_SERVER_NAME]: {
        command: 'C:\\Program Files\\nodejs\\node.exe',
        args: [path.resolve('E:\\Work\\custom\\mcp-server.js')],
      },
    },
  });
  const dirEntries = fs.readdirSync(path.dirname(fx.configPath));
  assert.deepEqual(dirEntries, ['claude_desktop_config.json']);
});

test('corrupt or unexpected claude_desktop_config.json fails safely without overwriting', t => {
  const fx = createFixture(t);
  fs.mkdirSync(path.dirname(fx.configPath), { recursive: true });

  fs.writeFileSync(fx.configPath, '{ invalid json');
  assert.throws(() => installPlugin(fx.options), /Invalid JSON/);
  assert.equal(fs.readFileSync(fx.configPath, 'utf8'), '{ invalid json');
  assert.equal(getPluginStatus(fx.options).error?.includes('Invalid JSON'), true);

  fs.writeFileSync(fx.configPath, '{"mcpServers":[]}');
  assert.throws(() => installPlugin(fx.options), /mcpServers must be an object/);
  assert.equal(fs.readFileSync(fx.configPath, 'utf8'), '{"mcpServers":[]}');
});

test('concurrent external edits during install abort atomically without losing host edits', t => {
  const fx = createFixture(t);
  fs.mkdirSync(path.dirname(fx.configPath), { recursive: true });
  fs.writeFileSync(fx.configPath, '{"preferences":{"theme":"dark"}}');

  const realWrite = fs.writeFileSync;
  const race = t.mock.method(fs, 'writeFileSync', (target, data, ...args) => {
    realWrite(target, data, ...args);
    // Simulate Claude Desktop modifying the config file while our temp file was being written
    if (typeof target === 'number') {
      realWrite(fx.configPath, '{"preferences":{"theme":"light","hostEdit":true}}');
    }
  });
  assert.throws(() => installPlugin(fx.options), /changed concurrently/);
  race.mock.restore();

  assert.equal(fs.readFileSync(fx.configPath, 'utf8'), '{"preferences":{"theme":"light","hostEdit":true}}');
  assert.deepEqual(fs.readdirSync(path.dirname(fx.configPath)), ['claude_desktop_config.json']);
});

test('CLI supports --install, --status, --disable, --enable, and --uninstall with isolated paths', t => {
  const fx = createFixture(t);
  const script = path.resolve(__dirname, '..', 'desktop', 'install-plugin.js');
  const runCli = flag => {
    const res = spawnSync(process.execPath, [script, flag, '--json', '--config', fx.configPath, '--state', fx.statePath], {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };

  assert.equal(runCli('--status').installed, false);
  assert.equal(runCli('--install').enabled, true);
  assert.equal(runCli('--disable').enabled, false);
  assert.equal(runCli('--status').installed, true);
  assert.equal(runCli('--enable').enabled, true);
  assert.equal(runCli('--uninstall').installed, false);
});
