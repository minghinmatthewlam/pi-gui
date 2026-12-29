using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

class NativeWindowFixture {
    [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window,int command);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string name,string title);
    [STAThread] static void Main(string[] args) {
        Application.EnableVisualStyles();
        var display=Array.Find(Screen.AllScreens,screen=>!screen.Primary);
        if(display==null) throw new Exception("A secondary display is required.");
        var form=new Form {Text="Pi any-window fixture",StartPosition=FormStartPosition.Manual,Bounds=new Rectangle(display.WorkingArea.X+60,display.WorkingArea.Y+60,700,400)};
        var editor=new TextBox {Multiline=true,Dock=DockStyle.Fill,AccessibleName="Fixture text"};
        form.Controls.Add(editor);
        editor.TextChanged+=(sender,eventArgs)=>File.WriteAllText(args[0],editor.Text);
        form.Shown+=(sender,eventArgs)=> {
            ShowWindow(form.Handle,5);
            var process=System.Diagnostics.Process.GetCurrentProcess();
            Console.WriteLine(new JavaScriptSerializer().Serialize(new {handle=form.Handle.ToInt64().ToString(),identity=process.Id+":"+process.StartTime.ToUniversalTime().Ticks+":"+form.Handle.ToInt64(),child=editor.Handle.ToInt64().ToString(),desktop=GetDesktopWindow().ToInt64().ToString(),shell=GetShellWindow().ToInt64().ToString(),tray=FindWindow("Shell_TrayWnd",null).ToInt64().ToString()}));
            Console.Out.Flush();
            var input=new Thread(()=>{string command;while((command=Console.ReadLine())!=null){var value=command;form.BeginInvoke((Action)(()=>{if(value=="minimize")form.WindowState=FormWindowState.Minimized;else if(value=="exit")form.Close();}));}});
            input.IsBackground=true;input.Start();
        };
        Application.Run(form);
    }
}
