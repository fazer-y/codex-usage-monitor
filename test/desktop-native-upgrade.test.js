'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('upgrade releases installed binaries while leaving identically named copies running elsewhere', {
  skip: process.platform !== 'win32', timeout: 30000,
}, async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cum-upgrade-'));
  const children = [];
  t.after(async () => {
    for (const { child } of children) if (child.exitCode == null) child.kill();
    await Promise.all(children.map(item => item.done));
    assert.match(path.basename(folder), /^cum-upgrade-/);
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const wpf = path.join(path.dirname(compiler), 'WPF');
  const target = path.join(folder, 'Idle.exe'), helper = path.join(folder, 'runtime-check.exe');
  const stub = path.join(folder, 'Idle.cs');
  fs.writeFileSync(stub, 'class Idle { static void Main() { System.Console.WriteLine("ready"); System.Console.ReadLine(); } }');
  const run = (file, args) => {
    const result = spawnSync(file, args, { windowsHide: true, encoding: 'utf8', timeout: 10000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  };
  run(compiler, ['/nologo', '/out:' + target, stub]);
  run(compiler, ['/nologo', '/out:' + helper,
    ...['PresentationFramework.dll', 'PresentationCore.dll', 'WindowsBase.dll'].map(name => '/r:' + path.join(wpf, name)),
    '/r:System.Xaml.dll', '/r:System.Web.Extensions.dll', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
    ...['NativeLauncher.cs', 'MonitorWindow.cs', 'StripEditor.cs'].map(name => path.join(__dirname, '../desktop/native', name))]);
  async function hold(root, name) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(target, file);
    const child = spawn(file, [], { windowsHide: true });
    const item = { file, child, done: once(child, 'exit') };
    children.push(item);
    await once(child.stdout, 'data');
    return item;
  }
  const root = path.join(folder, 'Installed App');
  const names = ['Codex Usage Monitor.exe', 'app/desktop/native/bin/window-observer.exe'];
  const installed = await Promise.all(names.map(name => hold(root, name)));
  const other = await Promise.all(names.map(name => hold(root + ' Backup', name)));
  run(helper, ['--stop-installed', root]);
  await Promise.all(installed.map(item => item.done));
  for (const { file } of installed) fs.closeSync(fs.openSync(file, 'r+'));
  for (const { child } of other) assert.equal(child.exitCode, null);
});
