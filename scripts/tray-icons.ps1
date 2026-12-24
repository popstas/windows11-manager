<#
.SYNOPSIS
  List tray icons of the classic taskbar (Windows 10 or ExplorerPatcher), dead
  ones included: an icon whose window is gone is what a killed app leaves behind.

.DESCRIPTION
  Reads the two notification toolbars of explorer. Prints the icons matching
  -Match (regex over process name and tooltip) and every dead one.
  -Screenshot opens the overflow flyout first, saves it as a picture and closes
  it. It waits up to 90 s for 30 s without input and only counts if there were none.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\tray-icons.ps1 -Match ccfzf
#>
param(
  [string]$Match = '.',
  [string]$Screenshot,
  [string]$ResultFile  # set by the script itself: run inside the desktop session
)
. "$PSScriptRoot\desktop-task.ps1"
[Console]::OutputEncoding = [Text.Encoding]::UTF8

if (-not $ResultFile) {
  # The regex goes through a file: quoting it into a task command line is not worth it.
  $matchFile = Join-Path $env:TEMP "w11m-tray-icons-$PID.match"
  Set-Content -Encoding UTF8 $matchFile $Match
  $a = "-Match `"@$matchFile`""
  if ($Screenshot) { $a += " -Screenshot `"$Screenshot`"" }
  try { Invoke-DesktopScript 'w11m-tray-icons' $PSCommandPath $a 120 }
  finally { Remove-Item $matchFile -ErrorAction SilentlyContinue }
  exit 0
}
if ($Match.StartsWith('@')) { $Match = Get-Content -Encoding UTF8 $Match.Substring(1) }

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class W11mTrayList {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUT { public uint size; public uint time; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowW(string c, string n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowExW(IntPtr p, IntPtr a, string c, string n);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc p, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUT i);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr VirtualAllocEx(IntPtr p, IntPtr a, IntPtr size, uint type, uint protect);
  [DllImport("kernel32.dll")] static extern bool VirtualFreeEx(IntPtr p, IntPtr a, IntPtr size, uint type);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr p, IntPtr a, byte[] buf, IntPtr size, out IntPtr read);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  public static uint IdleMs() {
    var i = new LASTINPUT(); i.size = 8; GetLastInputInfo(ref i);
    return (uint)Environment.TickCount - i.time;
  }
  static IntPtr[] Toolbars(IntPtr parent) {
    var res = new List<IntPtr>();
    if (parent != IntPtr.Zero) EnumChildWindows(parent, delegate(IntPtr h, IntPtr l) {
      var c = new StringBuilder(64); GetClassNameW(h, c, 64);
      if (c.ToString() == "ToolbarWindow32") res.Add(h);
      return true;
    }, IntPtr.Zero);
    return res.ToArray();
  }
  static byte[] Read(IntPtr proc, IntPtr at, int size) {
    var buf = new byte[size]; IntPtr n; ReadProcessMemory(proc, at, buf, (IntPtr)size, out n); return buf;
  }
  static void Add(List<string> res, string where, IntPtr bar) {
    uint explorer; GetWindowThreadProcessId(bar, out explorer);
    IntPtr proc = OpenProcess(0x8 | 0x10 | 0x20, false, explorer);
    IntPtr mem = VirtualAllocEx(proc, IntPtr.Zero, (IntPtr)4096, 0x3000, 0x4);
    if (mem == IntPtr.Zero) throw new Exception("cannot read explorer memory");
    try {
      int count = (int)SendMessageW(bar, 0x418, IntPtr.Zero, IntPtr.Zero);  // TB_BUTTONCOUNT
      for (int i = 0; i < count; i++) {
        SendMessageW(bar, 0x417, (IntPtr)i, mem);                           // TB_GETBUTTON
        byte[] b = Read(proc, mem, 32);
        int command = BitConverter.ToInt32(b, 4);
        bool hidden = (b[8] & 0x8) != 0;
        byte[] d = Read(proc, (IntPtr)BitConverter.ToInt64(b, 16), 16);     // TRAYDATA: hwnd, uID
        IntPtr owner = (IntPtr)BitConverter.ToInt64(d, 0);
        int chars = (int)SendMessageW(bar, 0x44B, (IntPtr)command, mem);    // TB_GETBUTTONTEXTW
        string tip = chars > 0 && chars < 2000 ? Encoding.Unicode.GetString(Read(proc, mem, chars * 2)) : "";
        bool alive = IsWindow(owner);
        string name = "";
        if (alive) { uint pid; GetWindowThreadProcessId(owner, out pid); try { name = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { } }
        res.Add(where + " alive=" + alive + " hidden=" + hidden + " uid=" + BitConverter.ToUInt32(d, 8) + " hwnd=" + owner.ToInt64() + " proc=" + name + " tip=" + tip.Replace("\r", " ").Replace("\n", " "));
      }
    } finally { VirtualFreeEx(proc, mem, IntPtr.Zero, 0x8000); CloseHandle(proc); }
  }
  public static string[] List() {
    var res = new List<string>();
    IntPtr notify = FindWindowExW(FindWindowW("Shell_TrayWnd", null), IntPtr.Zero, "TrayNotifyWnd", null);
    foreach (var bar in Toolbars(notify)) Add(res, "panel   ", bar);
    foreach (var bar in Toolbars(FindWindowW("NotifyIconOverflowWindow", null))) Add(res, "overflow", bar);
    return res.ToArray();
  }
}
'@

$out = try {
  [void][W11mTrayList]::SetProcessDPIAware()
  $overflow = [W11mTrayList]::FindWindowW('NotifyIconOverflowWindow', $null)
  if ($overflow -eq [IntPtr]::Zero) { throw 'no classic tray overflow window (stock Windows 11 taskbar?)' }
  if ($Screenshot) {
    $end = (Get-Date).AddSeconds(90)
    while ([W11mTrayList]::IdleMs() -lt 30000 -and (Get-Date) -lt $end) { Start-Sleep -Seconds 1 }
    if ([W11mTrayList]::IdleMs() -lt 30000) {
      "overflow not opened: no 30 s without input"  # the icons are still counted
      $Screenshot = ''
    }
  }
  if ($Screenshot) {
    $tray = [W11mTrayList]::FindWindowW('Shell_TrayWnd', $null)
    $notify = [W11mTrayList]::FindWindowExW($tray, [IntPtr]::Zero, 'TrayNotifyWnd', $null)
    $chevron = [W11mTrayList]::FindWindowExW($notify, [IntPtr]::Zero, 'Button', $null)
    # BM_CLICK: opens the flyout without moving the mouse, which would sweep the dead icons away.
    [void][W11mTrayList]::PostMessageW($chevron, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 800
  }
  try {
    $icons = @([W11mTrayList]::List())
    if ($Screenshot) {
      "overflow open=$([W11mTrayList]::IsWindowVisible($overflow))"
      $r = New-Object W11mTrayList+RECT
      [void][W11mTrayList]::GetWindowRect($overflow, [ref]$r)
      Add-Type -AssemblyName System.Drawing
      $bmp = New-Object System.Drawing.Bitmap(($r.r - $r.l), ($r.b - $r.t))
      [System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen($r.l, $r.t, 0, 0, $bmp.Size)
      $bmp.Save($Screenshot)
      "screenshot $Screenshot"
    }
  } finally {
    if ($Screenshot -and [W11mTrayList]::IsWindowVisible($overflow)) {
      [void][W11mTrayList]::PostMessageW($chevron, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero)
    }
  }
  $hit = @($icons | Where-Object { ($_ -replace '^.*? proc=', '') -match $Match })
  $dead = @($icons | Where-Object { $_ -match ' alive=False ' })
  $icons | Where-Object { $hit -contains $_ -or $dead -contains $_ }
  "matched=$($hit.Count) dead=$($dead.Count) total=$($icons.Count)"
} catch { "error: $_" }
Write-Result $ResultFile $out
