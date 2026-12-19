using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class HubLauncher
{
    private const int DefaultPort = 17930;
    private const int StartupPollTimeoutMs = 7000;
    private const int StartupPollIntervalMs = 150;
    private const int HealthProbeTimeoutMs = 1500;
    private const int ApiPostTimeoutMs = 15000;

    internal sealed class LaunchOptions
    {
        public bool NoOpen;
        public string ScriptPath;
        public int ExplicitPort;
    }

    internal sealed class Strings
    {
        public string OpenLabel;
        public string StartAllLabel;
        public string StopAllLabel;
        public string QuitLabel;
        public string StartupFailedTitle;
        public string ActionFailedTitle;
        public string NodeNotFound;
        public string ScriptNotFound;
        public string ServerTimeout;
        public string ServerExitedEarly;
        public string ServerUnreachable;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        LaunchOptions options = ParseArgs(args ?? new string[0]);
        Strings text = LoadStrings();

        string sid = GetCurrentUserSid();
        string mutexName = "Local\\TokenRateHub-" + sid;
        string showEventName = "Local\\TokenRateHubShow-" + sid;

        bool createdNew;
        using (Mutex instanceMutex = new Mutex(true, mutexName, out createdNew))
        using (EventWaitHandle showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, showEventName))
        {
            if (!createdNew)
            {
                if (!options.NoOpen)
                {
                    try { showEvent.Set(); }
                    catch { /* Best-effort signal to running instance. */ }
                }
                return 0;
            }

            try
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                string userDataDir = GetUserDataDir();
                string serverJsonPath = Path.Combine(userDataDir, "server.json");

                Process ownedServer = null;
                int livePort = TryAttachExistingServer(serverJsonPath, options.ExplicitPort);
                if (livePort <= 0)
                {
                    livePort = StartHubServer(options, serverJsonPath, text, out ownedServer);
                }

                HubTrayContext context = new HubTrayContext(
                    options,
                    text,
                    serverJsonPath,
                    livePort,
                    ownedServer,
                    showEvent);

                try
                {
                    Application.Run(context);
                }
                finally
                {
                    context.Dispose();
                }

                return 0;
            }
            catch (Exception error)
            {
                MessageBox.Show(
                    error.Message,
                    text.StartupFailedTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return 1;
            }
            finally
            {
                try { instanceMutex.ReleaseMutex(); }
                catch { /* Mutex may already be released. */ }
            }
        }
    }

    private static LaunchOptions ParseArgs(string[] args)
    {
        LaunchOptions opts = new LaunchOptions();
        for (int i = 0; i < args.Length; i++)
        {
            string arg = args[i];
            if (String.Equals(arg, "--no-open", StringComparison.OrdinalIgnoreCase) ||
                String.Equals(arg, "--background", StringComparison.OrdinalIgnoreCase))
            {
                opts.NoOpen = true;
            }
            else if (String.Equals(arg, "--script", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                opts.ScriptPath = args[++i];
            }
            else if (arg.StartsWith("--script=", StringComparison.OrdinalIgnoreCase))
            {
                opts.ScriptPath = arg.Substring("--script=".Length);
            }
            else if (String.Equals(arg, "--port", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                int parsedPort;
                if (Int32.TryParse(args[++i], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedPort) &&
                    parsedPort > 0 && parsedPort <= 65535)
                {
                    opts.ExplicitPort = parsedPort;
                }
            }
            else if (arg.StartsWith("--port=", StringComparison.OrdinalIgnoreCase))
            {
                int parsedPort;
                if (Int32.TryParse(arg.Substring("--port=".Length), NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedPort) &&
                    parsedPort > 0 && parsedPort <= 65535)
                {
                    opts.ExplicitPort = parsedPort;
                }
            }
        }
        return opts;
    }

    private static Strings LoadStrings()
    {
        string culture = CultureInfo.CurrentUICulture != null
            ? CultureInfo.CurrentUICulture.Name
            : "en";

        if (culture.StartsWith("zh-TW", StringComparison.OrdinalIgnoreCase) ||
            culture.StartsWith("zh-HK", StringComparison.OrdinalIgnoreCase) ||
            culture.StartsWith("zh-MO", StringComparison.OrdinalIgnoreCase) ||
            culture.IndexOf("Hant", StringComparison.OrdinalIgnoreCase) >= 0)
        {
            Strings tw = new Strings();
            tw.OpenLabel = "\u958B\u555F Token Rate";
            tw.StartAllLabel = "\u555F\u52D5\u5168\u90E8\u61F8\u6D6E\u689D";
            tw.StopAllLabel = "\u505C\u6B62\u5168\u90E8\u61F8\u6D6E\u689D";
            tw.QuitLabel = "\u9000\u51FA";
            tw.StartupFailedTitle = "Token Rate";
            tw.ActionFailedTitle = "Token Rate";
            tw.NodeNotFound = "\u627E\u4E0D\u5230 Node.js \u57F7\u884C\u74B0\u5883\u3002\u8ACB\u5B89\u88DD Node.js (24.5+) \u5F8C\u518D\u555F\u52D5 Token Rate\u3002";
            tw.ScriptNotFound = "\u627E\u4E0D\u5230 Token Rate \u4F3A\u670D\u5668\u5165\u53E3 (server\\launch.js)\u3002";
            tw.ServerTimeout = "Token Rate \u4F3A\u670D\u5668\u555F\u52D5\u903E\u6642\uFF0C\u8ACB\u7A0D\u5F8C\u91CD\u8A66\u3002";
            tw.ServerExitedEarly = "Token Rate \u4F3A\u670D\u5668\u63D0\u524D\u7D50\u675F\uFF1A";
            tw.ServerUnreachable = "\u7121\u6CD5\u9023\u7DDA\u81F3 Token Rate \u4F3A\u670D\u5668\u3002";
            return tw;
        }

        if (culture.StartsWith("zh", StringComparison.OrdinalIgnoreCase))
        {
            Strings cn = new Strings();
            cn.OpenLabel = "\u6253\u5F00 Token Rate";
            cn.StartAllLabel = "\u542F\u52A8\u5168\u90E8\u60AC\u6D6E\u6761";
            cn.StopAllLabel = "\u505C\u6B62\u5168\u90E8\u60AC\u6D6E\u6761";
            cn.QuitLabel = "\u9000\u51FA";
            cn.StartupFailedTitle = "Token Rate";
            cn.ActionFailedTitle = "Token Rate";
            cn.NodeNotFound = "\u672A\u627E\u5230 Node.js \u8FD0\u884C\u65F6\u3002\u8BF7\u5B89\u88C5 Node.js (24.5+) \u540E\u91CD\u65B0\u6253\u5F00 Token Rate\u3002";
            cn.ScriptNotFound = "\u672A\u627E\u5230 Token Rate \u670D\u52A1\u5165\u53E3 (server\\launch.js)\u3002";
            cn.ServerTimeout = "Token Rate \u670D\u52A1\u542F\u52A8\u8D85\u65F6\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002";
            cn.ServerExitedEarly = "Token Rate \u670D\u52A1\u5F02\u5E38\u9000\u51FA\uFF1A";
            cn.ServerUnreachable = "\u65E0\u6CD5\u8FDE\u63A5\u5230 Token Rate \u670D\u52A1\u3002";
            return cn;
        }

        Strings en = new Strings();
        en.OpenLabel = "Open Token Rate";
        en.StartAllLabel = "Start All Strips";
        en.StopAllLabel = "Stop All Strips";
        en.QuitLabel = "Quit";
        en.StartupFailedTitle = "Token Rate";
        en.ActionFailedTitle = "Token Rate";
        en.NodeNotFound = "Node.js runtime was not found. Please install Node.js 24.5+ and reopen Token Rate.";
        en.ScriptNotFound = "Token Rate server entry script (server\\launch.js) was not found.";
        en.ServerTimeout = "Timed out waiting for the Token Rate server to become ready.";
        en.ServerExitedEarly = "Token Rate server exited unexpectedly: ";
        en.ServerUnreachable = "Could not reach the Token Rate server.";
        return en;
    }

    private static string GetCurrentUserSid()
    {
        try
        {
            using (WindowsIdentity identity = WindowsIdentity.GetCurrent())
            {
                if (identity != null && identity.User != null && !String.IsNullOrEmpty(identity.User.Value))
                {
                    return identity.User.Value;
                }
            }
        }
        catch { /* Fall back to sanitized username below. */ }

        string user = Environment.UserName ?? "default";
        return Regex.Replace(user, "[^A-Za-z0-9_-]", "_");
    }

    internal static string GetUserDataDir()
    {
        string overrideDir = Environment.GetEnvironmentVariable("USAGE_MONITOR_HUB_USER_DATA");
        if (!String.IsNullOrWhiteSpace(overrideDir))
        {
            return overrideDir;
        }
        string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return Path.Combine(localAppData, "Usage Monitor Hub");
    }

    internal static int ReadServerJsonPort(string serverJsonPath)
    {
        try
        {
            if (!File.Exists(serverJsonPath)) return 0;
            string raw = File.ReadAllText(serverJsonPath, Encoding.UTF8);
            if (String.IsNullOrWhiteSpace(raw)) return 0;

            JavaScriptSerializer serializer = new JavaScriptSerializer();
            Dictionary<string, object> data = serializer.Deserialize<Dictionary<string, object>>(raw);
            if (data == null) return 0;

            object portObj;
            if (data.TryGetValue("port", out portObj) && portObj != null)
            {
                int port = Convert.ToInt32(portObj, CultureInfo.InvariantCulture);
                if (port > 0 && port <= 65535) return port;
            }
        }
        catch { /* Ignore corrupt or partially written server.json. */ }
        return 0;
    }

    internal static int ReadServerJsonPid(string serverJsonPath)
    {
        try
        {
            if (!File.Exists(serverJsonPath)) return 0;
            string raw = File.ReadAllText(serverJsonPath, Encoding.UTF8);
            if (String.IsNullOrWhiteSpace(raw)) return 0;

            JavaScriptSerializer serializer = new JavaScriptSerializer();
            Dictionary<string, object> data = serializer.Deserialize<Dictionary<string, object>>(raw);
            if (data == null) return 0;

            object pidObj;
            if (data.TryGetValue("pid", out pidObj) && pidObj != null)
            {
                return Convert.ToInt32(pidObj, CultureInfo.InvariantCulture);
            }
        }
        catch { /* Ignore unreadable server.json. */ }
        return 0;
    }

    internal static bool ProbeHealth(int port, int timeoutMs)
    {
        if (port <= 0 || port > 65535) return false;
        try
        {
            string url = "http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture) + "/api/health";
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "GET";
            req.Proxy = null;
            req.Host = "127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture);
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            req.KeepAlive = false;

            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            {
                if (resp.StatusCode != HttpStatusCode.OK) return false;
                using (Stream stream = resp.GetResponseStream())
                {
                    if (stream == null) return false;
                    using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                    {
                        string body = reader.ReadToEnd();
                        JavaScriptSerializer serializer = new JavaScriptSerializer();
                        Dictionary<string, object> json = serializer.Deserialize<Dictionary<string, object>>(body);
                        object okVal;
                        return json != null && json.TryGetValue("ok", out okVal) && (okVal is bool) && (bool)okVal;
                    }
                }
            }
        }
        catch
        {
            return false;
        }
    }

    internal static int TryAttachExistingServer(string serverJsonPath, int explicitPort)
    {
        List<int> candidates = new List<int>();
        if (explicitPort > 0)
        {
            candidates.Add(explicitPort);
        }
        int recordedPort = ReadServerJsonPort(serverJsonPath);
        if (recordedPort > 0 && !candidates.Contains(recordedPort))
        {
            candidates.Add(recordedPort);
        }
        if (explicitPort <= 0 && !candidates.Contains(DefaultPort))
        {
            candidates.Add(DefaultPort);
        }

        for (int i = 0; i < candidates.Count; i++)
        {
            if (ProbeHealth(candidates[i], HealthProbeTimeoutMs))
            {
                return candidates[i];
            }
        }
        return 0;
    }

    internal static int StartHubServer(
        LaunchOptions options,
        string serverJsonPath,
        Strings text,
        out Process serverProcess)
    {
        serverProcess = null;

        string nodeExe = FindNodeExecutable();
        if (String.IsNullOrEmpty(nodeExe))
        {
            throw new InvalidOperationException(text.NodeNotFound);
        }

        string launchScript = FindLaunchScript(options.ScriptPath);
        if (String.IsNullOrEmpty(launchScript))
        {
            throw new FileNotFoundException(text.ScriptNotFound);
        }

        string workingDir = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(launchScript), ".."));
        List<string> argList = new List<string>();
        argList.Add(QuoteArg(launchScript));
        argList.Add("--no-open");
        if (options.ExplicitPort > 0)
        {
            argList.Add("--port");
            argList.Add(options.ExplicitPort.ToString(CultureInfo.InvariantCulture));
        }

        ProcessStartInfo psi = new ProcessStartInfo(nodeExe, String.Join(" ", argList.ToArray()));
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.WindowStyle = ProcessWindowStyle.Hidden;
        psi.WorkingDirectory = workingDir;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;
        psi.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");

        object sync = new object();
        int stdoutPort = 0;
        StringBuilder stderrBuffer = new StringBuilder();

        Process child = new Process();
        child.StartInfo = psi;
        child.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
        {
            if (String.IsNullOrEmpty(e.Data)) return;
            Match m = Regex.Match(e.Data, @"http://127\.0\.0\.1:(\d+)");
            if (m.Success)
            {
                int parsed;
                if (Int32.TryParse(m.Groups[1].Value, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed) &&
                    parsed > 0 && parsed <= 65535)
                {
                    lock (sync) { stdoutPort = parsed; }
                }
            }
        };
        child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
        {
            if (String.IsNullOrEmpty(e.Data)) return;
            lock (sync)
            {
                if (stderrBuffer.Length < 1024)
                {
                    if (stderrBuffer.Length > 0) stderrBuffer.Append(" ");
                    stderrBuffer.Append(e.Data.Trim());
                }
            }
        };

        if (!child.Start())
        {
            child.Dispose();
            throw new InvalidOperationException(text.ServerTimeout);
        }
        child.BeginOutputReadLine();
        child.BeginErrorReadLine();

        Stopwatch watch = Stopwatch.StartNew();
        while (watch.ElapsedMilliseconds < StartupPollTimeoutMs)
        {
            int candidateFromStdout;
            lock (sync) { candidateFromStdout = stdoutPort; }

            int[] probePorts = new int[] {
                candidateFromStdout,
                ReadServerJsonPort(serverJsonPath),
                options.ExplicitPort > 0 ? options.ExplicitPort : DefaultPort
            };

            HashSet<int> checkedSet = new HashSet<int>();
            for (int i = 0; i < probePorts.Length; i++)
            {
                int p = probePorts[i];
                if (p <= 0 || checkedSet.Contains(p)) continue;
                checkedSet.Add(p);
                if (ProbeHealth(p, 500))
                {
                    if (child.HasExited)
                    {
                        // Server reused an existing instance and exited cleanly.
                        child.Dispose();
                        serverProcess = null;
                    }
                    else
                    {
                        serverProcess = child;
                    }
                    return p;
                }
            }

            if (child.HasExited)
            {
                // One final probe in case launch.js reused an already-listening hub and exited 0.
                int reusedPort = TryAttachExistingServer(serverJsonPath, options.ExplicitPort);
                if (reusedPort > 0)
                {
                    child.Dispose();
                    serverProcess = null;
                    return reusedPort;
                }

                string errDetail;
                lock (sync) { errDetail = stderrBuffer.ToString(); }
                int exitCode = child.ExitCode;
                child.Dispose();
                string message = String.IsNullOrEmpty(errDetail)
                    ? text.ServerExitedEarly + "exit code " + exitCode.ToString(CultureInfo.InvariantCulture)
                    : text.ServerExitedEarly + errDetail;
                throw new InvalidOperationException(message);
            }

            Thread.Sleep(StartupPollIntervalMs);
        }

        try
        {
            if (!child.HasExited)
            {
                child.Kill();
                child.WaitForExit(2000);
            }
        }
        catch { /* Best-effort cleanup of timed-out child process. */ }
        child.Dispose();
        throw new TimeoutException(text.ServerTimeout);
    }

    internal static string FindLaunchScript(string explicitScriptPath)
    {
        if (!String.IsNullOrWhiteSpace(explicitScriptPath))
        {
            string full = Path.GetFullPath(explicitScriptPath);
            if (File.Exists(full)) return full;
            return null;
        }

        string exePath = Assembly.GetExecutingAssembly().Location;
        string exeDir = Path.GetDirectoryName(exePath);
        if (String.IsNullOrEmpty(exeDir)) return null;

        // Primary layout: unified\desktop\native\bin\Token Rate.exe -> ..\..\..\server\launch.js
        string relative = Path.GetFullPath(Path.Combine(exeDir, "..", "..", "..", "server", "launch.js"));
        if (File.Exists(relative)) return relative;

        // Packaged layout fallback: <exeDir>\app\server\launch.js
        string packaged = Path.Combine(exeDir, "app", "server", "launch.js");
        if (File.Exists(packaged)) return packaged;

        // Walk upward to locate unified\server\launch.js.
        DirectoryInfo current = new DirectoryInfo(exeDir);
        while (current != null)
        {
            string candidate = Path.Combine(current.FullName, "server", "launch.js");
            if (File.Exists(candidate)) return candidate;
            current = current.Parent;
        }

        return null;
    }

    internal static string FindNodeExecutable()
    {
        HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string fallback = null;

        foreach (string candidate in EnumerateNodeCandidates())
        {
            if (String.IsNullOrWhiteSpace(candidate)) continue;
            string trimmed = candidate.Trim().Trim('"');
            if (trimmed.IndexOfAny(Path.GetInvalidPathChars()) >= 0) continue;

            string fullPath;
            try { fullPath = Path.GetFullPath(trimmed); }
            catch { continue; }

            if (!seen.Add(fullPath)) continue;
            if (!File.Exists(fullPath)) continue;

            Version ver;
            if (TryGetNodeVersion(fullPath, out ver))
            {
                if (ver.Major > 24 || (ver.Major == 24 && ver.Minor >= 5))
                {
                    return fullPath;
                }
                if (fallback == null)
                {
                    fallback = fullPath;
                }
            }
        }

        return fallback;
    }

    private static bool TryGetNodeVersion(string nodeExe, out Version version)
    {
        version = null;
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo(nodeExe, "--version");
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;

            using (Process p = Process.Start(psi))
            {
                if (p == null) return false;
                string output = p.StandardOutput.ReadToEnd();
                if (!p.WaitForExit(3000))
                {
                    try { p.Kill(); } catch { }
                    return false;
                }
                string cleaned = (output ?? "").Trim().TrimStart('v', 'V');
                return Version.TryParse(cleaned, out version);
            }
        }
        catch
        {
            return false;
        }
    }

    private static IEnumerable<string> EnumerateNodeCandidates()
    {
        yield return Environment.GetEnvironmentVariable("NODE_EXE");
        yield return Environment.GetEnvironmentVariable("CODEX_USAGE_MONITOR_NODE");

        string[] pathVars = new string[] {
            Environment.GetEnvironmentVariable("PATH"),
            SafeGetEnvPath(EnvironmentVariableTarget.User),
            SafeGetEnvPath(EnvironmentVariableTarget.Machine)
        };

        for (int i = 0; i < pathVars.Length; i++)
        {
            string rawPath = pathVars[i];
            if (String.IsNullOrEmpty(rawPath)) continue;
            string[] parts = rawPath.Split(Path.PathSeparator);
            for (int j = 0; j < parts.Length; j++)
            {
                string dir = parts[j].Trim().Trim('"');
                if (String.IsNullOrEmpty(dir)) continue;
                if (dir.IndexOfAny(Path.GetInvalidPathChars()) >= 0) continue;
                if (Path.IsPathRooted(dir))
                {
                    yield return Path.Combine(dir, "node.exe");
                }
            }
        }

        string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        if (!String.IsNullOrEmpty(programFiles))
        {
            yield return Path.Combine(programFiles, "nodejs", "node.exe");
        }

        string programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        if (!String.IsNullOrEmpty(programFilesX86))
        {
            yield return Path.Combine(programFilesX86, "nodejs", "node.exe");
        }

        string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (!String.IsNullOrEmpty(localAppData))
        {
            string programsDir = Path.Combine(localAppData, "Programs");
            yield return Path.Combine(programsDir, "nodejs", "node.exe");
            foreach (string subDir in SafeGetDirectories(programsDir))
            {
                yield return Path.Combine(subDir, "node.exe");
                yield return Path.Combine(subDir, "bin", "node.exe");
            }

            foreach (string subDir in SafeGetDirectories(Path.Combine(localAppData, "OpenAI", "Codex", "runtimes", "cua_node")))
            {
                yield return Path.Combine(subDir, "bin", "node.exe");
                yield return Path.Combine(subDir, "node.exe");
            }
        }

        string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (!String.IsNullOrEmpty(userProfile))
        {
            foreach (string subDir in SafeGetDirectories(Path.Combine(userProfile, ".cache", "codex-runtimes")))
            {
                yield return Path.Combine(subDir, "dependencies", "node", "bin", "node.exe");
            }
        }
    }

    private static string SafeGetEnvPath(EnvironmentVariableTarget target)
    {
        try { return Environment.GetEnvironmentVariable("PATH", target); }
        catch { return null; }
    }

    private static string[] SafeGetDirectories(string root)
    {
        try
        {
            if (Directory.Exists(root)) return Directory.GetDirectories(root);
        }
        catch { /* Ignore inaccessible directories. */ }
        return new string[0];
    }

    internal static string QuoteArg(string value)
    {
        if (String.IsNullOrEmpty(value)) return "\"\"";
        string escaped = Regex.Replace(value, @"(\\*)" + "\"", "$1$1\\\"");
        int trailingSlashes = 0;
        for (int i = value.Length - 1; i >= 0 && value[i] == '\\'; i--)
        {
            trailingSlashes++;
        }
        if (trailingSlashes > 0)
        {
            escaped = escaped.Substring(0, escaped.Length - trailingSlashes) + new string('\\', trailingSlashes * 2);
        }
        return "\"" + escaped + "\"";
    }

    internal static bool PostHarnessBatchAction(int port, string actionPath, out string errorMessage)
    {
        errorMessage = null;
        try
        {
            string hostPort = "127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture);
            string url = "http://" + hostPort + actionPath;
            byte[] payload = Encoding.UTF8.GetBytes("{}");

            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "POST";
            req.Proxy = null;
            req.Host = hostPort;
            req.Headers["Origin"] = "http://" + hostPort;
            req.ContentType = "application/json; charset=utf-8";
            req.ContentLength = payload.Length;
            req.Timeout = ApiPostTimeoutMs;
            req.ReadWriteTimeout = ApiPostTimeoutMs;
            req.KeepAlive = false;

            using (Stream bodyStream = req.GetRequestStream())
            {
                bodyStream.Write(payload, 0, payload.Length);
            }

            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            {
                return resp.StatusCode == HttpStatusCode.OK;
            }
        }
        catch (Exception ex)
        {
            errorMessage = ex.Message;
            return false;
        }
    }

    private sealed class HubTrayContext : ApplicationContext
    {
        private readonly LaunchOptions options;
        private readonly Strings text;
        private readonly string serverJsonPath;
        private readonly object serverLock = new object();
        private readonly Control marshaler;
        private readonly NotifyIcon trayIcon;
        private readonly ContextMenuStrip menu;
        private readonly Font boldFont;
        private readonly Icon appIcon;
        private readonly RegisteredWaitHandle showRegistration;

        private Process ownedServer;
        private int livePort;
        private long lastOpenTicks;
        private int exiting;

        public HubTrayContext(
            LaunchOptions options,
            Strings text,
            string serverJsonPath,
            int initialPort,
            Process ownedServer,
            EventWaitHandle showEvent)
        {
            this.options = options;
            this.text = text;
            this.serverJsonPath = serverJsonPath;
            this.livePort = initialPort;
            this.ownedServer = ownedServer;

            // Hidden UI-thread control used to safely marshal EventWaitHandle callbacks.
            this.marshaler = new Control();
            IntPtr forceHandle = this.marshaler.Handle;
            GC.KeepAlive(forceHandle);

            this.appIcon = LoadAppIcon();
            this.menu = new ContextMenuStrip();

            ToolStripMenuItem openItem = new ToolStripMenuItem(text.OpenLabel);
            this.boldFont = new Font(openItem.Font, FontStyle.Bold);
            openItem.Font = this.boldFont;
            openItem.Click += delegate { OpenDashboard(false); };

            ToolStripMenuItem startAllItem = new ToolStripMenuItem(text.StartAllLabel);
            startAllItem.Click += delegate { TriggerBatchAction("/api/harnesses/all/start"); };

            ToolStripMenuItem stopAllItem = new ToolStripMenuItem(text.StopAllLabel);
            stopAllItem.Click += delegate { TriggerBatchAction("/api/harnesses/all/stop"); };

            ToolStripMenuItem quitItem = new ToolStripMenuItem(text.QuitLabel);
            quitItem.Click += delegate { QuitApplication(); };

            this.menu.Items.Add(openItem);
            this.menu.Items.Add(new ToolStripSeparator());
            this.menu.Items.Add(startAllItem);
            this.menu.Items.Add(stopAllItem);
            this.menu.Items.Add(new ToolStripSeparator());
            this.menu.Items.Add(quitItem);

            this.trayIcon = new NotifyIcon();
            this.trayIcon.Icon = this.appIcon;
            this.trayIcon.Text = "Token Rate";
            this.trayIcon.ContextMenuStrip = this.menu;
            this.trayIcon.Visible = true;
            this.trayIcon.MouseClick += delegate(object sender, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left)
                {
                    OpenDashboard(true);
                }
            };
            this.trayIcon.DoubleClick += delegate
            {
                OpenDashboard(true);
            };

            this.showRegistration = ThreadPool.RegisterWaitForSingleObject(
                showEvent,
                delegate
                {
                    if (Volatile.Read(ref this.exiting) != 0) return;
                    try
                    {
                        if (!this.marshaler.IsDisposed && this.marshaler.IsHandleCreated)
                        {
                            this.marshaler.BeginInvoke(new Action(delegate { OpenDashboard(false); }));
                        }
                    }
                    catch { /* Ignore marshal errors during shutdown. */ }
                },
                null,
                Timeout.Infinite,
                false);

            if (!options.NoOpen)
            {
                OpenDashboard(false);
            }
        }

        private static Icon LoadAppIcon()
        {
            try
            {
                Icon extracted = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (extracted != null) return extracted;
            }
            catch { /* Fall back to default application icon. */ }
            return (Icon)SystemIcons.Application.Clone();
        }

        private int EnsureLiveServerPort()
        {
            lock (this.serverLock)
            {
                if (this.livePort > 0 && ProbeHealth(this.livePort, 800))
                {
                    return this.livePort;
                }

                int reattached = TryAttachExistingServer(this.serverJsonPath, this.options.ExplicitPort);
                if (reattached > 0)
                {
                    this.livePort = reattached;
                    return this.livePort;
                }

                // Server is no longer alive; spawn a fresh hub process owned by this launcher.
                CleanupOwnedServerLocked();
                Process spawned;
                int startedPort = StartHubServer(this.options, this.serverJsonPath, this.text, out spawned);
                this.ownedServer = spawned;
                this.livePort = startedPort;
                return this.livePort;
            }
        }

        private void OpenDashboard(bool debounce)
        {
            if (Volatile.Read(ref this.exiting) != 0) return;

            long nowTicks = Stopwatch.GetTimestamp();
            long prevTicks = Interlocked.Read(ref this.lastOpenTicks);
            if (debounce && prevTicks > 0)
            {
                double elapsedMs = (nowTicks - prevTicks) * 1000.0 / Stopwatch.Frequency;
                if (elapsedMs < 750.0)
                {
                    return;
                }
            }
            Interlocked.Exchange(ref this.lastOpenTicks, nowTicks);

            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    int port = EnsureLiveServerPort();
                    string url = "http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture);
                    ProcessStartInfo browserInfo = new ProcessStartInfo(url);
                    browserInfo.UseShellExecute = true;
                    Process.Start(browserInfo);
                }
                catch (Exception ex)
                {
                    ShowTrayError(ex.Message);
                }
            });
        }

        private void TriggerBatchAction(string apiPath)
        {
            if (Volatile.Read(ref this.exiting) != 0) return;

            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    int port = EnsureLiveServerPort();
                    string err;
                    if (!PostHarnessBatchAction(port, apiPath, out err))
                    {
                        ShowTrayError(String.IsNullOrEmpty(err) ? this.text.ServerUnreachable : err);
                    }
                }
                catch (Exception ex)
                {
                    ShowTrayError(ex.Message);
                }
            });
        }

        private void ShowTrayError(string message)
        {
            if (Volatile.Read(ref this.exiting) != 0) return;
            try
            {
                if (!this.marshaler.IsDisposed && this.marshaler.IsHandleCreated)
                {
                    this.marshaler.BeginInvoke(new Action(delegate
                    {
                        if (Volatile.Read(ref this.exiting) != 0) return;
                        try
                        {
                            this.trayIcon.ShowBalloonTip(
                                4000,
                                this.text.ActionFailedTitle,
                                String.IsNullOrEmpty(message) ? this.text.ServerUnreachable : message,
                                ToolTipIcon.Warning);
                        }
                        catch { /* Balloon tip is best-effort. */ }
                    }));
                }
            }
            catch { /* Ignore UI errors during shutdown. */ }
        }

        private void CleanupOwnedServerLocked()
        {
            if (this.ownedServer == null) return;
            Process proc = this.ownedServer;
            this.ownedServer = null;

            int ownedPid = 0;
            try { ownedPid = proc.Id; }
            catch { }

            try
            {
                if (!proc.HasExited)
                {
                    // Terminates ONLY the child Node hub process launched by this tray launcher.
                    proc.Kill();
                    proc.WaitForExit(3000);
                }
            }
            catch { /* Process may have already exited. */ }
            finally
            {
                try { proc.Dispose(); }
                catch { }
            }

            if (ownedPid > 0)
            {
                try
                {
                    if (ReadServerJsonPid(this.serverJsonPath) == ownedPid && File.Exists(this.serverJsonPath))
                    {
                        File.Delete(this.serverJsonPath);
                    }
                }
                catch { /* Best-effort server.json cleanup. */ }
            }
        }

        private void QuitApplication()
        {
            if (Interlocked.Exchange(ref this.exiting, 1) != 0) return;

            try { this.showRegistration.Unregister(null); }
            catch { }

            try
            {
                this.trayIcon.Visible = false;
                this.trayIcon.Dispose();
            }
            catch { }

            lock (this.serverLock)
            {
                CleanupOwnedServerLocked();
            }

            ExitThread();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                Interlocked.Exchange(ref this.exiting, 1);
                try { this.showRegistration.Unregister(null); } catch { }
                try
                {
                    this.trayIcon.Visible = false;
                    this.trayIcon.Dispose();
                }
                catch { }
                lock (this.serverLock)
                {
                    CleanupOwnedServerLocked();
                }
                try { this.menu.Dispose(); } catch { }
                try { this.boldFont.Dispose(); } catch { }
                try { this.appIcon.Dispose(); } catch { }
                try { this.marshaler.Dispose(); } catch { }
            }
            base.Dispose(disposing);
        }
    }
}
