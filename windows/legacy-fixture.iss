#ifndef AppVersion
  #define AppVersion "0.10.2"
#endif

[Setup]
AppId={{14E201DE-F964-49EF-9FB8-C577FEC647F0}
AppName=LatAmCollector
AppVersion={#AppVersion}
AppPublisher=LatAmCollector
AppPublisherURL=https://github.com/ihzzy630-crypto/LatAmCollector
AppSupportURL=https://github.com/ihzzy630-crypto/LatAmCollector/issues
AppUpdatesURL=https://github.com/ihzzy630-crypto/LatAmCollector/releases
VersionInfoVersion={#AppVersion}
DefaultDirName={code:DefaultInstallDir}
DefaultGroupName=LatAmCollector
DisableWelcomePage=yes
DisableProgramGroupPage=yes
DisableDirPage=no
DisableReadyPage=yes
DisableFinishedPage=yes
UsePreviousAppDir=yes
PrivilegesRequired=lowest
MinVersion=10.0
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
CloseApplications=yes
RestartApplications=no
UninstallDisplayIcon={app}\LatAmCollector.exe
SourceDir=..
OutputDir=dist
OutputBaseFilename=LatAmCollector-Setup-{#AppVersion}-x64
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes
#ifdef Authenticode
SignTool=latam-authenticode
SignedUninstaller=yes
#endif

[Tasks]
Name: "autostart"; Description: "Start the local service when I sign in to Windows"; Flags: unchecked

[Files]
Source: "dist\LatAmCollector.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "chrome_extension\*"; DestDir: "{app}\chrome_extension"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "build\review_models\*"; DestDir: "{app}\review_models"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "windows\Windows-Guide.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "LICENSE"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userdesktop}\LatAmCollector"; Filename: "{app}\LatAmCollector.exe"; WorkingDir: "{app}"
Name: "{group}\LatAmCollector"; Filename: "{app}\LatAmCollector.exe"; WorkingDir: "{app}"
Name: "{group}\Chrome Helper Folder"; Filename: "{win}\explorer.exe"; Parameters: """{app}\chrome_extension"""
Name: "{group}\Windows Guide"; Filename: "{app}\Windows-Guide.txt"
Name: "{userstartup}\LatAmCollector-AutoStart"; Filename: "{app}\LatAmCollector.exe"; Parameters: "--no-browser"; WorkingDir: "{app}"; Tasks: autostart

[Run]
Filename: "{app}\LatAmCollector.exe"; WorkingDir: "{app}"; Flags: nowait skipifsilent

[Code]
var
  AutoStartChoice: TNewCheckBox;

procedure InitializeWizard;
begin
  AutoStartChoice := TNewCheckBox.Create(WizardForm);
  AutoStartChoice.Parent := WizardForm.DirEdit.Parent;
  AutoStartChoice.Left := WizardForm.DirEdit.Left;
  AutoStartChoice.Top := WizardForm.DirEdit.Top + WizardForm.DirEdit.Height + ScaleY(14);
  AutoStartChoice.Width := WizardForm.DirEdit.Width;
  AutoStartChoice.Caption := 'Start LatAmCollector when I sign in to Windows';
  AutoStartChoice.Checked := WizardIsTaskSelected('autostart');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := PageID = wpSelectTasks;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpSelectDir then
    WizardForm.NextButton.Caption := SetupMessage(msgButtonInstall);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  if (CurPageID = wpSelectDir) and not WizardSilent() then
  begin
    if AutoStartChoice.Checked then
      WizardSelectTasks('autostart')
    else
      WizardSelectTasks('!autostart');
  end;
  Result := True;
end;

function DefaultInstallDir(Param: String): String;
var
  LegacyDir: String;
begin
  LegacyDir := 'D:\gpt' + #$4E13 + #$7528 + #$6587 + #$4EF6 + '\LatAmCollector';
  if FileExists(LegacyDir + '\data\latam_collector.db') or
     FileExists(LegacyDir + '\launcher.py') or FileExists(LegacyDir + '\LatAmCollector.exe') then
    Result := LegacyDir
  else
    Result := ExpandConstant('{localappdata}\Programs\LatAmCollector');
end;
