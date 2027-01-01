# Install, update or uninstall the native Windows x64 CLI for the current user.
[CmdletBinding()]
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\Blood Browser'),
    [string]$Version,
    [string]$FromDirectory,
    [ValidateSet('auto','off')][string]$UpdateMode,
    [switch]$AddToPath,
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Use x64 PowerShell on Windows with an x86-64-v3 CPU (AVX2).'
}
$InstallDir = [IO.Path]::GetFullPath($InstallDir)
if ($AddToPath -and $InstallDir.Contains(';')) { throw 'PATH entries cannot contain semicolons.' }
$asset = 'blood-browser-windows-x64.exe'
$target = Join-Path $InstallDir 'blood-browser.exe'
$receipt = Join-Path $InstallDir '.blood-browser-auto'
if ($PSBoundParameters.ContainsKey('Version') -or $PSBoundParameters.ContainsKey('FromDirectory')) { $UpdateMode = 'off' }
if ($PSBoundParameters.ContainsKey('Version') -and $Version -cnotmatch '\Av[0-9]+\.[0-9]+\.[0-9]+\z') { throw '-Version needs a release tag, such as v1.2.3.' }
$release = if ($PSBoundParameters.ContainsKey('Version')) { "download/$Version" } else { 'latest/download' }
$base = "https://github.com/context-dot-dev/blood-browser/releases/$release"
$stage = Join-Path $InstallDir ([guid]::NewGuid().ToString('N'))
$notices = Join-Path $InstallDir 'NOTICES.txt'
$transaction = @{ Keep = $false }

function Assert-Regular($path) {
    try { $attributes = [IO.File]::GetAttributes($path) }
    catch [IO.FileNotFoundException] { return }
    if ($attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory)) {
        throw "Not a regular file: $path"
    }
}

# Journal the intent before Replace: Windows can move the original to
# the backup and then fail. Absence of the source indicates publication.
function Change-File($path, $source, $hash) {
    Assert-Regular $path
    $backup = Join-Path $stage ('old-' + [IO.Path]::GetFileName($path))
    $exists = [IO.File]::Exists($path)
    $journal.Push(@{ Path = $path; Source = $source; Backup = $backup; Hash = $hash; Existed = $exists })
    if (!$source) {
        if ($exists) { [IO.File]::Move($path, $backup) }
    } elseif ($exists) {
        [IO.File]::Replace($source, $path, $backup)
    } else {
        [IO.File]::Move($source, $path)
    }
}

function Undo-Change($entry) {
    $backup = $entry.Backup
    $path = $entry.Path
    if ($entry.Existed -and ![IO.File]::Exists($backup)) { return }
    if (!$entry.Existed -and (!$entry.Source -or [IO.File]::Exists($entry.Source))) { return }
    Assert-Regular $path
    if (![IO.File]::Exists($path)) {
        if ($entry.Existed) { [IO.File]::Move($backup, $path) }
        return
    }
    # Never overwrite a file supplied by someone else during recovery.
    if (!$entry.Source -or [IO.File]::Exists($entry.Source) -or
        (Get-FileHash -LiteralPath $path).Hash -ne $entry.Hash) { throw "Changed during recovery: $path" }
    if ($entry.Existed) { [IO.File]::Replace($backup, $path, "$backup.failed") }
    else { [IO.File]::Move($path, $entry.Source) }
}

function Invoke-Transaction {
    # Serialize manual installers during the short interval without a receipt.
    $mutex = [Threading.Mutex]::new($false, 'Local\BloodBrowserInstaller')
    $held = $false
    $journal = [Collections.Stack]::new()
    try {
        try { $held = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
        if (!$held) { throw 'Another installer is active.' }
        foreach ($path in @($target, $notices, $receipt)) { Assert-Regular $path }
        if ($Uninstall -and ![IO.File]::Exists($target)) { throw 'Installation changed.' }

        # The helper denies delete sharing. Moving its receipt first either
        # fails without touching anything or prevents a new helper claiming it.
        Change-File $receipt $null $null
        $oldReceipt = $journal.Peek().Backup
        if ([IO.File]::Exists($target)) {
            # A mapped executable may allow a rename but not deletion.
            [IO.File]::Open($target, 'Open', 'ReadWrite', 'None').Dispose()
        }
        if ($Uninstall) {
            Change-File $notices $null $null
            Change-File $target $null $null
            return
        }

        if (!$UpdateMode -and [IO.File]::Exists($oldReceipt) -and [IO.File]::Exists($target) -and [IO.File]::Exists($notices)) {
            $old = [IO.File]::ReadAllText($oldReceipt)
            if ($old -eq "$((Get-FileHash -LiteralPath $target).Hash) $((Get-FileHash -LiteralPath $notices).Hash)") { $UpdateMode = 'auto' }
        }
        Change-File $notices (Join-Path $stage 'NOTICES.txt') $hashes['NOTICES.txt']
        Change-File $target $exe $hashes[$asset]
        if ($UpdateMode -eq 'auto') {
            $next = Join-Path $stage 'receipt'
            [IO.File]::WriteAllText($next, "$($hashes[$asset]) $($hashes['NOTICES.txt'])", [Text.Encoding]::ASCII)
            [IO.File]::SetLastWriteTimeUtc($next, [DateTime]::UtcNow.AddDays(-2))
            [IO.File]::Move($next, $receipt)
        }
    } catch {
        $failure = $_
        while ($journal.Count) {
            try { Undo-Change $journal.Pop() }
            catch {
                $transaction.Keep = $true
                Write-Warning "Recovery incomplete; retained $stage : $_"
            }
        }
        throw $failure
    } finally {
        if ($held) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

# Do not follow junctions or symlinks into another installation.
for ($dir = [IO.DirectoryInfo]::new($InstallDir); $dir; $dir = $dir.Parent) {
    if ($dir.Exists -and ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Linked install directory: $dir" }
}
if ($Uninstall) {
    $removedBrowser = $false
    if ($FromDirectory -or $AddToPath) { throw '-Uninstall can only be combined with -InstallDir.' }
    if ([IO.File]::Exists($target)) {
        [IO.Directory]::CreateDirectory($stage) | Out-Null
        try { Invoke-Transaction }
        finally { if (!$transaction.Keep) { Remove-Item -Recurse -Force -LiteralPath $stage } }
        $removedBrowser = $true
        if (!(Get-ChildItem -Force -LiteralPath $InstallDir)) { [IO.Directory]::Delete($InstallDir) }
        Write-Output "Removed $target"
    } else {
        Write-Output "Blood Browser is not installed in $InstallDir"
    }
    # Other programs in the folder may need its PATH entry. Do not remove a
    # stale user PATH entry unless this invocation removed our executable.
    if ([IO.Directory]::Exists($InstallDir) -or -not $removedBrowser) { return }
    $isOurs = { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -eq $InstallDir.TrimEnd('\') }
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try {
        # Unexpanded, so that entries like %USERPROFILE%\bin are saved as they were.
        $entries = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames') -split ';'
        if ($entries | Where-Object $isOurs) {
            $kept = @($entries | Where-Object { -not (& $isOurs) }) -join ';'
            $key.SetValue('Path', $kept, $key.GetValueKind('Path'))
            # Clearing a variable that doesn't exist only tells running programs that PATH changed.
            [Environment]::SetEnvironmentVariable("BLOOD_BROWSER_$([guid]::NewGuid().ToString('N'))", $null, 'User')
        }
    } finally {
        $key.Dispose()
    }
    $env:Path = @($env:Path -split ';' | Where-Object { -not (& $isOurs) }) -join ';'
    return
}
[IO.Directory]::CreateDirectory($stage) | Out-Null
try {
    foreach ($file in @('SHA256SUMS', $asset, 'NOTICES.txt')) {
        $path = Join-Path $stage $file
        if ($FromDirectory) {
            Copy-Item -LiteralPath (Join-Path $FromDirectory $file) -Destination $path
        } else {
            Invoke-WebRequest -TimeoutSec 300 -UseBasicParsing -Uri "$base/$file" -OutFile $path
        }
    }
    $sums = Get-Content -LiteralPath (Join-Path $stage 'SHA256SUMS')
    $hashes = @{}
    foreach ($file in @($asset, 'NOTICES.txt')) {
        $hash = (Get-FileHash -LiteralPath (Join-Path $stage $file) -Algorithm SHA256).Hash.ToLowerInvariant()
        $hashes[$file] = $hash
        if ($sums -notcontains "$hash  $file") { throw "SHA-256 mismatch for $file" }
    }
    $exe = Join-Path $stage $asset
    $installed = & $exe version
    if ($LASTEXITCODE -ne 0 -or $installed -notmatch '^blood-browser \d+\.\d+\.\d+$') {
        throw 'The new browser could not start. Check that the processor supports x86-64-v3.'
    }
    if ($PSBoundParameters.ContainsKey('Version') -and $installed -ne "blood-browser $($Version.Substring(1))") { throw "This is $installed, not $Version." }
    Invoke-Transaction
} finally {
    if (!$transaction.Keep) { Remove-Item -Recurse -Force -LiteralPath $stage }
}
if ($AddToPath) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try {
        # [Environment] would expand entries like %USERPROFILE%\bin and save them that way.
        $userPath = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
        $isInstallDir = { $_.TrimEnd('\') -eq $InstallDir.TrimEnd('\') }
        $expanded = [Environment]::ExpandEnvironmentVariables([string]$userPath)
        if (-not ($expanded -split ';' | Where-Object $isInstallDir)) {
            $kind = if ($null -ne $userPath) { $key.GetValueKind('Path') } else { 'ExpandString' }
            $entries = @($userPath, $InstallDir) | Where-Object { $_ }
            $key.SetValue('Path', ($entries -join ';'), $kind)
            # Clearing a variable that doesn't exist only tells running programs that PATH changed.
            [Environment]::SetEnvironmentVariable("BLOOD_BROWSER_$([guid]::NewGuid().ToString('N'))", $null, 'User')
        }
    } finally {
        $key.Dispose()
    }
    if (-not ($env:Path -split ';' | Where-Object $isInstallDir)) { $env:Path += ";$InstallDir" }
}
Write-Output "Installed $installed at $target"
