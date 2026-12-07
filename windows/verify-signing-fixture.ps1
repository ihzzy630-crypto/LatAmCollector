$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'The signing fixture is limited to disposable GitHub-hosted runners.' }
$repository = Split-Path -Parent $PSScriptRoot
$root = Join-Path $env:RUNNER_TEMP 'LatAmCollector signature fixture'
$destination = Join-Path $env:RUNNER_TEMP '旧版商品库 测试'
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
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class FixtureWindow {
    private delegate bool Enumerator(IntPtr handle, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr handle, Enumerator action, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr handle, StringBuilder text, int size);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr handle);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr handle);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr handle, uint message, IntPtr wparam, IntPtr lparam);

    public static string PressInstall(IntPtr parent) {
        string pressed = null;
        EnumChildWindows(parent, (handle, _) => {
            if (!IsWindowVisible(handle) || !IsWindowEnabled(handle)) return true;
            var text = new StringBuilder(256);
            GetWindowText(handle, text, text.Capacity);
            var caption = text.ToString().Replace("&", "").Trim();
            if (caption != "安装") return true;
            if (PostMessage(handle, 0x00F5, IntPtr.Zero, IntPtr.Zero)) pressed = caption;
            return false;
        }, IntPtr.Zero);
        return pressed;
    }
}
'@
    $install = Start-Process -FilePath $setup -ArgumentList @('/NORESTART', ('/DIR="' + $destination + '"'), ('/LOG="' + (Join-Path $root 'migration.log') + '"')) -PassThru
    $rootWindow = [System.Windows.Automation.AutomationElement]::RootElement
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    $confirm = $null
    $details = @()
    do {
        $relatedProcesses = @(Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($setup)) -ErrorAction SilentlyContinue)
        $ids = @($install.Id) + @($relatedProcesses.Id)
        $children = $rootWindow.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
        $details = @()
        foreach ($window in $children | Where-Object {
            $_.Current.ProcessId -in $ids -or $_.Current.Name -like '*选品雷达*安装程序*'
        }) {
            $details += $window.Current.Name
            $confirm = [FixtureWindow]::PressInstall([IntPtr]$window.Current.NativeWindowHandle)
            if ($confirm) { break }
        }
        if ($confirm) { break }
        Start-Sleep -Milliseconds 400
    } while ([DateTime]::UtcNow -lt $deadline -and !$install.HasExited)
    if (!$confirm) { throw ('The installer action was unavailable. Windows observed ' + ($details -join ', ')) }
    Write-Host "Clicked '$confirm' on the first page."
    if (!$install.WaitForExit(25000) -or $install.ExitCode -ne 0) {
        throw 'The setup did not finish after clicking Install once.'
    }
    $marker = Join-Path ([IO.Path]::GetTempPath()) 'latam-setup-fixture-started'
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (!(Test-Path -LiteralPath $marker) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 250 }
    if (!(Test-Path -LiteralPath $marker)) { throw 'The installer did not launch the program after installation.' }
    Write-Host 'Verified the single-page install wizard and automatic launch after one click.'
}

$compiler = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
& $compiler (Join-Path $root 'windows\legacy-fixture.iss') | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Legacy fixture compilation failed.' }
$legacySetup = (Get-ChildItem -LiteralPath $dist -Filter 'LatAmCollector-Setup-*-x64.exe').FullName
$legacy = Start-Process -FilePath $legacySetup -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/TASKS=autostart', ('/DIR="' + $destination + '"')) -Wait -PassThru
if ($legacy.ExitCode -ne 0) { throw 'Legacy fixture installation failed.' }
$shell = New-Object -ComObject WScript.Shell
$legacyDesktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'LatAmCollector.lnk'
$legacyStartup = Join-Path ([Environment]::GetFolderPath('Startup')) 'LatAmCollector-AutoStart.lnk'
foreach ($link in @($legacyDesktop, $legacyStartup)) {
    $shortcut = $shell.CreateShortcut($link)
    Write-Host "Old shortcut target [$($shortcut.TargetPath)] arguments [$($shortcut.Arguments)] directory [$($shortcut.WorkingDirectory)]"
    $shellApp = New-Object -ComObject Shell.Application
    $item = $shellApp.NameSpace((Split-Path -Parent $link)).ParseName((Split-Path -Leaf $link))
    Write-Host "Shell property [$($item.ExtendedProperty('System.Link.TargetParsingPath'))]"
    Write-Host "Shell link path [$($item.GetLink.Path)] target [$($item.GetLink.Target.Path)]"
}
# Exclude the marker created by no-browser startup on a previous test.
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
    $setup = (Resolve-Path -LiteralPath (Join-Path $dist 'Radar.exe')).Path
    $migrate = Start-Process -FilePath $setup -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ('/LOG="' + (Join-Path $root 'migration.log') + '"')) -Wait -PassThru
    if ($migrate.ExitCode -ne 0) { throw "Fixture upgrade exited with $($migrate.ExitCode)." }
    Get-Content -LiteralPath (Join-Path $root 'migration.log') | Select-String 'DEBUG shortcut'
    if ((Test-Path -LiteralPath $legacyDesktop) -or (Test-Path -LiteralPath $legacyStartup)) {
        throw 'A legacy shortcut was not removed.'
    }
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
