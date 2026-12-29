using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

// Benchmark-only observer. Never installed in the app and never discovers or stops model servers.
class ProcessMetrics {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Entry {
        public uint size, usage, id; public UIntPtr heap; public uint module, threads, parent;
        public int priority; public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string name;
    }
    [StructLayout(LayoutKind.Sequential)] struct Memory {
        public uint length, load;
        public ulong total, available, totalPage, availablePage, totalVirtual, availableVirtual, extended;
    }
    [StructLayout(LayoutKind.Sequential)] struct Counters {
        public uint size, pageFaults;
        public UIntPtr peakWorkingSet, workingSet, peakPaged, paged, peakNonPaged, nonPaged, pagefile, peakPagefile, privateBytes;
    }
    [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32First(IntPtr h, ref Entry e);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32Next(IntPtr h, ref Entry e);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref Memory m);
    [DllImport("psapi.dll")] static extern bool GetProcessMemoryInfo(IntPtr h, ref Counters counters, uint size);
    class Observed {
        public int pid; public string name; public long peakWorkingSet, peakPrivateBytes;
        public double cpuMs; public bool exited; public Process process; public IntPtr handle;
    }
    static Dictionary<int,Entry> Parents() {
        var result = new Dictionary<int,Entry>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) return result;
        try {
            var e = new Entry(); e.size=(uint)Marshal.SizeOf(typeof(Entry));
            if (Process32First(snapshot, ref e)) do { result[(int)e.id]=e; } while(Process32Next(snapshot, ref e));
        } finally { CloseHandle(snapshot); }
        return result;
    }
    static Observed Observe(int pid, string name) {
        try {
            Process p=Process.GetProcessById(pid);
            IntPtr held=p.Handle; // Retain identity/CPU accounting across exit, preventing PID reuse.
            return new Observed { pid=pid, name=name, process=p, handle=held };
        } catch { return null; }
    }
    static string Quote(string value) {
        var s=new StringBuilder("\""); int slashes=0;
        foreach(char c in value) {
            if(c=='\\') slashes++;
            else if(c=='\"') { s.Append('\\',slashes*2+1).Append(c); slashes=0; }
            else { s.Append('\\',slashes).Append(c); slashes=0; }
        }
        return s.Append('\\',slashes*2).Append('"').ToString();
    }
    static int Main(string[] args) {
        if(args.Length<3) return 2;
        string directory=Path.GetFullPath(args[1]); Directory.CreateDirectory(directory);
        var command=new StringBuilder();
        for(int i=2;i<args.Length;i++) { if(command.Length>0)command.Append(' '); command.Append(Quote(args[i])); }
        var json=new JavaScriptSerializer();
        var records=new Dictionary<int,Observed>();
        long combinedPeak=0; int livePeak=0; bool budgetExceeded=false;
        var clock=Stopwatch.StartNew();
        using(var output=new StreamWriter(Path.Combine(directory,"process-stdout.log"),false,new UTF8Encoding(false)))
        using(var errors=new StreamWriter(Path.Combine(directory,"process-stderr.log"),false,new UTF8Encoding(false)))
        using(var samples=new StreamWriter(Path.Combine(directory,"process-samples.jsonl"),false,new UTF8Encoding(false))) {
            var start=new ProcessStartInfo(args[0],command.ToString()) { UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true, RedirectStandardError=true };
            using(Process root=new Process { StartInfo=start }) {
                root.OutputDataReceived += delegate(object sender,DataReceivedEventArgs e) { if(e.Data!=null) lock(output) {output.WriteLine(e.Data);output.Flush();} };
                root.ErrorDataReceived += delegate(object sender,DataReceivedEventArgs e) { if(e.Data!=null) lock(errors) {errors.WriteLine(e.Data);errors.Flush();} };
                root.Start(); root.BeginOutputReadLine(); root.BeginErrorReadLine();
                Observed initial=Observe(root.Id,Path.GetFileNameWithoutExtension(args[0])); if(initial!=null)records[root.Id]=initial;
                do {
                    var alive=new HashSet<int>();
                    foreach(var r in records.Values) try { if(!r.process.HasExited)alive.Add(r.pid); } catch {}
                    var parents=Parents(); bool added;
                    do {
                        added=false;
                        foreach(var pair in parents) if(!records.ContainsKey(pair.Key)&&alive.Contains((int)pair.Value.parent)) {
                            var r=Observe(pair.Key,pair.Value.name); if(r!=null) {records[r.pid]=r;alive.Add(r.pid);added=true;}
                        }
                    } while(added);
                    long combined=0; int live=0;
                    foreach(var r in records.Values) {
                        try { r.cpuMs=r.process.TotalProcessorTime.TotalMilliseconds; } catch {}
                        try {
                            r.exited=r.process.HasExited;
                            if(r.exited)continue;
                            Counters counters=new Counters(); counters.size=(uint)Marshal.SizeOf(typeof(Counters));
                            if(!GetProcessMemoryInfo(r.handle,ref counters,counters.size))continue;
                            long ws=(long)counters.workingSet.ToUInt64(), priv=(long)counters.privateBytes.ToUInt64();
                            r.peakWorkingSet=Math.Max(r.peakWorkingSet,(long)counters.peakWorkingSet.ToUInt64());
                            r.peakPrivateBytes=Math.Max(r.peakPrivateBytes,priv);
                            combined+=ws; live++;
                        } catch {}
                    }
                    combinedPeak=Math.Max(combinedPeak,combined); livePeak=Math.Max(livePeak,live);
                    Memory memory=new Memory(); memory.length=(uint)Marshal.SizeOf(typeof(Memory));
                    bool available=GlobalMemoryStatusEx(ref memory);
                    samples.WriteLine(json.Serialize(new {bootMs=GetTickCount64(),elapsedMs=clock.Elapsed.TotalMilliseconds,workingSetBytes=combined,liveProcesses=live,freePhysicalBytes=memory.available}));samples.Flush();
                    if(combined>2L*1024*1024*1024 || (available&&memory.available<8UL*1024*1024*1024)) {
                        budgetExceeded=true;
                        foreach(var r in records.Values) if(r.pid!=root.Id)try {if(!r.process.HasExited)r.process.Kill();}catch{}
                        try {if(!root.HasExited)root.Kill();}catch{}
                    }
                    if(root.HasExited)break;
                    Thread.Sleep(100);
                } while(true);
                root.WaitForExit();
                var values=new List<object>();
                foreach(var r in records.Values) {
                    try {r.cpuMs=r.process.TotalProcessorTime.TotalMilliseconds;}catch{}
                    try {r.exited=r.process.HasExited;}catch{}
                    values.Add(new {r.pid,r.name,r.peakWorkingSet,r.peakPrivateBytes,r.cpuMs,r.exited});
                    r.process.Dispose();
                }
                var self=Process.GetCurrentProcess();
                File.WriteAllText(Path.Combine(directory,"process-summary.json"),json.Serialize(new {exitCode=root.ExitCode,budgetExceeded,observedCombinedWorkingSetPeakBytes=combinedPeak,observedLiveProcessesPeak=livePeak,samplingMs=100,processes=values,observerCpuMs=self.TotalProcessorTime.TotalMilliseconds,observerPeakWorkingSetBytes=self.PeakWorkingSet64}),new UTF8Encoding(false));
                return budgetExceeded?3:root.ExitCode;
            }
        }
    }
}
