# Stop blood-browser CDP server(s) started by start-cdp.ps1.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File stop-cdp.ps1 [-Port 9222] [-All] [-Distro name]
param(
    [int]$Port = 9222,
    [switch]$All,
    [string]$Distro = "",
    [string]$Helper = "/usr/local/bin/blood-cdp"
)
$wslArgs = @()
if ($Distro) { $wslArgs += @('-d', $Distro) }
if ($All) { $wslArgs += @('--exec', $Helper, 'stopall') }
else { $wslArgs += @('--exec', $Helper, 'stop', "$Port") }
& wsl.exe @wslArgs
exit $LASTEXITCODE
