#ifndef AppVersion
  #define AppVersion "0.10.49"
#endif
#define ProductName "Leida"

[Setup]
AppId={{14E201DE-F964-49EF-9FB8-C577FEC647F0}
AppName={#ProductName}
AppVersion={#AppVersion}
AppVerName={#ProductName} {#AppVersion}
AppPublisher={#ProductName}
AppPublisherURL=https://github.com/ihzzy630-crypto/LatAmCollector
AppSupportURL=https://github.com/ihzzy630-crypto/LatAmCollector/issues
AppUpdatesURL=https://github.com/ihzzy630-crypto/LatAmCollector/releases
VersionInfoVersion={#AppVersion}
VersionInfoDescription={#ProductName}安装程序
VersionInfoProductName={#ProductName}
DefaultDirName={code:DefaultInstallDir}
DefaultGroupName={#ProductName}
UsePreviousGroup=no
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
UninstallDisplayName={#ProductName}
SourceDir=..
OutputDir=dist
OutputBaseFilename=Leida
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupLogging=yes
#ifdef Authenticode
SignTool=latam-authenticode
SignedUninstaller=yes
#endif

[Messages]
SetupAppTitle=安装
SetupWindowTitle=%1 安装程序
UninstallAppTitle=卸载
UninstallAppFullTitle=%1 卸载程序
ExitSetupTitle=取消安装
ExitSetupMessage=安装尚未完成。确定退出吗？
ButtonBack=上一步
ButtonNext=下一步
ButtonInstall=安装
ButtonOK=确定
ButtonCancel=取消
ButtonYes=是
ButtonNo=否
ButtonFinish=完成
ButtonBrowse=浏览...
ButtonWizardBrowse=浏览...
ButtonNewFolder=新建文件夹
WizardSelectDir=安装位置
SelectDirDesc=选择 [name] 的安装目录。
SelectDirLabel3=程序将安装到以下目录。
SelectDirBrowseLabel=新电脑可直接安装。升级时请选择原目录，以保留商品库。
DiskSpaceMBLabel=至少需要 [mb] MB 可用空间。
WizardInstalling=正在安装
InstallingLabel=正在安装 [name]，请稍候。
StatusClosingApplications=正在关闭旧版程序...
StatusExtractFiles=正在解压文件...
StatusCreateIcons=正在创建快捷方式...
StatusRunProgram=即将完成安装...

[CustomMessages]
StartOnLogin=登录 Windows 时自动启动

[Tasks]
Name: "autostart"; Description: "{cm:StartOnLogin}"; Flags: unchecked

[Files]
Source: "dist\LatAmCollector.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "chrome_extension\*"; DestDir: "{app}\chrome_extension"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "build\review_models\*"; DestDir: "{app}\review_models"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "windows\Windows-Guide.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "LICENSE"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
Type: files; Name: "{app}\chrome_extension\shein_queue.js"
Type: files; Name: "{app}\chrome_extension\amazon_market.js"
Type: files; Name: "{app}\chrome_extension\amazon_queue.js"
Type: files; Name: "{app}\chrome_extension\amazon_reader.js"
Type: files; Name: "{app}\chrome_extension\queue_keywords.js"

[Icons]
Name: "{userdesktop}\{#ProductName}"; Filename: "{app}\LatAmCollector.exe"; WorkingDir: "{app}"
Name: "{group}\{#ProductName}"; Filename: "{app}\LatAmCollector.exe"; WorkingDir: "{app}"
Name: "{group}\助手目录"; Filename: "{win}\explorer.exe"; Parameters: """{app}\chrome_extension"""
Name: "{group}\使用说明"; Filename: "{app}\Windows-Guide.txt"
Name: "{userstartup}\{#ProductName}"; Filename: "{app}\LatAmCollector.exe"; Parameters: "--no-browser"; WorkingDir: "{app}"; Tasks: autostart

[Run]
Filename: "{app}\LatAmCollector.exe"; WorkingDir: "{app}"; Flags: nowait skipifsilent

[Code]
var
  AutoStartChoice: TNewCheckBox;

function IsAppShortcut(const LinkPath, TargetPath, ArgumentPath: String): Boolean;
var
  Shell, Folder, Item, Shortcut: Variant;
  ActualTarget, Arguments: String;
begin
  Result := False;
  if not FileExists(LinkPath) then
    Exit;
  try
    Shell := CreateOleObject('Shell.Application');
    Folder := Shell.NameSpace(ExtractFileDir(LinkPath));
    Item := Folder.ParseName(ExtractFileName(LinkPath));
    Shortcut := Item.GetLink;
    ActualTarget := Shortcut.Path;
    Arguments := Shortcut.Arguments;
    Result := (CompareText(ActualTarget, TargetPath) = 0) and
      ((ArgumentPath = '') or (Pos(Uppercase('"' + ArgumentPath + '"'), Uppercase(Arguments)) > 0));
  except
    Log('Unable to inspect shortcut ' + LinkPath);
  end;
end;

procedure RemoveAppShortcut(const LinkPath, TargetPath, ArgumentPath: String);
begin
  if IsAppShortcut(LinkPath, TargetPath, ArgumentPath) then
    if not DeleteFile(LinkPath) then
      Log('Unable to remove old shortcut ' + LinkPath);
end;

procedure InitializeWizard;
var
  PreviousStartup, InstallDir: String;
begin
  AutoStartChoice := TNewCheckBox.Create(WizardForm);
  AutoStartChoice.Parent := WizardForm.DirEdit.Parent;
  AutoStartChoice.Left := WizardForm.DirEdit.Left;
  AutoStartChoice.Top := WizardForm.DirEdit.Top + WizardForm.DirEdit.Height + ScaleY(14);
  AutoStartChoice.Width := WizardForm.DirEdit.Width;
  AutoStartChoice.Caption := CustomMessage('StartOnLogin');
  InstallDir := WizardDirValue();
  PreviousStartup := ExpandConstant('{userstartup}\LatAmCollector-AutoStart.lnk');
  AutoStartChoice.Checked := WizardIsTaskSelected('autostart') or
    IsAppShortcut(PreviousStartup, InstallDir + '\.venv\Scripts\pythonw.exe', InstallDir + '\launcher.py');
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

procedure CurStepChanged(CurStep: TSetupStep);
var
  OldDesktop, OldStartup, OldGroup, Executable, Python: String;
begin
  if CurStep <> ssPostInstall then
    Exit;
  OldDesktop := ExpandConstant('{userdesktop}\LatAmCollector.lnk');
  OldStartup := ExpandConstant('{userstartup}\LatAmCollector-AutoStart.lnk');
  OldGroup := ExpandConstant('{userprograms}\LatAmCollector');
  Executable := ExpandConstant('{app}\LatAmCollector.exe');
  Python := ExpandConstant('{app}\.venv\Scripts\pythonw.exe');
  RemoveAppShortcut(OldDesktop, Executable, '');
  RemoveAppShortcut(OldStartup, Executable, '');
  RemoveAppShortcut(OldDesktop, Python, ExpandConstant('{app}\open_platform.py'));
  RemoveAppShortcut(OldStartup, Python, ExpandConstant('{app}\launcher.py'));
  RemoveAppShortcut(OldGroup + '\LatAmCollector.lnk', Executable, '');
  RemoveAppShortcut(OldGroup + '\Chrome Helper Folder.lnk', ExpandConstant('{win}\explorer.exe'),
    ExpandConstant('{app}\chrome_extension'));
  RemoveAppShortcut(OldGroup + '\Windows Guide.lnk', ExpandConstant('{app}\Windows-Guide.txt'), '');
  RemoveDir(OldGroup);
end;

function HasPreviousInstall(const Directory: String): Boolean;
begin
  Result := FileExists(Directory + '\data\latam_collector.db') or
    FileExists(Directory + '\launcher.py') or FileExists(Directory + '\LatAmCollector.exe');
end;

function DefaultInstallDir(Param: String): String;
var
  OldLocal: String;
begin
  OldLocal := ExpandConstant('{localappdata}\Programs\LatAmCollector');
  if HasPreviousInstall(OldLocal) then
    Result := OldLocal
  else
    Result := ExpandConstant('{localappdata}\Programs\{#ProductName}');
end;
