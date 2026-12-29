using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

// A single bounded request. No shell, arbitrary process, filesystem or desktop capture API.
class PiComputerUse {
    class WindowBusyException:Exception {public WindowBusyException(string message):base(message){}}
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; public POINT(int x,int y) { X=x;Y=y; } }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx,dy; public uint mouseData,dwFlags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk,scan; public uint flags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mouse; [FieldOffset(0)] public KEYBDINPUT key; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION data; }
    [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int cbSize; public uint flags; public IntPtr hwndActive,hwndFocus,hwndCapture,hwndMenuOwner,hwndMoveSize,hwndCaret; public RECT rcCaret; }
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint id,ref GUITHREADINFO info);
    delegate bool EnumProc(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc fn, IntPtr p);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach,uint attachTo,bool doAttach);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int count);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h,int command);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] input, int size);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h,uint message,IntPtr w,IntPtr l);
    [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr h, POINT p, uint flags);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT p);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength=8000000 };
    static volatile bool Cancelled;
    static bool Down;
    static DateTime Deadline;
    static int ExcludedProcessId;
    static IntPtr LastInputWindow=IntPtr.Zero;
    static string Str(Dictionary<string,object> d,string k) { return d.ContainsKey(k) ? Convert.ToString(d[k]) : ""; }
    static double Num(Dictionary<string,object> d,string k) { return Convert.ToDouble(d[k],System.Globalization.CultureInfo.InvariantCulture); }
    static string Kind(string process) {
        if(String.Equals(process,"mspaint",StringComparison.OrdinalIgnoreCase)) return "paint";
        foreach(var name in new[]{"firefox","chrome","msedge","brave","vivaldi","opera","thorium","zen","waterfox","floorp"})
            if(String.Equals(process,name,StringComparison.OrdinalIgnoreCase)) return "browser";
        return "application";
    }
    static void GuardWindow(IntPtr h) {
        if(h==IntPtr.Zero||!IsWindow(h)) throw new Exception("An application window is required; monitor/desktop capture is unavailable.");
        if(h==GetDesktopWindow()||h==GetShellWindow()||GetAncestor(h,2)!=h) throw new Exception("Desktop, shell and child-window targets are excluded.");
        var buffer=new StringBuilder(256);GetClassName(h,buffer,buffer.Capacity);string name=buffer.ToString();
        foreach(var blocked in new[]{"Progman","WorkerW","Shell_TrayWnd","Shell_SecondaryTrayWnd","NotifyIconOverflowWindow","#32769","#32768","tooltips_class32","SysShadow"})
            if(String.Equals(name,blocked,StringComparison.OrdinalIgnoreCase)) throw new Exception("Desktop and shell surface windows are excluded.");
        uint pid;GetWindowThreadProcessId(h,out pid);
        if(ExcludedProcessId!=0&&pid==ExcludedProcessId) throw new Exception("PiGUI host windows are excluded from native access; use the session-scoped PiGUI target.");
        using(var process=Process.GetProcessById((int)pid)) {
            foreach(var shell in new[]{"StartMenuExperienceHost","SearchHost","SearchApp","ShellExperienceHost","ShellHost","TextInputHost"})
                if(String.Equals(process.ProcessName,shell,StringComparison.OrdinalIgnoreCase)) throw new Exception("Desktop shell surfaces are excluded.");
            if(String.Equals(process.ProcessName,"explorer",StringComparison.OrdinalIgnoreCase)&&name!="CabinetWClass"&&name!="ExploreWClass") {
                var title=new StringBuilder(512);GetWindowText(h,title,title.Capacity);
                if(title.Length==0) throw new Exception("Untitled desktop shell surfaces are excluded.");
            }
        }
    }
    static string Identity(IntPtr h) {
        GuardWindow(h);
        uint id; GetWindowThreadProcessId(h,out id);
        using(var p=Process.GetProcessById((int)id)) {
            Kind(p.ProcessName);
            return id+":"+p.StartTime.ToUniversalTime().Ticks+":"+h.ToInt64();
        }
    }
    static Dictionary<string,object> Describe(IntPtr h,bool includeMinimized=false) {
        GuardWindow(h);
        if(!IsWindowVisible(h)||(!includeMinimized&&IsIconic(h))) throw new WindowBusyException("Selected window is hidden or minimized.");
        RECT r; if(!GetClientRect(h,out r)) throw new Exception("Paint window was closed.");
        POINT origin=new POINT(0,0); if(!ClientToScreen(h,ref origin)) throw new Exception("Window position unavailable.");
        int w=r.Right-r.Left, height=r.Bottom-r.Top;
        // Minimized client areas may be empty; discovery never captures these dimensions.
        if(includeMinimized&&IsIconic(h)) {w=Math.Max(1,w);height=Math.Max(1,height);}
        if(w<1||height<1||w>8192||height>8192||(long)w*height>24000000) throw new Exception("Window exceeds capture bounds.");
        var title=new StringBuilder(512); GetWindowText(h,title,title.Capacity);
        uint pid;GetWindowThreadProcessId(h,out pid);string kind,app;
        using(var process=Process.GetProcessById((int)pid)) {app=process.ProcessName;kind=Kind(app);}
        return new Dictionary<string,object> { {"id",kind+":"+h.ToInt64()}, {"title",title.Length>0?title.ToString():app}, {"app",app},{"minimized",IsIconic(h)},{"kind",kind}, {"identity",Identity(h)}, {"x",origin.X}, {"y",origin.Y}, {"nativeWidth",w}, {"nativeHeight",height}, {"geometry",origin.X+","+origin.Y+","+w+","+height} };
    }
    static void Check(IntPtr h,string identity,string geometry,bool foreground,bool modifiers=true) {
        if(Cancelled || GetAsyncKeyState(0x1b)<0 || DateTime.UtcNow>Deadline) throw new Exception("Computer Use stopped.");
        var now=Describe(h);
        if(Str(now,"identity")!=identity || (geometry!=""&&Str(now,"geometry")!=geometry)) throw new Exception("Window changed; input stopped.");
        if(foreground && GetForegroundWindow()!=h) throw new WindowBusyException("Selected window is not foreground.");
        if(foreground && modifiers && (GetAsyncKeyState(16)<0||GetAsyncKeyState(17)<0||GetAsyncKeyState(18)<0||GetAsyncKeyState(91)<0||GetAsyncKeyState(92)<0)) throw new WindowBusyException("A user modifier key is held.");
    }
    static object Elements(IntPtr window,Dictionary<string,object> info) {
        var result=new List<object>();var timer=Stopwatch.StartNew();int visited=0;
        try {
            var walker=TreeWalker.ControlViewWalker;
            var queue=new Queue<AutomationElement>();queue.Enqueue(AutomationElement.FromHandle(window));
            double fullW=info.ContainsKey("fullWidth")?Num(info,"fullWidth"):Num(info,"width"),fullH=info.ContainsKey("fullHeight")?Num(info,"fullHeight"):Num(info,"height");
            double cropX0=0,cropY0=0,cropW=fullW,cropH=fullH;
            if(info.ContainsKey("crop")) { var crop=info["crop"] as Dictionary<string,object>; if(crop!=null) { cropX0=Num(crop,"x");cropY0=Num(crop,"y");cropW=Num(crop,"width");cropH=Num(crop,"height"); } }
            double sx=Num(info,"width")/cropW,sy=Num(info,"height")/cropH;
            double nativeScaleX=Num(info,"nativeWidth")/fullW,nativeScaleY=Num(info,"nativeHeight")/fullH;
            if(nativeScaleX<=0) nativeScaleX=1; if(nativeScaleY<=0) nativeScaleY=1;
            double originX=Num(info,"x")+cropX0*nativeScaleX,originY=Num(info,"y")+cropY0*nativeScaleY;
            double regionNativeW=cropW*nativeScaleX,regionNativeH=cropH*nativeScaleY;
            while(queue.Count>0 && visited++<220 && result.Count<80 && timer.ElapsedMilliseconds<650) {
                var element=queue.Dequeue();var current=element.Current;
                if(!current.IsOffscreen && !current.IsPassword) {
                    var rect=current.BoundingRectangle;var type=current.ControlType;
                    double x=rect.X+rect.Width/2-originX,y=rect.Y+rect.Height/2-originY;
                    string name=current.Name??"";
                    if(name.Length>0 && rect.Width>0 && rect.Height>0 && x>=0 && y>=0 && x<regionNativeW && y<regionNativeH &&
                        (type==ControlType.Button||type==ControlType.Edit||type==ControlType.Hyperlink||type==ControlType.TabItem||type==ControlType.ListItem||type==ControlType.Document||type==ControlType.Slider||(type==ControlType.Text&&System.Text.RegularExpressions.Regex.IsMatch(name,@"^\d{1,2}:\d{2}$")))) {
                        var item=new Dictionary<string,object>{{"role",type.ProgrammaticName.Replace("ControlType.","").ToLowerInvariant()},{"label",name.Substring(0,Math.Min(120,name.Length))},{"x",(int)Math.Round(x*sx/nativeScaleX)},{"y",(int)Math.Round(y*sy/nativeScaleY)}};
                        item["focused"]=current.HasKeyboardFocus;item["enabled"]=current.IsEnabled;
                        object valuePattern;
                        if((type==ControlType.Edit||type==ControlType.Document)&&element.TryGetCurrentPattern(ValuePattern.Pattern,out valuePattern)) {
                            string value=((ValuePattern)valuePattern).Current.Value??"";item["value"]=value.Substring(0,Math.Min(1000,value.Length));item["valueTruncated"]=value.Length>1000;
                        } else if((type==ControlType.Edit||type==ControlType.Document)&&element.TryGetCurrentPattern(TextPattern.Pattern,out valuePattern)) {
                            string value=((TextPattern)valuePattern).DocumentRange.GetText(1001)??"";item["value"]=value.Substring(0,Math.Min(1000,value.Length));item["valueTruncated"]=value.Length>1000;
                        }
                        object pattern;if(type==ControlType.Slider&&element.TryGetCurrentPattern(RangeValuePattern.Pattern,out pattern)) {var range=((RangeValuePattern)pattern).Current;item["value"]=range.Value;item["maximum"]=range.Maximum;}
                        result.Add(item);
                    }
                }
                var child=walker.GetFirstChild(element);int siblings=0;
                while(child!=null && siblings++<60 && queue.Count<220 && timer.ElapsedMilliseconds<650) {queue.Enqueue(child);child=walker.GetNextSibling(child);}
            }
        } catch { /* An unavailable accessibility provider does not invent an empty success image. */ }
        return result;
    }
    static void Send(INPUT input) { if(SendInput(1,new[]{input},Marshal.SizeOf(typeof(INPUT)))!=1) throw new Exception("Windows rejected input."); }
    static void Mouse(uint flags,int x,int y,uint data) { Send(new INPUT { type=0,data=new UNION {mouse=new MOUSEINPUT { dx=x,dy=y,mouseData=data,dwFlags=flags }}}); }
    static void Key(ushort vk,ushort scan,uint flags) { Send(new INPUT {type=1,data=new UNION {key=new KEYBDINPUT {vk=vk,scan=scan,flags=flags}}}); }
    static POINT Point(Dictionary<string,object> request,Dictionary<string,object> info,Dictionary<string,object> p) {
        double x=Num(p,"x"),y=Num(p,"y"),w=Num(request,"width"),height=Num(request,"height");
        if(Double.IsNaN(x)||Double.IsInfinity(x)||Double.IsNaN(y)||Double.IsInfinity(y)||x<0||y<0||x>=w||y>=height||w<1||height<1) throw new Exception("Point outside selected window.");
        return new POINT((int)Num(info,"x")+(int)Math.Floor(x*Num(info,"nativeWidth")/w),(int)Num(info,"y")+(int)Math.Floor(y*Num(info,"nativeHeight")/height));
    }
    static void Move(IntPtr h,POINT p) {
        if(GetAncestor(WindowFromPoint(p),2)!=h) throw new WindowBusyException("Selected point is covered by another window.");
        int left=GetSystemMetrics(76),top=GetSystemMetrics(77),w=GetSystemMetrics(78),height=GetSystemMetrics(79);
        Mouse(0x8000|0x4000|1,(int)Math.Round((p.X-left)*65535.0/(w-1)),(int)Math.Round((p.Y-top)*65535.0/(height-1)),0);
    }
    static void PrepareBounds(Dictionary<string,object> info) {
        double nw=Num(info,"nativeWidth"),nh=Num(info,"nativeHeight");
        double scale=Math.Min(1,768.0/Math.Max(nw,nh));
        info["width"]=Math.Max(1,(int)Math.Round(nw*scale));
        info["height"]=Math.Max(1,(int)Math.Round(nh*scale));
    }
    static AutomationElement FindByLabel(IntPtr window,string label,string role) {
        var walker=TreeWalker.ControlViewWalker;
        var queue=new Queue<AutomationElement>();queue.Enqueue(AutomationElement.FromHandle(window));
        int visited=0;var timer=Stopwatch.StartNew();
        while(queue.Count>0 && visited++<240 && timer.ElapsedMilliseconds<700) {
            AutomationElement element; try { element=queue.Dequeue(); } catch { break; }
            AutomationElement.AutomationElementInformation current;
            try { current=element.Current; } catch { continue; }
            if(!current.IsOffscreen && !current.IsPassword) {
                string name=current.Name??"";
                string type=current.ControlType.ProgrammaticName.Replace("ControlType.","").ToLowerInvariant();
                if(name==label && (role.Length==0||type==role)) return element;
            }
            AutomationElement child;
            try { child=walker.GetFirstChild(element); } catch { continue; }
            int siblings=0;
            while(child!=null && siblings++<60 && queue.Count<240) {
                queue.Enqueue(child);
                try { child=walker.GetNextSibling(child); } catch { break; }
            }
        }
        return null;
    }
    static bool IsSystemMode(Dictionary<string,object> req) {
        string mode=Str(req,"input_mode");
        if(mode.Length==0) mode=Str(req,"mode")=="messages" ? "background" : "system";
        if(mode!="background" && mode!="system") throw new Exception("Unknown input mode: "+mode);
        return mode=="system";
    }
    static void ForceForeground(IntPtr window) {
        if(IsIconic(window)) { ShowWindow(window,9); Thread.Sleep(120); }
        if(GetForegroundWindow()==window) return;
        uint fgPid; uint fgThread=GetWindowThreadProcessId(GetForegroundWindow(),out fgPid);
        uint targetPid; uint targetThread=GetWindowThreadProcessId(window,out targetPid);
        bool attached=false;
        if(fgThread!=0&&targetThread!=0&&fgThread!=targetThread) attached=AttachThreadInput(fgThread,targetThread,true);
        try { BringWindowToTop(window); SetForegroundWindow(window); }
        finally { if(attached) AttachThreadInput(fgThread,targetThread,false); }
    }
    static IntPtr DeepestChild(IntPtr root,POINT screen) {
        IntPtr current=root;
        for(int depth=0;depth<16;depth++) {
            POINT local=new POINT(screen.X,screen.Y); ScreenToClient(current,ref local);
            IntPtr child=ChildWindowFromPointEx(current,local,7);
            if(child==IntPtr.Zero||child==current) break;
            current=child;
        }
        return current;
    }
    static IntPtr FocusedChild(IntPtr window) {
        uint pid; GetWindowThreadProcessId(window,out pid);
        var info=new GUITHREADINFO {cbSize=Marshal.SizeOf(typeof(GUITHREADINFO))};
        if(GetGUIThreadInfo(pid,ref info)) {
            foreach(var candidate in new[]{info.hwndFocus,info.hwndCaret,info.hwndActive}) {
                if(candidate!=IntPtr.Zero && IsWindow(candidate) && GetAncestor(candidate,2)==window) return candidate;
            }
        }
        return window;
    }
    static IntPtr InputWindow(IntPtr window) {
        if(LastInputWindow!=IntPtr.Zero && IsWindow(LastInputWindow) && GetAncestor(LastInputWindow,2)==window) return LastInputWindow;
        return FocusedChild(window);
    }
    static void Post(IntPtr h,uint message,IntPtr w,IntPtr l) {
        if(!PostMessage(h,message,w,l)) throw new WindowBusyException("The selected window did not accept background input.");
    }
    static IntPtr PointMessage(IntPtr h,POINT p) {
        POINT local=new POINT(p.X,p.Y); ScreenToClient(h,ref local);
        return new IntPtr(((local.Y&0xffff)<<16)|(local.X&0xffff));
    }
    static void PostKey(IntPtr h,ushort vk,ushort scan,uint flags) {
        long extra=flags==2?(0xc0000001L):(flags==0?1L:(long)flags);
        IntPtr lParam=new IntPtr(((long)scan<<16)|extra);
        Post(h,flags==2?0x101u:0x100u,new IntPtr(vk),lParam);
    }
    static void PostChar(IntPtr h,char c) {
        Post(h,0x102u,new IntPtr(c),new IntPtr(1));
    }
    static ushort Scan(ushort vk) { return (ushort)MapVirtualKey(vk,0); }
    static object Run(Dictionary<string,object> req) {
        string action=Str(req,"action");
        if(action=="list") {
            var result=new List<object>();int visited=0;var timer=Stopwatch.StartNew();string query=Str(req,"query").Trim(),target=Str(req,"targetId");
            if(query.Length>120) throw new Exception("Window query exceeds its limit.");
            EnumWindows((h,p)=>{try { var item=Describe(h,true);if((target==""||Str(item,"id")==target)&&(query==""||(Str(item,"title")+" "+Str(item,"app")).IndexOf(query,StringComparison.OrdinalIgnoreCase)>=0))result.Add(item); } catch {} return result.Count<32&&++visited<512&&timer.ElapsedMilliseconds<2000;},IntPtr.Zero);
            return result;
        }
        long handle; if(!Int64.TryParse(Str(req,"handle"),out handle)) throw new Exception("Invalid window handle.");
        IntPtr window=new IntPtr(handle); string identity=Str(req,"identity"),geometry=Str(req,"geometry");
        GuardWindow(window);
        if(identity=="") throw new Exception("Window identity required.");
        if(action=="focus") {
            if(Identity(window)!=identity) throw new Exception("Selected window was closed or replaced.");
            ForceForeground(window); return Describe(window);
        }
        if(action=="status") {
            bool requireForeground=IsSystemMode(req);
            if(!IsWindow(window)||Identity(window)!=identity) throw new Exception("Selected window was closed or replaced.");
            if(!IsWindowVisible(window)||IsIconic(window)) return new {ready=false,reason="window-hidden"};
            var status=Describe(window);
            if(!requireForeground) return new {ready=true,reason="ready",window=status};
            if(GetForegroundWindow()!=window) return new {ready=false,reason="window-background",window=status};
            foreach(var sample in new[]{new POINT(1,1),new POINT(1,3),new POINT(2,2),new POINT(3,1),new POINT(3,3)}) {
                var location=new POINT((int)Num(status,"x")+(int)Num(status,"nativeWidth")*sample.X/4,(int)Num(status,"y")+(int)Num(status,"nativeHeight")*sample.Y/4);
                if(GetAncestor(WindowFromPoint(location),2)!=window) return new {ready=false,reason="window-covered",window=status};
            }
            if(GetAsyncKeyState(16)<0||GetAsyncKeyState(17)<0||GetAsyncKeyState(18)<0||GetAsyncKeyState(91)<0||GetAsyncKeyState(92)<0) return new {ready=false,reason="user-key-held",window=status};
            if(geometry==Str(status,"geometry") && req.ContainsKey("width") && req.ContainsKey("height")) {
                var test=new List<Dictionary<string,object>>();var raw=req.ContainsKey("points")?req["points"] as IList:null;
                if(raw!=null) foreach(var p in raw) test.Add((Dictionary<string,object>)p);
                else if(req.ContainsKey("x")&&req.ContainsKey("y")) test.Add(req);
                foreach(var p in test) if(GetAncestor(WindowFromPoint(Point(req,status,p)),2)!=window) return new {ready=false,reason="window-covered",window=status};
            }
            return new {ready=true,reason="ready",window=status};
        }
        Check(window,identity,geometry,false); var info=Describe(window);
        if(action=="elements") {
            PrepareBounds(info);
            info["elements"]=Elements(window,info);
            return info;
        }
        if(action=="invoke") {
            string label=Str(req,"label"),role=Str(req,"role").Trim().ToLowerInvariant();
            if(label.Length<1||label.Length>120) throw new Exception("Element label required.");
            var element=FindByLabel(window,label,role);
            if(element==null) throw new Exception("Element not found: "+label);
            object pattern;
            if(element.TryGetCurrentPattern(InvokePattern.Pattern,out pattern)) { ((InvokePattern)pattern).Invoke(); return new {invoked="invoke",label=label}; }
            if(element.TryGetCurrentPattern(TogglePattern.Pattern,out pattern)) { ((TogglePattern)pattern).Toggle(); return new {invoked="toggle",label=label}; }
            if(element.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pattern)) { ((SelectionItemPattern)pattern).Select(); return new {invoked="select",label=label}; }
            throw new Exception("Element has no invokable pattern: "+label);
        }
        if(action=="waitFor") {
            string label=Str(req,"label"),role=Str(req,"role").Trim().ToLowerInvariant();
            bool absent=req.ContainsKey("absent") && Convert.ToBoolean(req["absent"]);
            int timeoutMs=req.ContainsKey("timeoutMs")?(int)Num(req,"timeoutMs"):4000;
            if(timeoutMs<100||timeoutMs>5000) throw new Exception("Timeout must be 100..5000 ms.");
            var waited=Stopwatch.StartNew();
            while(true) {
                var probe=Describe(window); PrepareBounds(probe);
                var list=Elements(window,probe) as System.Collections.IEnumerable;
                int count=0;object match=null;
                if(list!=null) foreach(var item in list) {
                    var itemMap=item as Dictionary<string,object>; if(itemMap==null) continue;
                    if(Str(itemMap,"label")==label && (role.Length==0||Str(itemMap,"role")==role)) { count++; if(match==null) match=item; }
                }
                bool satisfied=absent ? count==0 : count>0;
                if(satisfied) return new {found=true,count=count,element=match,waitedMs=(int)waited.ElapsedMilliseconds};
                if(waited.ElapsedMilliseconds>=timeoutMs) return new {found=false,count=count,element=(object)null,waitedMs=(int)waited.ElapsedMilliseconds};
                if(Cancelled || GetAsyncKeyState(0x1b)<0) throw new Exception("Computer Use stopped.");
                Thread.Sleep(120);
            }
        }
        if(action=="inspect"||action=="sample") {
            var captureTimer=Stopwatch.StartNew();var cpuBefore=Process.GetCurrentProcess().TotalProcessorTime.TotalMilliseconds;
            int w=(int)Num(info,"nativeWidth"),height=(int)Num(info,"nativeHeight");
            RECT outer; if(!GetWindowRect(window,out outer)) throw new Exception("Paint bounds unavailable.");
            int ow=outer.Right-outer.Left,oh=outer.Bottom-outer.Top;
            if(ow<1||oh<1||ow>8192||oh>8192||(long)ow*oh>24000000) throw new Exception("Paint capture exceeds bounds.");
            double frameScale=Math.Min(1,768.0/Math.Max(w,height));
            int fullW=Math.Max(1,(int)Math.Round(w*frameScale)),fullH=Math.Max(1,(int)Math.Round(height*frameScale));
            int maxEdge=768;
            if(req.ContainsKey("maxEdge")) { double m=Num(req,"maxEdge"); if(Double.IsNaN(m)||Double.IsInfinity(m)||m<64||m>2048||m!=Math.Floor(m)) throw new Exception("Invalid max_edge."); maxEdge=(int)m; }
            double cropX0=0,cropY0=0,cropW=fullW,cropH=fullH;
            if(req.ContainsKey("crop")&&req["crop"]!=null) {
                var crop=req["crop"] as Dictionary<string,object>; if(crop==null) throw new Exception("Invalid crop region.");
                cropX0=Num(crop,"x");cropY0=Num(crop,"y");cropW=Num(crop,"width");cropH=Num(crop,"height");
                if(Double.IsNaN(cropX0)||Double.IsNaN(cropY0)||Double.IsNaN(cropW)||Double.IsNaN(cropH)||cropX0<0||cropY0<0||cropW<1||cropH<1||cropX0+cropW>fullW+0.001||cropY0+cropH>fullH+0.001) throw new Exception("Crop region is outside the current frame.");
            }
            bool cropped=cropX0>0||cropY0>0||cropW<fullW-0.001||cropH<fullH-0.001;
            using(var bitmap=new Bitmap(ow,oh)) {
                using(var graphics=Graphics.FromImage(bitmap)) { var dc=graphics.GetHdc(); try { if(!PrintWindow(window,dc,2)) throw new Exception("Paint capture failed."); } finally { graphics.ReleaseHdc(dc); } }
                int cropX=(int)Num(info,"x")-outer.Left,cropY=(int)Num(info,"y")-outer.Top;
                if(cropX<0||cropY<0||cropX+w>ow||cropY+height>oh) throw new Exception("Paint client bounds changed.");
                double kx=(double)w/fullW,ky=(double)height/fullH;
                int rx=(int)Math.Round(cropX0*kx),ry=(int)Math.Round(cropY0*ky);
                int rw=Math.Max(1,(int)Math.Round(cropW*kx)),rh=Math.Max(1,(int)Math.Round(cropH*ky));
                if(rx<0||ry<0||rx+rw>w||ry+rh>height) throw new Exception("Crop region is outside the window client area.");
                double outScale=Math.Min(1.0,maxEdge/Math.Max(cropW,cropH));
                int iw=Math.Max(1,(int)Math.Round(cropW*outScale)),ih=Math.Max(1,(int)Math.Round(cropH*outScale));
                using(var region=bitmap.Clone(new Rectangle(cropX+rx,cropY+ry,rw,rh),PixelFormat.Format32bppArgb))
                {
                    using(var grid=new Bitmap(region,32,24)) {var visual=new StringBuilder(768);for(int y=0;y<24;y++)for(int x=0;x<32;x++){var c=grid.GetPixel(x,y);visual.Append(((c.R+c.G+c.B)/48).ToString("x"));}info["visual"]=visual.ToString();}
                    info["width"]=iw;info["height"]=ih;info["fullWidth"]=fullW;info["fullHeight"]=fullH;
                    if(cropped) info["crop"]=new Dictionary<string,object>{{"x",cropX0},{"y",cropY0},{"width",cropW},{"height",cropH}};
                    if(action!="sample"&&(!req.ContainsKey("includeImage")||Convert.ToBoolean(req["includeImage"])))
                    using(var resized=new Bitmap(region,iw,ih)) using(var stream=new MemoryStream()) {
                        resized.Save(stream,ImageFormat.Png); info["image"]=Convert.ToBase64String(stream.ToArray());
                    }
                }
            }
            double captureMs=captureTimer.Elapsed.TotalMilliseconds;captureTimer.Restart();
            if(action!="sample") info["elements"]=Elements(window,info);
            info["timing"]=new {captureMs=captureMs,accessibilityMs=action=="sample"?0:captureTimer.Elapsed.TotalMilliseconds,cpuMs=Process.GetCurrentProcess().TotalProcessorTime.TotalMilliseconds-cpuBefore};
            return info;
        }
        bool system=IsSystemMode(req);
        if(action=="validate") { Check(window,identity,geometry,system,false); return info; }
        if(action=="click"||action=="drag"||action=="scroll") {
            var points=new List<Dictionary<string,object>>();
            if(action=="drag") { var raw=req["points"] as IList; if(raw==null||raw.Count<2||raw.Count>256) throw new Exception("Drag requires 2-256 points."); foreach(var p in raw) points.Add((Dictionary<string,object>)p); }
            else points.Add(req);
            // Validate every point before sending the first input.
            var path=new List<POINT>(); foreach(var p in points) path.Add(Point(req,info,p));
            if(action=="scroll") {
                double delta=Num(req,"delta"); if(Double.IsNaN(delta)||Double.IsInfinity(delta)||Math.Abs(delta)>1200) throw new Exception("Invalid scroll delta.");
                if(system) { Check(window,identity,geometry,true); Move(window,path[0]); Mouse(0x0800,0,0,unchecked((uint)(int)-delta)); return info; }
                IntPtr wheelTarget=DeepestChild(window,path[0]);
                Post(wheelTarget,0x20Au,new IntPtr(unchecked((long)(short)(-delta*120))),PointMessage(wheelTarget,path[0]));
                return info;
            }
            IntPtr child=system?window:DeepestChild(window,path[0]);
            if(!system) {
                Check(window,identity,geometry,false);
                LastInputWindow=child;
                Post(child,0x200u,IntPtr.Zero,PointMessage(child,path[0]));
                Post(child,0x201u,new IntPtr(1),PointMessage(child,path[0]));
                Post(child,0x200u,new IntPtr(1),PointMessage(child,path[0]));
                Post(child,0x202u,IntPtr.Zero,PointMessage(child,path[0]));
                for(int k=1;k<path.Count;k++) {
                    Check(window,identity,geometry,false);
                    LastInputWindow=child;
                    Post(child,0x200u,new IntPtr(1),PointMessage(child,path[k]));
                    Thread.Sleep(8);
                }
                return info;
            }
            try {
                for(int i=0;i<path.Count;i++) {
                    Check(window,identity,geometry,true); var p=path[i];
                    Console.WriteLine(Json.Serialize(new {cursor=new {x=Num(points[i],"x"),y=Num(points[i],"y")}}));
                    Console.Out.Flush();
                    Move(window,p); if(i==0) {Mouse(2,0,0,0);Down=true;}
                    Thread.Sleep(8);
                }
            } finally { if(Down) { Mouse(4,0,0,0); Down=false; } }
        } else if(action=="type") {
            string text=Str(req,"text"); if(text.Length<1||text.Length>1000) throw new Exception("Text length out of range.");
            if(system) { foreach(char c in text) { Check(window,identity,geometry,true); Key(0,c,4); Key(0,c,6); } }
            else {
                IntPtr input=InputWindow(window);
                foreach(char c in text) {
                    Check(window,identity,geometry,false);
                    if(c=='\r'||c=='\n') { PostKey(input,13,Scan(13),0); PostKey(input,13,Scan(13),2); }
                    else if(c=='\t') { PostKey(input,9,Scan(9),0); PostKey(input,9,Scan(9),2); }
                    else PostChar(input,c);
                }
            }
        } else if(action=="key") {
            string name=Str(req,"key"); bool ctrl=name.StartsWith("Ctrl+"); string value=ctrl?name.Substring(5):name;
            var keys=new Dictionary<string,ushort> { {"Enter",13},{"Tab",9},{"Backspace",8},{"Delete",46},{"ArrowUp",38},{"ArrowDown",40},{"ArrowLeft",37},{"ArrowRight",39},{"Home",36},{"End",35},{"PageUp",33},{"PageDown",34},{"Space",32} };
            ushort vk; if(ctrl) { if(value!="A"&&value!="Z"&&value!="Y"&&!(Str(info,"kind")=="browser"&&(value=="L"||value=="T"))) throw new Exception("Shortcut not allowed."); vk=(ushort)value[0]; } else if(!keys.TryGetValue(value,out vk)) throw new Exception("Key not allowed.");
            if(system) { try { if(ctrl) Key(17,0,0); Key(vk,0,0); Key(vk,0,2); } finally { if(ctrl) Key(17,0,2); } }
            else {
                IntPtr input=InputWindow(window);
                Check(window,identity,geometry,false);
                if(!ctrl&&name=="Enter") { PostChar(input,'\r'); return info; }
                if(!ctrl&&name=="Backspace") { PostChar(input,'\b'); return info; }
                if(ctrl) PostKey(input,17,Scan(17),0);
                ushort scan=Scan(vk);
                if(ctrl) Post(input,0x100u,new IntPtr(vk),new IntPtr((scan<<16)|1));
                else PostKey(input,vk,scan,0);
                PostKey(input,vk,scan,2);
                if(ctrl) PostKey(input,17,Scan(17),2);
            }
        } else throw new Exception("Unknown action.");
        return info;
    }
    static int Main() {
        Console.InputEncoding=new UTF8Encoding(false); Console.OutputEncoding=new UTF8Encoding(false);
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        var lines=new BlockingCollection<string>();
        var reader=new Thread(()=>{try {string line;while((line=Console.ReadLine())!=null) {if(line=="cancel") Cancelled=true; else lines.Add(line);}}catch {} lines.CompleteAdding();});
        reader.IsBackground=true; reader.Start();
        string next;
        try {
            if(!lines.TryTake(out next,8000)) throw new Exception("Invalid request.");
        } catch(Exception error) { Console.WriteLine(Json.Serialize(new {ok=false,error=error.Message,code="FAILED"})); return 1; }
        while(true) {
            if(next.Length>100000) { Console.WriteLine(Json.Serialize(new {ok=false,error="Invalid request.",code="FAILED"})); Console.Out.Flush(); if(!lines.TryTake(out next,30000)) return 0; continue; }
            Dictionary<string,object> request=null; string failure=null;
            try {
                request=Json.Deserialize<Dictionary<string,object>>(next);
                if(request==null) throw new Exception("Invalid request.");
                if(request.ContainsKey("excludedProcessId")) ExcludedProcessId=Convert.ToInt32(request["excludedProcessId"]);
                Cancelled=false; Down=false;
                Deadline=DateTime.UtcNow.AddSeconds(8);
                var result=Run(request);
                Console.WriteLine(Json.Serialize(new {ok=true,result=result}));
            } catch(Exception error) {
                failure=error is WindowBusyException?"WINDOW_BUSY":"FAILED";
                Console.WriteLine(Json.Serialize(new {ok=false,error=error.Message,code=failure}));
            } finally { if(Down) {try {Mouse(4,0,0,0);}catch {}} Down=false; }
            Console.Out.Flush();
            if(!lines.TryTake(out next,30000)) return 0;
        }
    }
}
