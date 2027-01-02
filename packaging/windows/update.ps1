# Embedded by build-x64.sh. The native launcher sets the working directory
# from its own image path and passes no user-controlled command text.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ((Test-Path Env:CI) -or (Test-Path Env:BLOOD_BROWSER_NO_UPDATE_NOTIFIER)) { return }
$dir = [Environment]::CurrentDirectory
$target = Join-Path $dir 'blood-browser.exe'
$notices = Join-Path $dir 'NOTICES.txt'
$receipt = Join-Path $dir '.blood-browser-auto'
$asset = 'blood-browser-windows-x64.exe'
$repo = 'context-dot-dev/blood-browser'
$userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User

function Assert-Private($path) {
    if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
    $acl = Get-Acl -LiteralPath $path
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $userSid) { throw 'Unexpected owner' }
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and
            $rule.IdentityReference.Value -notin @($userSid.Value, 'S-1-5-18', 'S-1-5-32-544') -and
            ($rule.FileSystemRights -band 0xD0156)) { throw 'Shared write access' }
    }
}

function Assert-Managed {
    foreach ($path in @($dir, $target, $notices, $receipt)) { Assert-Private $path }
    if ($expected -ne "$((Get-FileHash -LiteralPath $target).Hash) $((Get-FileHash -LiteralPath $notices).Hash)") {
        throw 'Installation changed'
    }
}

function Save-Receipt($value) {
    $data = [Text.Encoding]::ASCII.GetBytes($value)
    $lock.Position = 0
    $lock.Write($data, 0, $data.Length)
    $lock.Flush()
}

# ReplaceFile can fail after moving the original to the backup. Never
# delete the live command to restore it, or discard an unrestored backup.
function Restore-File($backup, $path, $newHash) {
    if (![IO.File]::Exists($backup)) { return }
    if (![IO.File]::Exists($path)) { [IO.File]::Move($backup, $path); return }
    if ((Get-FileHash -LiteralPath $path).Hash -ne $newHash) { throw 'Target changed during rollback' }
    [IO.File]::Replace($backup, $path, "$backup.failed")
}

Assert-Private $dir
Assert-Private $receipt
# Deny concurrent writers/deletion, but permit reading attributes and ACLs.
$lock = [IO.File]::Open($receipt, 'Open', 'ReadWrite', 'Read')
$stage = $null
$oldExe = $null
try {
    $age = [DateTime]::UtcNow - [IO.File]::GetLastWriteTimeUtc($receipt)
    if ($age.TotalDays -ge 0 -and $age.TotalDays -lt 1) { return }
    if ($lock.Length -ne 129) { return }
    $bytes = New-Object byte[] 129
    if ($lock.Read($bytes, 0, 129) -ne 129) { return }
    $expected = [Text.Encoding]::ASCII.GetString($bytes)
    Assert-Managed
    Save-Receipt $expected
    $current = & $target version
    if ($LASTEXITCODE -ne 0 -or $current -cnotmatch '^blood-browser ([0-9]+\.[0-9]+\.[0-9]+)$') { return }
    $version = [version]$Matches[1]
    $latest = Invoke-RestMethod -UseBasicParsing -TimeoutSec 10 -Uri "https://api.github.com/repos/$repo/releases/latest"
    $tag = $latest.tag_name
    if ($latest.draft -or $latest.prerelease -or $tag -isnot [string] -or
        $tag -cnotmatch '\Av([0-9]+\.[0-9]+\.[0-9]+)\z' -or [version]$Matches[1] -le $version) { return }

    $stage = Join-Path $dir ([guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    Assert-Private $stage
    $hashes = @{}
    foreach ($name in @('SHA256SUMS', $asset, 'NOTICES.txt')) {
        $path = Join-Path $stage $name
        Invoke-WebRequest -UseBasicParsing -TimeoutSec 120 -Uri "https://github.com/$repo/releases/download/$tag/$name" -OutFile $path
        if ($name -eq 'SHA256SUMS') { $sums = Get-Content -LiteralPath $path; continue }
        $hashes[$name] = (Get-FileHash -LiteralPath $path).Hash
        if ($sums -notcontains "$($hashes[$name])  $name") { throw 'SHA-256 mismatch' }
    }
    $exe = Join-Path $stage $asset
    $new = & $exe version
    if ($LASTEXITCODE -ne 0 -or $new -ne "blood-browser $($tag.Substring(1))") { return }

    # The caller (or another invocation) may still have the image mapped.
    # Retry briefly, never remove the working command to get around a lock.
    $oldExe = Join-Path $stage 'previous.exe'
    $oldNotice = Join-Path $stage 'previous.txt'
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        Assert-Managed
        try {
            [IO.File]::Replace($exe, $target, $oldExe)
            break
        } catch [IO.IOException], [UnauthorizedAccessException] {
            if ([IO.File]::Exists($oldExe)) { throw }
            if ([DateTime]::UtcNow -ge $deadline) { return }
            Start-Sleep -Seconds 1
        }
    } while ($true)
    [IO.File]::Replace((Join-Path $stage 'NOTICES.txt'), $notices, $oldNotice)
    Save-Receipt "$($hashes[$asset]) $($hashes['NOTICES.txt'])"
} catch {
    if ($oldExe -and [IO.File]::Exists($oldExe)) {
        try {
            Restore-File $oldExe $target $hashes[$asset]
            Restore-File $oldNotice $notices $hashes['NOTICES.txt']
            Save-Receipt $expected
        } catch {
            $stage = $null # preserve recovery files if rollback itself failed
            throw
        }
    }
    throw
} finally {
    $lock.Dispose()
    if ($stage) { Remove-Item -Recurse -Force -LiteralPath $stage }
}
