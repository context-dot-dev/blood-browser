# Tab completion checks against a real or stand-in blood-browser.exe, then against broken programs.
param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot '..\completion.ps1'
$root = Join-Path $env:TEMP ([guid]::NewGuid().ToString('N'))
$path = $env:PATH
$Exe = (Resolve-Path -LiteralPath $Exe).ProviderPath

# Without results of ours, PowerShell completes file names. Leave those out unless asked for.
function Complete([string]$Line, [string[]]$Type = @('ParameterValue', 'ParameterName'), [int]$Cursor = $Line.Length) {
    [Management.Automation.CommandCompletion]::CompleteInput($Line, $Cursor, $null).CompletionMatches |
        Where-Object { $Type -contains $_.ResultType }
}
function Assert($Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
# Each program gets its own directory, which is the first one on PATH.
function Use([string]$Name, [string]$Batch) {
    $dir = Join-Path $root $Name
    [IO.Directory]::CreateDirectory($dir) | Out-Null
    if ($Batch) { Set-Content -LiteralPath (Join-Path $dir 'blood-browser.cmd') -Value $Batch }
    $env:PATH = "$dir;$env:SystemRoot\System32"
    $dir
}

[IO.Directory]::CreateDirectory($root) | Out-Null
Push-Location -LiteralPath $root
try {
    Set-Content -LiteralPath 'cookies.txt' -Value ''
    $printed = & $script *>&1
    Assert ($null -eq $printed) "The script printed: $printed"

    $dir = Use 'Windows & real'
    Assert (-not (Complete 'blood-browser ht')) 'Completed a missing program'
    $bin = Join-Path $dir 'blood-browser.exe'
    Copy-Item -LiteralPath $Exe -Destination $bin
    $help = & $bin --help # The first start of a new file can be slow.
    foreach ($name in 'blood-browser', 'blood-browser.exe') {
        $commands = @(Complete "$name ")
        foreach ($command in 'html', 'text', 'markdown', 'screenshot', 'tables', 'run', 'doctor') {
            Assert ($commands.CompletionText -ccontains $command) "$name is missing $command"
        }
        $odd = $commands.CompletionText -cnotmatch '^[a-z][a-z-]*$'
        Assert (-not $odd) "Not commands: $odd"
        Assert ($commands.Count -eq @($commands.CompletionText | Select-Object -Unique).Count) 'Repeated commands'
        $html = @(Complete "$name ht")
        Assert ($html.Count -eq 1 -and $html[0].ToolTip -ceq 'html URL Save page markup') "Wrong completion of ht: $($html.ToolTip)"

        $timeouts = @(Complete "$name screenshot --ti").CompletionText
        Assert ($timeouts -ccontains '--timeout' -and $timeouts -ccontains '--timeout-ms') "Missing options: $timeouts"
        # The help wraps this description over two lines.
        $sync = @(Complete "$name html example.com --sy")
        Assert ($sync.Count -eq 1 -and $sync[0].CompletionText -ceq '--sync') "Wrong completion of --sy: $($sync.CompletionText)"
        Assert ($sync[0].ToolTip -like '*Flush output files*power-loss durability') "Wrong tooltip: $($sync[0].ToolTip)"
        # Windows PowerShell 5.1 asks no completer about a word like -, -- or -o.
        if ($PSVersionTable.PSVersion.Major -ge 7) {
            $all = @(Complete "$name html -").CompletionText
            foreach ($option in '-o', '--output', '-H', '-h', '--help') {
                Assert ($all -ccontains $option) "$name is missing $option"
            }
        }
        $files = @(Complete "$name html --cookie-file coo" 'ProviderItem').CompletionText
        Assert ($files -contains '.\cookies.txt') "Did not complete a file: $files"
    }
    Assert (-not (Complete 'blood-browser doctor --h')) 'Invented options for doctor'
    Assert (-not (Complete 'blood-browser unknown --h')) 'Invented options for an unknown command'
    $middle = @(Complete 'blood-browser ht example.com' -Cursor 'blood-browser ht'.Length)
    Assert ($middle.Count -eq 1 -and $middle[0].CompletionText -ceq 'html') 'Did not complete in the middle of a line'

    # The program runs once for its commands and once for the options of a command.
    $dir = Use 'counted' "@echo run>>`"%~dp0runs.txt`"`r`n@type `"%~dp0help.txt`""
    Set-Content -LiteralPath (Join-Path $dir 'help.txt') -Value $help
    1..3 | ForEach-Object { Assert (Complete 'blood-browser html --dark') 'Lost the cached options' }
    $runs = @(Get-Content -LiteralPath (Join-Path $dir 'runs.txt')).Count
    Assert ($runs -eq 2) "Ran the program $runs times instead of twice"

    # The help of versions up to 0.1.12, which has no sections.
    $dir = Use 'old help' "@type `"%~dp0help.txt`""
    Set-Content -LiteralPath (Join-Path $dir 'help.txt') -Value @(
        'blood-browser COMMAND [OPTIONS] URL ...', 'html: page markup; text: plain text',
        'tables --format json|csv; run FILE.js: execute a page script', '', 'Options:', '  -o, --output <OUTPUT>  File')
    $old = @(Complete 'blood-browser ')
    Assert ("$($old.CompletionText)" -ceq 'html text tables run') "Wrong commands of an old version: $($old.CompletionText)"
    Assert ($old[0].ToolTip -ceq 'html: page markup') "Wrong tooltip of an old version: $($old[0].ToolTip)"
    Assert ("$((Complete 'blood-browser html --o').CompletionText)" -ceq '--output') 'Lost the options of an old version'

    # Its output looks right, but the program says that it failed.
    $dir = Use 'failing' "@type `"%~dp0help.txt`"`r`n@exit /b 3"
    Set-Content -LiteralPath (Join-Path $dir 'help.txt') -Value $help
    Assert (-not (Complete 'blood-browser ')) 'Completed from an error message'
    Use 'unexpected' "@echo {`"json`": [1]}`r`n@echo   --`r`n@echo   -x`r`n@echo Lost: words; and: more" | Out-Null
    $null = Complete 'blood-browser '
    $null = Complete 'blood-browser html --h'

    Use 'slow' "@ping -n 6 127.0.0.1 >nul" | Out-Null
    $watch = [Diagnostics.Stopwatch]::StartNew()
    Assert (-not (Complete 'blood-browser ht')) 'Completed from a program without output'
    Assert ($watch.Elapsed.TotalSeconds -lt 10) "Waited $($watch.Elapsed) for a slow program"
    $watch.Restart()
    $null = Complete 'blood-browser ht'
    Assert ($watch.Elapsed.TotalSeconds -lt 1) "Waited $($watch.Elapsed) again for a slow program"
} finally {
    $env:PATH = $path
    Pop-Location
    Remove-Item -LiteralPath $root -Recurse -Force
}
