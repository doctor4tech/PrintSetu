; PrintSetu Shop Windows Installer (Inno Setup 6)
; Dedicated installer for Shop Owners (bundles PC Print Agent + Shop Portal launcher).
; Shares AppId/data layout with PrintSetu-Setup so upgrading from legacy v0.1.x replaces
; the running background agent cleanly and PRESERVES {localappdata}\PrintSetuData.

#define AppName "PrintSetu Shop"
#define AppVersion "0.1.0"
#define ShopPortalUrl "https://doctor4tech.github.io/PrintSetu/admin/shop.html?standalone=1"
#define LocalAgentUrl "http://127.0.0.1:4780/admin"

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
OutputBaseFilename=PrintSetu-Shop-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupIconFile=shop.ico
UninstallDisplayIcon={app}\shop.ico

[Files]
Source: "..\..\package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\apps\windows-agent\*"; DestDir: "{app}\apps\windows-agent"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "node_modules\*"
Source: "..\..\apps\customer-portal\*"; DestDir: "{app}\apps\customer-portal"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\apps\admin-portal\*"; DestDir: "{app}\apps\admin-portal"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\packages\*"; DestDir: "{app}\packages"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "node_modules\*"
Source: "..\..\database\migrations\*"; DestDir: "{app}\database\migrations"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "shop.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "printer.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "launch-app-url.vbs"; DestDir: "{app}"; Flags: ignoreversion
Source: "build\node.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "build\SumatraPDF.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "build\node_modules\*"; DestDir: "{app}\node_modules"; Flags: ignoreversion recursesubdirs createallsubdirs

[Dirs]
Name: "{localappdata}\PrintSetuData"
Name: "{localappdata}\PrintSetuData\uploads"
Name: "{localappdata}\PrintSetuData\backups"
Name: "{localappdata}\PrintSetuData\logs"

[Icons]
Name: "{userdesktop}\PrintSetu Shop"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#ShopPortalUrl}"""; IconFilename: "{app}\shop.ico"; Comment: "Open PrintSetu Shop Owner Portal"
Name: "{userdesktop}\PrintSetu PC Agent"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#LocalAgentUrl}"""; IconFilename: "{app}\printer.ico"; Comment: "Pair & monitor your Windows PC Print Agent"
Name: "{userprograms}\PrintSetu Shop\PrintSetu Shop Portal"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#ShopPortalUrl}"""; IconFilename: "{app}\shop.ico"
Name: "{userprograms}\PrintSetu Shop\PrintSetu PC Agent Pairing"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#LocalAgentUrl}"""; IconFilename: "{app}\printer.ico"
Name: "{userprograms}\PrintSetu Shop\Open Agent Log"; Filename: "{win}\notepad.exe"; Parameters: """{localappdata}\PrintSetuData\logs\agent.log"""; IconFilename: "{app}\shop.ico"
Name: "{userprograms}\PrintSetu Shop\Open Data Folder"; Filename: "{win}\explorer.exe"; Parameters: """{localappdata}\PrintSetuData"""; IconFilename: "{app}\shop.ico"
Name: "{userstartup}\PrintSetu Agent"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\apps\windows-agent\scripts\run-hidden.vbs"""; WorkingDir: "{app}"; IconFilename: "{app}\shop.ico"

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\apps\windows-agent\scripts\run-hidden.vbs"""; WorkingDir: "{app}"; Flags: nowait runhidden; StatusMsg: "Starting PrintSetu Shop Agent..."
Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#LocalAgentUrl}"""; Description: "Open PrintSetu PC Agent (Connect Key)"; Flags: nowait postinstall skipifsilent
Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#ShopPortalUrl}"""; Description: "Open PrintSetu Shop Owner Portal"; Flags: nowait postinstall skipifsilent unchecked

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -Command ""Get-CimInstance Win32_Process | Where-Object {{ $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine -match 'apps\\windows-agent\\src\\cli\.js|start-agent\.bat' }} | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"""; Flags: runhidden; RunOnceId: "StopPrintSetuShopAgent"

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
      if MsgBox('Do you also want to PERMANENTLY delete all PrintSetu Shop data, orders, backups, and settings in ' + DataDir + '? Choose No to keep your data safe.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(DataDir, True, True, True);
    end;
  end;
end;
