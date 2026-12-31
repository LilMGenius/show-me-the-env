# Runs one command on a private desktop nobody sees (CreateDesktop), so a test can open the product's real windows without one appearing on
# the screen of whoever uses this machine. Every program the command starts stays on that desktop, which is never switched to.
#   hidden-desktop.ps1 -CommandLine '"C:\path\node.exe" "C:\path\script.mjs"' -Seconds 60
# Its exit code is the command's; 124 means the command was ended at the deadline. The command writes its own output to files.
param([Parameter(Mandatory)][string]$CommandLine, [int]$Seconds = 60)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.ComponentModel;
public static class HiddenDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup { public int cb; public string reserved, desktop, title; public int x, y, w, h, cx, cy, fill, flags; public short show, reserved2; public IntPtr more, input, output, error; }
  [StructLayout(LayoutKind.Sequential)] struct Started { public IntPtr process, thread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public long processTime, jobTime; public int flags; public UIntPtr min, max; public int active; public UIntPtr affinity; public int priority, scheduling; public ulong a, b, c, d, e, f; public UIntPtr g, h, i, j; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string file, string line, IntPtr p, IntPtr t, bool inherit, uint flags, IntPtr env, string folder, ref Startup startup, out Started started);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr security, IntPtr name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int length);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  public static int Run(string line, int seconds) {
    string name = "agenv-test-" + Guid.NewGuid().ToString("N");
    IntPtr desktop = CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (desktop == IntPtr.Zero) throw new Win32Exception();
    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    try {
      // The job ends everything the command started when this program does, so no window is left waiting on a desktop nobody can reach.
      var limits = new Limits { flags = 0x2000 };
      if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))) throw new Win32Exception();
      var startup = new Startup { desktop = "winsta0\\" + name }; startup.cb = Marshal.SizeOf(startup);
      Started started;
      if (!CreateProcessW(null, line, IntPtr.Zero, IntPtr.Zero, false, 0x08000004, IntPtr.Zero, null, ref startup, out started)) throw new Win32Exception();
      if (!AssignProcessToJobObject(job, started.process)) throw new Win32Exception();
      ResumeThread(started.thread);
      int code = 124;
      if (WaitForSingleObject(started.process, (uint)seconds * 1000) == 0) GetExitCodeProcess(started.process, out code);
      CloseHandle(started.thread); CloseHandle(started.process);
      return code;
    } finally { CloseHandle(job); CloseDesktop(desktop); }
  }
}
'@
exit [HiddenDesktop]::Run($CommandLine, $Seconds)
