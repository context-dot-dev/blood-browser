# pwsh -NoProfile -File packaging/windows/test/update-linux.ps1
# Exercise the packaged helper without Windows. Replace only the NT ACL
# adapter; the native installer test runs the unmodified script on Windows.
if (!$IsLinux) { throw 'Use Linux pwsh for this fixture' }
$ErrorActionPreference = 'Stop'
$ci = $env:CI
$disabled = $env:BLOOD_BROWSER_NO_UPDATE_NOTIFIER
$root = Join-Path /tmp ([guid]::NewGuid().ToString())
$fixture = Join-Path $root 'fixtures'
[IO.Directory]::CreateDirectory($fixture) | Out-Null
$oldDir=[Environment]::CurrentDirectory
$env:CI=$null
$env:BLOOD_BROWSER_NO_UPDATE_NOTIFIER=$null
try {
    [Environment]::CurrentDirectory=$root
    $checks = [Collections.Generic.List[string]]::new()
    function Invoke-RestMethod([switch]$UseBasicParsing, $TimeoutSec, $Uri) {
        $checks.Add($Uri)
        @{ tag_name='v1.2.3' }
    }
    function Invoke-WebRequest([switch]$UseBasicParsing,$TimeoutSec,$Uri,$OutFile) {
        Copy-Item -LiteralPath (Join-Path $fixture (Split-Path -Leaf $Uri)) -Destination $OutFile
    }
    $asset = 'blood-browser-windows-x64.exe'
    $exe = Join-Path $root 'blood-browser.exe'
    $new = Join-Path $fixture $asset
    $receipt = Join-Path $root '.blood-browser-auto'
    $n = Join-Path $root NOTICES.txt
    Set-Content $exe "#!/bin/sh`necho blood-browser 0.1.1"
    Set-Content $n "old"
    Set-Content $new "#!/bin/sh`necho blood-browser 1.2.3"
    Set-Content (Join-Path $fixture NOTICES.txt) 'new'
    chmod +x $exe $new
    $sums = foreach ($name in $asset,'NOTICES.txt') { "$((Get-FileHash (Join-Path $fixture $name)).Hash)  $name" }
    Set-Content (Join-Path $fixture SHA256SUMS) $sums
    [IO.File]::WriteAllText($receipt,"$((Get-FileHash $exe).Hash) $((Get-FileHash $n).Hash)")
    [IO.File]::SetLastWriteTimeUtc($receipt,[datetime]::UtcNow.AddDays(-2))
    $script = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../../../pkg/app/win_update.blood')
    $script = [regex]::Match($script, '(?s)r##"(.+?)"##').Groups[1].Value
    $script = $script -replace '(?s)\$userSid = .*?function Assert-Managed', 'function Assert-Private($path) {} function Assert-Managed'
    $helper = [scriptblock]::Create($script)
    $env:CI = '1'
    & $helper
    $env:CI = $null
    if ($checks.Count) { throw 'Checked during CI' }
    Add-Content $new 'corrupt'
    try {
        & $helper
        throw 'Accepted corrupt executable'
    } catch {
        if ($_.Exception.Message -ne 'SHA-256 mismatch') { throw }
    }
    & $helper
    if ($checks.Count -ne 1 -or (& $exe version) -ne 'blood-browser 0.1.1') { throw 'Daily claim or preservation failed' }
    [IO.File]::SetLastWriteTimeUtc($receipt,[datetime]::UtcNow.AddDays(-2))
    Set-Content $new "#!/bin/sh`necho blood-browser 1.2.3"
    # Inject a failure after both replacements but before receipt publication.
    $failLate = [scriptblock]::Create($script.Replace('Save-Receipt "$($hashes', 'throw "late failure"; Save-Receipt "$($hashes'))
    try {
        & $failLate
        throw 'Did not exercise rollback'
    } catch {
        if ($_.Exception.Message -ne 'late failure') { throw }
    }
    if ((& $exe version) -ne 'blood-browser 0.1.1' -or (Get-Content $n) -ne 'old') { throw 'Rollback failed' }
    [IO.File]::SetLastWriteTimeUtc($receipt,[datetime]::UtcNow.AddDays(-2))
    & $helper
    if ((& $exe version) -ne 'blood-browser 1.2.3' -or (Get-Content $n) -ne 'new') {throw 'failed update'}
    if ([IO.File]::ReadAllText($receipt) -ne "$((Get-FileHash $exe).Hash) $((Get-FileHash $n).Hash)") {throw 'bad receipt'}
    'Windows helper simulation ok'
} finally {
    $env:CI = $ci
    $env:BLOOD_BROWSER_NO_UPDATE_NOTIFIER = $disabled
    [Environment]::CurrentDirectory=$oldDir
    Remove-Item -LiteralPath $root -Recurse -Force
}
