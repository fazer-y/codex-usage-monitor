'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const MCP_SERVER_NAME = 'claude-usage-monitor';
const DEFAULT_APP_DATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const DEFAULT_LOCAL_APP_DATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const DEFAULT_CONFIG_PATH = path.join(DEFAULT_APP_DATA, 'Claude', 'claude_desktop_config.json');
const DEFAULT_STATE_PATH = path.join(DEFAULT_LOCAL_APP_DATA, 'Claude Usage Monitor', 'plugin-state.json');
const DEFAULT_SERVER_SCRIPT = path.resolve(__dirname, 'mcp-server.js');
const RESTART_NOTE = 'Restart Claude Desktop after installing, toggling, or removing the MCP server so Claude reloads claude_desktop_config.json.';

function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function replaceFileAtomic(file, content, expectedOriginal) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.tmp-' + randomUUID();
  const fd = fs.openSync(temp, 'wx');
  try {
    try {
      fs.writeFileSync(fd, content, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    if (expectedOriginal !== undefined) {
      const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (current !== expectedOriginal) {
        throw new Error('Claude Desktop configuration changed concurrently. Retry the operation.');
      }
    }
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function readClaudeConfig(configPath) {
  if (!fs.existsSync(configPath)) {
    return { exists: false, raw: null, config: {} };
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error('Invalid JSON in Claude Desktop config (' + configPath + '): ' + error.message);
  }
  if (!isRecord(parsed)) {
    throw new Error('Unexpected Claude Desktop config root: expected JSON object.');
  }
  if (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers)) {
    throw new Error('Unexpected Claude Desktop config: mcpServers must be an object.');
  }
  return { exists: true, raw, config: parsed };
}

function readPluginState(statePath) {
  try {
    if (!fs.existsSync(statePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8').replace(/^\uFEFF/, ''));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writePluginState(statePath, state) {
  replaceFileAtomic(statePath, JSON.stringify(state, null, 2) + '\n');
}

function buildEntry(options = {}) {
  const command = options.nodePath || process.execPath;
  const serverScript = path.resolve(options.serverScript || DEFAULT_SERVER_SCRIPT);
  const entry = {
    command,
    args: [serverScript],
  };
  if (isRecord(options.env) && Object.keys(options.env).length > 0) {
    entry.env = { ...options.env };
  }
  return entry;
}

function resolvePaths(options = {}) {
  return {
    configPath: options.configPath || DEFAULT_CONFIG_PATH,
    statePath: options.statePath || DEFAULT_STATE_PATH,
    serverName: options.serverName || MCP_SERVER_NAME,
  };
}

function getPluginStatus(options = {}) {
  const { configPath, statePath, serverName } = resolvePaths(options);
  let configEntry = null;
  let configError = null;
  try {
    const { config } = readClaudeConfig(configPath);
    if (isRecord(config.mcpServers) && isRecord(config.mcpServers[serverName])) {
      configEntry = config.mcpServers[serverName];
    }
  } catch (error) {
    configError = error.message;
  }

  const state = readPluginState(statePath);
  const hasConfigEntry = Boolean(configEntry);
  const disabledInState = Boolean(!hasConfigEntry && state && state.installed === true && state.enabled === false);
  const installed = hasConfigEntry || disabledInState;
  const enabled = hasConfigEntry;

  return {
    mechanism: 'claude-desktop-mcp',
    serverName,
    installed,
    enabled,
    configPath,
    statePath,
    entry: configEntry || (isRecord(state?.savedEntry) ? state.savedEntry : null),
    canInstall: true,
    canToggle: true,
    canUninstall: true,
    restartRequired: true,
    notes: configError ? configError : RESTART_NOTE,
    ...(configError ? { error: configError } : {}),
  };
}

function installPlugin(options = {}) {
  const { configPath, statePath, serverName } = resolvePaths(options);
  const { raw, config } = readClaudeConfig(configPath);
  const entry = buildEntry(options);
  const nextConfig = {
    ...config,
    mcpServers: {
      ...(config.mcpServers || {}),
      [serverName]: entry,
    },
  };
  replaceFileAtomic(configPath, JSON.stringify(nextConfig, null, 2) + '\n', raw);
  writePluginState(statePath, {
    installed: true,
    enabled: true,
    serverName,
    savedEntry: entry,
    configPath,
    updatedAt: new Date().toISOString(),
  });
  return getPluginStatus(options);
}

function uninstallPlugin(options = {}) {
  const { configPath, statePath, serverName } = resolvePaths(options);
  if (fs.existsSync(configPath)) {
    const { raw, config } = readClaudeConfig(configPath);
    if (isRecord(config.mcpServers) && Object.prototype.hasOwnProperty.call(config.mcpServers, serverName)) {
      const remainingServers = { ...config.mcpServers };
      delete remainingServers[serverName];
      const nextConfig = {
        ...config,
        mcpServers: remainingServers,
      };
      replaceFileAtomic(configPath, JSON.stringify(nextConfig, null, 2) + '\n', raw);
    }
  }
  fs.rmSync(statePath, { force: true });
  return getPluginStatus(options);
}

function togglePlugin(enabledOrOptions, maybeOptions) {
  let desired;
  let options;
  if (typeof enabledOrOptions === 'boolean') {
    desired = enabledOrOptions;
    options = maybeOptions || {};
  } else if (isRecord(enabledOrOptions)) {
    options = enabledOrOptions;
    desired = typeof options.enabled === 'boolean' ? options.enabled : undefined;
  } else {
    options = maybeOptions || {};
    desired = undefined;
  }

  const { configPath, statePath, serverName } = resolvePaths(options);
  const current = getPluginStatus(options);
  const targetEnabled = desired !== undefined ? desired : !current.enabled;

  if (targetEnabled) {
    const state = readPluginState(statePath);
    const saved = isRecord(state?.savedEntry) ? state.savedEntry : null;
    const entry = saved && !options.nodePath && !options.serverScript && !options.env
      ? saved
      : buildEntry(options);
    const { raw, config } = readClaudeConfig(configPath);
    const nextConfig = {
      ...config,
      mcpServers: {
        ...(config.mcpServers || {}),
        [serverName]: entry,
      },
    };
    replaceFileAtomic(configPath, JSON.stringify(nextConfig, null, 2) + '\n', raw);
    writePluginState(statePath, {
      installed: true,
      enabled: true,
      serverName,
      savedEntry: entry,
      configPath,
      updatedAt: new Date().toISOString(),
    });
    return getPluginStatus(options);
  }

  // Disabling: preserve entry in plugin-state.json and remove from claude_desktop_config.json.
  const { raw, config } = readClaudeConfig(configPath);
  const existingEntry = isRecord(config.mcpServers) && isRecord(config.mcpServers[serverName])
    ? config.mcpServers[serverName]
    : null;
  const prevState = readPluginState(statePath);
  const savedEntry = existingEntry || (isRecord(prevState?.savedEntry) ? prevState.savedEntry : buildEntry(options));

  if (existingEntry) {
    const remainingServers = { ...config.mcpServers };
    delete remainingServers[serverName];
    const nextConfig = {
      ...config,
      mcpServers: remainingServers,
    };
    replaceFileAtomic(configPath, JSON.stringify(nextConfig, null, 2) + '\n', raw);
  }

  writePluginState(statePath, {
    installed: true,
    enabled: false,
    serverName,
    savedEntry,
    configPath,
    updatedAt: new Date().toISOString(),
  });
  return getPluginStatus(options);
}

function parseCliArgs(argv) {
  const options = {};
  let command = 'install';
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--install') command = 'install';
    else if (arg === '--uninstall') command = 'uninstall';
    else if (arg === '--status') command = 'status';
    else if (arg === '--enable') command = 'enable';
    else if (arg === '--disable') command = 'disable';
    else if (arg === '--toggle') command = 'toggle';
    else if (arg === '--json') json = true;
    else if (arg === '--config' && argv[i + 1]) options.configPath = argv[++i];
    else if (arg === '--state' && argv[i + 1]) options.statePath = argv[++i];
  }
  return { command, options, json };
}

if (require.main === module) {
  try {
    const { command, options, json } = parseCliArgs(process.argv.slice(2));
    let result;
    if (command === 'status') result = getPluginStatus(options);
    else if (command === 'uninstall') result = uninstallPlugin(options);
    else if (command === 'enable') result = togglePlugin(true, options);
    else if (command === 'disable') result = togglePlugin(false, options);
    else if (command === 'toggle') result = togglePlugin(options);
    else result = installPlugin(options);

    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Claude Usage Monitor MCP (${command}): installed=${result.installed} enabled=${result.enabled}`);
      console.log(result.notes);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  getPluginStatus,
  installPlugin,
  uninstallPlugin,
  togglePlugin,
  MCP_SERVER_NAME,
  DEFAULT_CONFIG_PATH,
  DEFAULT_STATE_PATH,
  DEFAULT_SERVER_SCRIPT,
  RESTART_NOTE,
};
