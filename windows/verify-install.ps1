param(
    [Parameter(Mandatory)][string]$SetupFile,
    [string]$PreviousSetupFile
)

$ErrorActionPreference = 'Stop'
$setup = (Resolve-Path -LiteralPath $SetupFile).Path
$productName = 'Leida'
$helperName = 'Leida 助手'
$installDir = Join-Path $env:RUNNER_TEMP "$productName 测试"
$exe = Join-Path $installDir 'LatAmCollector.exe'
$pidFile = Join-Path $installDir 'data\server.pid'
$database = Join-Path $installDir 'data\latam_collector.db'
$url = 'http://127.0.0.1:8765'
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$startup = [Environment]::GetFolderPath('Startup')
$desktopShortcut = Join-Path $desktop "$productName.lnk"
$startupShortcut = Join-Path $startup "$productName.lnk"
$oldDesktopShortcut = Join-Path $desktop 'LatAmCollector.lnk'
$oldStartupShortcut = Join-Path $startup 'LatAmCollector-AutoStart.lnk'
$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{14E201DE-F964-49EF-9FB8-C577FEC647F0}_is1'
$setupLog = Join-Path $env:RUNNER_TEMP 'latam-setup-test.log'
$service = $null
$verified = $false

function Install-Setup([string]$File = $setup, [switch]$ReusePreviousDirectory) {
    $setupArgs = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$setupLog`"")
    if (!$ReusePreviousDirectory) { $setupArgs += @('/TASKS=autostart', "/DIR=`"$installDir`"") }
    $process = Start-Process -FilePath $File -ArgumentList $setupArgs -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Setup exited with code $($process.ExitCode)." }
}

function Wait-For-Service {
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        try {
            $response = Invoke-WebRequest -Uri "$url/api/system" -UseBasicParsing -TimeoutSec 2
            return ([Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) | ConvertFrom-Json)
        }
        catch { Start-Sleep -Milliseconds 350 }
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'The installed app did not respond on port 8765.'
}

function Stop-TestService($process) {
    if (Test-Path -LiteralPath $pidFile) {
        $serverProcess = Get-Process -Id ([int](Get-Content -LiteralPath $pidFile -Raw)) -ErrorAction SilentlyContinue
        if ($serverProcess -and $serverProcess.Path -eq $exe) { Stop-Process -Id $serverProcess.Id }
    }
    if ($process -and -not $process.WaitForExit(10000)) { Stop-Process -Id $process.Id }
}

try {
    $shell = New-Object -ComObject WScript.Shell
    $unrelated = $shell.CreateShortcut($oldDesktopShortcut)
    $unrelated.TargetPath = Join-Path $env:SystemRoot 'System32\notepad.exe'
    $unrelated.Save()
    Install-Setup
    if (!(Test-Path -LiteralPath $oldDesktopShortcut -PathType Leaf)) {
        throw 'Setup removed a user shortcut that did not belong to the installed application.'
    }
    Remove-Item -LiteralPath $oldDesktopShortcut
    if (Test-Path -LiteralPath $database) { throw 'The distribution must not contain a product library.' }
    $expectedManifest = Get-Content "$PSScriptRoot\..\chrome_extension\manifest.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $manifest = Get-Content "$installDir\chrome_extension\manifest.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.version -ne $expectedManifest.version -or $manifest.name -ne $helperName -or
        -not (Test-Path "$installDir\chrome_extension\queue.html") -or
        -not (Test-Path "$installDir\chrome_extension\popup.css")) {
        throw 'The installer did not place the Chrome helper files.'
    }
    foreach ($shortcut in @($desktopShortcut, $startupShortcut)) {
        if (-not (Test-Path -LiteralPath $shortcut)) { throw "Missing shortcut at $shortcut" }
    }
    if ((Get-ItemProperty -LiteralPath $uninstallKey).DisplayName -ne $productName) {
        throw 'Windows still displays the old application name.'
    }

    $service = Start-Process -FilePath $desktopShortcut -PassThru
    $system = Wait-For-Service
    if ($system.database -ne $database) { throw "Unexpected database path $($system.database), expected $database." }
    if ($system.version -ne $expectedManifest.version) { throw "Unexpected app version $($system.version)." }
    $dashboardResponse = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
    if ($dashboardResponse.StatusCode -ne 200 -or $dashboardResponse.Content -notlike '*/static/app.js*') {
        throw 'The updated radar page is missing.'
    }
    $dashboardHtml = [Text.Encoding]::UTF8.GetString($dashboardResponse.RawContentStream.ToArray())
    if (!$dashboardHtml.Contains("<title>$productName</title>") -or !$dashboardHtml.Contains("<strong>$productName</strong>")) {
        throw 'The dashboard did not display the new name.'
    }
    foreach ($id in @('workspace-search', 'discovery-description', 'collection-status', 'product-filter-summary', 'review-translate', 'review-translation-progress', 'review-keywords')) {
        if ($dashboardResponse.Content -notlike ('*id="' + $id + '"*')) { throw "The workbench is missing $id." }
    }
    $apparel = Invoke-RestMethod -Uri "$url/api/radar/apparel" -TimeoutSec 10
    if ($apparel.summary.count -ne 0 -or $apparel.trend.benchmark.Count -ne 12) {
        throw 'The empty apparel report did not include the independent 12-month benchmark.'
    }
    $arrival = Invoke-RestMethod -Uri "$url/api/radar/arrival?month=2027-03" -TimeoutSec 10
    if ($arrival.info.ready -ne 0 -or $arrival.months[1] -ne '2027-04') {
        throw 'Expected a two-month empty arrival report.'
    }
    foreach ($asset in @('arrival.css', 'arrival.js', 'arrival_model.js', 'platform_costs.js', 'dual_profit.js', 'profit.js', 'app.css', 'app.js', 'review_tools.js', 'apparel.css', 'apparel.js')) {
        $response = Invoke-WebRequest -Uri "$url/static/$asset" -UseBasicParsing -TimeoutSec 5
        if ($response.StatusCode -ne 200 -or $response.RawContentLength -lt 100) {
            throw "The installed app could not serve $asset."
        }
    }
    $other = Start-Process -FilePath $exe -ArgumentList '--no-browser' -PassThru
    if (-not $other.WaitForExit(20000) -or $other.ExitCode -ne 0) {
        if (-not $other.HasExited) { Stop-Process -Id $other.Id }
        throw 'A second launch did not reuse the running service.'
    }

    $fixture = @{
        source_url = 'https://shopee.com.br/api/v4/search/search_items'
        page_url = 'https://shopee.com.br/search?keyword=caneta&sortBy=ctime'
        payload = @{items = @(@{itemid = 441; shopid = 12; name = 'Caneta'; price = 3200000; historical_sold = 4})}
    } | ConvertTo-Json -Depth 5
    $visibleProduct = $fixture | ConvertFrom-Json
    $visibleProduct.source_url = 'https://shopee.com.br/__latam_collector_dom__/products'
    $visibleBody = $visibleProduct | ConvertTo-Json -Depth 5
    $capture = Invoke-RestMethod -Uri "$url/api/capture" -Method Post -ContentType 'application/json' -Body $visibleBody
    if ($capture.new_products -ne 1) { throw 'The installed app could not save the recognized product.' }
    $repeat = $fixture | ConvertFrom-Json
    $repeat.payload.items[0].historical_sold = 17
    $visibleProduct.payload.items[0].price = 2750000
    $currentPriceBody = $visibleProduct | ConvertTo-Json -Depth 5
    $skipped = Invoke-RestMethod -Uri "$url/api/capture" -Method Post -ContentType 'application/json' -Body $currentPriceBody
    $priceCatalog = Invoke-RestMethod -Uri "$url/api/products?discovery=price"
    $priceHistory = Invoke-RestMethod -Uri "$url/api/products/1/price-history"
    if ($skipped.skipped_products -ne 1 -or $skipped.updated_products -ne 0 -or $skipped.price_changes -ne 1 -or
        $priceCatalog.total -ne 1 -or $priceCatalog.items[0].price -ne 27.5 -or
        $priceCatalog.items[0].historical_sold -ne 4 -or $priceHistory.history.Count -ne 2 -or
        $priceHistory.history[0].previous_price -ne 32 -or $priceHistory.price_delta -ne -4.5) {
        throw 'The installed app did not sync and retain the price change without recollecting the known product.'
    }
    $repeat.payload.items[0].price = 2750000
    $repeat | Add-Member -NotePropertyName refresh_products -NotePropertyValue $true
    $updated = Invoke-RestMethod -Uri "$url/api/capture" -Method Post -ContentType 'application/json' -Body ($repeat | ConvertTo-Json -Depth 5)
    $discovery = Invoke-RestMethod -Uri "$url/api/products?discovery=recent&collection_status=new"
    $growth = Invoke-RestMethod -Uri "$url/api/products?discovery=growth"
    if ($discovery.total -ne 1 -or $discovery.items[0].listing_source -ne 'newest' -or
        $updated.updated_products -ne 1 -or $growth.total -ne 1 -or $growth.items[0].growth_delta -ne 13) {
        throw 'The installed app did not preserve Shopee discovery and growth observations.'
    }

    $ratingFixture = @{
        source_url = 'https://shopee.com.br/api/v2/item/get_ratings?shopid=12&itemid=441'
        page_url = 'https://shopee.com.br/product/12/441'
        payload = @{data = @{ratings = @(@{cmtid = 701; rating_star = 5; comment = 'Chegou rapido e veio bem embalado.'})}}
    } | ConvertTo-Json -Depth 6
    $rating = Invoke-RestMethod -Uri "$url/api/capture" -Method Post -ContentType 'application/json' -Body $ratingFixture
    if ($rating.review_batch.item_id -ne '441') { throw 'The installed app did not link the review to its product.' }
    $beforeFavorite = Invoke-RestMethod -Uri "$url/api/review-products?q=Caneta"
    if ($beforeFavorite.total -ne 0) { throw 'The review picker included a product outside favorites.' }
    Invoke-RestMethod -Uri "$url/api/products/1" -Method Patch -ContentType 'application/json' -Body '{"is_favorite":true}' | Out-Null
    $terms = Invoke-RestMethod -Uri "$url/api/products/1/review-keywords"
    $reviewProducts = Invoke-RestMethod -Uri "$url/api/review-products?q=Caneta"
    if ($reviewProducts.total -ne 1 -or $reviewProducts.items[0].id -ne 1 -or
        $reviewProducts.items[0].local_review_count -ne 1 -or
        !$dashboardHtml.Contains('id="review-picker"') -or $dashboardHtml.Contains('id="collection-filter-panel"')) {
        throw 'The installed product review picker or radar filters did not match the release.'
    }
    $packaging = $terms.keywords | Where-Object key -EQ 'bem embalado'
    $matches = Invoke-RestMethod -Uri "$url/api/reviews?product_id=1&all_years=true&keyword=bem%20embalado"
    if ($packaging.count -ne 1 -or $matches.total -ne 1) { throw 'Keyword filtering did not match the installed app review.' }
    $translationUrl = "$url/api/products/1/review-translation"
    $queued = Invoke-RestMethod -Uri $translationUrl -Method Post -ContentType 'application/json' -Body '{}'
    if (-not $queued.models_ready) { throw 'The Windows installer did not include its offline models.' }
    $deadline = [DateTime]::UtcNow.AddSeconds(75)
    do {
        $translation = Invoke-RestMethod -Uri $translationUrl -TimeoutSec 5
        if ($translation.state -eq 'error') { throw "Offline translation failed: $($translation.error)" }
        if ($translation.translated -eq 1) { break }
        Start-Sleep -Milliseconds 800
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($translation.translated -ne 1) { throw "Offline translation timed out in state $($translation.state)." }
    Stop-TestService $service
    $service = $null

    Install-Setup
    $service = Start-Process -FilePath $startupShortcut -PassThru
    Wait-For-Service | Out-Null
    $stats = Invoke-RestMethod -Uri "$url/api/stats"
    if ($stats.products -ne 1) { throw 'Reinstalling did not preserve the product library.' }
    $reviews = Invoke-WebRequest -Uri "$url/api/reviews?product_id=1&all_years=true" -UseBasicParsing
    $reviewData = [Text.Encoding]::UTF8.GetString($reviews.RawContentStream.ToArray()) | ConvertFrom-Json
    if ($reviewData.total -ne 1 -or $reviewData.items[0].translation -notmatch '[\u4e00-\u9fff]') {
        throw 'The Chinese review translation was not preserved after reinstalling.'
    }
    Stop-TestService $service
    $service = $null

    $uninstaller = Get-ChildItem -LiteralPath $installDir -Filter 'unins*.exe' | Select-Object -First 1
    $removed = Start-Process -FilePath $uninstaller.FullName -ArgumentList '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -Wait -PassThru
    if ($removed.ExitCode -ne 0 -or (Test-Path -LiteralPath $exe) -or -not (Test-Path -LiteralPath $database)) {
        throw 'The uninstaller did not remove the app and preserve the product library.'
    }
    if ($PreviousSetupFile) {
        $installDir = Join-Path $env:RUNNER_TEMP '旧版商品库 测试'
        $exe = Join-Path $installDir 'LatAmCollector.exe'
        $pidFile = Join-Path $installDir 'data\server.pid'
        $database = Join-Path $installDir 'data\latam_collector.db'
        Install-Setup -File (Resolve-Path -LiteralPath $PreviousSetupFile).Path
        $service = Start-Process -FilePath $exe -WorkingDirectory $installDir -ArgumentList '--no-browser' -PassThru
        $previous = Wait-For-Service
        if ($previous.version -ne '0.10.2' -or $previous.database -ne $database -or
            !(Test-Path -LiteralPath $oldDesktopShortcut) -or !(Test-Path -LiteralPath $oldStartupShortcut)) {
            throw 'The previous release did not start in its expected installation directory.'
        }
        Invoke-RestMethod -Uri "$url/api/capture" -Method Post -ContentType 'application/json' -Body $fixture | Out-Null
        Invoke-RestMethod -Uri "$url/api/capture" -Method Post -ContentType 'application/json' -Body $ratingFixture | Out-Null
        Invoke-RestMethod -Uri "$url/api/products/1" -Method Patch -ContentType 'application/json' -Body '{"note":"Keep on upgrade","is_favorite":true}' | Out-Null
        Stop-TestService $service
        $service = $null

        # Exercise registration and folder selection without passing /DIR or /TASKS.
        Install-Setup -ReusePreviousDirectory
        foreach ($shortcut in @($oldDesktopShortcut, $oldStartupShortcut)) {
            if (Test-Path -LiteralPath $shortcut) { throw "The legacy shortcut was not replaced $shortcut" }
        }
        if (!(Test-Path -LiteralPath $desktopShortcut) -or !(Test-Path -LiteralPath $startupShortcut)) {
            throw 'The renamed desktop or startup shortcut did not migrate.'
        }
        $service = Start-Process -FilePath $startupShortcut -PassThru
        $renewed = Wait-For-Service
        $installedManifest = Get-Content -LiteralPath (Join-Path $installDir 'chrome_extension\manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        $inventory = Invoke-RestMethod -Uri "$url/api/products?discovery=all"
        $previousReviews = Invoke-RestMethod -Uri "$url/api/reviews?product_id=1&all_years=true"
        if ($renewed.version -ne $expectedManifest.version -or $renewed.database -ne $database -or
            $installedManifest.version -ne $expectedManifest.version -or $installedManifest.name -ne $helperName -or
            $inventory.total -ne 1 -or $inventory.items[0].note -ne 'Keep on upgrade' -or
            !$inventory.items[0].is_favorite -or $previousReviews.total -ne 1) {
            throw 'The upgrade failed to keep the previous install directory, products, notes, favorites, or reviews.'
        }
        Write-Host 'Verified the renamed shortcuts and v0.10.2 catalog in its original Unicode path.'
    }
    $verified = $true
    Write-Host 'Verified Windows installation, shortcuts, Chrome files, review capture, keyword filtering, offline translation, reinstall and uninstall.'
}
finally {
    Stop-TestService $service
    if (-not $verified -and (Test-Path -LiteralPath $setupLog)) { Get-Content -LiteralPath $setupLog -Tail 55 }
    if (Test-Path "$installDir\data\startup.log") { Get-Content "$installDir\data\startup.log" -Tail 30 }
}
