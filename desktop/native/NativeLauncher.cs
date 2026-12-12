using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using Microsoft.Win32;

internal static class NativeLauncher
{
    internal static readonly string Executable = Assembly.GetExecutingAssembly().Location;
    internal static readonly string UserData = Environment.GetEnvironmentVariable("CODEX_USAGE_MONITOR_USER_DATA")
        ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Codex Usage Monitor");
    private static string source;
    internal static string Source { get { return source ?? (source = FindSource()); } }

    [STAThread]
    private static int Main(string[] args)
    {
        bool cli = args.Contains("--mcp") || args.Contains("--setup") || args.Contains("--remove") || args.Contains("--check-runtime") || args.Contains("--stop-installed");
        try {
            if (args.Contains("--stop-installed")) {
                string root = Path.GetFullPath(args[Array.IndexOf(args, "--stop-installed") + 1]);
                StopInstalledBinary(Path.Combine(root, "Codex Usage Monitor.exe"), 0);
                // The backend normally closes its observer when the launcher pipe closes.
                StopInstalledBinary(Path.Combine(root, @"app\desktop\native\bin\window-observer.exe"), 1000);
                StopInstalledBinary(Path.Combine(root, @"resources\app.asar.unpacked\desktop\native\bin\window-observer.exe"), 1000);
                return 0;
            }
            if (args.Contains("--mcp") && ForwardMcp()) return 0;
            string node = FindNode();
            if (args.Contains("--check-runtime")) { Console.WriteLine(Json.Encode(new { node = node })); return 0; }
            if (cli) {
                string script = args.Contains("--mcp") ? "mcp-server.js" : "codex-integration.js";
                var childArgs = new List<string> { Path.Combine(Source, "desktop", script) };
                if (args.Contains("--remove")) childArgs.Add("--remove");
                using (var child = Process.Start(NodeProcess(node, childArgs))) {
                    Pump(Console.OpenStandardInput(), child.StandardInput.BaseStream).ContinueWith(task => {
                        try { child.StandardInput.Close(); } catch (InvalidOperationException) { } catch (IOException) { }
                    });
                    Task output = Pump(child.StandardOutput.BaseStream, Console.OpenStandardOutput());
                    Task error = Pump(child.StandardError.BaseStream, Console.OpenStandardError());
                    child.WaitForExit(); Task.WaitAll(output, error);
                    return child.ExitCode;
                }
            }
            bool created;
            string identity = "Local\\CodexUsageMonitor-" + System.Security.Principal.WindowsIdentity.GetCurrent().User.Value;
            using (var mutex = new Mutex(true, identity, out created))
            using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, identity + "-show")) {
                if (!created) { if (!args.Contains("--managed")) show.Set(); return 0; }
                var app = new Application();
                var window = new MonitorWindow(node, args);
                var waiter = ThreadPool.RegisterWaitForSingleObject(show, delegate {
                    window.Dispatcher.BeginInvoke(new Action(window.Reveal));
                }, null, Timeout.Infinite, false);
                try { app.Run(window); }
                finally { waiter.Unregister(null); mutex.ReleaseMutex(); }
            }
            return 0;
        } catch (Exception error) {
            if (cli) Console.Error.WriteLine(error.Message);
            else MessageBox.Show(error.Message, "Codex Usage Monitor", MessageBoxButton.OK, MessageBoxImage.Error);
            return 1;
        }
    }

    private static void StopInstalledBinary(string target, int graceMs)
    {
        if (!File.Exists(target)) return;
        string name = Path.GetFileNameWithoutExtension(target);
        foreach (var process in Process.GetProcessesByName(name)) {
            using (process) try {
                // Some Windows temp directories are passed to the child using their short name.
                var image = Path.GetFullPath(process.MainModule.FileName);
                if (!String.Equals(image, target, StringComparison.OrdinalIgnoreCase)) continue;
                if (process.WaitForExit(graceMs)) continue;
                process.Kill();
                if (!process.WaitForExit(5000)) throw new IOException("Timed out stopping " + name + ".");
            } catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { /* Another user's process may be inaccessible. */ }
        }
        // A signalled process handle can precede release of its executable image.
        // Confirm the binary is replaceable before setup copies any files.
        var timer = Stopwatch.StartNew();
        for (;;) {
            try {
                using (File.Open(target, FileMode.Open, FileAccess.Write, FileShare.None)) { }
                return;
            } catch (IOException error) {
                int code = error.HResult & 0xffff;
                if ((code != 32 && code != 33) || timer.ElapsedMilliseconds >= 3000) throw;
                Thread.Sleep(75);
            }
        }
    }

    private static async Task Pump(Stream source, Stream target)
    {
        var buffer = new byte[16384];
        int count;
        while ((count = await source.ReadAsync(buffer, 0, buffer.Length)) > 0) {
            await target.WriteAsync(buffer, 0, count);
            await target.FlushAsync();
        }
    }

    private static NamedPipeClientStream ConnectWorker(string name, int timeout)
    {
        var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
        try { pipe.Connect(timeout); return pipe; }
        catch (TimeoutException) { }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        pipe.Dispose();
        return null;
    }

    // Each Codex client keeps its own stdio channel. Only the first starts Node.
    private static NamedPipeClientStream SharedWorker()
    {
        string home = Environment.GetEnvironmentVariable("CODEX_HOME")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".codex");
        string scope = String.Join("\n", System.Security.Principal.WindowsIdentity.GetCurrent().User.Value,
            Process.GetCurrentProcess().SessionId.ToString(), Path.GetFullPath(UserData), Path.GetFullPath(home),
            Source, File.GetLastWriteTimeUtc(Executable).Ticks.ToString());
        string name;
        using (var hash = SHA256.Create())
            name = "codex-usage-mcp-" + BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(scope.ToUpperInvariant()))).Replace("-", "");
        var existing = ConnectWorker(name, 15);
        if (existing != null) return existing;
        using (var gate = new Mutex(false, "Local\\" + name)) {
            try { if (!gate.WaitOne(8000)) return null; }
            catch (AbandonedMutexException) { }
            try {
                existing = ConnectWorker(name, 15);
                if (existing != null) return existing;
                var info = NodeProcess(FindNode(), new[] { Path.Combine(Source, "desktop", "mcp-server.js"), "--shared", name });
                using (var child = Process.Start(info)) {
                    child.StandardInput.Close();
                    child.BeginOutputReadLine();
                    child.BeginErrorReadLine();
                    return ConnectWorker(name, 4000);
                }
            } finally { gate.ReleaseMutex(); }
        }
    }

    private static bool ForwardMcp()
    {
        NamedPipeClientStream pipe;
        try { pipe = SharedWorker(); }
        catch (UnauthorizedAccessException) { return false; }
        catch (IOException) { return false; }
        if (pipe == null) return false;
        using (pipe) {
            var input = Pump(Console.OpenStandardInput(), pipe);
            var output = Pump(pipe, Console.OpenStandardOutput());
            Task.WaitAny(input, output);
            return true;
        }
    }

    private static string FindSource()
    {
        string root = Path.GetDirectoryName(Executable);
        string installed = Path.Combine(root, "app");
        if (File.Exists(Path.Combine(installed, "desktop", "native-main.js"))) return installed;
        for (var directory = new DirectoryInfo(root); directory != null; directory = directory.Parent)
            if (File.Exists(Path.Combine(directory.FullName, "desktop", "native-main.js"))) return directory.FullName;
        throw new FileNotFoundException("The statistics backend was not found. Run the installer again.");
    }

    private static bool SupportedNode(string file)
    {
        if (String.IsNullOrEmpty(file) || !File.Exists(file)) return false;
        try {
            using (var child = Process.Start(new ProcessStartInfo(file, "--version") {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
            })) {
                if (!child.WaitForExit(3000)) { child.Kill(); return false; }
                string version = child.StandardOutput.ReadToEnd().Trim().TrimStart('v');
                Version value;
                return Version.TryParse(version, out value) && (value.Major > 24 || value.Major == 24 && value.Minor >= 5);
            }
        } catch { return false; }
    }

    private static string[] ChildDirectories(string root)
    {
        try { return Directory.GetDirectories(root); }
        catch (IOException) { return new string[0]; }
        catch (UnauthorizedAccessException) { return new string[0]; }
    }

    private static string[] PackagedRuntimes()
    {
        // A fresh Store installation may not have populated the runtime cache yet.
        string shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        string query = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " +
            "Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' | Sort-Object Version -Descending | " +
            @"ForEach-Object { Join-Path $_.InstallLocation 'dependencies\node\bin\node.exe' }";
        if (!File.Exists(shell)) return new string[0];
        try {
            using (var child = Process.Start(new ProcessStartInfo(shell, "-NoLogo -NoProfile -NonInteractive -Command " + Quote(query)) {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
                RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8
            })) {
                var lines = child.StandardOutput.ReadToEndAsync();
                child.BeginErrorReadLine();
                if (!child.WaitForExit(5000)) { child.Kill(); return new string[0]; }
                return lines.Result.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
            }
        } catch (System.ComponentModel.Win32Exception) { return new string[0]; }
    }

    private static IEnumerable<string> NodeCandidates(string saved)
    {
        yield return Environment.GetEnvironmentVariable("CODEX_USAGE_MONITOR_NODE");
        yield return saved;
        foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator)) {
            string directory = entry.Trim().Trim('"');
            if (directory.IndexOfAny(Path.GetInvalidPathChars()) == -1 && Path.IsPathRooted(directory))
                yield return Path.Combine(directory, "node.exe");
        }
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
        yield return Path.Combine(local, "Programs", "nodejs", "node.exe");
        string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string cache = Path.Combine(profile, ".cache", "codex-runtimes");
        foreach (string directory in ChildDirectories(cache))
            yield return Path.Combine(directory, "dependencies", "node", "bin", "node.exe");
        foreach (string directory in ChildDirectories(Path.Combine(local, "OpenAI", "Codex", "runtimes", "cua_node"))) {
            yield return Path.Combine(directory, "bin", "node.exe");
            yield return Path.Combine(directory, "node.exe");
        }
        foreach (string file in PackagedRuntimes()) yield return file;
    }

    internal static string FindNode()
    {
        string cached = Path.Combine(UserData, "node-path.txt");
        string saved = null;
        try { saved = File.ReadAllText(cached).Trim(); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        foreach (string candidate in NodeCandidates(saved).Distinct(StringComparer.OrdinalIgnoreCase)) {
            if (!SupportedNode(candidate)) continue;
            // Concurrent MCP and desktop starts can share a valid runtime even if the hint is locked.
            if (!String.Equals(saved, candidate, StringComparison.OrdinalIgnoreCase)) {
                try { Directory.CreateDirectory(UserData); File.WriteAllText(cached, candidate, new UTF8Encoding(false)); }
                catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
            return candidate;
        }
        throw new InvalidOperationException("Node.js 24.5 or later is required. Install it from https://nodejs.org/ and reopen Codex Usage Monitor.");
    }

    internal static string Quote(string value)
    {
        return "\"" + System.Text.RegularExpressions.Regex.Replace(value, "(\\\\*)\"", "$1$1\\\"")
            .TrimEnd('\\') + new string('\\', value.Reverse().TakeWhile(c => c == '\\').Count() * 2) + "\"";
    }

    internal static ProcessStartInfo NodeProcess(string node, IEnumerable<string> args)
    {
        var info = new ProcessStartInfo(node, String.Join(" ", new string[] { "--use-env-proxy" }.Concat(args).Select(Quote))) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true, WorkingDirectory = Source,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        info.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
        info.EnvironmentVariables["CODEX_USAGE_MONITOR_EXECUTABLE"] = Executable;
        info.EnvironmentVariables["CODEX_USAGE_MONITOR_USER_DATA"] = UserData;
        if (String.IsNullOrEmpty(info.EnvironmentVariables["HTTPS_PROXY"])) {
            using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Internet Settings")) {
                if (key != null && Convert.ToInt32(key.GetValue("ProxyEnable", 0)) == 1) {
                    string proxy = Convert.ToString(key.GetValue("ProxyServer", ""));
                    if (proxy.Contains("=")) proxy = proxy.Split(';').FirstOrDefault(value => value.StartsWith("https=", StringComparison.OrdinalIgnoreCase)) ?? proxy.Split(';')[0];
                    if (proxy.Contains("=")) proxy = proxy.Substring(proxy.IndexOf('=') + 1);
                    if (!String.IsNullOrWhiteSpace(proxy)) {
                        info.EnvironmentVariables["HTTPS_PROXY"] = proxy.Contains("://") ? proxy : "http://" + proxy;
                        info.EnvironmentVariables["HTTP_PROXY"] = info.EnvironmentVariables["HTTPS_PROXY"];
                    }
                }
            }
        }
        return info;
    }
}

internal static class Json
{
    private static readonly ThreadLocal<JavaScriptSerializer> Serializer = new ThreadLocal<JavaScriptSerializer>(() => new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 });
    internal static Dictionary<string, object> Decode(string value) { return Serializer.Value.Deserialize<Dictionary<string, object>>(value); }
    internal static string Encode(object value) { return Serializer.Value.Serialize(value); }
    internal static Dictionary<string, object> Map(object value) { return value as Dictionary<string, object> ?? new Dictionary<string, object>(); }
    internal static object Get(Dictionary<string, object> data, string key) { object value; return data.TryGetValue(key, out value) ? value : null; }
    internal static string Text(Dictionary<string, object> data, string key, string fallback = "") { return Convert.ToString(Get(data, key)) ?? fallback; }
    internal static double Number(Dictionary<string, object> data, string key, double fallback = 0) { object value = Get(data, key); return value == null ? fallback : Convert.ToDouble(value, System.Globalization.CultureInfo.InvariantCulture); }
    internal static bool Flag(Dictionary<string, object> data, string key) { return Get(data, key) is bool && (bool)Get(data, key); }
}
