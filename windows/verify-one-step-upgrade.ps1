$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$helper = Join-Path $PSScriptRoot 'LatAmCollector-Upgrade-0.10.1.ps1'
$tokens = $null
$parseErrors = $null
[System.Management.Automation.Language.Parser]::ParseFile($helper, [ref]$tokens, [ref]$parseErrors) | Out-Null
if ($parseErrors.Count) { throw ($parseErrors -join "`n") }

$origin = 'https://github.com/ihzzy630-crypto/LatAmCollector/releases/download'
$root = Join-Path $env:RUNNER_TEMP ('LatAmCollector Upgrade ' + [char]0x6D4B)
$base = 'http://127.0.0.1:8765'
$exe = Join-Path $root 'LatAmCollector.exe'
$db = Join-Path $root 'data\latam_collector.db'
$pidFile = Join-Path $root 'data\server.pid'
$cache = Join-Path $env:LOCALAPPDATA 'LatAmCollector\Updates\0.10.1'
$extensionFolder = Join-Path $root 'chrome_extension'
$separateHelper = Join-Path $env:RUNNER_TEMP 'Downloaded LatAm Chrome Helper'
$chromeProfile = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data\Profile 947213'

function Get-Asset([string]$tag, [string]$name, [string]$folder, [string]$hash) {
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    $destination = Join-Path $folder $name
    & curl.exe --fail --location --retry 2 --silent --show-error --output $destination "$origin/$tag/$name"
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $destination).Hash -ne $hash) {
        throw "Invalid test artifact $name"
    }
    $destination
}

function Wait-Version([string]$expected) {
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        try {
            $response = Invoke-WebRequest -Uri "$base/api/system" -TimeoutSec 2 -UseBasicParsing
            $live = [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) | ConvertFrom-Json
        }
        catch { Start-Sleep -Milliseconds 400; continue }
        if ($live.version -ne $expected -or $live.database -ne $db) {
            throw "Platform reports the wrong version or database $($live | ConvertTo-Json -Compress)"
        }
        return
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Test platform did not start.'
}

function Stop-FixturePlatform {
    $processes = Get-Process -Name LatAmCollector -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
    foreach ($process in $processes) {
        if (!$process.HasExited) {
            Stop-Process -InputObject $process -ErrorAction SilentlyContinue
            $process.WaitForExit(12000) | Out-Null
        }
    }
}

function Assert-Helper([string]$directory) {
    $manifest = Get-Content -LiteralPath (Join-Path $directory 'manifest.json') -Raw | ConvertFrom-Json
    if ($manifest.version -ne '0.10.1' -or !(Test-Path -LiteralPath (Join-Path $directory 'background.js'))) {
        throw "Chrome helper was not updated in $directory"
    }
}

try {
    $previousInstaller = Get-Asset 'windows-v0.10.0' 'LatAmCollector-Setup-0.10.0-x64.exe' $env:RUNNER_TEMP '151f85fbc7426c5356a6e4ab5058302b8a57088d9b9468db4a5b8b384379b383'
    Get-Asset 'windows-v0.10.1' 'LatAmCollector-Setup-0.10.1-x64.exe' $cache '2703216e3fe442210554701dce8616984d3b2f96819f6465b26906fe6686cef6' | Out-Null
    Get-Asset 'windows-v0.10.1' 'LatAmCollector-Chrome-v0.10.1.zip' $cache '15e0e8f0b6e18882e50c839aed81b9f2d9930fd91d66d9e87b37c64b98636a03' | Out-Null
    $installer = Start-Process -FilePath $previousInstaller -ArgumentList @('/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES', '/TASKS=autostart', ('/DIR="' + $root + '"')) -Wait -PassThru
    if ($installer.ExitCode -ne 0) { throw "Fixture installer exited $($installer.ExitCode)" }
    Start-Process -FilePath $exe -ArgumentList '--no-browser'
    Wait-Version '0.10.0'

    $fixture = @{
        source_url = 'https://shopee.com.br/api/v4/search/search_items'
        page_url = 'https://shopee.com.br/search?keyword=caneta'
        payload = @{ items = @(@{shopid = 12; itemid = 44; name = 'Caneta de teste'; historical_sold = 12}) }
    } | ConvertTo-Json -Depth 5
    Invoke-RestMethod -Uri "$base/api/capture" -Method Post -ContentType 'application/json' -Body $fixture | Out-Null
    Invoke-RestMethod -Uri "$base/api/products/1" -Method Patch -ContentType 'application/json' -Body '{"note":"Retain this note","is_favorite":true}' | Out-Null
    Set-Content -LiteralPath (Join-Path $root 'data\keep-me.txt') -Value 'Test catalog sentinel'
    Copy-Item -LiteralPath $extensionFolder -Destination $separateHelper -Recurse
    New-Item -ItemType Directory -Path $chromeProfile -Force | Out-Null
    @{
        extensions = @{ settings = @{ testextension = @{ location = 4; path = $separateHelper } } }
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $chromeProfile 'Secure Preferences') -Encoding UTF8

    & $helper -NoBrowser
    Wait-Version '0.10.1'
    Assert-Helper $extensionFolder
    Assert-Helper $separateHelper
    $results = Invoke-RestMethod -Uri "$base/api/products?discovery=all&collection_status=existing"
    if ($results.total -ne 1 -or $results.items[0].note -ne 'Retain this note' -or !$results.items[0].is_favorite -or
        !((Get-Content -LiteralPath (Join-Path $root 'data\keep-me.txt') -Raw) -match 'Test catalog sentinel')) {
        throw 'The previous library, its note, or its data directory changed unexpectedly.'
    }
    $startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'LatAmCollector-AutoStart.lnk'
    if (!(Test-Path -LiteralPath $startup -PathType Leaf)) { throw 'Startup shortcut was not retained.' }

    $firstPid = Get-Content -LiteralPath $pidFile -Raw
    $installLog = Join-Path $cache 'install.log'
    $logHash = (Get-FileHash -LiteralPath $installLog).Hash
    & $helper -NoBrowser
    if ((Get-Content -LiteralPath $pidFile -Raw) -ne $firstPid -or (Get-FileHash -LiteralPath $installLog).Hash -ne $logHash) {
        throw 'Running the updater again unnecessarily restarted or reinstalled the platform.'
    }

    Stop-FixturePlatform
    & $helper -NoBrowser
    Wait-Version '0.10.1'
    if ((Get-FileHash -LiteralPath $installLog).Hash -ne $logHash) { throw 'A stopped, updated platform was reinstalled.' }

    Write-Host 'Verified v0.10.0 to v0.10.1 upgrade, untouched catalog and note, Chrome helper update in both locations, and repeated use without reinstalling.'
    Get-FileHash -LiteralPath $helper
} finally {
    Stop-FixturePlatform
    if (Test-Path -LiteralPath (Join-Path $cache 'install.log')) {
        Get-Content -LiteralPath (Join-Path $cache 'install.log') -Tail 12
    }
}
