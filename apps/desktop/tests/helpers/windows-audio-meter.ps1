Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class PiAudioMeter {
  [ComImport,Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface Enumerator {
    [PreserveSig] int EnumAudioEndpoints(int flow,uint state,out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow,int role,out Device device);
  }
  [ComImport,Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface Device {
    [PreserveSig] int Activate(ref Guid iid,uint context,IntPtr parameters,[MarshalAs(UnmanagedType.IUnknown)] out object value);
  }
  [ComImport,Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface Meter { [PreserveSig] int GetPeakValue(out float peak); }
  public static float Measure() {
    object enumerator=null,deviceObject=null,meterObject=null;
    try {
      enumerator=Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")));
      Device device;Marshal.ThrowExceptionForHR(((Enumerator)enumerator).GetDefaultAudioEndpoint(0,1,out device));deviceObject=device;
      Guid iid=new Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064");
      Marshal.ThrowExceptionForHR(device.Activate(ref iid,23,IntPtr.Zero,out meterObject));
      float maximum=0;
      for(int i=0;i<100;i++){float peak;Marshal.ThrowExceptionForHR(((Meter)meterObject).GetPeakValue(out peak));maximum=Math.Max(maximum,peak);Thread.Sleep(10);}
      return maximum;
    } finally {foreach(var value in new[]{meterObject,deviceObject,enumerator})if(value!=null&&Marshal.IsComObject(value))Marshal.ReleaseComObject(value);}
  }
}
'@
[PiAudioMeter]::Measure().ToString([Globalization.CultureInfo]::InvariantCulture)
