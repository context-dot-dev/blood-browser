# Offline Windows PowerShell fixture; pwsh on Linux also runs the fault tests.
$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot '..\..\..\install.ps1'
$root = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
$dest = Join-Path $root 'Programs & tools'
$exe = Join-Path $dest 'blood-browser.exe'
$receipt = Join-Path $dest '.blood-browser-auto'
$notices = Join-Path $dest 'NOTICES.txt'
$asset = 'blood-browser-windows-x64.exe'
$windowsHost = $env:OS -eq 'Windows_NT'
$oldOS = $env:OS
$oldArch = $env:PROCESSOR_ARCHITECTURE
$oldPath = $env:Path
[IO.Directory]::CreateDirectory($root) | Out-Null

function New-Release($version) {
    $program = Join-Path $root $asset
    if ($windowsHost) {
        $class = 'Fixture' + [guid]::NewGuid().ToString('N')
        $code = "public class $class { public static void Main() { System.Console.WriteLine(`"blood-browser 1.0.$version`"); } }"
        $compiled = Join-Path $root "$class.exe"
        Add-Type -TypeDefinition $code -OutputAssembly $compiled -OutputType ConsoleApplication
        [IO.File]::Copy($compiled, $program, $true)
    } else {
        Set-Content -LiteralPath $program -Value "#!/bin/sh`necho blood-browser 1.0.$version"
        chmod +x $program
    }
    Set-Content -LiteralPath (Join-Path $root 'NOTICES.txt') -Value "release $version"
    $sums = foreach ($name in $asset,'NOTICES.txt') {
        "$((Get-FileHash -LiteralPath (Join-Path $root $name)).Hash)  $name"
    }
    Set-Content -LiteralPath (Join-Path $root 'SHA256SUMS') -Value $sums
}
function Invoke-WebRequest([switch]$UseBasicParsing, $TimeoutSec, $Uri, $OutFile) {
    Copy-Item -LiteralPath (Join-Path $root (Split-Path -Leaf $Uri)) -Destination $OutFile
}
function Snapshot {
    foreach ($path in $exe,$notices,$receipt) { (Get-FileHash -LiteralPath $path).Hash }
}
function Expect-Failure([scriptblock]$action, $message = '*') {
    try { & $action } catch {
        if ($_.Exception.Message -notlike $message) { throw }
        return
    }
    throw 'Expected installer to fail'
}
function Assert-Original {
    if ("$(Snapshot)" -ne $original -or $env:Path -ne $sessionPath) { throw 'Installation or PATH changed' }
    if (Get-ChildItem -LiteralPath $dest -Directory -Force) { throw 'Unexpected recovery directory' }
}
function Fault($before, $after) {
    $source = Get-Content -Raw -LiteralPath $installer
    if (!$source.Contains($before)) { throw "Missing injection point: $before" }
    $script = Join-Path $root 'fault.ps1'
    Set-Content -LiteralPath $script -Value $source.Replace($before, $after)
    return $script
}

try {
    if (!$windowsHost) { $env:OS = 'Windows_NT'; $env:PROCESSOR_ARCHITECTURE = 'AMD64' }
    New-Release 1
    & $installer -InstallDir $dest -UpdateMode auto
    # Keep the folder nonempty so even a buggy uninstall cannot touch HKCU.
    $other = Join-Path $dest 'other.txt'
    Set-Content -LiteralPath $other -Value 'unrelated'
    $env:Path += ";$dest"
    $sessionPath = $env:Path
    $original = "$(Snapshot)"
    New-Release 2
    if ($windowsHost) {
        foreach ($path in $receipt,$exe,$notices) {
            $lock = [IO.File]::Open($path, 'Open', 'ReadWrite', 'Read')
            try {
                Expect-Failure { & $installer -InstallDir $dest -Uninstall }
                Expect-Failure { & $installer -InstallDir $dest }
            } finally { $lock.Dispose() }
            Assert-Original
        }
    }

    $aliasDir = Join-Path $root 'linked'
    $kind = if ($windowsHost) { 'Junction' } else { 'SymbolicLink' }
    New-Item -ItemType $kind -Path $aliasDir -Target $dest | Out-Null
    try {
        Expect-Failure { & $installer -InstallDir $aliasDir -Uninstall } 'Linked install directory:*'
        Expect-Failure { & $installer -InstallDir $aliasDir } 'Linked install directory:*'
    } finally { [IO.Directory]::Delete($aliasDir) }
    Assert-Original

    $partial = Fault '[IO.File]::Replace($source, $path, $backup)' 'if ($path -eq $target) { [IO.File]::Move($path,$backup); throw "partial" }; [IO.File]::Replace($source,$path,$backup)'
    Expect-Failure { & $partial -InstallDir $dest } partial
    Assert-Original
    $late = Fault '[IO.File]::Move($next, $receipt)' 'throw "late"'
    Expect-Failure { & $late -InstallDir $dest } late
    Assert-Original
    $fresh = Join-Path $root 'fresh'
    Expect-Failure { & $late -InstallDir $fresh -UpdateMode auto } late
    if (Get-ChildItem -Force -LiteralPath $fresh) { throw 'Fresh install left files' }

    & $installer -InstallDir $dest
    if ((& $exe version) -ne 'blood-browser 1.0.2' -or
        [IO.File]::ReadAllText($receipt) -ne "$((Get-FileHash -LiteralPath $exe).Hash) $((Get-FileHash -LiteralPath $notices).Hash)") { throw 'Retry lost enrollment' }
    & $installer -InstallDir $dest -Uninstall
    if ((@(Get-ChildItem -Force -LiteralPath $dest).Name -join ',') -ne 'other.txt' -or $env:Path -ne $sessionPath) { throw 'Uninstall affected unrelated files or PATH' }

    New-Release 1
    & $installer -InstallDir $dest -UpdateMode auto
    $conflict = Fault '[IO.File]::Move($next, $receipt)' 'Set-Content -LiteralPath $notices -Value changed; throw "conflict"'
    New-Release 2
    Expect-Failure { & $conflict -InstallDir $dest } conflict
    $recovery = Get-ChildItem -Directory -LiteralPath $dest
    if ((Get-Content -LiteralPath $notices) -ne 'changed' -or
        (Get-Content -LiteralPath (Join-Path $recovery.FullName 'old-NOTICES.txt')) -ne 'release 1' -or
        (& $exe version) -ne 'blood-browser 1.0.1') { throw 'Rollback clobbered changes or lost backup' }
    'Installer transactions passed'
} finally {
    $env:Path = $oldPath
    $env:OS = $oldOS
    $env:PROCESSOR_ARCHITECTURE = $oldArch
    Remove-Item -LiteralPath $root -Recurse -Force
}
