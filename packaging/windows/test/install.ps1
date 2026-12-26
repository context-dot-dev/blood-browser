# Offline install, replacement and corrupted asset checks against the actual release PE.
param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot '..\..\..\install.ps1'
$root = Join-Path $env:TEMP ([guid]::NewGuid().ToString('N'))
$dest = Join-Path $root 'Windows & npm'
$bin = Join-Path $dest 'blood-browser.exe'
$asset = 'blood-browser-windows-x64.exe'
$expected = (Get-FileHash -LiteralPath $Exe).Hash
[IO.Directory]::CreateDirectory($root) | Out-Null
try {
    Copy-Item -LiteralPath $Exe -Destination (Join-Path $root $asset)
    Set-Content -LiteralPath (Join-Path $root 'NOTICES.txt') -Value 'Test notices'
    $sums = foreach ($file in @($asset, 'NOTICES.txt')) {
        $hash = (Get-FileHash -LiteralPath (Join-Path $root $file)).Hash.ToLowerInvariant()
        "$hash  $file"
    }
    $sums | Set-Content -LiteralPath (Join-Path $root 'SHA256SUMS')
    & $installer -InstallDir $dest -FromDirectory $root
    & $installer -InstallDir $dest -FromDirectory $root
    if ((Get-FileHash -LiteralPath $bin).Hash -ne $expected) { throw 'Wrong installed binary' }
    Set-Content -LiteralPath (Join-Path $root $asset) -Value 'corrupt'
    try {
        & $installer -InstallDir $dest -FromDirectory $root
        throw 'Installed an unverified executable'
    } catch {
        if ($_.Exception.Message -notlike 'SHA-256 mismatch*') { throw }
    }
    if ((Get-FileHash -LiteralPath $bin).Hash -ne $expected) { throw 'Update damaged the old installation' }
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
