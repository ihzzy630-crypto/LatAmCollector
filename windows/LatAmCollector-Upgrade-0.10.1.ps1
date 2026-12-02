param(
    [string]$InstallDir,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:OS -ne 'Windows_NT') { throw '请在安装 LatAmCollector 的 Windows 电脑上运行。' }

$version = [version]'0.10.1'
$base = 'http://127.0.0.1:8765'
$release = 'https://github.com/ihzzy630-crypto/LatAmCollector/releases/download/windows-v' + $version
$setupName = "LatAmCollector-Setup-$version-x64.exe"
$setupHash = '2703216e3fe442210554701dce8616984d3b2f96819f6465b26906fe6686cef6'
$helperName = "LatAmCollector-Chrome-v$version.zip"
$helperHash = '15e0e8f0b6e18882e50c839aed81b9f2d9930fd91d66d9e87b37c64b98636a03'
$cache = Join-Path $env:LOCALAPPDATA "LatAmCollector\Updates\$version"
$uninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{14E201DE-F964-49EF-9FB8-C577FEC647F0}_is1'
$legacy = 'D:\gpt专用文件\LatAmCollector'
$default = Join-Path $env:LOCALAPPDATA 'Programs\LatAmCollector'

function Get-Platform {
    try {
        $response = Invoke-WebRequest -Uri "$base/api/system" -UseBasicParsing -TimeoutSec 2
    } catch {
        return $null
    }
    $state = [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) | ConvertFrom-Json
    if (!$state.connectors.shopee -or $state.database -notmatch '^[A-Z]:\\.+\\data\\latam_collector\.db$' -or
        !(Test-Path -LiteralPath $state.database -PathType Leaf) -or $state.version -notmatch '^\d+\.\d+\.\d+$') {
        throw '本地 8765 端口返回了无法识别的平台信息。'
    }
    $state
}

function Get-InstallRecords {
    foreach ($key in @("HKCU:\$uninstallKey", "HKLM:\$uninstallKey")) {
        $record = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
        $path = $record.InstallLocation
        if (!$path) { $path = $record.'Inno Setup: App Path' }
        if ($path -match '^[A-Z]:\\.+$') {
            $registeredVersion = [version]'0.0'
            if ($record.DisplayVersion -match '^\d+\.\d+\.\d+$') { $registeredVersion = [version]$record.DisplayVersion }
            [pscustomobject]@{ Root = [IO.Path]::GetFullPath($path).TrimEnd('\'); Version = $registeredVersion }
        }
    }
}

function Get-HelperVersion([string]$folder) {
    try {
        $manifest = Get-Content -LiteralPath (Join-Path $folder 'manifest.json') -Raw | ConvertFrom-Json
        if ($manifest.name -eq 'LatAmCollector Brazil Helper') { return [version]$manifest.version }
    } catch {
        return $null
    }
}

function Get-LoadedHelperFolders {
    $chromeProfiles = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
    $profiles = Get-ChildItem -LiteralPath $chromeProfiles -Directory -ErrorAction SilentlyContinue
    foreach ($profile in $profiles | Where-Object { $_.Name -match '^(Default|Profile \d+)$' }) {
        foreach ($file in @('Secure Preferences', 'Preferences')) {
            $path = Join-Path $profile.FullName $file
            if (!(Test-Path -LiteralPath $path -PathType Leaf)) { continue }
            try {
                $settings = ([IO.File]::ReadAllText($path) | ConvertFrom-Json).extensions.settings
            } catch {
                continue
            }
            foreach ($setting in $settings.PSObject.Properties) {
                $extension = $setting.Value
                if ($extension.location -eq 4 -and $extension.path -match '^[A-Z]:\\.+$' -and (Get-HelperVersion $extension.path)) {
                    [IO.Path]::GetFullPath($extension.path).TrimEnd('\')
                }
            }
        }
    }
}

function Get-ReleaseFile([string]$name, [string]$hash) {
    $targetFile = Join-Path $cache $name
    foreach ($file in @($targetFile, (Join-Path $env:USERPROFILE "Downloads\$name"))) {
        if ((Test-Path -LiteralPath $file -PathType Leaf) -and
            (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $hash) {
            return $file
        }
    }
    New-Item -ItemType Directory -Path $cache -Force | Out-Null
    $part = $targetFile + '.part'
    try {
        Write-Host "正在下载 $name ..."
        $uri = "$release/$name"
        if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
            & curl.exe --fail --location --retry 2 --progress-bar --output $part $uri
            if ($LASTEXITCODE -ne 0) { throw "下载失败 $uri" }
        } else {
            Invoke-WebRequest -Uri $uri -UseBasicParsing -OutFile $part
        }
        if ((Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ne $hash) {
            throw '下载文件的 SHA-256 校验失败。'
        }
        Move-Item -LiteralPath $part -Destination $targetFile -Force
    } finally {
        if (Test-Path -LiteralPath $part -PathType Leaf) { Remove-Item -LiteralPath $part -Force }
    }
    $targetFile
}

function Get-PlatformListeners {
    Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::') }
}

function Stop-Platform([string]$root, $live) {
    $exe = Join-Path $root 'LatAmCollector.exe'
    $database = Join-Path $root 'data\latam_collector.db'
    $listeners = @(Get-PlatformListeners)
    $processes = @(Get-Process -Name LatAmCollector -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })
    if ($live -or $listeners.Count) {
        if (!$live -or $live.database -ne $database -or $listeners.Count -ne 1) {
            throw '8765 端口上的程序与本次升级目录不匹配。'
        }
        $server = Get-Process -Id $listeners[0].OwningProcess
        if ($server.Path -ne $exe) {
            $pidPath = Join-Path $root 'data\server.pid'
            $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($server.Id)"
            if ($server.ProcessName -notin @('python', 'pythonw') -or $owner.CommandLine -notmatch '(?i)\blauncher\.py\b' -or
                !(Test-Path -LiteralPath $pidPath -PathType Leaf) -or (Get-Content -LiteralPath $pidPath -Raw).Trim() -ne $server.Id) {
                throw '无法确认占用 8765 端口的是本次要更新的 LatAmCollector。'
            }
        }
        $processes += $server
    }
    foreach ($process in $processes | Sort-Object Id -Unique) {
        if (!$process.HasExited) {
            Stop-Process -InputObject $process
            if (!$process.WaitForExit(15000)) { throw '旧平台尚未退出。' }
        }
    }
}

function Start-Platform([string]$root) {
    $exe = Join-Path $root 'LatAmCollector.exe'
    Start-Process -FilePath $exe -WorkingDirectory $root -ArgumentList '--no-browser'
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        $state = Get-Platform
        if ($state) { return $state }
        Start-Sleep -Milliseconds 400
    } while ([DateTime]::UtcNow -lt $deadline)
    throw ("平台启动超时。运行日志位于 " + (Join-Path $root 'data\startup.log'))
}

function Update-HelperFiles([string]$folder, [string[]]$loadedFolders) {
    $destinations = @(@($folder) + $loadedFolders | Sort-Object -Unique | Where-Object {
        (Get-HelperVersion $_) -lt $version -or
            (!(Test-Path -LiteralPath (Join-Path $_ 'background.js') -PathType Leaf))
    })
    if (!$destinations.Count) { return }
    $zip = Get-ReleaseFile $helperName $helperHash
    $stage = Join-Path $cache ('chrome-' + [guid]::NewGuid().ToString('N'))
    try {
        Expand-Archive -LiteralPath $zip -DestinationPath $stage
        $files = Join-Path $stage 'chrome_extension'
        if ((Get-HelperVersion $files) -ne $version) { throw 'Chrome 助手版本校验失败。' }
        foreach ($destination in $destinations) {
            Write-Host "正在更新 Chrome 助手文件 $destination"
            New-Item -ItemType Directory -Path $destination -Force | Out-Null
            Get-ChildItem -LiteralPath $files -File | Sort-Object { $_.Name -eq 'manifest.json' } | ForEach-Object {
                Copy-Item -LiteralPath $_.FullName -Destination $destination -Force
            }
        }
    } finally {
        if (Test-Path -LiteralPath $stage -PathType Container) { Remove-Item -LiteralPath $stage -Recurse -Force }
    }
}

function Open-Radar {
    $programFolders = @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'), $env:LOCALAPPDATA)
    $chrome = $programFolders | Where-Object { $_ } | ForEach-Object {
        Join-Path $_ 'Google\Chrome\Application\chrome.exe'
    } | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if ($chrome) {
        Start-Process -FilePath $chrome -ArgumentList @($base, 'chrome://extensions/')
    } else {
        Start-Process $base
    }
}

$lock = [Threading.Mutex]::new($false, 'Local\LatAmCollector-Upgrade')
$locked = $false
try {
    try { $locked = $lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw '另一个 LatAmCollector 更新窗口正在运行。' }

    Write-Host '正在检查原安装目录和本地版本 ...'
    $current = Get-Platform
    if (!$current -and @(Get-PlatformListeners).Count) { throw '8765 端口已被其他程序占用。' }
    $records = @(Get-InstallRecords)
    $activeRoot = if ($current) { Split-Path -Parent (Split-Path -Parent $current.database) }
    if ($InstallDir) {
        $root = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
        if ($activeRoot -and $activeRoot -ne $root) { throw "当前平台使用 $activeRoot" }
    } elseif ($activeRoot) {
        $root = $activeRoot
    } else {
        $known = @(@($records.Root) + @($legacy, $default) | Where-Object { $_ } | Select-Object -Unique)
        $root = $known | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'data\latam_collector.db') -PathType Leaf } | Select-Object -First 1
        if (!$root) {
            $root = $known | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'LatAmCollector.exe') -PathType Leaf } | Select-Object -First 1
        }
        if (!$root) {
            $root = if (Test-Path -LiteralPath (Split-Path -Parent $legacy) -PathType Container) { $legacy } else { $default }
        }
    }
    if ($root -notmatch '^[A-Z]:\\[^"\\].+$') { throw "无法识别安装目录 $root" }

    $database = Join-Path $root 'data\latam_collector.db'
    $exe = Join-Path $root 'LatAmCollector.exe'
    $helper = Join-Path $root 'chrome_extension'
    $loadedFolders = @(Get-LoadedHelperFolders)
    $registered = $records | Where-Object { $_.Root -eq $root } | Select-Object -First 1
    Write-Host "使用安装目录 $root"

    if (!$current -and (Test-Path -LiteralPath $exe -PathType Leaf) -and
        ($registered.Version -ge $version -or (Get-HelperVersion $helper) -ge $version)) {
        $current = Start-Platform $root
    }

    if (!$current -or [version]$current.version -lt $version) {
        $installer = Get-ReleaseFile $setupName $setupHash
        $current = Get-Platform
        if (!$current -or [version]$current.version -lt $version) {
            Stop-Platform $root $current
            New-Item -ItemType Directory -Path $cache -Force | Out-Null
            $log = Join-Path $cache 'install.log'
            $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/SP-', '/NORESTART', '/NOCLOSEAPPLICATIONS',
                           ('/DIR="' + $root + '"'), ('/LOG="' + $log + '"'))
            $startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'LatAmCollector-AutoStart.lnk'
            if (Test-Path -LiteralPath $startup -PathType Leaf) { $arguments += '/TASKS=autostart' }
            Write-Host "正在原地更新平台到 v$version ..."
            $setup = Start-Process -FilePath $installer -ArgumentList $arguments -Wait -PassThru
            if ($setup.ExitCode -ne 0) { throw "安装退出码 $($setup.ExitCode)。日志位于 $log" }
            $current = Start-Platform $root
        }
    } else {
        Write-Host "本地平台已是 v$($current.version)，跳过安装。"
    }

    if ($current.database -ne $database -or [version]$current.version -lt $version) {
        throw '平台的版本或商品库路径与本次更新不匹配。'
    }
    if ([version]$current.version -eq $version) {
        Update-HelperFiles $helper $loadedFolders
        if ((Get-HelperVersion $helper) -ne $version) { throw '安装目录中的 Chrome 助手版本验证失败。' }
    }

    Write-Host "本地平台 v$($current.version) 已运行 $base" -ForegroundColor Green
    Write-Host "商品库 $database"
    Write-Host "Chrome 助手 $helper"
    Write-Host '如果 Chrome 已经开着，请在扩展页点原助手的「重新加载」，然后刷新 Shopee。'
    if (!$NoBrowser) { Open-Radar }
} finally {
    if ($locked) { $lock.ReleaseMutex() }
    $lock.Dispose()
}
