$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'The signing fixture is limited to disposable GitHub-hosted runners.' }
$repository = Split-Path -Parent $PSScriptRoot
$root = Join-Path $env:RUNNER_TEMP 'LatAmCollector signature fixture'
$destination = Join-Path $env:RUNNER_TEMP 'LatAmCollector signature fixture installation'
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Path $root, $dist, (Join-Path $root 'build\review_models') -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $repository 'windows'), (Join-Path $repository 'chrome_extension') -Destination $root -Recurse
Copy-Item -LiteralPath (Join-Path $repository 'LICENSE') -Destination $root
Set-Content -LiteralPath (Join-Path $root 'build\review_models\fixture.txt') -Value 'Test-only placeholder'
Add-Type -TypeDefinition @'
public static class Fixture {
    public static void Main() {
        var marker = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "latam-setup-fixture-started");
        System.IO.File.WriteAllText(marker, "started");
    }
}
'@ -OutputAssembly (Join-Path $dist 'LatAmCollector.exe') -OutputType WindowsApplication

function Install-FixtureThroughWizard([string]$setup) {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $install = Start-Process -FilePath $setup -ArgumentList @('/NORESTART', ('/DIR="' + $destination + '"')) -PassThru
    $rootWindow = [System.Windows.Automation.AutomationElement]::RootElement
    $buttonCondition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    $confirm = $null
    $details = @()
    do {
        $relatedProcesses = @(Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($setup)) -ErrorAction SilentlyContinue)
        $ids = @($install.Id) + @($relatedProcesses.Id)
        $children = $rootWindow.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
        $details = @()
        foreach ($window in $children | Where-Object {
            $_.Current.ProcessId -in $ids -or $_.Current.Name -like 'Setup*LatAmCollector*'
        }) {
            $buttons = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $buttonCondition)
            $details += $window.Current.Name + ' [' + (($buttons | ForEach-Object { $_.Current.Name }) -join ', ') + ']'
            $confirm = $buttons | Where-Object {
                $_.Current.IsEnabled -and $_.Current.Name.Replace('&', '') -in @('Install', 'Next', 'Next >')
            } | Select-Object -First 1
            if ($confirm) { break }
        }
        if ($confirm) { break }
        Start-Sleep -Milliseconds 400
    } while ([DateTime]::UtcNow -lt $deadline -and !$install.HasExited)
    if (!$confirm) { throw ('The installer action was unavailable. Windows observed ' + ($details -join ', ')) }
    Write-Host "Clicking '$($confirm.Current.Name)' on the first page."
    $confirm.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    if (!$install.WaitForExit(25000) -or $install.ExitCode -ne 0) {
        throw 'The setup did not finish after clicking Install once.'
    }
    $marker = Join-Path ([IO.Path]::GetTempPath()) 'latam-setup-fixture-started'
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (!(Test-Path -LiteralPath $marker) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 250 }
    if (!(Test-Path -LiteralPath $marker)) { throw 'The installer did not launch the program after installation.' }
    Write-Host 'Verified the single-page install wizard and automatic launch after one click.'
}

# This certificate and its trust are limited to this disposable Windows runner.
$certificate = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=LatAmCollector CI Signing Fixture' -CertStoreLocation 'Cert:\CurrentUser\My' -HashAlgorithm SHA256 -KeyLength 2048 -NotAfter (Get-Date).AddDays(1)
$fingerprint = $certificate.Thumbprint
$public = Join-Path $root 'fixture.cer'
try {
    Export-Certificate -Cert $certificate -FilePath $public | Out-Null
    Write-Host 'Trusting the fixture certificate on the disposable runner.'
    & certutil.exe -f -addstore Root $public
    if ($LASTEXITCODE -ne 0) { throw 'The fixture root could not be registered.' }
    Write-Host 'Compiling and signing the fixture.'
    & (Join-Path $root 'windows\build-setup.ps1') -CertificateThumbprint $fingerprint
    $setup = (Get-ChildItem -LiteralPath $dist -Filter 'LatAmCollector-Setup-*-x64.exe').FullName
    Install-FixtureThroughWizard $setup
    $uninstall = (Get-ChildItem -LiteralPath $destination -Filter 'unins*.exe' | Select-Object -First 1).FullName
    foreach ($file in @($setup, (Join-Path $destination 'LatAmCollector.exe'), $uninstall)) {
        $signature = Get-AuthenticodeSignature -LiteralPath $file
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $fingerprint -or !$signature.TimeStamperCertificate) {
            throw "Incorrect Authenticode status in fixture $file. Status $($signature.Status)."
        }
        Write-Host "Verified signed and timestamped fixture $([IO.Path]::GetFileName($file))"
    }
} finally {
    Remove-Item -LiteralPath "Cert:\LocalMachine\Root\$fingerprint", "Cert:\CurrentUser\My\$fingerprint" -Force -ErrorAction SilentlyContinue
}
