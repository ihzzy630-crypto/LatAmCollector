param(
    [string]$CertificateThumbprint,
    [string]$CompilerPath = (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
    [string]$SignToolPath
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -LiteralPath (Join-Path $project 'chrome_extension\manifest.json') -Raw | ConvertFrom-Json
$application = Join-Path $project 'dist\LatAmCollector.exe'
$source = Join-Path $PSScriptRoot 'LatAmCollector.iss'
$setup = Join-Path $project "dist\LatAmCollector-Setup-$($manifest.version)-x64.exe"

if (!(Test-Path -LiteralPath $CompilerPath -PathType Leaf)) { throw 'Inno Setup 6 compiler was not found.' }
if (!(Test-Path -LiteralPath $application -PathType Leaf)) { throw 'Build dist\LatAmCollector.exe before compiling the setup.' }

function Assert-Signature([string]$path, [string]$thumbprint) {
    $signature = Get-AuthenticodeSignature -LiteralPath $path
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $thumbprint -or
        !$signature.TimeStamperCertificate) {
        throw "Expected a valid, timestamped Authenticode signature in $path. Verification reported $($signature.Status)."
    }
}

$arguments = @("/DAppVersion=$($manifest.version)")
if ($CertificateThumbprint) {
    $thumbprint = $CertificateThumbprint -replace '\s', ''
    if ($thumbprint -notmatch '^[A-Fa-f0-9]{40}$') { throw 'Specify a Windows certificate thumbprint.' }
    $certificate = Get-Item -LiteralPath "Cert:\CurrentUser\My\$thumbprint"
    if (!$certificate.HasPrivateKey -or $certificate.NotAfter -le (Get-Date)) {
        throw 'The signing certificate needs an accessible private key and a valid expiration date.'
    }
    if (!$SignToolPath) {
        $sdk = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
        $SignToolPath = Get-ChildItem -LiteralPath $sdk -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
            Sort-Object { [version]$_.Name } -Descending |
            ForEach-Object { Join-Path $_.FullName 'x64\signtool.exe' } |
            Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
            Select-Object -First 1
    }
    if (!$SignToolPath -or !(Test-Path -LiteralPath $SignToolPath -PathType Leaf)) {
        throw 'Install the Windows SDK Signing Tools or supply -SignToolPath.'
    }
    $timestamp = 'http://timestamp.digicert.com'
    & $SignToolPath sign /sha1 $thumbprint /fd SHA256 /tr $timestamp /td SHA256 $application
    if ($LASTEXITCODE -ne 0) { throw "Authenticode signing failed with exit code $LASTEXITCODE." }
    Assert-Signature $application $thumbprint

    $signCommand = '$q' + $SignToolPath + '$q sign /sha1 ' + $thumbprint +
        ' /fd SHA256 /tr ' + $timestamp + ' /td SHA256 $f'
    $arguments += @('/DAuthenticode', "/Slatam-authenticode=$signCommand")
}

& $CompilerPath @arguments $source
if ($LASTEXITCODE -ne 0) { throw "Inno Setup exited with code $LASTEXITCODE." }
if (!(Test-Path -LiteralPath $setup -PathType Leaf)) { throw "The installer was not created at $setup." }
if ($CertificateThumbprint) { Assert-Signature $setup $thumbprint }
