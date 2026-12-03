# TraceAttention foreground sampler (Windows).
# Long-running helper: prints one JSON line per sample to stdout:
#   {"pid":1234,"process":"chrome","title":"...","titleB64":"..."}
# title is also provided base64(UTF-8) so the parent never depends on the
# console code page for Chinese captions.
# Only the foreground window handle, owning process and caption are read.
# No screenshot, no keystrokes, no window content. The parent kills this
# process when monitoring is paused.
param([int]$IntervalMs = 2000, [switch]$Once, [long]$ReturnWindow, [uint32]$ReturnProcess, [string]$ReturnStarted, [uint32]$HostProcess)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class TraceAttentionForegroundWindow {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int maxCount);
}
'@

if ($ReturnWindow -gt 0) {
    $target = [IntPtr]$ReturnWindow
    [uint32]$owner = 0
    [void][TraceAttentionForegroundWindow]::GetWindowThreadProcessId($target, [ref]$owner)
    $process = Get-Process -Id $ReturnProcess -ErrorAction SilentlyContinue
    if ($owner -eq $ReturnProcess -and $process -and $process.StartTime.ToUniversalTime().Ticks.ToString() -eq $ReturnStarted) {
        $front = [TraceAttentionForegroundWindow]::GetForegroundWindow()
        [uint32]$frontOwner = 0
        [void][TraceAttentionForegroundWindow]::GetWindowThreadProcessId($front, [ref]$frontOwner)
        if ($front -eq $target) { Write-Output 'ok'; return }
        if ($frontOwner -ne $HostProcess) { Write-Output 'unavailable'; return }
        if ([TraceAttentionForegroundWindow]::SetForegroundWindow($target)) { Write-Output 'ok'; return }
    }
    Write-Output 'unavailable'
    return
}

if ($IntervalMs -lt 500) { $IntervalMs = 500 }

while ($true) {
    $handle = [TraceAttentionForegroundWindow]::GetForegroundWindow()
    $processId = 0
    $title = ''
    if ($handle -ne [IntPtr]::Zero) {
        [uint32]$processId = 0
        [void][TraceAttentionForegroundWindow]::GetWindowThreadProcessId($handle, [ref]$processId)
        $buffer = New-Object System.Text.StringBuilder 512
        $length = [TraceAttentionForegroundWindow]::GetWindowTextW($handle, $buffer, $buffer.Capacity)
        if ($length -gt 0) { $title = $buffer.ToString(0, $length) }
    }
    $processName = ''
    if ($processId -gt 0) {
        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($process) { $processName = $process.ProcessName }
    }
    $titleB64 = ''
    if ($title.Length -gt 0) {
        $titleBytes = [System.Text.Encoding]::UTF8.GetBytes($title)
        $titleB64 = [Convert]::ToBase64String($titleBytes)
    }
    $record = @{ pid = [int]$processId; process = $processName; title = $title; titleB64 = $titleB64 }
    if ($Once -and $processId -gt 0 -and $process -and $process.StartTime) {
        $record.handle = $handle.ToInt64().ToString()
        $record.started = $process.StartTime.ToUniversalTime().Ticks.ToString()
    }
    $payload = $record | ConvertTo-Json -Compress
    Write-Output $payload
    [Console]::Out.Flush()
    if ($Once) { break }
    Start-Sleep -Milliseconds $IntervalMs
}
