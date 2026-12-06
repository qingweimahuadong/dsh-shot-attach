<#
  dsh-shot-attach - native screen capture for Windows.

  Modes:
    region      freeze the virtual screen, let the user drag a rectangle
    fullscreen  capture the whole virtual screen

  Writes one JSON object to -ResultFile and to stdout:
    { ok:true,  imagePath, width, height, mode, elapsedMs }
    { ok:false, error:{ code, message } }

  Error codes: cancelled, capture-failed, bad-output, save-failed.
  This script is intentionally ASCII-only: localized messages live in the Host.
#>
param(
  [ValidateSet('region', 'fullscreen')]
  [string]$Mode = 'region',
  [string]$OutFile = '',
  [string]$ResultFile = '',
  [switch]$HideApp,
  [switch]$FocusApp,
  [int]$ParentPid = 0,
  [int]$HideDelayMs = 220,
  [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$win32Source = @'
using System;
using System.Runtime.InteropServices;
public static class ShotWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
}
'@
Add-Type -TypeDefinition $win32Source

# Per-monitor-v2 on Windows 10 1703+, system-aware on older builds.
try { [void][ShotWin32]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { }
try { [void][ShotWin32]::SetProcessDPIAware() } catch { }

$script:shot = $null
$script:dim = $null
$script:selection = $null
$script:startPoint = $null
$script:selecting = $false
$script:cancelled = $false
$script:minimized = New-Object System.Collections.Generic.List[System.IntPtr]
$script:appPath = ''
$script:targets = New-Object System.Collections.Generic.List[System.IntPtr]
$script:stopwatch = [System.Diagnostics.Stopwatch]::StartNew()

function Write-Result([hashtable]$Value) {
  $json = $Value | ConvertTo-Json -Compress -Depth 6
  if ($ResultFile -ne '') {
    [System.IO.File]::WriteAllText($ResultFile, $json, (New-Object System.Text.UTF8Encoding($false)))
  }
  Write-Output $json
}

function Fail([string]$Code, [string]$Message) {
  Write-Result @{ ok = $false; error = @{ code = $Code; message = $Message }; elapsedMs = $script:stopwatch.ElapsedMilliseconds }
  exit 1
}

function Restore-AppWindows {
  foreach ($handle in $script:minimized) {
    try { [void][ShotWin32]::ShowWindow($handle, 9) } catch { }
  }
  $script:minimized.Clear()
}

# Bring the DSH window back to the foreground so the composer is ready.
function Focus-AppWindow {
  Find-AppWindows
  foreach ($handle in $script:targets) {
    if (-not [ShotWin32]::IsWindowVisible($handle)) { continue }
    try {
      [void][ShotWin32]::ShowWindow($handle, 9)
      [void][ShotWin32]::SetForegroundWindow($handle)
    } catch { }
    break
  }
}

# Top-level visible windows owned by the same executable as the DSH desktop app.
function Find-AppWindows {
  $script:targets.Clear()
  if ($ParentPid -le 0) { return }
  try {
    $app = Get-Process -Id $ParentPid -ErrorAction Stop
    if ($null -ne $app.Path -and $app.Path -ne '') { $script:appPath = $app.Path }
  } catch { return }
  if ($script:appPath -eq '') { return }

  $callback = [ShotWin32+EnumWindowsProc]{
    param([System.IntPtr]$hWnd, [System.IntPtr]$lParam)
    try {
      if (-not [ShotWin32]::IsWindowVisible($hWnd)) { return $true }
      if ([ShotWin32]::GetWindowTextLength($hWnd) -eq 0) { return $true }
      $ownerPid = [uint32]0
      [void][ShotWin32]::GetWindowThreadProcessId($hWnd, [ref]$ownerPid)
      if ($ownerPid -eq 0) { return $true }
      $owner = Get-Process -Id $ownerPid -ErrorAction Stop
      if ($null -eq $owner.Path -or $owner.Path -ne $script:appPath) { return $true }
      $script:targets.Add($hWnd) | Out-Null
    } catch { }
    return $true
  }
  [void][ShotWin32]::EnumWindows($callback, [System.IntPtr]::Zero)
}

function Hide-AppWindows {
  Find-AppWindows
  foreach ($handle in $script:targets) {
    if ([ShotWin32]::IsIconic($handle)) { continue }
    $script:minimized.Add($handle) | Out-Null
    [void][ShotWin32]::ShowWindow($handle, 6)
  }
  if ($script:minimized.Count -gt 0 -and $HideDelayMs -gt 0) { Start-Sleep -Milliseconds $HideDelayMs }
}

function New-DimmedBitmap([System.Drawing.Bitmap]$Source, [float]$Factor) {
  $out = New-Object System.Drawing.Bitmap($Source.Width, $Source.Height)
  $graphics = [System.Drawing.Graphics]::FromImage($out)
  $matrix = New-Object System.Drawing.Imaging.ColorMatrix
  $matrix.Matrix00 = $Factor
  $matrix.Matrix11 = $Factor
  $matrix.Matrix22 = $Factor
  $matrix.Matrix33 = 1.0
  $matrix.Matrix44 = 1.0
  $attributes = New-Object System.Drawing.Imaging.ImageAttributes
  $attributes.SetColorMatrix($matrix)
  $rect = [System.Drawing.Rectangle]::new(0, 0, $Source.Width, $Source.Height)
  $graphics.DrawImage($Source, $rect, 0, 0, $Source.Width, $Source.Height, [System.Drawing.GraphicsUnit]::Pixel, $attributes)
  $graphics.Dispose()
  $attributes.Dispose()
  return $out
}

try {
  if ($OutFile -eq '') { Fail 'bad-output' 'OutFile is required' }

  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { Fail 'capture-failed' 'Virtual screen has no usable size' }

  if ($HideApp -and -not $SelfTest) { Hide-AppWindows }

  $script:shot = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
  $captureGraphics = [System.Drawing.Graphics]::FromImage($script:shot)
  $captureGraphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
  $captureGraphics.Dispose()

  if ($SelfTest -or $Mode -eq 'fullscreen') {
    $script:shot.Save($OutFile, [System.Drawing.Imaging.ImageFormat]::Png)
    Restore-AppWindows
    if ($FocusApp) { Focus-AppWindow }
    Write-Result @{
      ok = $true
      imagePath = $OutFile
      width = $script:shot.Width
      height = $script:shot.Height
      mode = $(if ($SelfTest) { 'selftest' } else { $Mode })
      elapsedMs = $script:stopwatch.ElapsedMilliseconds
    }
    $script:shot.Dispose()
    exit 0
  }

  $script:dim = New-DimmedBitmap $script:shot 0.55

  $form = New-Object System.Windows.Forms.Form
  $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
  $form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
  $form.Bounds = [System.Drawing.Rectangle]::new($bounds.X, $bounds.Y, $bounds.Width, $bounds.Height)
  $form.TopMost = $true
  $form.ShowInTaskbar = $false
  $form.KeyPreview = $true
  $form.BackColor = [System.Drawing.Color]::Black
  $form.Cursor = [System.Windows.Forms.Cursors]::Cross
  $form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::None
  try {
    $doubleBuffered = $form.GetType().GetProperty('DoubleBuffered', [System.Reflection.BindingFlags]'Instance,NonPublic')
    if ($null -ne $doubleBuffered) { $doubleBuffered.SetValue($form, $true, $null) }
  } catch { }

  $form.Add_Paint({
    param($sender, $eventArgs)
    $graphics = $eventArgs.Graphics
    $graphics.DrawImageUnscaled($script:dim, 0, 0)
    $rect = $script:selection
    if ($null -ne $rect -and $rect.Width -gt 0 -and $rect.Height -gt 0) {
      $graphics.DrawImage($script:shot, $rect, $rect, [System.Drawing.GraphicsUnit]::Pixel)
      $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 77, 107, 254), 2)
      $graphics.DrawRectangle($pen, $rect)
      $pen.Dispose()
      $label = '' + $rect.Width + ' x ' + $rect.Height
      $font = New-Object System.Drawing.Font('Segoe UI', 10)
      $size = $graphics.MeasureString($label, $font)
      $left = [Math]::Min($rect.X + $rect.Width + 8, $script:dim.Width - $size.Width - 8)
      $top = [Math]::Min($rect.Y + $rect.Height + 8, $script:dim.Height - $size.Height - 8)
      if ($left -lt 0) { $left = 0 }
      if ($top -lt 0) { $top = 0 }
      $brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(220, 20, 24, 32))
      $graphics.FillRectangle($brush, $left, $top, $size.Width + 8, $size.Height + 4)
      $graphics.DrawString($label, $font, [System.Drawing.Brushes]::White, $left + 4, $top + 2)
      $brush.Dispose()
      $font.Dispose()
    }
  })

  $form.Add_MouseDown({
    param($sender, $eventArgs)
    if ($eventArgs.Button -eq [System.Windows.Forms.MouseButtons]::Right) {
      $script:cancelled = $true
      $sender.Close()
      return
    }
    if ($eventArgs.Button -ne [System.Windows.Forms.MouseButtons]::Left) { return }
    $script:startPoint = [System.Drawing.Point]::new($eventArgs.X, $eventArgs.Y)
    $script:selecting = $true
    $script:selection = [System.Drawing.Rectangle]::new($eventArgs.X, $eventArgs.Y, 0, 0)
  })

  $form.Add_MouseMove({
    param($sender, $eventArgs)
    if (-not $script:selecting) { return }
    $x1 = [Math]::Min($script:startPoint.X, $eventArgs.X)
    $y1 = [Math]::Min($script:startPoint.Y, $eventArgs.Y)
    $x2 = [Math]::Max($script:startPoint.X, $eventArgs.X)
    $y2 = [Math]::Max($script:startPoint.Y, $eventArgs.Y)
    $script:selection = [System.Drawing.Rectangle]::new($x1, $y1, ($x2 - $x1), ($y2 - $y1))
    $sender.Invalidate()
  })

  $form.Add_MouseUp({
    param($sender, $eventArgs)
    if (-not $script:selecting) { return }
    $script:selecting = $false
    if ($null -eq $script:selection -or $script:selection.Width -lt 4 -or $script:selection.Height -lt 4) {
      $script:selection = $null
      $sender.Invalidate()
      return
    }
    $sender.Close()
  })

  $form.Add_MouseDoubleClick({
    param($sender, $eventArgs)
    $script:selection = [System.Drawing.Rectangle]::new(0, 0, $script:shot.Width, $script:shot.Height)
    $script:selecting = $false
    $sender.Close()
  })

  $form.Add_KeyDown({
    param($sender, $eventArgs)
    if ($eventArgs.KeyCode -eq [System.Windows.Forms.Keys]::Escape) {
      $script:cancelled = $true
      $sender.Close()
    }
  })

  $form.Add_Shown({
    param($sender, $eventArgs)
    [void][ShotWin32]::SetForegroundWindow($sender.Handle)
    $sender.Activate()
  })

  [void]$form.ShowDialog()
  $form.Dispose()

  if ($script:cancelled -or $null -eq $script:selection -or $script:selection.Width -lt 4 -or $script:selection.Height -lt 4) {
    Restore-AppWindows
    $script:shot.Dispose()
    if ($null -ne $script:dim) { $script:dim.Dispose() }
    Write-Result @{ ok = $false; error = @{ code = 'cancelled'; message = 'Capture cancelled' }; cancelled = $true; elapsedMs = $script:stopwatch.ElapsedMilliseconds }
    exit 0
  }

  $rect = $script:selection
  $boundsRect = [System.Drawing.Rectangle]::new(0, 0, $script:shot.Width, $script:shot.Height)
  $rect.Intersect($boundsRect)
  $crop = $script:shot.Clone($rect, $script:shot.PixelFormat)
  $crop.Save($OutFile, [System.Drawing.Imaging.ImageFormat]::Png)
  $width = $crop.Width
  $height = $crop.Height
  $crop.Dispose()

  $script:shot.Dispose()
  if ($null -ne $script:dim) { $script:dim.Dispose() }
  Restore-AppWindows
  if ($FocusApp) { Focus-AppWindow }

  Write-Result @{
    ok = $true
    imagePath = $OutFile
    width = $width
    height = $height
    mode = 'region'
    elapsedMs = $script:stopwatch.ElapsedMilliseconds
  }
  exit 0
} catch {
  Restore-AppWindows
  $message = ''
  if ($null -ne $_.Exception) { $message = $_.Exception.Message }
  Fail 'capture-failed' $message
}
