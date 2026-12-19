'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  UNIFIED_ROOT,
  ICON_PATH,
  EXECUTABLE_PATH,
  buildNative,
} = require('./build-native');

const DEFAULT_SHORTCUT_NAME = 'Token Rate';
const DEFAULT_DESCRIPTION = 'Token Rate — Codex, Claude & Antigravity Usage Hub';

function getPowerShellExe() {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(candidate) ? candidate : 'powershell.exe';
}

function runPowerShell(script, extraEnv = {}) {
  const result = spawnSync(
    getPowerShellExe(),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, ...extraEnv },
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(`PowerShell failed (exit ${result.status}): ${detail}`);
  }
  return (result.stdout || '').trim();
}

function resolveWindowsSpecialFolders() {
  if (process.platform !== 'win32') {
    throw new Error('Windows shortcut installation requires Windows.');
  }
  const script = [
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '$obj = [ordered]@{',
    '  desktopDir = [Environment]::GetFolderPath("Desktop")',
    '  startMenuDir = [Environment]::GetFolderPath("Programs")',
    '}',
    '$obj | ConvertTo-Json -Compress',
  ].join('\n');
  const output = runPowerShell(script);
  const parsed = JSON.parse(output);
  if (!parsed || !parsed.desktopDir || !parsed.startMenuDir) {
    throw new Error('Failed to resolve Windows Desktop or Start Menu Programs directory.');
  }
  return {
    desktopDir: parsed.desktopDir,
    startMenuDir: parsed.startMenuDir,
  };
}

function getShortcutPaths(options = {}) {
  const shortcutName = options.shortcutName || DEFAULT_SHORTCUT_NAME;
  const fileName = shortcutName.toLowerCase().endsWith('.lnk')
    ? shortcutName
    : `${shortcutName}.lnk`;

  let desktopDir = options.desktopDir || null;
  let startMenuDir = options.startMenuDir || null;

  if (!desktopDir || !startMenuDir) {
    const resolved = resolveWindowsSpecialFolders();
    if (!desktopDir) desktopDir = resolved.desktopDir;
    if (!startMenuDir) startMenuDir = resolved.startMenuDir;
  }

  return {
    shortcutName,
    desktopDir: path.resolve(desktopDir),
    startMenuDir: path.resolve(startMenuDir),
    desktop: path.join(path.resolve(desktopDir), fileName),
    startMenu: path.join(path.resolve(startMenuDir), fileName),
  };
}

function createShortcutsViaCom(shortcutEntries) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '$payload = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TR_LNK_PAYLOAD_B64)) | ConvertFrom-Json',
    '$shell = New-Object -ComObject WScript.Shell',
    'foreach ($item in $payload) {',
    '  $dir = Split-Path -Parent $item.lnkPath',
    '  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }',
    '  $sc = $shell.CreateShortcut($item.lnkPath)',
    '  $sc.TargetPath = $item.targetPath',
    '  $sc.WorkingDirectory = $item.workingDirectory',
    '  $sc.IconLocation = $item.iconLocation',
    '  $sc.Description = $item.description',
    '  $sc.WindowStyle = 1',
    '  if ($item.arguments) { $sc.Arguments = $item.arguments }',
    '  $sc.Save()',
    '}',
  ].join('\n');

  const payloadB64 = Buffer.from(JSON.stringify(shortcutEntries), 'utf8').toString('base64');
  runPowerShell(script, { TR_LNK_PAYLOAD_B64: payloadB64 });
}

function readShortcut(lnkPath) {
  const resolved = path.resolve(lnkPath);
  if (!fs.existsSync(resolved)) {
    return null;
  }
  const script = [
    '$ErrorActionPreference = "Stop"',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '$p = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TR_LNK_READ_B64))',
    '$shell = New-Object -ComObject WScript.Shell',
    '$sc = $shell.CreateShortcut($p)',
    '[ordered]@{',
    '  fullName = $sc.FullName',
    '  targetPath = $sc.TargetPath',
    '  arguments = $sc.Arguments',
    '  workingDirectory = $sc.WorkingDirectory',
    '  iconLocation = $sc.IconLocation',
    '  description = $sc.Description',
    '  windowStyle = $sc.WindowStyle',
    '} | ConvertTo-Json -Compress',
  ].join('\n');

  const out = runPowerShell(script, {
    TR_LNK_READ_B64: Buffer.from(resolved, 'utf8').toString('base64'),
  });
  return JSON.parse(out);
}

function installShortcuts(options = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Windows shortcut installation requires Windows.');
  }

  const targetExe = path.resolve(options.targetExe || EXECUTABLE_PATH);
  const iconFile = path.resolve(options.iconPath || ICON_PATH);
  const workingDir = path.resolve(options.workingDir || UNIFIED_ROOT);
  const description = options.description || DEFAULT_DESCRIPTION;
  const argumentsStr = options.arguments || '';

  if (!fs.existsSync(targetExe)) {
    if (options.autoBuild) {
      buildNative({ outputExe: targetExe, iconPath: iconFile });
    } else {
      throw new Error(`Launcher executable not found at ${targetExe}. Run "npm run build" first.`);
    }
  }

  const iconLocation = fs.existsSync(iconFile)
    ? `${iconFile},0`
    : `${targetExe},0`;

  const paths = getShortcutPaths(options);
  fs.mkdirSync(paths.desktopDir, { recursive: true });
  fs.mkdirSync(paths.startMenuDir, { recursive: true });

  const entries = [
    {
      lnkPath: paths.desktop,
      targetPath: targetExe,
      workingDirectory: workingDir,
      iconLocation,
      description,
      arguments: argumentsStr,
    },
    {
      lnkPath: paths.startMenu,
      targetPath: targetExe,
      workingDirectory: workingDir,
      iconLocation,
      description,
      arguments: argumentsStr,
    },
  ];

  createShortcutsViaCom(entries);

  return {
    desktop: paths.desktop,
    startMenu: paths.startMenu,
    desktopDir: paths.desktopDir,
    startMenuDir: paths.startMenuDir,
    targetExe,
    iconLocation,
    workingDir,
    description,
  };
}

function uninstallShortcuts(options = {}) {
  const paths = getShortcutPaths(options);
  const removed = [];

  for (const shortcutPath of [paths.desktop, paths.startMenu]) {
    if (fs.existsSync(shortcutPath)) {
      fs.rmSync(shortcutPath, { force: true });
      removed.push(shortcutPath);
    }
  }

  return {
    desktop: paths.desktop,
    startMenu: paths.startMenu,
    removed,
  };
}

if (require.main === module) {
  const isUninstall = process.argv.includes('--uninstall') || process.argv.includes('--remove');
  if (isUninstall) {
    const result = uninstallShortcuts();
    if (result.removed.length === 0) {
      console.log('No Token Rate shortcuts found to remove.');
    } else {
      for (const file of result.removed) {
        console.log(`Removed: ${file}`);
      }
    }
  } else {
    const result = installShortcuts({ autoBuild: true });
    console.log(`Desktop shortcut: ${result.desktop}`);
    console.log(`Start Menu shortcut: ${result.startMenu}`);
    console.log(`Target: ${result.targetExe}`);
    console.log(`Icon: ${result.iconLocation}`);
  }
}

module.exports = {
  DEFAULT_SHORTCUT_NAME,
  DEFAULT_DESCRIPTION,
  getShortcutPaths,
  installShortcuts,
  uninstallShortcuts,
  readShortcut,
};
