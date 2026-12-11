& {
    $ErrorActionPreference = 'Stop'
    $version = '0.10.14'
    $systemUrl = 'http://127.0.0.1:8765/api/system'
    function Read-LeidaSystem {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $systemUrl -TimeoutSec 2
        [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) | ConvertFrom-Json
    }

    $current = $null
    try { $current = Read-LeidaSystem } catch {}
    $activeRoot = $null
    if ($current.connectors.shopee -and $current.database -match '[\\/]data[\\/]latam_collector\.db$' -and
        (Test-Path -LiteralPath $current.database -PathType Leaf)) {
        $candidate = Split-Path -Parent (Split-Path -Parent $current.database)
        if ((Test-Path -LiteralPath (Join-Path $candidate 'LatAmCollector.exe') -PathType Leaf) -or
            (Test-Path -LiteralPath (Join-Path $candidate 'launcher.py') -PathType Leaf)) {
            $activeRoot = $candidate
        }
    }
    $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{14E201DE-F964-49EF-9FB8-C577FEC647F0}_is1'
    $registered = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
    $defaultRoot = Join-Path $env:LOCALAPPDATA 'Programs\Leida'
    $legacyRoot = Join-Path $env:LOCALAPPDATA 'Programs\LatAmCollector'
    $root = @($activeRoot, $registered.InstallLocation, 'D:\gpt专用文件\LatAmCollector', $legacyRoot, $defaultRoot) |
        Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -First 1
    if ($root) {
        $root = (Get-Item -LiteralPath $root).FullName
        if ($root.Length -gt [IO.Path]::GetPathRoot($root).Length) {
            $root = $root.TrimEnd([char[]]'\/')
        }
    } else { $root = $defaultRoot }

    $app = Join-Path $root 'LatAmCollector.exe'
    $database = Join-Path $root 'data\latam_collector.db'
    function Test-LeidaReady($status) {
        return ($status.version -eq $version -and $status.database -and
                [IO.Path]::GetFullPath($status.database) -eq [IO.Path]::GetFullPath($database))
    }

    if (Test-LeidaReady $current) {
        $manifest = Join-Path $root 'chrome_extension\manifest.json'
        $helperVersion = $null
        try { $helperVersion = (Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
        if ($helperVersion -eq $version) {
            Write-Host "Leida v$version 已启动。商品库位于 $database" -ForegroundColor Green
            return
        }
    }

    $setup = Join-Path $env:TEMP "Leida-$version.exe"
    $sha256 = '__INSTALLER_SHA256__'
    $url = "https://github.com/ihzzy630-crypto/LatAmCollector/releases/download/windows-v$version-preview/Leida.exe"
    if (!(Test-Path -LiteralPath $setup -PathType Leaf) -or (Get-FileHash -LiteralPath $setup).Hash -ne $sha256) {
        Write-Host "正在下载 Leida v$version…"
        $ProgressPreference = 'SilentlyContinue'
        Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $setup
    }
    if ((Get-FileHash -LiteralPath $setup).Hash -ne $sha256) { throw '安装包校验失败。' }

    $running = @(Get-Process -Name 'LatAmCollector' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $app })
    $pidFile = Join-Path $root 'data\server.pid'
    $launcher = Join-Path $root 'launcher.py'
    if ((Test-Path -LiteralPath $launcher) -and (Test-Path -LiteralPath $pidFile)) {
        $serverId = 0
        if ([int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$serverId)) {
            $server = Get-CimInstance Win32_Process -Filter "ProcessId=$serverId" -ErrorAction SilentlyContinue
            $launcherArgument = '(?:^|[\s"])' + [regex]::Escape($launcher) + '(?:[\s"]|$)'
            $venvPython = Join-Path $root '.venv\Scripts\python.exe'
            $venvPythonw = Join-Path $root '.venv\Scripts\pythonw.exe'
            if ($server.Name -in @('python.exe', 'pythonw.exe') -and
                ($server.CommandLine -match $launcherArgument -or
                    ($server.ExecutablePath -in @($venvPython, $venvPythonw) -and
                     $server.CommandLine -match '(?:^|[\s"\\/])launcher\.py(?:[\s"]|$)'))) {
                $running += @(Get-Process -Id $serverId -ErrorAction SilentlyContinue)
            }
        }
    }
    if ($running.Count) {
        Write-Host '正在关闭旧版 Leida…'
        $running | Stop-Process -Force -ErrorAction SilentlyContinue
        $running | Wait-Process -Timeout 15
    }

    $log = Join-Path $env:TEMP "Leida-$version-install.log"
    Write-Host "正在升级到 v$version（$root）…"
    $targetDirectory = if ($root.EndsWith('\')) { $root + '.' } else { $root }
    $setupArgs = "/SILENT /NORESTART /CLOSEAPPLICATIONS /DIR=`"$targetDirectory`" /LOG=`"$log`""
    $install = Start-Process -FilePath $setup -ArgumentList $setupArgs -Wait -PassThru
    if ($install.ExitCode -ne 0) { throw "安装未完成（退出码 $($install.ExitCode)）。日志位于 $log" }
    Start-Process -FilePath $app -WorkingDirectory $root

    $deadline = (Get-Date).AddSeconds(60)
    $lastStatus = '本地服务暂未回应'
    do {
        try {
            $current = Read-LeidaSystem
            if (Test-LeidaReady $current) {
                Write-Host "Leida v$version 已启动。商品库位于 $database" -ForegroundColor Green
                return
            }
            $lastStatus = "本地服务报告 v$($current.version)，商品库位于 $($current.database)"
        } catch { $lastStatus = $_.Exception.Message }
        Start-Sleep -Milliseconds 700
    } while ((Get-Date) -lt $deadline)
    $startupLog = Join-Path $root 'data\startup.log'
    throw "安装器已结束。$lastStatus。启动日志位于 $startupLog"
}
