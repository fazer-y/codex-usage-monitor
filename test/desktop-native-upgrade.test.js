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
  fs.writeFileSync(stub, `
    using System;
    using System.IO;
    using System.Runtime.InteropServices;
    using System.Text;
    using System.Threading;
    class Idle {
      [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
      static extern uint GetShortPathName(string path, StringBuilder output, uint size);
      static void Main(string[] args) {
        if (args.Length == 0) { Console.WriteLine("ready"); Console.ReadLine(); return; }
        if (args[0] == "--short") {
          var path = new StringBuilder(32768);
          uint size = GetShortPathName(args[1], path, 32768);
          Console.OutputEncoding = new UTF8Encoding(false);
          Console.WriteLine(size > 0 && size < 32768 ? path.ToString() : args[1]);
          return;
        }
        using (File.Open(args[0], FileMode.Open, FileAccess.Read, FileShare.Read)) {
          Console.WriteLine("ready");
          Thread.Sleep(750);
        }
      }
    }`);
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
  async function start(file, args = []) {
    const child = spawn(file, args, { windowsHide: true });
    const item = { file, child, done: once(child, 'exit') };
    children.push(item);
    await once(child.stdout, 'data');
    return item;
  }
  async function hold(root, name) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(target, file);
    return start(file);
  }
  const root = path.join(folder, 'Installed App');
  fs.mkdirSync(root);
  // Exercise short directory aliases on volumes where Windows creates them.
  const alias = spawnSync(target, ['--short', root], { windowsHide: true, encoding: 'utf8', timeout: 5000 });
  assert.equal(alias.status, 0);
  const alternate = alias.stdout.trim();
  assert.equal(fs.realpathSync.native(alternate), fs.realpathSync.native(root));
  const names = ['Codex Usage Monitor.exe', 'app/desktop/native/bin/window-observer.exe'];
  const installed = await Promise.all(names.map(name => hold(alternate, name)));
  const other = await Promise.all(names.map(name => hold(root + ' Backup', name)));
  // Even after the launcher exits, a temporary reader can hold its image open.
  const reader = await start(target, [installed[0].file]);
  const stop = spawn(helper, ['--stop-installed', root], { windowsHide: true, timeout: 15000 });
  let diagnostic = '';
  stop.stderr.on('data', chunk => { diagnostic += chunk; });
  const [code] = await once(stop, 'close');
  assert.equal(code, 0, diagnostic);
  assert.equal((await reader.done)[0], 0);
  await Promise.all(installed.map(item => item.done));
  for (const { file } of installed) fs.closeSync(fs.openSync(file, 'r+'));
  for (const { child } of other) assert.equal(child.exitCode, null);
});
