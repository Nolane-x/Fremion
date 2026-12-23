using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace Fremion.Desktop
{
    internal static class Program
    {
        private const string AppName = "fremion-studio";
        private const string AppVersion = "1.11.0";
        private const int ATTACH_PARENT_PROCESS = -1;
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AttachConsole(int dwProcessId);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(
            IntPtr hJob,
            int jobObjectInfoClass,
            IntPtr lpJobObjectInfo,
            uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [STAThread]
        private static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool isSubcommandMode = HasSubcommandArg(args);
            try
            {
                LaunchOptions opts = ParseArgs(args);
                isSubcommandMode = isSubcommandMode || opts.ShowHelp || opts.ShowVersion || opts.PickScene;

                if (opts.ShowHelp || opts.ShowVersion)
                {
                    EnsureConsoleAttached();
                    WriteStdoutJson(new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "name", AppName },
                        { "version", AppVersion },
                        { "runtime", "net4x" },
                        { "usage", "fremion-studio.exe [scenePath] [--root <dir>] [--port <n>] [--host <ip>] [--pick-scene] [--version] [--help]" }
                    });
                    return 0;
                }

                if (opts.PickScene)
                {
                    EnsureConsoleAttached();
                    return RunScenePicker(opts.RootDir);
                }

                return RunDesktopStudio(opts);
            }
            catch (Exception ex)
            {
                ReportFatalError(ex.Message, isSubcommandMode);
                return 1;
            }
        }

        private sealed class LaunchOptions
        {
            public bool ShowHelp;
            public bool ShowVersion;
            public bool PickScene;
            public string RootDir;
            public string ScenePath;
            public string Host = "127.0.0.1";
            public int Port = 0;
        }

        private static LaunchOptions ParseArgs(string[] args)
        {
            LaunchOptions opts = new LaunchOptions();
            if (args == null) return opts;

            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i] ?? string.Empty;
                if (arg == "--help" || arg == "-h" || arg == "/?")
                {
                    opts.ShowHelp = true;
                    continue;
                }
                if (arg == "--version" || arg == "-v")
                {
                    opts.ShowVersion = true;
                    continue;
                }
                if (arg == "--pick-scene")
                {
                    opts.PickScene = true;
                    continue;
                }
                if (arg == "--root" || arg.StartsWith("--root=", StringComparison.Ordinal))
                {
                    opts.RootDir = ReadFlagValue(args, ref i, "--root");
                    continue;
                }
                if (arg == "--port" || arg.StartsWith("--port=", StringComparison.Ordinal))
                {
                    string rawPort = ReadFlagValue(args, ref i, "--port");
                    int parsedPort;
                    if (!int.TryParse(rawPort, out parsedPort) || parsedPort < 0 || parsedPort > 65535)
                    {
                        throw new ArgumentException("Invalid --port value \"" + rawPort + "\": expected integer 0..65535.");
                    }
                    opts.Port = parsedPort;
                    continue;
                }
                if (arg == "--host" || arg.StartsWith("--host=", StringComparison.Ordinal))
                {
                    string rawHost = ReadFlagValue(args, ref i, "--host").Trim();
                    if (!IsLoopbackHost(rawHost))
                    {
                        throw new ArgumentException("Forbidden non-loopback --host \"" + rawHost + "\": only loopback hosts (127.0.0.1, localhost, ::1) are allowed.");
                    }
                    opts.Host = rawHost;
                    continue;
                }
                if (arg.StartsWith("-", StringComparison.Ordinal))
                {
                    throw new ArgumentException("Unknown option \"" + arg + "\". Run --help for usage.");
                }
                if (!string.IsNullOrEmpty(opts.ScenePath))
                {
                    throw new ArgumentException("Unexpected extra argument \"" + arg + "\".");
                }
                opts.ScenePath = arg;
            }

            return opts;
        }

        private static string ReadFlagValue(string[] args, ref int index, string flagName)
        {
            string current = args[index] ?? string.Empty;
            int eqIdx = current.IndexOf('=');
            if (eqIdx >= 0)
            {
                string inlineVal = current.Substring(eqIdx + 1);
                if (string.IsNullOrWhiteSpace(inlineVal))
                {
                    throw new ArgumentException("Missing value for " + flagName + ".");
                }
                return inlineVal;
            }
            if (index + 1 >= args.Length)
            {
                throw new ArgumentException("Missing value for " + flagName + ".");
            }
            string next = args[++index];
            if (string.IsNullOrWhiteSpace(next) || next.StartsWith("--", StringComparison.Ordinal))
            {
                throw new ArgumentException("Missing value for " + flagName + ".");
            }
            return next;
        }

        private static bool HasSubcommandArg(string[] args)
        {
            if (args == null) return false;
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i] ?? string.Empty;
                if (arg == "--pick-scene" || arg == "--help" || arg == "-h" || arg == "/?" || arg == "--version" || arg == "-v")
                {
                    return true;
                }
            }
            return false;
        }

        private static bool IsLoopbackHost(string host)
        {
            if (string.IsNullOrWhiteSpace(host)) return false;
            string lower = host.Trim().ToLowerInvariant();
            return lower == "127.0.0.1" || lower == "localhost" || lower == "::1" || lower == "[::1]";
        }

        private static bool IsLoopbackUriHost(Uri uri)
        {
            if (uri == null) return false;
            string dns = (uri.DnsSafeHost ?? string.Empty).Trim();
            if (string.Equals(dns, "localhost", StringComparison.OrdinalIgnoreCase)) return true;
            IPAddress ip;
            if (IPAddress.TryParse(dns, out ip))
            {
                return ip.Equals(IPAddress.Loopback) || ip.Equals(IPAddress.IPv6Loopback);
            }
            return false;
        }

        private static bool TryParseValidatedStudioUrl(string line, out string validatedUrl)
        {
            validatedUrl = null;
            if (string.IsNullOrWhiteSpace(line)) return false;
            string trimmed = line.Trim();
            if (trimmed.IndexOf('@') >= 0) return false;
            if (!Regex.IsMatch(trimmed, @"^http://(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}/?$", RegexOptions.IgnoreCase))
            {
                return false;
            }
            Uri uri;
            if (!Uri.TryCreate(trimmed, UriKind.Absolute, out uri)) return false;
            if (!string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase)) return false;
            if (!string.IsNullOrEmpty(uri.UserInfo)) return false;
            if (!IsLoopbackUriHost(uri)) return false;
            if (uri.Port <= 0 || uri.Port > 65535) return false;
            if (!string.Equals(uri.AbsolutePath, "/", StringComparison.Ordinal)) return false;
            if (!string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment)) return false;
            validatedUrl = trimmed.TrimEnd('/');
            return true;
        }

        private static IntPtr CreateKillOnCloseJob()
        {
            IntPtr job = IntPtr.Zero;
            try
            {
                job = CreateJobObject(IntPtr.Zero, null);
                if (job == IntPtr.Zero) return IntPtr.Zero;

                JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
                IntPtr infoPtr = Marshal.AllocHGlobal(length);
                try
                {
                    Marshal.StructureToPtr(info, infoPtr, false);
                    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, infoPtr, (uint)length))
                    {
                        CloseHandle(job);
                        return IntPtr.Zero;
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(infoPtr);
                }
                return job;
            }
            catch
            {
                if (job != IntPtr.Zero)
                {
                    try { CloseHandle(job); } catch { }
                }
                return IntPtr.Zero;
            }
        }

        private static void TryAssignToJobObject(IntPtr jobHandle, Process proc)
        {
            if (jobHandle == IntPtr.Zero || proc == null) return;
            try
            {
                if (!AssignProcessToJobObject(jobHandle, proc.Handle))
                {
                    int err = Marshal.GetLastWin32Error();
                    if (EnsureConsoleAttached() || Console.IsErrorRedirected)
                    {
                        try
                        {
                            byte[] warnBytes = new UTF8Encoding(false).GetBytes(
                                "Warning: AssignProcessToJobObject failed (win32=" + err + "); relying on explicit child tree cleanup.\n"
                            );
                            using (Stream stderr = Console.OpenStandardError())
                            {
                                stderr.Write(warnBytes, 0, warnBytes.Length);
                                stderr.Flush();
                            }
                        }
                        catch
                        {
                            // Ignore stderr write errors
                        }
                    }
                }
            }
            catch
            {
                // Ignore if process already exited or job nesting disallowed
            }
        }

        private static bool _consoleAttached;
        private static bool _consoleAttachAttempted;

        private static bool EnsureConsoleAttached()
        {
            if (_consoleAttachAttempted)
            {
                return _consoleAttached;
            }
            _consoleAttachAttempted = true;
            try
            {
                _consoleAttached = AttachConsole(ATTACH_PARENT_PROCESS);
            }
            catch
            {
                _consoleAttached = false;
            }
            return _consoleAttached;
        }

        private static void WriteStdoutJson(object payload)
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            string json = serializer.Serialize(payload) + "\n";
            byte[] bytes = new UTF8Encoding(false).GetBytes(json);
            using (Stream stdout = Console.OpenStandardOutput())
            {
                stdout.Write(bytes, 0, bytes.Length);
                stdout.Flush();
            }
        }

        private static void ReportFatalError(string message, bool isSubcommandMode)
        {
            string safeMsg = string.IsNullOrEmpty(message) ? "Unknown error" : message;
            bool hasParentConsole = EnsureConsoleAttached();
            try
            {
                byte[] errBytes = new UTF8Encoding(false).GetBytes("Error: " + safeMsg + "\n");
                using (Stream stderr = Console.OpenStandardError())
                {
                    stderr.Write(errBytes, 0, errBytes.Length);
                    stderr.Flush();
                }
            }
            catch
            {
                // Ignore stderr write errors
            }

            bool suppressUi = isSubcommandMode
                || hasParentConsole
                || Console.IsOutputRedirected
                || Console.IsErrorRedirected
                || string.Equals(Environment.GetEnvironmentVariable("FREMION_DESKTOP_NO_UI"), "1", StringComparison.Ordinal);

            if (!suppressUi && Environment.UserInteractive)
            {
                try
                {
                    MessageBox.Show(safeMsg, "Fremion Studio", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                catch
                {
                    // Ignore UI error if session cannot display dialogs
                }
            }
        }

        private static int RunScenePicker(string rootDir)
        {
            using (Form owner = new Form())
            {
                owner.ShowInTaskbar = false;
                owner.FormBorderStyle = FormBorderStyle.None;
                owner.StartPosition = FormStartPosition.Manual;
                owner.Size = new System.Drawing.Size(1, 1);
                owner.Location = new System.Drawing.Point(-32000, -32000);
                owner.TopMost = true;

                using (OpenFileDialog dlg = new OpenFileDialog())
                {
                    dlg.Title = "Open Fremion Scene";
                    dlg.Filter = "Fremion Scenes (*.js;*.mjs)|*.js;*.mjs|All Files (*.*)|*.*";
                    dlg.FilterIndex = 1;
                    dlg.CheckFileExists = true;
                    dlg.CheckPathExists = true;
                    dlg.Multiselect = false;
                    dlg.RestoreDirectory = true;

                    if (!string.IsNullOrWhiteSpace(rootDir) && Directory.Exists(rootDir))
                    {
                        dlg.InitialDirectory = Path.GetFullPath(rootDir);
                    }
                    else
                    {
                        string discoveredRoot = TryFindRepoRoot(null);
                        if (!string.IsNullOrEmpty(discoveredRoot))
                        {
                            string scenesDir = Path.Combine(discoveredRoot, "scenes");
                            dlg.InitialDirectory = Directory.Exists(scenesDir) ? scenesDir : discoveredRoot;
                        }
                    }

                    DialogResult res = dlg.ShowDialog(owner);
                    if (res == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.FileName))
                    {
                        WriteStdoutJson(new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "cancelled", false },
                            { "scenePath", Path.GetFullPath(dlg.FileName) }
                        });
                    }
                    else
                    {
                        WriteStdoutJson(new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "cancelled", true }
                        });
                    }
                }
            }
            return 0;
        }

        private static int RunDesktopStudio(LaunchOptions opts)
        {
            string repoRoot = FindRepoRoot(opts.RootDir);
            string fremionBin = Path.Combine(repoRoot, "bin", "fremion.js");
            string nodeExe = DiscoverNodeBinary();

            string resolvedScenePath = null;
            if (!string.IsNullOrWhiteSpace(opts.ScenePath))
            {
                resolvedScenePath = Path.GetFullPath(opts.ScenePath);
                if (!File.Exists(resolvedScenePath))
                {
                    throw new FileNotFoundException("Scene file not found: \"" + resolvedScenePath + "\"", resolvedScenePath);
                }
            }

            string browserExe = DiscoverDesktopBrowser();
            string desktopToken = GenerateRandomHexToken(32);

            string profileDir = Path.Combine(
                Path.GetTempPath(),
                "fremion-desktop-" + Process.GetCurrentProcess().Id + "-" + Guid.NewGuid().ToString("N").Substring(0, 8)
            );
            Directory.CreateDirectory(profileDir);

            Process nodeProc = null;
            Process browserProc = null;
            IntPtr jobHandle = IntPtr.Zero;
            string studioUrl = null;
            StringBuilder nodeStderr = new StringBuilder();
            string detectedUrl = null;
            object syncLock = new object();
            ManualResetEventSlim urlEvent = new ManualResetEventSlim(false);

            try
            {
                jobHandle = CreateKillOnCloseJob();

                List<string> nodeArgs = new List<string>();
                nodeArgs.Add(QuoteArg(fremionBin));
                nodeArgs.Add("studio");
                if (!string.IsNullOrEmpty(resolvedScenePath))
                {
                    nodeArgs.Add(QuoteArg(resolvedScenePath));
                }
                nodeArgs.Add("--port");
                nodeArgs.Add(opts.Port.ToString());
                nodeArgs.Add("--host");
                nodeArgs.Add(QuoteArg(opts.Host));
                nodeArgs.Add("--desktop-token");
                nodeArgs.Add(desktopToken);

                ProcessStartInfo nodePsi = new ProcessStartInfo();
                nodePsi.FileName = nodeExe;
                nodePsi.Arguments = string.Join(" ", nodeArgs.ToArray());
                nodePsi.WorkingDirectory = repoRoot;
                nodePsi.UseShellExecute = false;
                nodePsi.CreateNoWindow = true;
                nodePsi.RedirectStandardOutput = true;
                nodePsi.RedirectStandardError = true;
                nodePsi.StandardOutputEncoding = Encoding.UTF8;
                nodePsi.StandardErrorEncoding = Encoding.UTF8;

                nodeProc = new Process();
                nodeProc.StartInfo = nodePsi;
                nodeProc.EnableRaisingEvents = true;
                nodeProc.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (string.IsNullOrEmpty(e.Data)) return;
                    string validated;
                    if (TryParseValidatedStudioUrl(e.Data, out validated))
                    {
                        lock (syncLock)
                        {
                            if (detectedUrl == null)
                            {
                                detectedUrl = validated;
                                urlEvent.Set();
                            }
                        }
                    }
                };
                nodeProc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
                {
                    if (string.IsNullOrEmpty(e.Data)) return;
                    lock (syncLock)
                    {
                        if (nodeStderr.Length < 8192)
                        {
                            nodeStderr.AppendLine(e.Data);
                        }
                    }
                };

                if (!nodeProc.Start())
                {
                    throw new InvalidOperationException("Failed to start Node.js Fremion Studio process.");
                }
                TryAssignToJobObject(jobHandle, nodeProc);
                nodeProc.BeginOutputReadLine();
                nodeProc.BeginErrorReadLine();

                DateTime startDeadline = DateTime.UtcNow.AddSeconds(20);
                while (DateTime.UtcNow < startDeadline)
                {
                    lock (syncLock)
                    {
                        if (detectedUrl != null)
                        {
                            studioUrl = detectedUrl;
                            break;
                        }
                    }
                    if (nodeProc.HasExited)
                    {
                        Thread.Sleep(50);
                        string errText;
                        lock (syncLock)
                        {
                            errText = nodeStderr.ToString().Trim();
                        }
                        throw new InvalidOperationException(
                            "Fremion Studio server exited prematurely (code=" + nodeProc.ExitCode + ")" +
                            (string.IsNullOrEmpty(errText) ? "." : ":\n" + errText)
                        );
                    }
                    urlEvent.Wait(100);
                }

                if (string.IsNullOrEmpty(studioUrl))
                {
                    throw new TimeoutException("Timed out waiting for Fremion Studio server URL.");
                }

                WaitForServerHealth(studioUrl, nodeProc, syncLock, nodeStderr, startDeadline);

                string appUrl = studioUrl.TrimEnd('/') + "/?desktop=1";
                List<string> browserArgs = new List<string>();
                browserArgs.Add("--app=" + appUrl);
                browserArgs.Add("--user-data-dir=" + QuoteArg(profileDir));
                browserArgs.Add("--window-size=1440,900");
                browserArgs.Add("--no-first-run");
                browserArgs.Add("--no-default-browser-check");
                browserArgs.Add("--disable-extensions");
                browserArgs.Add("--disable-background-networking");
                browserArgs.Add("--disable-background-mode");

                ProcessStartInfo browserPsi = new ProcessStartInfo();
                browserPsi.FileName = browserExe;
                browserPsi.Arguments = string.Join(" ", browserArgs.ToArray());
                browserPsi.UseShellExecute = false;
                browserPsi.WorkingDirectory = repoRoot;
                browserPsi.EnvironmentVariables["TEMP"] = profileDir;
                browserPsi.EnvironmentVariables["TMP"] = profileDir;

                browserProc = new Process();
                browserProc.StartInfo = browserPsi;
                if (!browserProc.Start())
                {
                    throw new InvalidOperationException("Failed to launch desktop browser host: " + browserExe);
                }
                TryAssignToJobObject(jobHandle, browserProc);

                browserProc.WaitForExit();
                if (browserProc.ExitCode != 0)
                {
                    throw new InvalidOperationException(
                        "Desktop browser exited with non-zero status (code=" + browserProc.ExitCode + "): " + browserExe
                    );
                }
                return 0;
            }
            finally
            {
                if (!string.IsNullOrEmpty(studioUrl) && nodeProc != null && !nodeProc.HasExited)
                {
                    TryGracefulShutdown(studioUrl, desktopToken);
                    try
                    {
                        nodeProc.WaitForExit(3500);
                    }
                    catch
                    {
                        // Ignore wait error
                    }
                }

                if (browserProc != null)
                {
                    try
                    {
                        if (!browserProc.HasExited)
                        {
                            KillPidTree(browserProc.Id);
                        }
                    }
                    catch
                    {
                        // Ignore cleanup error
                    }
                    browserProc.Dispose();
                }

                if (nodeProc != null)
                {
                    try
                    {
                        if (!nodeProc.HasExited)
                        {
                            KillPidTree(nodeProc.Id);
                        }
                    }
                    catch
                    {
                        // Ignore cleanup error
                    }
                    nodeProc.Dispose();
                }

                urlEvent.Dispose();
                KillLingeringProfileSubprocesses(profileDir);
                DeleteDirectoryWithRetries(profileDir);

                if (jobHandle != IntPtr.Zero)
                {
                    try
                    {
                        CloseHandle(jobHandle);
                    }
                    catch
                    {
                        // Ignore job close error
                    }
                    jobHandle = IntPtr.Zero;
                }
            }
        }

        private static void WaitForServerHealth(
            string studioUrl,
            Process nodeProc,
            object syncLock,
            StringBuilder nodeStderr,
            DateTime deadline)
        {
            string healthUrl = studioUrl.TrimEnd('/') + "/api/health";
            while (DateTime.UtcNow < deadline)
            {
                if (nodeProc != null && nodeProc.HasExited)
                {
                    Thread.Sleep(50);
                    string errText;
                    lock (syncLock)
                    {
                        errText = nodeStderr != null ? nodeStderr.ToString().Trim() : string.Empty;
                    }
                    throw new InvalidOperationException(
                        "Fremion Studio server exited before /api/health became ready (code=" + nodeProc.ExitCode + ")" +
                        (string.IsNullOrEmpty(errText) ? "." : ":\n" + errText)
                    );
                }
                try
                {
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(healthUrl);
                    req.Method = "GET";
                    req.Timeout = 1500;
                    using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                    {
                        if (resp.StatusCode == HttpStatusCode.OK)
                        {
                            return;
                        }
                    }
                }
                catch
                {
                    // Retry until deadline
                }
                Thread.Sleep(80);
            }
            throw new TimeoutException("Timed out waiting for Studio health endpoint: " + healthUrl);
        }

        private static void TryGracefulShutdown(string studioUrl, string desktopToken)
        {
            try
            {
                string shutdownUrl = studioUrl.TrimEnd('/') + "/api/desktop/shutdown";
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(shutdownUrl);
                req.Method = "POST";
                req.Timeout = 2000;
                req.ContentType = "application/json";
                req.Headers["x-fremion-desktop-token"] = desktopToken;
                byte[] body = Encoding.UTF8.GetBytes("{}");
                req.ContentLength = body.Length;
                using (Stream reqStream = req.GetRequestStream())
                {
                    reqStream.Write(body, 0, body.Length);
                }
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    // Drain cleanly
                }
            }
            catch
            {
                // Fallback kill happens in finally block
            }
        }

        private static void KillPidTree(int pid)
        {
            if (pid <= 0) return;
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = "taskkill.exe";
                psi.Arguments = "/PID " + pid + " /T /F";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process tk = Process.Start(psi))
                {
                    if (tk != null)
                    {
                        tk.WaitForExit(4000);
                    }
                }
            }
            catch
            {
                // Ignore taskkill error
            }
        }

        private static void KillLingeringProfileSubprocesses(string profileDir)
        {
            if (string.IsNullOrWhiteSpace(profileDir)) return;
            DateTime deadline = DateTime.UtcNow.AddSeconds(5);
            while (DateTime.UtcNow < deadline)
            {
                List<int> matchingPids = new List<int>();
                try
                {
                    const string query = "SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'chrome.exe' OR Name = 'msedge.exe'";
                    using (ManagementObjectSearcher searcher = new ManagementObjectSearcher(query))
                    using (ManagementObjectCollection results = searcher.Get())
                    {
                        foreach (ManagementObject obj in results)
                        {
                            try
                            {
                                object cmdObj = obj["CommandLine"];
                                object pidObj = obj["ProcessId"];
                                string cmdLine = cmdObj as string;
                                if (string.IsNullOrEmpty(cmdLine) || pidObj == null) continue;
                                if (cmdLine.IndexOf(profileDir, StringComparison.OrdinalIgnoreCase) >= 0)
                                {
                                    int pid = Convert.ToInt32(pidObj);
                                    if (pid > 0) matchingPids.Add(pid);
                                }
                            }
                            finally
                            {
                                obj.Dispose();
                            }
                        }
                    }
                }
                catch
                {
                    return;
                }

                if (matchingPids.Count == 0)
                {
                    return;
                }

                foreach (int pid in matchingPids)
                {
                    KillPidTree(pid);
                }
                Thread.Sleep(150);
            }
        }

        private static void DeleteDirectoryWithRetries(string dirPath)
        {
            if (string.IsNullOrEmpty(dirPath) || !Directory.Exists(dirPath)) return;
            for (int i = 0; i < 25; i++)
            {
                try
                {
                    Directory.Delete(dirPath, true);
                    return;
                }
                catch
                {
                    Thread.Sleep(200);
                }
            }
        }

        private static string TryFindRepoRoot(string explicitRoot)
        {
            if (!string.IsNullOrWhiteSpace(explicitRoot))
            {
                string full = Path.GetFullPath(explicitRoot);
                if (IsValidRepoRoot(full)) return full;
                return null;
            }

            string[] seeds = new string[]
            {
                AppDomain.CurrentDomain.BaseDirectory,
                Directory.GetCurrentDirectory()
            };

            foreach (string seed in seeds)
            {
                if (string.IsNullOrWhiteSpace(seed)) continue;
                DirectoryInfo dir = new DirectoryInfo(Path.GetFullPath(seed));
                while (dir != null)
                {
                    if (IsValidRepoRoot(dir.FullName))
                    {
                        return dir.FullName;
                    }
                    dir = dir.Parent;
                }
            }
            return null;
        }

        private static string FindRepoRoot(string explicitRoot)
        {
            if (!string.IsNullOrWhiteSpace(explicitRoot))
            {
                string full = Path.GetFullPath(explicitRoot);
                if (!IsValidRepoRoot(full))
                {
                    throw new DirectoryNotFoundException("Invalid Fremion workspace root \"" + full + "\": expected bin\\fremion.js and package.json.");
                }
                return full;
            }

            string found = TryFindRepoRoot(null);
            if (string.IsNullOrEmpty(found))
            {
                throw new DirectoryNotFoundException("Could not locate Fremion repository root (bin\\fremion.js + package.json). Pass --root <dir>.");
            }
            return found;
        }

        private static bool IsValidRepoRoot(string dir)
        {
            return File.Exists(Path.Combine(dir, "bin", "fremion.js"))
                && File.Exists(Path.Combine(dir, "package.json"));
        }

        private static string DiscoverNodeBinary()
        {
            string envNode = Environment.GetEnvironmentVariable("FREMION_NODE_PATH");
            if (!string.IsNullOrWhiteSpace(envNode))
            {
                string trimmed = envNode.Trim().Trim('"');
                if (File.Exists(trimmed))
                {
                    return Path.GetFullPath(trimmed);
                }
                throw new FileNotFoundException("FREMION_NODE_PATH points to missing Node.js binary: \"" + trimmed + "\"", trimmed);
            }

            string pathVar = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            string[] dirs = pathVar.Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
            foreach (string rawDir in dirs)
            {
                string dir = rawDir.Trim().Trim('"');
                if (string.IsNullOrEmpty(dir)) continue;
                string cand = Path.Combine(dir, "node.exe");
                if (File.Exists(cand)) return cand;
            }

            string[] standard = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe")
            };
            foreach (string cand in standard)
            {
                if (!string.IsNullOrEmpty(cand) && File.Exists(cand)) return cand;
            }

            throw new FileNotFoundException("Node.js executable (node.exe) not found on PATH or standard install directories.");
        }

        private static string DiscoverDesktopBrowser()
        {
            string[] envVars = new string[] { "FREMION_DESKTOP_BROWSER", "FREMION_CHROME_PATH", "CHROME_PATH" };
            foreach (string key in envVars)
            {
                string val = Environment.GetEnvironmentVariable(key);
                if (!string.IsNullOrWhiteSpace(val))
                {
                    string trimmed = val.Trim().Trim('"');
                    if (File.Exists(trimmed)) return Path.GetFullPath(trimmed);
                    throw new FileNotFoundException(key + " points to missing browser binary: \"" + trimmed + "\"");
                }
            }

            string[] regExeNames = new string[] { "msedge.exe", "chrome.exe" };
            foreach (string exeName in regExeNames)
            {
                string fromReg = LookupAppPathRegistry(exeName);
                if (!string.IsNullOrEmpty(fromReg) && File.Exists(fromReg))
                {
                    return fromReg;
                }
            }

            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] candidates = new string[]
            {
                Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(localApp, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(localApp, "Google", "Chrome", "Application", "chrome.exe")
            };

            foreach (string cand in candidates)
            {
                if (!string.IsNullOrEmpty(cand) && File.Exists(cand))
                {
                    return cand;
                }
            }

            throw new FileNotFoundException("No Microsoft Edge (msedge.exe) or Google Chrome (chrome.exe) installation found.");
        }

        private static string LookupAppPathRegistry(string exeName)
        {
            string subKey = @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exeName;
            RegistryKey[] roots = new RegistryKey[] { Registry.LocalMachine, Registry.CurrentUser };
            foreach (RegistryKey root in roots)
            {
                try
                {
                    using (RegistryKey key = root.OpenSubKey(subKey))
                    {
                        if (key != null)
                        {
                            object val = key.GetValue(string.Empty);
                            if (val is string)
                            {
                                string path = ((string)val).Trim().Trim('"');
                                if (File.Exists(path)) return path;
                            }
                        }
                    }
                }
                catch
                {
                    // Ignore registry permission errors
                }
            }
            return null;
        }

        private static string GenerateRandomHexToken(int byteCount)
        {
            byte[] bytes = new byte[byteCount];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            StringBuilder sb = new StringBuilder(byteCount * 2);
            for (int i = 0; i < bytes.Length; i++)
            {
                sb.Append(bytes[i].ToString("x2"));
            }
            return sb.ToString();
        }

        private static string QuoteArg(string value)
        {
            if (string.IsNullOrEmpty(value)) return "\"\"";
            if (value.IndexOfAny(new char[] { ' ', '\t', '"', '\n', '\r' }) < 0) return value;

            StringBuilder sb = new StringBuilder();
            sb.Append('"');
            int backslashes = 0;
            for (int i = 0; i < value.Length; i++)
            {
                char ch = value[i];
                if (ch == '\\')
                {
                    backslashes++;
                }
                else if (ch == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1);
                    sb.Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0)
                    {
                        sb.Append('\\', backslashes);
                        backslashes = 0;
                    }
                    sb.Append(ch);
                }
            }
            if (backslashes > 0)
            {
                sb.Append('\\', backslashes * 2);
            }
            sb.Append('"');
            return sb.ToString();
        }
    }
}
