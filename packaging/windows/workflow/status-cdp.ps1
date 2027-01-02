# Show which blood-browser CDP ports are listening on this machine.
param([int[]]$Ports = @(9222, 9223, 9224, 9225, 9226, 9227))
foreach ($p in $Ports) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$p/json/version" -TimeoutSec 2
        $v = $r.Content | ConvertFrom-Json
        Write-Output "port $p : UP ($($v.Browser))"
    } catch {
        Write-Output "port $p : down"
    }
}
