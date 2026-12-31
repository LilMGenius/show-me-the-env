# Plays the person at one of the product's windows, for a test that runs on the private desktop hidden-desktop.ps1 makes. It refuses to act
# on any other desktop, so a mistake in a test never types into a window someone is looking at.
#   window-person.ps1 -Desktop                                   prints the name of the desktop this runs on
#   window-person.ps1 -Title <title> -Count                      prints how many windows with that title show
#   window-person.ps1 -Title <title> -Typed64 <base64> -Press <key text> [-Picture <png>]   prints what the window showed, as JSON
param([switch]$Desktop, [switch]$Count, [string]$Title, [string]$Typed64, [string]$Press, [string]$Picture)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Collections.Generic; using System.Drawing; using System.Runtime.InteropServices; using System.Text;
public class Part { public IntPtr window; public string kind; public string text; public bool visible; }
public static class Person {
  delegate bool Each(IntPtr window, IntPtr more);
  [StructLayout(LayoutKind.Sequential)] public struct Box { public int left, top, right, bottom; }
  [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(int thread);
  [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr handle, int kind, StringBuilder text, int bytes, out int needed);
  [DllImport("user32.dll")] static extern bool EnumDesktopWindows(IntPtr desktop, Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, Each each, IntPtr more);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr window, int message, IntPtr a, StringBuilder b);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr window, int message, IntPtr a, string b);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, int message, IntPtr a, IntPtr b);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Box box);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, int flags);
  public static string Desktop() { var name = new StringBuilder(256); int needed; GetUserObjectInformationW(GetThreadDesktop(GetCurrentThreadId()), 2, name, 512, out needed); return name.ToString(); }
  static string Kind(IntPtr w) { var s = new StringBuilder(256); GetClassNameW(w, s, 256); return s.ToString(); }
  static string Text(IntPtr w) { var s = new StringBuilder(4096); SendMessageW(w, 0x000D, (IntPtr)4096, s); return s.ToString(); }
  static Part Read(IntPtr w) { return new Part { window = w, kind = Kind(w), text = Text(w), visible = IsWindowVisible(w) }; }
  public static List<Part> Tops() { var found = new List<Part>(); EnumDesktopWindows(GetThreadDesktop(GetCurrentThreadId()), (w, m) => { found.Add(Read(w)); return true; }, IntPtr.Zero); return found; }
  public static List<Part> Inside(IntPtr window) { var found = new List<Part>(); EnumChildWindows(window, (w, m) => { found.Add(Read(w)); return true; }, IntPtr.Zero); return found; }
  public static bool Dots(IntPtr box) { return SendMessageW(box, 0x00D2, IntPtr.Zero, (string)null) != IntPtr.Zero; }
  public static void Type(IntPtr box, string text) { SendMessageW(box, 0x000C, IntPtr.Zero, text); }
  public static void Click(IntPtr key) { PostMessageW(key, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
  public static void Picture(IntPtr window, string file) {
    Box b; GetWindowRect(window, out b);
    using (var bitmap = new Bitmap(b.right - b.left, b.bottom - b.top)) { using (var g = Graphics.FromImage(bitmap)) { IntPtr dc = g.GetHdc(); PrintWindow(window, dc, 2); g.ReleaseHdc(dc); } bitmap.Save(file); }
  }
}
'@
$name = [Person]::Desktop()
if ($Desktop) { $name; exit 0 }
if ($name -notlike 'agenv-test-*') { [Console]::Error.Write('refusing to act on the desktop ' + $name); exit 3 }
if ($Count) { @([Person]::Tops() | Where-Object { $_.text -eq $Title -and $_.visible }).Count; exit 0 }
$top = $null
for ($i = 0; $i -lt 100 -and -not $top; $i++) { Start-Sleep -Milliseconds 100; $top = [Person]::Tops() | Where-Object { $_.text -eq $Title -and $_.visible } | Select-Object -First 1 }
if (-not $top) { [Console]::Error.Write('no window shows the title'); exit 1 }
Start-Sleep -Milliseconds 300
$parts = [Person]::Inside($top.window)
$box = $parts | Where-Object { $_.kind -match 'EDIT' } | Select-Object -First 1
$said = { @([Person]::Inside($top.window) | Where-Object { $_.visible -and $_.text -and $_.kind -notmatch 'EDIT' } | ForEach-Object { $_.text.Replace("`r`n", "`n") }) }
$before = & $said
$dots = [Person]::Dots($box.window)
[Person]::Type($box.window, [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Typed64)))
Start-Sleep -Milliseconds 200
$after = & $said
if ($Picture) { [Person]::Picture($top.window, $Picture) }
[pscustomobject]@{ desktop = $name; before = $before; after = $after; dots = $dots } | ConvertTo-Json -Compress
[Person]::Click(($parts | Where-Object { $_.kind -match 'BUTTON' -and $_.text -eq $Press } | Select-Object -First 1).window)
