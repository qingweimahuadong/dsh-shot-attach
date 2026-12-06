<#
  Development test for the native region overlay.

  Starts a real region capture, waits for the frozen overlay to appear, then
  injects a left-button drag with the real cursor and checks the cropped PNG.
  This moves the mouse and briefly covers the screen: run it when that is fine.

  Usage (from the plugin directory):
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\test-region.ps1

  Exit code 0 when the crop matches the injected rectangle (within tolerance).
#>
param(
  [int]$FromX = 300,
  [int]$FromY = 250,
  [int]$ToX = 900,
  [int]$ToY = 700,
  [int]$StartDelayMs = 4000
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $PSCommandPath
$root = Split-Path -Parent $here
$out = Join-Path $env:TEMP 'dsa-region-test.png'
$res = Join-Path $env:TEMP 'dsa-region-test.json'
Remove-Item $out, $res -Force -ErrorAction SilentlyContinue

$inject = @'
using System;
using System.Runtime.InteropServices;
public static class MouseInject {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public const uint LEFTDOWN = 0x0002;
  public const uint LEFTUP = 0x0004;
}
'@
Add-Type -TypeDefinition $inject
# Physical pixels, so the injected rectangle matches the DPI-aware overlay.
try { [void][MouseInject]::SetProcessDPIAware() } catch { }

$args = @(
  '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
  '-File', (Join-Path $root 'runtime\capture.ps1'),
  '-Mode', 'region',
  '-OutFile', $out,
  '-ResultFile', $res,
  '-ParentPid', '0'
)
$process = Start-Process -FilePath 'powershell.exe' -ArgumentList $args -PassThru -WindowStyle Hidden
Start-Sleep -Milliseconds $StartDelayMs

$width = $ToX - $FromX
$height = $ToY - $FromY
[void][MouseInject]::SetCursorPos($FromX, $FromY)
Start-Sleep -Milliseconds 150
[MouseInject]::mouse_event([MouseInject]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
for ($step = 1; $step -le 12; $step++) {
  [void][MouseInject]::SetCursorPos(($FromX + [int]($width * $step / 12)), ($FromY + [int]($height * $step / 12)))
  Start-Sleep -Milliseconds 35
}
[MouseInject]::mouse_event([MouseInject]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero)

if (-not $process.WaitForExit(15000)) {
  try { $process.Kill() } catch { }
  Write-Output 'FAIL capture process did not exit'
  exit 1
}

if (-not (Test-Path -LiteralPath $res)) {
  Write-Output 'FAIL result file missing'
  exit 1
}
$result = Get-Content -LiteralPath $res -Raw | ConvertFrom-Json
Write-Output ('result: ' + (Get-Content -LiteralPath $res -Raw))

if ($result.ok -ne $true) {
  Write-Output 'FAIL capture reported an error'
  exit 1
}
if (-not (Test-Path -LiteralPath $out)) {
  Write-Output 'FAIL png missing'
  exit 1
}

Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Image]::FromFile($out)
$actualWidth = $image.Width
$actualHeight = $image.Height
$image.Dispose()

$tolerance = 4
$widthOk = [Math]::Abs($actualWidth - $width) -le $tolerance
$heightOk = [Math]::Abs($actualHeight - $height) -le $tolerance
Write-Output ("crop: {0}x{1}  expected: {2}x{3}" -f $actualWidth, $actualHeight, $width, $height)
if ($widthOk -and $heightOk) {
  Write-Output 'PASS'
  exit 0
}
Write-Output 'FAIL crop size mismatch'
exit 1
