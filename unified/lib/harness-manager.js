'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const {
  HARNESSES,
  HARNESS_META,
  isHarnessId,
  isHarnessAction,
  isBatchAction,
  isPluginOp,
  isStripPreset,
  buildPresetMetrics,
} = require('./schema');

const CODEX_PLUGIN_ID = 'codex-usage-monitor@codex-usage-monitor-local';
const CODEX_MARKETPLACE_ID = 'codex-usage-monitor-local';
const ANTIGRAVITY_MANIFEST = tryRequire(path.resolve(__dirname, '..', '..', 'antigravity', 'plugin', 'plugin.json'));
const ANTIGRAVITY_PLUGIN_ID = ANTIGRAVITY_MANIFEST?.name || 'usage-monitor-desktop';
const ANTIGRAVITY_SIDECAR_NAME = 'usage_bar';
const ANTIGRAVITY_SIDECAR_ID = `${ANTIGRAVITY_PLUGIN_ID}/${ANTIGRAVITY_SIDECAR_NAME}`;
const ANTIGRAVITY_LEGACY_PLUGIN_ID = 'antigravity-usage-monitor';
const ANTIGRAVITY_LEGACY_SIDECAR_ID = `${ANTIGRAVITY_LEGACY_PLUGIN_ID}/${ANTIGRAVITY_SIDECAR_NAME}`;
const CLAUDE_MCP_ID = 'claude-usage-monitor';

const HOST_EXE_NAMES = new Set([
  'codex.exe',
  'claude.exe',
  'antigravity.exe',
  'code.exe',
  'explorer.exe',
]);

const ELECTRON_HELPER_RE = /--type=(?:renderer|gpu-process|crashpad-handler|utility|zygote)\b/i;

function selectPrimaryHostProcs(procs) {
  const main = procs.filter(p => !ELECTRON_HELPER_RE.test(p.commandLine || ''));
  return main.length ? main : procs;
}

// Fallback Claude strip preferences in case claude/desktop/strip-preferences.js is not present yet.
const CLAUDE_FALLBACK_ENABLED = [
  'speed', 'cache', 'turnCache', 'context', 'tokens', 'steps', 'turns', 'tools', 'cost', 'quota5h', 'quota7d',
];
const CLAUDE_FALLBACK_ORDER = [
  ...CLAUDE_FALLBACK_ENABLED, 'turnTokens', 'output', 'elapsed', 'compactions',
];
const CLAUDE_FALLBACK_LABELS = {
  en: {
    speed: 'Throughput', cache: 'Session cache hit', turnCache: 'Turn cache hit',
    context: 'Context fill', tokens: 'Session tokens', steps: 'Steps', turns: 'Turns',
    tools: 'Tool calls', cost: 'Est. API cost', quota5h: '5h plan quota', quota7d: '7d plan quota',
    turnTokens: 'Turn tokens', output: 'Output tokens', elapsed: 'Turn duration', compactions: 'Compactions',
  },
  'zh-CN': {
    speed: '输出速度', cache: '会话缓存命中', turnCache: '本轮缓存命中',
    context: '上下文占用', tokens: '会话 Token', steps: '步数', turns: '轮数',
    tools: '工具调用', cost: '估算费用', quota5h: '5小时额度', quota7d: '7天额度',
    turnTokens: '本轮 Token', output: '输出 Token', elapsed: '本轮耗时', compactions: '压缩次数',
  },
  'zh-TW': {
    speed: '輸出速度', cache: '對話快取命中', turnCache: '本輪快取命中',
    context: '上下文佔用', tokens: '對話 Token', steps: '步數', turns: '輪數',
    tools: '工具呼叫', cost: '估算費用', quota5h: '5小時額度', quota7d: '7天額度',
    turnTokens: '本輪 Token', output: '輸出 Token', elapsed: '本輪耗時', compactions: '壓縮次數',
  },
};

function createClaudeFallbackStripPrefs() {
  return {
    parseStripMetrics(value) {
      if (value === 'default') {
        return CLAUDE_FALLBACK_ORDER.map(kind => ({ kind, enabled: CLAUDE_FALLBACK_ENABLED.includes(kind) }));
      }
      if (!Array.isArray(value) || value.length !== CLAUDE_FALLBACK_ORDER.length) return null;
      const missing = new Set(CLAUDE_FALLBACK_ORDER);
      for (const item of value) {
        if (!missing.delete(item?.kind) || typeof item.enabled !== 'boolean') return null;
      }
      if (!value.some(item => item.enabled)) return null;
      return value.map(({ kind, enabled }) => ({ kind, enabled }));
    },
    stripPreferences(metrics, locale = 'en') {
      const code = String(locale || 'en').replaceAll('_', '-').toLowerCase();
      const key = /^zh/.test(code) ? (/-(?:hant|tw|hk|mo)/.test(code) ? 'zh-TW' : 'zh-CN') : 'en';
      const labels = CLAUDE_FALLBACK_LABELS[key] || CLAUDE_FALLBACK_LABELS.en;
      return {
        items: metrics.map(({ kind, enabled }) => ({
          kind,
          label: labels[kind] || kind,
          enabled,
          defaultEnabled: CLAUDE_FALLBACK_ENABLED.includes(kind),
        })),
        defaultOrder: [...CLAUDE_FALLBACK_ORDER],
      };
    },
  };
}

function tryRequire(modulePath) {
  try { return require(modulePath); } catch { return null; }
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, content, 'utf8');
    fs.renameSync(temp, filePath);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch {}
    throw error;
  }
}

function writeJsonAtomic(filePath, data) {
  writeFileAtomic(filePath, JSON.stringify(data, null, 2) + '\n');
}

function normalizePathCmp(p) {
  return typeof p === 'string' ? path.resolve(p).toLowerCase() : '';
}

function parseCodexTomlPluginStatus(tomlText) {
  const lines = String(tomlText || '').split(/\r?\n/);
  let currentSection = '';
  let inTargetPlugin = false;
  let pluginSectionFound = false;
  let marketplaceFound = false;
  let enabled = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const headerMatch = /^\[(.+)\]$/.exec(line);
    if (headerMatch) {
      currentSection = headerMatch[1].trim();
      inTargetPlugin = currentSection === `plugins."${CODEX_PLUGIN_ID}"`
        || currentSection === `plugins.'${CODEX_PLUGIN_ID}'`;
      if (inTargetPlugin) pluginSectionFound = true;
      if (currentSection === `marketplaces.${CODEX_MARKETPLACE_ID}`
          || currentSection === `marketplaces."${CODEX_MARKETPLACE_ID}"`
          || currentSection === `marketplaces.'${CODEX_MARKETPLACE_ID}'`) {
        marketplaceFound = true;
      }
      continue;
    }
    if (inTargetPlugin) {
      const kv = /^enabled\s*=\s*(true|false)\b/i.exec(line);
      if (kv) enabled = kv[1].toLowerCase() === 'true';
    }
  }
  return {
    installed: pluginSectionFound,
    marketplaceInstalled: marketplaceFound,
    enabled: pluginSectionFound ? enabled !== false : false,
  };
}

function toggleCodexTomlEnabled(tomlText, nextEnabled) {
  const eol = tomlText.includes('\r\n') ? '\r\n' : '\n';
  const lines = tomlText.split(/\r?\n/);
  let sectionStart = -1;
  let sectionEnd = lines.length;
  let enabledLineIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const headerMatch = /^\[(.+)\]$/.exec(trimmed);
    if (headerMatch) {
      const header = headerMatch[1].trim();
      if (sectionStart !== -1) {
        sectionEnd = i;
        break;
      }
      if (header === `plugins."${CODEX_PLUGIN_ID}"` || header === `plugins.'${CODEX_PLUGIN_ID}'`) {
        sectionStart = i;
      }
      continue;
    }
    if (sectionStart !== -1 && /^enabled\s*=\s*(true|false)\b/i.test(trimmed)) {
      enabledLineIdx = i;
    }
  }

  if (sectionStart === -1) {
    throw new Error('Codex plugin is not installed in config.toml.');
  }

  const desired = `enabled = ${nextEnabled ? 'true' : 'false'}`;
  if (enabledLineIdx !== -1) {
    lines[enabledLineIdx] = lines[enabledLineIdx].replace(/enabled\s*=\s*(true|false)/i, desired);
  } else {
    lines.splice(sectionStart + 1, 0, desired);
  }
  return lines.join(eol);
}

function defaultProcessInspector() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise(resolve => {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const ps = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); '
      + 'Get-CimInstance Win32_Process | Select-Object ProcessId, Name, ExecutablePath, CommandLine | ConvertTo-Json -Compress';
    execFile(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', cmd], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
      maxBuffer: 8 * 1024 * 1024,
    }, (error, stdout) => {
      if (error || !stdout || !stdout.trim()) {
        resolve([]);
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        const list = Array.isArray(parsed) ? parsed : [parsed];
        resolve(list
          .filter(item => item && Number.isInteger(item.ProcessId))
          .map(item => ({
            pid: item.ProcessId,
            name: String(item.Name || ''),
            executablePath: item.ExecutablePath ? String(item.ExecutablePath) : '',
            commandLine: item.CommandLine ? String(item.CommandLine) : '',
          })));
      } catch {
        resolve([]);
      }
    });
  });
}

function defaultProcessSpawner(command, args, opts = {}) {
  const child = spawn(command, args, {
    stdio: 'ignore',
    detached: true,
    windowsHide: Boolean(opts.windowsHide),
    cwd: opts.cwd,
    env: opts.env,
  });
  child.on('error', () => {});
  child.unref();
  return { pid: child.pid || null };
}

function defaultProcessKiller(pid) {
  return new Promise(resolve => {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
      resolve(false);
      return;
    }
    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot || 'C:\\Windows';
      const taskkill = path.join(systemRoot, 'System32', 'taskkill.exe');
      execFile(taskkill, ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 5000,
      }, error => {
        if (!error) {
          resolve(true);
          return;
        }
        try {
          process.kill(pid, 'SIGTERM');
          resolve(true);
        } catch {
          resolve(false);
        }
      });
    } else {
      try {
        process.kill(pid, 'SIGTERM');
        resolve(true);
      } catch {
        resolve(false);
      }
    }
  });
}

function defaultDirOpener(dirPath) {
  return new Promise((resolve, reject) => {
    if (!dirPath || !fs.existsSync(dirPath)) {
      reject(new Error(`Directory does not exist: ${dirPath}`));
      return;
    }
    if (process.platform === 'win32') {
      const child = spawn('explorer.exe', [dirPath], {
        stdio: 'ignore',
        detached: true,
        windowsHide: false,
      });
      child.once('error', reject);
      child.unref();
      resolve(true);
    } else {
      resolve(true);
    }
  });
}

function findInstalledClaudeDesktopExe(localAppData, fileExists) {
  const base = path.join(localAppData, 'AnthropicClaude');
  try {
    if (!fileExists(base)) return null;
    const entries = fs.readdirSync(base, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^app-/i.test(e.name))
      .map(e => e.name)
      .sort()
      .reverse();
    for (const dir of entries) {
      const exe = path.join(base, dir, 'claude.exe');
      const asar = path.join(base, dir, 'resources', 'app.asar');
      if (fileExists(exe) && fileExists(asar)) return exe;
    }
  } catch { /* Ignore scan errors. */ }
  return null;
}

class HarnessManager {
  constructor(options = {}) {
    this.repoRoot = options.repoRoot || path.resolve(__dirname, '..', '..');
    this.env = options.env || process.env;
    this.homeDir = options.homeDir || os.homedir();
    this.platform = options.platform || process.platform;
    this.nodeExecutable = options.nodeExecutable || process.execPath;
    this.restartDelayMs = options.restartDelayMs ?? 250;

    this.processInspector = options.processInspector || defaultProcessInspector;
    this.processSpawner = options.processSpawner || defaultProcessSpawner;
    this.processKiller = options.processKiller || defaultProcessKiller;
    this.syncRunner = options.syncRunner || spawnSync;
    this.dirOpener = options.dirOpener || defaultDirOpener;
    this.fileExists = options.fileExists || fs.existsSync;
    this.pluginHandlers = options.pluginHandlers || {};
    this.stripPrefModules = options.stripPrefModules || {};
    this.codexCli = options.codexCli || null;
    this.cache = options.cache || null;

    const appData = this.env.APPDATA || path.join(this.homeDir, 'AppData', 'Roaming');
    const localAppData = this.env.LOCALAPPDATA || path.join(this.homeDir, 'AppData', 'Local');
    const pathOverrides = options.paths || {};

    this.paths = {
      codex: {
        dataDir: this.env.CODEX_HOME || path.join(this.homeDir, '.codex'),
        stripExe: path.join(this.repoRoot, 'desktop', 'native', 'bin', 'Codex Usage Monitor.exe'),
        observerExe: path.join(this.repoRoot, 'desktop', 'native', 'bin', 'window-observer.exe'),
        launchScript: path.join(this.repoRoot, 'desktop', 'launch-native.js'),
        userDataDir: this.env.CODEX_USAGE_MONITOR_USER_DATA || path.join(appData, 'Codex Usage Monitor'),
        windowStateFile: path.join(
          this.env.CODEX_USAGE_MONITOR_USER_DATA || path.join(appData, 'Codex Usage Monitor'),
          'window-state.json',
        ),
        pluginConfigPath: path.join(this.env.CODEX_HOME || path.join(this.homeDir, '.codex'), 'config.toml'),
        packagedExe: path.join(localAppData, 'Programs', 'Codex Usage Monitor', 'Codex Usage Monitor.exe'),
        hostHints: [
          path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'app', 'resources', 'codex.exe'),
          path.join(localAppData, 'Programs', 'Codex', 'codex.exe'),
        ],
        ...(pathOverrides.codex || {}),
      },
      claude: {
        dataDir: path.join(appData, 'Claude'),
        claudeHome: this.env.CLAUDE_CONFIG_DIR || path.join(this.homeDir, '.claude'),
        stripExe: path.join(this.repoRoot, 'claude', 'desktop', 'native', 'bin', 'Claude Usage Monitor.exe'),
        observerExe: path.join(this.repoRoot, 'claude', 'desktop', 'native', 'bin', 'window-observer.exe'),
        launchScript: path.join(this.repoRoot, 'claude', 'desktop', 'run.js'),
        mcpServerScript: path.join(this.repoRoot, 'claude', 'desktop', 'mcp-server.js'),
        userDataDir: path.join(localAppData, 'Claude Usage Monitor'),
        windowStateFile: path.join(localAppData, 'Claude Usage Monitor', 'window-state.json'),
        runtimeFile: path.join(localAppData, 'Claude Usage Monitor', 'runtime.json'),
        pluginConfigPath: path.join(appData, 'Claude', 'claude_desktop_config.json'),
        pluginStatePath: path.join(localAppData, 'Claude Usage Monitor', 'plugin-state.json'),
        localAppData,
        ...(pathOverrides.claude || {}),
      },
      antigravity: {
        dataDir: this.env.ANTIGRAVITY_USAGE_MONITOR_HOME || path.join(this.homeDir, '.gemini', 'antigravity'),
        stripExe: path.join(this.repoRoot, 'antigravity', 'desktop', 'native', 'bin', 'Antigravity Usage Monitor.exe'),
        observerExe: path.join(this.repoRoot, 'antigravity', 'desktop', 'native', 'bin', 'window-observer.exe'),
        launchScript: path.join(this.repoRoot, 'antigravity', 'desktop', 'run.js'),
        userDataDir: path.join(localAppData, 'Antigravity Usage Monitor'),
        windowStateFile: path.join(localAppData, 'Antigravity Usage Monitor', 'window-state.json'),
        geminiConfigDir: path.join(this.homeDir, '.gemini', 'config'),
        pluginConfigPath: path.join(this.homeDir, '.gemini', 'config', 'config.json'),
        hostHints: [
          path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
        ],
        ...(pathOverrides.antigravity || {}),
      },
    };
  }

  _requireValidHarness(id) {
    if (!isHarnessId(id)) {
      const err = new RangeError(`Unknown harness "${id}". Expected one of: ${HARNESSES.join(', ')}`);
      err.statusCode = 400;
      throw err;
    }
    return id;
  }

  _isClaudeDesktopHostProcess(proc) {
    if (!proc || String(proc.name || '').toLowerCase() !== 'claude.exe') return false;
    if (!proc.executablePath) return false;
    // CRITICAL disambiguation (#9 §3): require resources/app.asar next to claude.exe
    // so bundled Claude Code CLI and Squirrel stub are excluded.
    const asarPath = path.join(path.dirname(proc.executablePath), 'resources', 'app.asar');
    return this.fileExists(asarPath);
  }

  _detectHostApp(id, processes) {
    const cfg = this.paths[id];

    if (id === 'codex') {
      const matched = processes.filter(proc => String(proc.name || '').toLowerCase() === 'codex.exe');
      const active = selectPrimaryHostProcs(matched);
      const exePath = active.find(p => p.executablePath)?.executablePath
        || (cfg.hostHints || []).find(p => this.fileExists(p))
        || null;
      const detected = active.length > 0 || Boolean(exePath) || this.fileExists(cfg.dataDir);
      return {
        detected,
        running: active.length > 0,
        pids: active.map(p => p.pid),
        executablePath: exePath,
      };
    }

    if (id === 'claude') {
      const allVerified = processes.filter(p => this._isClaudeDesktopHostProcess(p));
      const active = selectPrimaryHostProcs(allVerified);
      const exePath = active.find(p => p.executablePath)?.executablePath
        || findInstalledClaudeDesktopExe(cfg.localAppData, this.fileExists)
        || null;
      const detected = active.length > 0 || Boolean(exePath) || this.fileExists(cfg.dataDir);
      return {
        detected,
        running: active.length > 0,
        pids: active.map(p => p.pid),
        executablePath: exePath,
      };
    }

    // antigravity
    const matched = processes.filter(proc => String(proc.name || '').toLowerCase() === 'antigravity.exe');
    const active = selectPrimaryHostProcs(matched);
    const exePath = active.find(p => p.executablePath)?.executablePath
      || (cfg.hostHints || []).find(p => this.fileExists(p))
      || null;
    const detected = active.length > 0 || Boolean(exePath) || this.fileExists(cfg.dataDir);
    return {
      detected,
      running: active.length > 0,
      pids: active.map(p => p.pid),
      executablePath: exePath,
    };
  }

  // SAFETY GUARD: returns true ONLY for the usage monitor strip process of `id`.
  // NEVER returns true for host IDEs (codex.exe, claude.exe, antigravity.exe) or self!
  isSafeStripProcess(id, proc) {
    if (!proc || !Number.isInteger(proc.pid) || proc.pid <= 0 || proc.pid === process.pid) return false;
    const name = String(proc.name || '').toLowerCase();
    if (HOST_EXE_NAMES.has(name)) return false;

    const cfg = this.paths[id];
    const expectedExeName = path.basename(cfg.stripExe).toLowerCase();
    if (name === expectedExeName) return true;

    const exeNorm = normalizePathCmp(proc.executablePath);
    if (name === 'window-observer.exe' && exeNorm && exeNorm === normalizePathCmp(cfg.observerExe)) {
      return true;
    }

    if (name === 'node.exe' || name === 'node') {
      const cmd = String(proc.commandLine || '').replaceAll('/', '\\').toLowerCase();
      // Never kill the unified hub server itself.
      if (cmd.includes('\\unified\\server\\')) return false;
      if (id === 'codex') {
        return cmd.includes('\\desktop\\native-main.js')
          && !cmd.includes('\\claude\\')
          && !cmd.includes('\\antigravity\\');
      }
      if (id === 'claude') {
        return cmd.includes('\\claude\\desktop\\run.js') || cmd.includes('\\claude\\desktop\\launch.js');
      }
      if (id === 'antigravity') {
        return cmd.includes('\\antigravity\\desktop\\run.js') || cmd.includes('\\antigravity\\desktop\\launch.js');
      }
    }

    return false;
  }

  _findStripProcesses(id, processes) {
    const matched = processes.filter(p => this.isSafeStripProcess(id, p));
    // Also cross-check Claude runtime.json PID against processes ONLY if it passes isSafeStripProcess.
    if (id === 'claude' && this.paths.claude.runtimeFile) {
      const runtime = readJsonSafe(this.paths.claude.runtimeFile);
      if (Number.isInteger(runtime?.pid) && !matched.some(p => p.pid === runtime.pid)) {
        const proc = processes.find(p => p.pid === runtime.pid);
        if (proc && this.isSafeStripProcess('claude', proc)) matched.push(proc);
      }
    }
    return matched;
  }

  _detectStripMonitor(id, processes) {
    const cfg = this.paths[id];
    const matched = this._findStripProcesses(id, processes);
    const exeName = path.basename(cfg.stripExe).toLowerCase();
    const primary = matched.find(p => String(p.name || '').toLowerCase() === exeName) || matched[0] || null;
    return {
      built: this.fileExists(cfg.stripExe),
      running: matched.length > 0,
      pid: primary ? primary.pid : null,
      pids: matched.map(p => p.pid),
      executablePath: cfg.stripExe,
      userDataDir: cfg.userDataDir,
      configFile: cfg.windowStateFile,
    };
  }

  // ---- Unified Plugin / MCP / Sidecar Management ----

  getPluginStatus(id) {
    this._requireValidHarness(id);
    const injected = this.pluginHandlers[id];
    if (typeof injected?.getStatus === 'function') {
      return injected.getStatus();
    }

    const cfg = this.paths[id];

    if (id === 'codex') {
      const configPath = cfg.pluginConfigPath;
      const exists = this.fileExists(configPath);
      const parsed = exists ? parseCodexTomlPluginStatus(fs.readFileSync(configPath, 'utf8')) : { installed: false, enabled: false };
      return {
        mechanism: 'codex-plugin-mcp',
        installed: parsed.installed,
        enabled: parsed.enabled,
        configPath,
        canInstall: true,
        canToggle: true,
        canUninstall: true,
        notes: parsed.installed
          ? 'Registered in Codex config.toml. Restart Codex after changing plugin state.'
          : 'Install registers the MCP plugin in ~/.codex/config.toml via Codex CLI.',
      };
    }

    if (id === 'antigravity') {
      const configPath = cfg.pluginConfigPath;
      const geminiConfigDir = path.dirname(configPath);
      const config = readJsonSafe(configPath) || {};
      const primaryDesc = path.join(geminiConfigDir, 'plugins', ANTIGRAVITY_PLUGIN_ID, 'sidecars', ANTIGRAVITY_SIDECAR_NAME, 'sidecar.json');
      const legacyDesc = path.join(geminiConfigDir, 'plugins', ANTIGRAVITY_LEGACY_PLUGIN_ID, 'sidecars', ANTIGRAVITY_SIDECAR_NAME, 'sidecar.json');
      const hasPrimary = this.fileExists(primaryDesc)
        || Boolean(config.plugins?.[ANTIGRAVITY_PLUGIN_ID] || config.sidecars?.[ANTIGRAVITY_SIDECAR_ID]);
      const pluginId = hasPrimary ? ANTIGRAVITY_PLUGIN_ID : ANTIGRAVITY_LEGACY_PLUGIN_ID;
      const sidecarId = hasPrimary ? ANTIGRAVITY_SIDECAR_ID : ANTIGRAVITY_LEGACY_SIDECAR_ID;
      const sidecarDesc = hasPrimary ? primaryDesc : legacyDesc;
      const pluginEntry = config.plugins?.[pluginId];
      const sidecarEntry = config.sidecars?.[sidecarId];
      const installed = this.fileExists(sidecarDesc) || Boolean(pluginEntry || sidecarEntry);
      const enabled = pluginEntry?.enabled === true && sidecarEntry?.enabled === true;
      return {
        mechanism: 'antigravity-sidecar',
        installed,
        enabled,
        configPath,
        canInstall: true,
        canToggle: true,
        canUninstall: true,
        notes: installed
          ? (enabled ? `Sidecar (${pluginId}) enabled in ~/.gemini/config/config.json.` : `Sidecar (${pluginId}) installed but currently disabled.`)
          : `Install copies the sidecar bundle (${ANTIGRAVITY_PLUGIN_ID}) and enables ${ANTIGRAVITY_SIDECAR_NAME} in ~/.gemini/config/config.json.`,
      };
    }

    // claude
    const configPath = cfg.pluginConfigPath;
    const statePath = cfg.pluginStatePath;
    const claudeInstaller = tryRequire(path.join(this.repoRoot, 'claude', 'desktop', 'install-plugin'));
    if (claudeInstaller?.getPluginStatus) {
      const st = claudeInstaller.getPluginStatus({
        configPath,
        statePath,
        nodePath: this.nodeExecutable,
        serverScript: cfg.mcpServerScript,
      });
      return {
        mechanism: 'claude-desktop-mcp',
        installed: Boolean(st.installed),
        enabled: Boolean(st.enabled),
        configPath: st.configPath || configPath,
        canInstall: st.canInstall !== false,
        canToggle: st.canToggle !== false,
        canUninstall: st.canUninstall !== false,
        notes: st.notes || 'Restart Claude Desktop after MCP changes. Direct strip Start/Stop works immediately.',
      };
    }

    const config = readJsonSafe(configPath) || {};
    const state = readJsonSafe(statePath) || {};
    const mcpEntry = config.mcpServers?.[CLAUDE_MCP_ID];
    const inConfig = Boolean(mcpEntry && typeof mcpEntry === 'object');
    const installed = inConfig || Boolean(state.installed && state.savedEntry);
    const enabled = inConfig;
    return {
      mechanism: 'claude-desktop-mcp',
      installed,
      enabled,
      configPath,
      canInstall: true,
      canToggle: true,
      canUninstall: true,
      notes: 'Restart Claude Desktop after MCP changes to auto-launch with Claude. Direct strip Start/Stop works immediately.',
    };
  }

  async pluginAction(id, op, options = {}) {
    this._requireValidHarness(id);
    if (!isPluginOp(op)) {
      const err = new RangeError(`Invalid plugin operation "${op}". Expected: install, uninstall, toggle.`);
      err.statusCode = 400;
      throw err;
    }

    const injected = this.pluginHandlers[id];
    if (injected && typeof injected[op] === 'function') {
      await injected[op](options);
      return this.getPluginStatus(id);
    }

    const cfg = this.paths[id];

    if (id === 'codex') {
      const codexIntegration = tryRequire(path.join(this.repoRoot, 'desktop', 'codex-integration'));
      if (op === 'install') {
        this._installCodexPlugin(cfg, codexIntegration, options);
      } else if (op === 'uninstall') {
        if (!codexIntegration?.removeIntegration) throw new Error('Codex integration module not found.');
        codexIntegration.removeIntegration({
          configFile: cfg.pluginConfigPath,
          codexCli: options.codexCli || this.codexCli || undefined,
          run: this.syncRunner,
        });
      } else if (op === 'toggle') {
        const status = this.getPluginStatus('codex');
        const nextEnabled = typeof options.enabled === 'boolean' ? options.enabled : !status.enabled;
        if (!status.installed) {
          if (nextEnabled) return this.pluginAction('codex', 'install', options);
          return status;
        }
        const current = fs.readFileSync(cfg.pluginConfigPath, 'utf8');
        const updated = toggleCodexTomlEnabled(current, nextEnabled);
        writeFileAtomic(cfg.pluginConfigPath, updated);
      }
      return this.getPluginStatus('codex');
    }

    if (id === 'antigravity') {
      const configPath = cfg.pluginConfigPath;
      const geminiConfigDir = path.dirname(configPath);
      if (op === 'install') {
        const installer = tryRequire(path.join(this.repoRoot, 'antigravity', 'desktop', 'install-plugin'));
        if (!installer?.install) throw new Error('Antigravity plugin installer not found.');
        // Only treat as prebuilt packaged layout when dashboard files also exist under antigravity/.
        const agDir = path.join(this.repoRoot, 'antigravity');
        const hasBundledDashboard = Array.isArray(installer.dashboardFiles)
          && installer.dashboardFiles.length > 0
          && installer.dashboardFiles.every(rel => this.fileExists(path.join(agDir, rel)));
        const prebuilt = hasBundledDashboard && this.fileExists(cfg.stripExe) && this.fileExists(cfg.observerExe);
        installer.install(prebuilt, geminiConfigDir);
      } else if (op === 'toggle') {
        if (!this.fileExists(configPath)) {
          throw new Error('Antigravity config.json does not exist. Open Antigravity Desktop once first.');
        }
        const config = readJsonSafe(configPath);
        if (!config || typeof config !== 'object' || Array.isArray(config)) {
          throw new Error('Unexpected Antigravity config.json structure.');
        }
        const status = this.getPluginStatus('antigravity');
        const nextEnabled = typeof options.enabled === 'boolean' ? options.enabled : !status.enabled;
        config.plugins = (config.plugins && typeof config.plugins === 'object' && !Array.isArray(config.plugins))
          ? { ...config.plugins } : {};
        config.sidecars = (config.sidecars && typeof config.sidecars === 'object' && !Array.isArray(config.sidecars))
          ? { ...config.sidecars } : {};
        const useLegacy = !config.plugins[ANTIGRAVITY_PLUGIN_ID] && !config.sidecars[ANTIGRAVITY_SIDECAR_ID]
          && Boolean(config.plugins[ANTIGRAVITY_LEGACY_PLUGIN_ID] || config.sidecars[ANTIGRAVITY_LEGACY_SIDECAR_ID]);
        const targetPluginId = useLegacy ? ANTIGRAVITY_LEGACY_PLUGIN_ID : ANTIGRAVITY_PLUGIN_ID;
        const targetSidecarId = useLegacy ? ANTIGRAVITY_LEGACY_SIDECAR_ID : ANTIGRAVITY_SIDECAR_ID;
        config.plugins[targetPluginId] = {
          ...(config.plugins[targetPluginId] || {}),
          enabled: nextEnabled,
        };
        config.sidecars[targetSidecarId] = {
          ...(config.sidecars[targetSidecarId] || {}),
          enabled: nextEnabled,
        };
        writeJsonAtomic(configPath, config);
      } else if (op === 'uninstall') {
        if (this.fileExists(configPath)) {
          const config = readJsonSafe(configPath);
          if (config && typeof config === 'object' && !Array.isArray(config)) {
            if (config.plugins && typeof config.plugins === 'object') {
              delete config.plugins[ANTIGRAVITY_PLUGIN_ID];
              delete config.plugins[ANTIGRAVITY_LEGACY_PLUGIN_ID];
            }
            if (config.sidecars && typeof config.sidecars === 'object') {
              delete config.sidecars[ANTIGRAVITY_SIDECAR_ID];
              delete config.sidecars[ANTIGRAVITY_LEGACY_SIDECAR_ID];
            }
            writeJsonAtomic(configPath, config);
          }
        }
        for (const candidateId of [ANTIGRAVITY_PLUGIN_ID, ANTIGRAVITY_LEGACY_PLUGIN_ID]) {
          const pluginDir = path.join(geminiConfigDir, 'plugins', candidateId);
          const manifestFile = path.join(pluginDir, 'plugin.json');
          const manifest = readJsonSafe(manifestFile);
          if (manifest?.name === candidateId) {
            fs.rmSync(pluginDir, { recursive: true, force: true });
          }
        }
      }
      return this.getPluginStatus('antigravity');
    }

    // claude: delegate to claude/desktop/install-plugin.js when available, else atomic built-in fallback.
    const configPath = cfg.pluginConfigPath;
    const statePath = cfg.pluginStatePath;
    const claudeInstaller = tryRequire(path.join(this.repoRoot, 'claude', 'desktop', 'install-plugin'));
    const claudeOpts = {
      configPath,
      statePath,
      nodePath: this.nodeExecutable,
      serverScript: cfg.mcpServerScript,
    };
    if (claudeInstaller) {
      if (op === 'install' && typeof claudeInstaller.installPlugin === 'function') {
        claudeInstaller.installPlugin(claudeOpts);
        return this.getPluginStatus('claude');
      }
      if (op === 'uninstall' && typeof claudeInstaller.uninstallPlugin === 'function') {
        claudeInstaller.uninstallPlugin(claudeOpts);
        return this.getPluginStatus('claude');
      }
      if (op === 'toggle' && typeof claudeInstaller.togglePlugin === 'function') {
        if (typeof options.enabled === 'boolean') {
          claudeInstaller.togglePlugin(options.enabled, claudeOpts);
        } else {
          claudeInstaller.togglePlugin(claudeOpts);
        }
        return this.getPluginStatus('claude');
      }
    }

    const mcpEntry = {
      command: this.nodeExecutable,
      args: [cfg.mcpServerScript],
    };

    const loadClaudeConfig = () => {
      if (!this.fileExists(configPath)) return {};
      const parsed = readJsonSafe(configPath);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Unexpected claude_desktop_config.json format.');
      }
      return parsed;
    };

    if (op === 'install') {
      const config = loadClaudeConfig();
      const mcpServers = (config.mcpServers && typeof config.mcpServers === 'object' && !Array.isArray(config.mcpServers))
        ? { ...config.mcpServers } : {};
      mcpServers[CLAUDE_MCP_ID] = mcpEntry;
      writeJsonAtomic(configPath, { ...config, mcpServers });
      writeJsonAtomic(statePath, { installed: true, enabled: true, savedEntry: mcpEntry });
    } else if (op === 'uninstall') {
      if (this.fileExists(configPath)) {
        const config = loadClaudeConfig();
        if (config.mcpServers && typeof config.mcpServers === 'object') {
          const mcpServers = { ...config.mcpServers };
          delete mcpServers[CLAUDE_MCP_ID];
          writeJsonAtomic(configPath, { ...config, mcpServers });
        }
      }
      writeJsonAtomic(statePath, { installed: false, enabled: false, savedEntry: null });
    } else if (op === 'toggle') {
      const status = this.getPluginStatus('claude');
      const targetEnabled = typeof options.enabled === 'boolean' ? options.enabled : !status.enabled;
      const config = loadClaudeConfig();
      const state = readJsonSafe(statePath) || {};
      const mcpServers = (config.mcpServers && typeof config.mcpServers === 'object' && !Array.isArray(config.mcpServers))
        ? { ...config.mcpServers } : {};

      if (!targetEnabled) {
        const savedEntry = mcpServers[CLAUDE_MCP_ID] || state.savedEntry || mcpEntry;
        delete mcpServers[CLAUDE_MCP_ID];
        writeJsonAtomic(configPath, { ...config, mcpServers });
        writeJsonAtomic(statePath, { installed: true, enabled: false, savedEntry });
      } else {
        const restored = state.savedEntry || mcpEntry;
        mcpServers[CLAUDE_MCP_ID] = restored;
        writeJsonAtomic(configPath, { ...config, mcpServers });
        writeJsonAtomic(statePath, { installed: true, enabled: true, savedEntry: restored });
      }
    }

    return this.getPluginStatus('claude');
  }

  _hasPackagedCodexLayout(executablePath) {
    if (!executablePath || !this.fileExists(executablePath)) return false;
    const dir = path.dirname(executablePath);
    return this.fileExists(path.join(dir, 'plugin.json'))
      && this.fileExists(path.join(dir, '.codex-plugin', 'plugin.json'))
      && this.fileExists(path.join(dir, 'app', 'desktop', 'mcp-server.js'));
  }

  _installCodexPlugin(cfg, codexIntegration, options = {}) {
    if (!codexIntegration?.installIntegration || !codexIntegration?.findCodexCli) {
      throw new Error('Codex integration module not found.');
    }
    const codexCli = options.codexCli || this.codexCli || undefined;
    // Prefer a packaged Codex Usage Monitor install layout when present.
    const packagedCandidates = [cfg.stripExe, cfg.packagedExe].filter(Boolean);
    const packagedExe = packagedCandidates.find(exe => this._hasPackagedCodexLayout(exe));
    if (packagedExe) {
      return codexIntegration.installIntegration({
        monitorExecutable: packagedExe,
        codexHome: cfg.dataDir,
        userData: cfg.userDataDir,
        codexCli,
        run: this.syncRunner,
      });
    }

    // Source checkout fallback: stage manifests from repoRoot + mcp.json launching stripExe --mcp.
    if (!this.fileExists(cfg.stripExe)) {
      throw new Error(`Codex strip monitor executable not found (${cfg.stripExe}). Build it first with "node desktop/build-native.js".`);
    }
    const manifestPath = path.join(this.repoRoot, 'plugin.json');
    const compatPath = path.join(this.repoRoot, '.codex-plugin', 'plugin.json');
    const mcpEntryPath = path.join(this.repoRoot, 'desktop', 'mcp-server.js');
    if (!this.fileExists(manifestPath) || !this.fileExists(compatPath) || !this.fileExists(mcpEntryPath)) {
      throw new Error('Codex plugin manifests or MCP server script not found in repository.');
    }

    const executable = codexCli || codexIntegration.findCodexCli({ run: this.syncRunner, exists: this.fileExists, env: this.env });
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const compatibility = JSON.parse(fs.readFileSync(compatPath, 'utf8'));
    const binDir = path.dirname(cfg.stripExe);
    const integration = path.join(cfg.userDataDir, 'codex-plugin');
    const pluginDir = path.join(integration, 'plugin');

    if (cfg.dataDir) fs.mkdirSync(path.resolve(cfg.dataDir), { recursive: true });
    fs.mkdirSync(path.join(integration, '.agents', 'plugins'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });

    writeJsonAtomic(path.join(pluginDir, 'plugin.json'), manifest);
    writeJsonAtomic(path.join(pluginDir, '.codex-plugin', 'plugin.json'), compatibility);
    writeJsonAtomic(path.join(pluginDir, 'mcp.json'), {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        usage: {
          type: 'stdio',
          command: path.basename(cfg.stripExe),
          args: ['--mcp'],
          env: {
            PATH: binDir + path.delimiter + (this.env.PATH || this.env.Path || ''),
            ...(this.env.CODEX_HOME || cfg.dataDir ? { CODEX_HOME: path.resolve(cfg.dataDir) } : {}),
          },
        },
      },
    });
    writeJsonAtomic(path.join(integration, '.agents', 'plugins', 'marketplace.json'), {
      name: CODEX_MARKETPLACE_ID,
      plugins: [{
        name: manifest.name,
        source: { source: 'local', path: './plugin' },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Productivity',
      }],
    });

    for (const args of [
      ['plugin', 'marketplace', 'add', integration, '--json'],
      ['plugin', 'add', CODEX_PLUGIN_ID, '--json'],
    ]) {
      const result = this.syncRunner(executable, args, { encoding: 'utf8', windowsHide: true, timeout: 30000 });
      if (result?.error) throw result.error;
      if (result?.status !== 0) {
        throw new Error((result?.stderr || result?.stdout || 'Codex plugin registration failed.').trim());
      }
    }
    return { plugin: CODEX_PLUGIN_ID, root: integration };
  }

  // ---- Strip Preferences Management ----

  _getStripPrefModule(id) {
    if (this.stripPrefModules[id]) return this.stripPrefModules[id];
    if (id === 'codex') {
      return require(path.join(this.repoRoot, 'desktop', 'strip-preferences'));
    }
    if (id === 'antigravity') {
      return require(path.join(this.repoRoot, 'antigravity', 'desktop', 'strip-preferences'));
    }
    const claudeMod = tryRequire(path.join(this.repoRoot, 'claude', 'desktop', 'strip-preferences'));
    if (claudeMod?.parseStripMetrics && claudeMod?.stripPreferences) return claudeMod;
    return createClaudeFallbackStripPrefs();
  }

  getStripPreferences(id, locale = 'en') {
    this._requireValidHarness(id);
    const mod = this._getStripPrefModule(id);
    const file = this.paths[id].windowStateFile;
    const saved = readJsonSafe(file) || {};
    const parsed = mod.parseStripMetrics(saved.stripMetrics) || mod.parseStripMetrics('default');
    const view = mod.stripPreferences(parsed, locale);
    return {
      harness: id,
      configFile: file,
      metrics: parsed,
      ...view,
    };
  }

  updateStripPreferences(id, metricsInput, locale = 'en') {
    this._requireValidHarness(id);
    const mod = this._getStripPrefModule(id);
    const validated = mod.parseStripMetrics(metricsInput);
    if (!validated) {
      const err = new RangeError(`Invalid stripMetrics payload for harness "${id}".`);
      err.statusCode = 400;
      throw err;
    }

    const file = this.paths[id].windowStateFile;
    const existing = readJsonSafe(file) || {};
    const nextState = id === 'codex'
      ? { ...existing, version: existing.version || 2, stripMetrics: validated }
      : { ...existing, stripMetrics: validated };
    writeJsonAtomic(file, nextState);
    return this.getStripPreferences(id, locale);
  }

  applyPresetAll(preset, locale = 'en') {
    if (!isStripPreset(preset)) {
      const err = new RangeError(`Invalid preset "${preset}". Expected: compact, balanced, full, default.`);
      err.statusCode = 400;
      throw err;
    }
    const results = {};
    for (const id of HARNESSES) {
      const current = this.getStripPreferences(id, locale);
      const defaultOrder = current.defaultOrder || current.items.map(i => i.kind);
      const defaultEnabled = current.items.filter(i => i.defaultEnabled).map(i => i.kind);
      const presetMetrics = preset === 'default'
        ? 'default'
        : buildPresetMetrics(preset, defaultOrder, defaultEnabled);
      results[id] = this.updateStripPreferences(id, presetMetrics, locale);
    }
    return { preset, results };
  }

  // ---- Strip Lifecycle Actions ----

  async runAction(id, action) {
    this._requireValidHarness(id);
    if (!isHarnessAction(action)) {
      const err = new RangeError(`Invalid harness action "${action}". Expected: start, stop, restart, open-dir.`);
      err.statusCode = 400;
      throw err;
    }

    const cfg = this.paths[id];

    if (action === 'open-dir') {
      const targetDir = this.fileExists(cfg.dataDir)
        ? cfg.dataDir
        : (id === 'claude' && this.fileExists(cfg.claudeHome) ? cfg.claudeHome : cfg.userDataDir);
      await this.dirOpener(targetDir);
      return { ok: true, action, path: targetDir };
    }

    if (action === 'stop') {
      const processes = await this.processInspector();
      const stripProcs = this._findStripProcesses(id, processes);
      const stoppedPids = [];
      for (const proc of stripProcs) {
        // Double-check safety invariant right before terminating.
        if (!this.isSafeStripProcess(id, proc)) continue;
        const ok = await this.processKiller(proc.pid, proc);
        if (ok) stoppedPids.push(proc.pid);
      }
      return { ok: true, action, stoppedPids };
    }

    if (action === 'start') {
      const processes = await this.processInspector();
      const existing = this._findStripProcesses(id, processes);
      if (existing.length > 0) {
        return { ok: true, action, alreadyRunning: true, pid: existing[0].pid };
      }
      if (!this.fileExists(cfg.stripExe)) {
        const err = new Error(`${HARNESS_META[id].displayName} strip monitor is not built yet (${cfg.stripExe}).`);
        err.statusCode = 409;
        throw err;
      }
      let spawned;
      if (id === 'codex') {
        spawned = this.processSpawner(cfg.stripExe, ['--show'], {
          cwd: path.dirname(cfg.stripExe),
          windowsHide: false,
        });
      } else {
        spawned = this.processSpawner(this.nodeExecutable, [cfg.launchScript], {
          cwd: path.dirname(cfg.launchScript),
          windowsHide: true,
        });
      }
      return { ok: true, action, alreadyRunning: false, pid: spawned?.pid || null };
    }

    // restart
    const stopped = await this.runAction(id, 'stop');
    if (this.restartDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, this.restartDelayMs));
    }
    const started = await this.runAction(id, 'start');
    return {
      ok: true,
      action: 'restart',
      stoppedPids: stopped.stoppedPids,
      pid: started.pid,
    };
  }

  async runAll(action) {
    if (!isBatchAction(action)) {
      const err = new RangeError(`Invalid batch action "${action}". Expected: start, stop, restart, refresh.`);
      err.statusCode = 400;
      throw err;
    }

    if (action === 'refresh') {
      if (this.cache) await this.cache.getData({ force: true });
      const harnesses = await this.getHarnessesStatus();
      return { action, results: { refreshed: true }, harnesses };
    }

    const results = {};
    for (const id of HARNESSES) {
      try {
        results[id] = await this.runAction(id, action);
      } catch (error) {
        results[id] = { ok: false, action, error: error.message };
      }
    }
    const harnesses = await this.getHarnessesStatus();
    return { action, results, harnesses };
  }

  // ---- Status Aggregation ----

  async getHarnessesStatus({ dataSnapshot = null } = {}) {
    const [processes, snapshot] = await Promise.all([
      this.processInspector(),
      dataSnapshot ? Promise.resolve(dataSnapshot) : (this.cache ? this.cache.getData() : Promise.resolve(null)),
    ]);

    return HARNESSES.map(id => {
      const meta = HARNESS_META[id];
      const dataHealth = snapshot?.healthByHarness?.[id] || {
        status: 'empty',
        roots: [],
        sessionCount: 0,
        unreadableCount: 0,
        lastActivityAt: null,
        lastSyncAt: new Date().toISOString(),
        warnings: [],
      };
      const liveSnapshot = snapshot?.liveByHarness?.[id] || {
        available: false,
        conversationTitle: '',
        model: '',
        tokens: 0,
        cacheHit: null,
        genSpeed: null,
        quota: null,
      };

      return {
        id: meta.id,
        platform: meta.platform,
        displayName: meta.displayName,
        accentColor: meta.accentColor,
        hostApp: this._detectHostApp(id, processes),
        stripMonitor: this._detectStripMonitor(id, processes),
        plugin: this.getPluginStatus(id),
        dataHealth,
        liveSnapshot,
      };
    });
  }
}

module.exports = {
  HarnessManager,
  parseCodexTomlPluginStatus,
  toggleCodexTomlEnabled,
  writeFileAtomic,
  writeJsonAtomic,
};
