; PrintSetu Standalone Windows Installer (Inno Setup 6)
; Program files install under {localappdata}\PrintSetu
; Business data (SQLite DB, uploads, backups, logs) lives separately under {localappdata}\PrintSetuData
; Normal upgrades and standard uninstalls PRESERVE business data.

#define AppName "PrintSetu"
#define AppVersion "0.1.0"

[Setup]
AppId={{B4A9C7E1-2F58-4D9A-9E12-77B34C91F602}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=PrintSetu
DefaultDirName={localappdata}\PrintSetu
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=output
OutputBaseFilename=PrintSetu-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupIconFile=printer.ico
UninstallDisplayIcon={app}\printer.ico

[Files]
Source: "..\..\package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\apps\windows-agent\*"; DestDir: "{app}\apps\windows-agent"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "node_modules\*"
Source: "..\..\apps\customer-portal\*"; DestDir: "{app}\apps\customer-portal"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\apps\admin-portal\*"; DestDir: "{app}\apps\admin-portal"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\packages\*"; DestDir: "{app}\packages"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "node_modules\*"
Source: "..\..\database\migrations\*"; DestDir: "{app}\database\migrations"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "printer.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "build\node.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "build\SumatraPDF.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "build\node_modules\*"; DestDir: "{app}\node_modules"; Flags: ignoreversion recursesubdirs createallsubdirs

[Dirs]
Name: "{localappdata}\PrintSetuData"
Name: "{localappdata}\PrintSetuData\uploads"
Name: "{localappdata}\PrintSetuData\backups"
Name: "{localappdata}\PrintSetuData\logs"

[Icons]
Name: "{userdesktop}\PrintSetu"; Filename: "http://127.0.0.1:4780/admin"; IconFilename: "{app}\printer.ico"; Comment: "Open PrintSetu Counter & Admin Portal"
Name: "{userprograms}\PrintSetu\PrintSetu Counter & Admin"; Filename: "http://127.0.0.1:4780/admin"; IconFilename: "{app}\printer.ico"
Name: "{userprograms}\PrintSetu\PrintSetu Customer Portal"; Filename: "http://127.0.0.1:4780/"; IconFilename: "{app}\printer.ico"
Name: "{userprograms}\PrintSetu\PrintSetu - Open Agent Log"; Filename: "{win}\notepad.exe"; Parameters: """{localappdata}\PrintSetuData\logs\agent.log"""; IconFilename: "{app}\printer.ico"
Name: "{userprograms}\PrintSetu\PrintSetu - Open Data Folder"; Filename: "{win}\explorer.exe"; Parameters: """{localappdata}\PrintSetuData"""; IconFilename: "{app}\printer.ico"
Name: "{userstartup}\PrintSetu Agent"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\apps\windows-agent\scripts\run-hidden.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\printer.ico"

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\apps\windows-agent\scripts\run-hidden.vbs"""; WorkingDir: "{app}"; Flags: nowait runhidden; StatusMsg: "Starting PrintSetu Agent..."
Filename: "http://127.0.0.1:4780/admin"; Description: "Open PrintSetu Counter & Admin Portal"; Flags: nowait postinstall skipifsilent shellexec

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""Get-CimInstance Win32_Process | Where-Object {{ $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine -match 'apps\\windows-agent\\src\\cli\.js|start-agent\.bat' }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"""; Flags: runhidden; RunOnceId: "StopPrintSetuAgent"

[UninstallDelete]
; Only removes program files; PrintSetuData is explicitly preserved unless user confirms deletion.
Type: filesandordirs; Name: "{app}"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  AppDirEsc: String;
begin
  { Stop any running PrintSetu Agent from this install directory so files can be upgraded cleanly. }
  AppDirEsc := ExpandConstant('{app}');
  StringChangeEx(AppDirEsc, '''', '''''', True);
  Exec('powershell.exe',
    '-NoProfile -ExecutionPolicy Bypass -Command "$d=''' + AppDirEsc + '''; Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.ToLower().Contains($d.ToLower()) -and ($_.CommandLine -match ''cli\.js|start-agent\.bat'') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"',
    '', SW_HIDE, ewWaitUntilTerminated, Code);
  Sleep(500);
  Result := '';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep = usPostUninstall then
  begin
    DataDir := ExpandConstant('{localappdata}\PrintSetuData');
    if DirExists(DataDir) then
    begin
      if MsgBox('Do you also want to PERMANENTLY delete all PrintSetu business data, orders, backups, and settings in ' + DataDir + '? Choose No to keep your data safe.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(DataDir, True, True, True);
    end;
  end;
end;
