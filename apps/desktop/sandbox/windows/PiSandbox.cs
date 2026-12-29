// Pi-owned AppContainer launcher. No agent, service, model or third-party runtime.
// Known limitation: AppContainer breaks the IPC channel node's test-runner
// children use, so `node --test` / `npm test` deadlock inside the sandbox while
// plain node and non-IPC child spawns work; test commands need host_access.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Web.Script.Serialization;

internal static class PiSandbox {
    public sealed class Request {
        public string root { get; set; }
        public string executable { get; set; }
        public string[] args { get; set; }
        public int timeoutMs { get; set; }
        public string[] runtimeRoots { get; set; }
        // The caller grants once per app session and reuses the same workspace
        // root afterwards; the per-file hardlink scan only needs to run once.
        public bool skipIntegrityScan { get; set; }
    }
    [StructLayout(LayoutKind.Sequential)] struct SecurityCapabilities { public IntPtr sid, capabilities; public int count, reserved; }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfo {
        public int cb; public IntPtr reserved, desktop, title;
        public uint x, y, width, height, xchars, ychars, fill, flags;
        public short show, reservedSize; public IntPtr reservedBytes, input, output, error;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo startup; public IntPtr attributes; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint processId, threadId; }
    [StructLayout(LayoutKind.Sequential)] struct FileInfoNative {
        public uint attributes, createdLow, createdHigh, accessedLow, accessedHigh, writtenLow, writtenHigh, volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
    }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long processTime, jobTime; public uint flags;
        public UIntPtr minimumWorkingSet, maximumWorkingSet; public uint activeProcesses;
        public UIntPtr affinity; public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong a,b,c,d,e,f; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits basic; public IoCounters io;
        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
    }
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)] static extern int CreateAppContainerProfile(string name, string display, string description, IntPtr caps, uint count, out IntPtr sid);
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
    [DllImport("userenv.dll", CharSet=CharSet.Unicode)] static extern int GetAppContainerFolderPath(string sid, out IntPtr path);
    [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string cwd, ref StartupInfoEx startup, out ProcessInfo info);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text, uint revision, out IntPtr descriptor, out uint size);
    [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetSecurityDescriptorSacl(IntPtr descriptor, out bool present, out IntPtr sacl, out bool defaulted);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode)] static extern uint SetNamedSecurityInfo(string path, int kind, uint info, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr ptr);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFile(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(IntPtr file, out FileInfoNative info);

    static void Require(bool value, string action) { if (!value) throw new Win32Exception(Marshal.GetLastWin32Error(), action); }
    static string Quote(string value) {
        // CommandLineToArgvW quoting, including trailing backslashes.
        StringBuilder result = new StringBuilder("\""); int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') result.Append('\\', slashes * 2 + 1).Append(c);
            else result.Append('\\', slashes).Append(c);
            slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }
    static void GrantWorkspace(string root, SecurityIdentifier sid, bool skipIntegrityScan) {
        DirectorySecurity acl = Directory.GetAccessControl(root, AccessControlSections.Access);
        bool granted=false;
        foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, false, typeof(SecurityIdentifier)))
            if (rule.IdentityReference.Equals(sid) && rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & FileSystemRights.Modify) == FileSystemRights.Modify) granted=true;
        // Inheritable ACLs on an existing hard link also grant its outside alias.
        // Reject such roots BEFORE changing any ACL, never follow junctions. The
        // A cached hint cannot authorize a fresh ACL grant. The host can revoke
        // the old grant or replace the directory between commands. In that case
        // revalidate links BEFORE propagating permissions to existing files.
        if (!skipIntegrityScan || !granted) {
        Stack<string> pending = new Stack<string>(); pending.Push(root); int entries=0;
        while (pending.Count > 0) foreach (string path in Directory.EnumerateFileSystemEntries(pending.Pop())) {
            if (++entries > 200000) throw new IOException("Workspace is too large to validate safely; select a narrower sandbox folder.");
            FileAttributes attributes = File.GetAttributes(path);
            if ((attributes & FileAttributes.ReparsePoint) != 0) continue;
            if ((attributes & FileAttributes.Directory) != 0) { pending.Push(path); continue; }
            IntPtr file = CreateFile(path, 0x80, 7, IntPtr.Zero, 3, 0, IntPtr.Zero);
            Require(file != new IntPtr(-1), "Inspect workspace file links");
            try {
                FileInfoNative info; Require(GetFileInformationByHandle(file, out info), "Inspect workspace file identity");
                if (info.links > 1) throw new IOException("Workspace contains hard-linked files. Use a folder without hard links or explicitly approve host access: " + path);
            } finally { CloseHandle(file); }
        }
        }
        if (!granted) {
        acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.Modify | FileSystemRights.Synchronize,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        Directory.SetAccessControl(root, acl);
        }
        IntPtr descriptor; uint size;
        Require(ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;OICI;NW;;;LW)", 1, out descriptor, out size), "Create workspace integrity label");
        try {
            bool present, defaulted; IntPtr sacl;
            Require(GetSecurityDescriptorSacl(descriptor, out present, out sacl, out defaulted), "Read workspace integrity label");
            uint error = SetNamedSecurityInfo(root, 1, 0x10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, sacl);
            // Some data volumes deny SACL writes to non-elevated processes even for the
            // owner; the container grants alone still bound the process, so degrade to a
            // warning instead of refusing every workspace command.
            if (error != 0)
                Console.Error.WriteLine("Pi sandbox warning: workspace integrity label not applied (Win32 " + error + "); relying on AppContainer grants.");
        } finally { LocalFree(descriptor); }
    }
    static IntPtr EnvironmentBlock(string stateRoot, string[] runtimeRoots) {
        SortedDictionary<string,string> vars = new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach (string key in new [] { "SystemRoot", "WINDIR", "ComSpec", "PATH", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE" }) {
            string value = Environment.GetEnvironmentVariable(key); if (value != null) vars[key] = value;
        }
        string home = Path.Combine(stateRoot, "home"), temp = Path.Combine(stateRoot, "tmp");
        Directory.CreateDirectory(home); Directory.CreateDirectory(temp);
        vars["USERPROFILE"] = home; vars["HOME"] = home; vars["TEMP"] = temp; vars["TMP"] = temp;
        vars["APPDATA"] = Path.Combine(home,"AppData","Roaming"); vars["LOCALAPPDATA"] = Path.Combine(home,"AppData","Local");
        vars["npm_config_cache"] = Path.Combine(stateRoot,"npm-cache");
        vars["NO_COLOR"] = "1";
        // Node's module canonicalization probes forbidden ancestor directories.
        // Keep authorized module paths lexical; filesystem access remains kernel-enforced.
        vars["NODE_OPTIONS"] = "--preserve-symlinks --preserve-symlinks-main";
        vars["PATH"] = String.Join(";", runtimeRoots) + ";" + vars["PATH"];
        StringBuilder block = new StringBuilder(); foreach (KeyValuePair<string,string> item in vars) block.Append(item.Key).Append('=').Append(item.Value).Append('\0');
        return Marshal.StringToHGlobalUni(block.Append('\0').ToString());
    }
    public static int Main(string[] rawArgs) {
        IntPtr sid=IntPtr.Zero, attrs=IntPtr.Zero, caps=IntPtr.Zero, handles=IntPtr.Zero, env=IntPtr.Zero, job=IntPtr.Zero;
        ProcessInfo child = new ProcessInfo();
        bool serve = rawArgs.Length == 2 && rawArgs[0] == "--serve";
        try {
            AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
            AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
            Console.OutputEncoding = new UTF8Encoding(false);
            // JSON requests are UTF-8; the default console input code page (OEM) mangles
            // non-ASCII commands on localized Windows.
            Console.InputEncoding = Encoding.UTF8;
            // Serve mode keeps one restricted shell alive and reads its config from an
            // argument: the inherited stdin/stdout stay untouched for that shell, while
            // the caller talks to it directly. The job object still owns the tree, so
            // killing this launcher kills the shell and every descendant.
            Request request = new JavaScriptSerializer().Deserialize<Request>(serve ? Encoding.UTF8.GetString(Convert.FromBase64String(rawArgs[1])) : Console.In.ReadToEnd());
            if (request == null || !Path.IsPathRooted(request.root) || !Path.IsPathRooted(request.executable)) throw new ArgumentException("Absolute workspace and executable paths are required.");
            string root = Path.GetFullPath(request.root).TrimEnd(Path.DirectorySeparatorChar);
            if (!Directory.Exists(root) || Directory.GetParent(root) == null || (File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0) throw new ArgumentException("Workspace must be an existing non-root directory, resolved before launch.");
            if (request.timeoutMs < 1 || request.timeoutMs > 1800000) throw new ArgumentException("Timeout must be 1..1800000 ms.");
            string identity;
            using (SHA256 hash = SHA256.Create()) identity = "Pi.Sandbox." + BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(root.ToUpperInvariant()))).Replace("-", "").Substring(0,40);
            int hr = CreateAppContainerProfile(identity, "Pi workspace sandbox", "Pi tool process, no network capabilities", IntPtr.Zero, 0, out sid);
            if (hr < 0) { hr = DeriveAppContainerSidFromAppContainerName(identity, out sid); if (hr < 0) Marshal.ThrowExceptionForHR(hr); }
            GrantWorkspace(root, new SecurityIdentifier(sid), request.skipIntegrityScan);
            foreach (string runtime in request.runtimeRoots ?? new string[0]) {
                if (!Path.IsPathRooted(runtime) || !Directory.Exists(runtime) || (File.GetAttributes(runtime) & FileAttributes.ReparsePoint) != 0) throw new ArgumentException("Invalid Pi runtime cache path.");
                DirectorySecurity runtimeAcl = Directory.GetAccessControl(runtime, AccessControlSections.Access);
                runtimeAcl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), FileSystemRights.ReadAndExecute | FileSystemRights.Synchronize, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                Directory.SetAccessControl(runtime, runtimeAcl);
            }
            // PowerShell appends long profile/cache paths to HOME. Keep those in
            // this container's OS-owned private storage, independent of workspace length.
            IntPtr containerPath = IntPtr.Zero;
            string stateRoot;
            try {
                hr = GetAppContainerFolderPath(new SecurityIdentifier(sid).Value, out containerPath);
                if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                stateRoot = Path.Combine(Marshal.PtrToStringUni(containerPath), "PiRuntime");
            } finally { if (containerPath != IntPtr.Zero) Marshal.FreeCoTaskMem(containerPath); }
            Directory.CreateDirectory(stateRoot);
            GrantWorkspace(stateRoot, new SecurityIdentifier(sid), request.skipIntegrityScan);
            env = EnvironmentBlock(stateRoot, request.runtimeRoots ?? new string[0]);
            IntPtr bytes = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref bytes);
            attrs = Marshal.AllocHGlobal(bytes);
            Require(InitializeProcThreadAttributeList(attrs, 2, 0, ref bytes), "Initialize process attributes");
            SecurityCapabilities security = new SecurityCapabilities(); security.sid = sid;
            caps = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SecurityCapabilities))); Marshal.StructureToPtr(security, caps, false);
            Require(UpdateProcThreadAttribute(attrs, 0, new IntPtr(0x20009), caps, new IntPtr(Marshal.SizeOf(typeof(SecurityCapabilities))), IntPtr.Zero, IntPtr.Zero), "Attach AppContainer capabilities");
            // Inherit only the caller's three standard handles, never arbitrary host
            // handles. node --test still deadlocks under AppContainer IPC with or
            // without this restriction (the runner's child IPC pipe never connects),
            // so test runners are routed through host_access by guidance instead.
            IntPtr[] standard = new [] { GetStdHandle(-10), GetStdHandle(-11), GetStdHandle(-12) };
            foreach (IntPtr handle in standard) Require(SetHandleInformation(handle, 1, 1), "Mark standard handle inheritable");
            handles = Marshal.AllocHGlobal(IntPtr.Size * standard.Length); Marshal.Copy(standard, 0, handles, standard.Length);
            Require(UpdateProcThreadAttribute(attrs, 0, new IntPtr(0x20002), handles, new IntPtr(IntPtr.Size * standard.Length), IntPtr.Zero, IntPtr.Zero), "Restrict inherited handles");
            job = CreateJobObject(IntPtr.Zero, null); Require(job != IntPtr.Zero, "Create process job");
            ExtendedLimits limits = new ExtendedLimits(); limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE; no breakaway.
            Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))), "Set process job limits");
            StartupInfoEx startup = new StartupInfoEx(); startup.startup.cb = Marshal.SizeOf(typeof(StartupInfoEx)); startup.startup.flags=0x100;
            startup.startup.input=standard[0]; startup.startup.output=standard[1]; startup.startup.error=standard[2]; startup.attributes=attrs;
            // Serve mode merges the shell's stderr into the same pipe: the caller reads one
            // stream, exactly like the one-shot tool merges both into a single output.
            if (serve) startup.startup.error = standard[1];
            if (!serve && String.Equals(Path.GetFileName(request.executable), "powershell.exe", StringComparison.OrdinalIgnoreCase) && request.args != null && request.args.Length == 4 && request.args[2] == "-Command") {
                // Windows PowerShell otherwise starts at inaccessible C:\ and cannot
                // resolve native commands. A workspace PSDrive needs no ancestor grants.
                string script = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; New-PSDrive -Name PiWorkspace -PSProvider FileSystem -Root '" + root.Replace("'", "''") + "' | Out-Null; Set-Location PiWorkspace:\\; [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false); " + request.args[3];
                request.args = new [] { "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Convert.ToBase64String(Encoding.Unicode.GetBytes(script)) };
            }
            StringBuilder command = new StringBuilder(Quote(request.executable)); foreach (string arg in request.args ?? new string[0]) command.Append(' ').Append(Quote(arg));
            Require(CreateProcess(request.executable, command, IntPtr.Zero, IntPtr.Zero, true, 0x08080404, env, root, ref startup, out child), "Launch AppContainer process");
            Require(AssignProcessToJobObject(job, child.process), "Attach sandbox process to job");
            if (ResumeThread(child.thread) == UInt32.MaxValue) throw new Win32Exception(Marshal.GetLastWin32Error(), "Resume sandbox process");
            if (WaitForSingleObject(child.process, (uint)request.timeoutMs) != 0) { TerminateJobObject(job, 124); Console.Error.WriteLine("Pi sandbox command timed out."); return 124; }
            uint code; Require(GetExitCodeProcess(child.process, out code), "Read command exit code"); return unchecked((int)code);
        } catch (Exception error) { Console.Error.WriteLine("Pi sandbox unavailable: " + error.Message); return 125; }
        finally {
            if (child.process != IntPtr.Zero) TerminateProcess(child.process, 125);
            if (job != IntPtr.Zero) CloseHandle(job);
            if (child.thread != IntPtr.Zero) CloseHandle(child.thread);
            if (child.process != IntPtr.Zero) CloseHandle(child.process);
            if (attrs != IntPtr.Zero) { DeleteProcThreadAttributeList(attrs); Marshal.FreeHGlobal(attrs); }
            if (caps != IntPtr.Zero) Marshal.FreeHGlobal(caps);
            if (env != IntPtr.Zero) Marshal.FreeHGlobal(env);
            if (sid != IntPtr.Zero) FreeSid(sid);
        }
    }
}
