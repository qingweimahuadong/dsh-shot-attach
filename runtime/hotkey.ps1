<#
  dsh-shot-attach - resident global-hotkey listener for Windows.

  Registers one system-wide hotkey with RegisterHotKey and appends a line to
  <WorkDir>\hotkey-events.jsonl every time it fires. The Host polls that file
  and pushes the event to the open browser page, which then starts the capture.

  A file mailbox (instead of HTTP) keeps this helper free of ports, tokens and
  origin rules: it only needs write access to its own work directory.

  Status: <WorkDir>\listener.json
    { "registered": true|false, "hotkey": "...", "pid": n, "at": n, "error": "..." }

  Exit codes: 0 stopped, 3 bad hotkey, 4 combination already taken.
  ASCII-only on purpose; localized text lives in the Host.
#>
param(
  [string]$Hotkey = 'Ctrl+Alt+S',
  [string]$WorkDir = '',
  [int]$ParentPid = 0
)

$ErrorActionPreference = 'Stop'

if ($WorkDir -eq '') {
  Write-Error 'WorkDir is required'
  exit 3
}
if (-not (Test-Path -LiteralPath $WorkDir)) {
  New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null
}
$statusFile = Join-Path $WorkDir 'listener.json'
$eventsFile = Join-Path $WorkDir 'hotkey-events.jsonl'
$stopFile = Join-Path $WorkDir 'hotkey.stop'

function Write-Status([bool]$Registered, [string]$Error) {
  $payload = @{
    registered = $Registered
    hotkey = $Hotkey
    pid = $PID
    at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  }
  if ($Error -ne '') { $payload.error = $Error }
  $json = $payload | ConvertTo-Json -Compress -Depth 4
  [System.IO.File]::WriteAllText($statusFile, $json, (New-Object System.Text.UTF8Encoding($false)))
  Write-Output $json
}

$modifiers = 0
$virtualKey = 0
foreach ($part in ($Hotkey -split '\+')) {
  $token = $part.Trim()
  if ($token -eq '') { continue }
  if ($token -match '^(Ctrl|Control)$') { $modifiers = $modifiers -bor 0x0002; continue }
  if ($token -match '^Alt$') { $modifiers = $modifiers -bor 0x0001; continue }
  if ($token -match '^Shift$') { $modifiers = $modifiers -bor 0x0004; continue }
  if ($token -match '^(Win|Meta)$') { $modifiers = $modifiers -bor 0x0008; continue }
  if ($token -match '^[A-Za-z]$') { $virtualKey = [int][char]$token.ToUpperInvariant(); continue }
  if ($token -match '^[0-9]$') { $virtualKey = [int][char]$token; continue }
  if ($token -match '^F([1-9]|1[0-9]|2[0-4])$') { $virtualKey = 0x70 + ([int]$token.Substring(1)) - 1; continue }
  $virtualKey = 0
}

if ($modifiers -eq 0 -or $virtualKey -eq 0) {
  Write-Status $false 'bad-hotkey'
  exit 3
}

$apiSource = @'
using System;
using System.Runtime.InteropServices;
public static class HotkeyApi {
  [StructLayout(LayoutKind.Sequential)]
  public struct MSG {
    public IntPtr hwnd;
    public uint message;
    public IntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public int ptX;
    public int ptY;
  }
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool UnregisterHotKey(IntPtr hWnd, int id);
  [DllImport("user32.dll")]
  public static extern bool PeekMessage(ref MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);
  [DllImport("user32.dll")]
  public static extern bool TranslateMessage(ref MSG lpMsg);
  [DllImport("user32.dll")]
  public static extern IntPtr DispatchMessage(ref MSG lpMsg);
  [DllImport("user32.dll")]
  public static extern uint MsgWaitForMultipleObjects(uint nCount, IntPtr pHandles, bool bWaitAll, uint dwMilliseconds, uint dwWakeMask);
}
'@
Add-Type -TypeDefinition $apiSource

$registered = [HotkeyApi]::RegisterHotKey([IntPtr]::Zero, 1, [uint32]$modifiers, [uint32]$virtualKey)
if (-not $registered) {
  $code = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
  Write-Status $false ('hotkey-taken:' + $code)
  exit 4
}

Write-Status $true ''

try {
  while ($true) {
    $wait = [HotkeyApi]::MsgWaitForMultipleObjects(0, [IntPtr]::Zero, $false, 1500, 0x04FF)
    if ($wait -eq 0xFFFFFFFF) { break }

    $message = New-Object HotkeyApi+MSG
    while ([HotkeyApi]::PeekMessage([ref]$message, [IntPtr]::Zero, 0, 0, 1)) {
      if ($message.message -eq 0x0312) {
        $line = '{"at":' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + ',"hotkey":"' + $Hotkey + '"}' + "`n"
        try { [System.IO.File]::AppendAllText($eventsFile, $line) } catch { }
      }
      [void][HotkeyApi]::TranslateMessage([ref]$message)
      [void][HotkeyApi]::DispatchMessage([ref]$message)
    }

    if (Test-Path -LiteralPath $stopFile) { break }
    if ($ParentPid -gt 0) {
      $parent = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
      if ($null -eq $parent) { break }
    }
  }
} finally {
  [void][HotkeyApi]::UnregisterHotKey([IntPtr]::Zero, 1)
  Write-Status $false 'stopped'
}

exit 0
