# Start a blood-browser CDP server on Windows through WSL 2.
# The native Windows build has no `serve --cdp`; the Linux binary inside WSL does.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File start-cdp.ps1 [-Port 9222] [-Distro name]
param(
    [int]$Port = 9222,
    [string]$Distro = "",
    [string]$Helper = "/usr/local/bin/blood-cdp",
    [switch]$Shared,
    [switch]$NoFirstPage,
    [string]$UserDataDir = "",
    [int]$PageMemoryMb = 0,
    [string[]]$ExtraArgs = @()
)
$ErrorActionPreference = 'Stop'
$wslArgs = @()
if ($Distro) { $wslArgs += @('-d', $Distro) }
$wslArgs += @('--exec', $Helper, 'start', "$Port")
if ($Shared) { $wslArgs += '--shared' }
if ($NoFirstPage) { $wslArgs += '--no-first-page' }
if ($UserDataDir) { $wslArgs += @('--user-data-dir', $UserDataDir) }
if ($PageMemoryMb -gt 0) { $wslArgs += @('--page-memory-mb', "$PageMemoryMb") }
if ($ExtraArgs.Count -gt 0) { $wslArgs += $ExtraArgs }
& wsl.exe @wslArgs
exit $LASTEXITCODE
