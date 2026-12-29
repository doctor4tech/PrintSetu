; PrintSetu Super Admin Windows Installer (Inno Setup 6)
; Lightweight standalone desktop app launcher for the Platform Super Admin.
; NO PC print agent, NO Node.js, NO SumatraPDF, NO local port 4780 — coexists cleanly with PrintSetu Shop.

#define AppName "PrintSetu Super Admin"
#define AppVersion "0.1.0"
#define AdminPortalUrl "https://doctor4tech.github.io/PrintSetu/admin/super-admin.html?standalone=1"
#define DownloadsUrl "https://doctor4tech.github.io/PrintSetu/downloads.html"

[Setup]
AppId={{C7F2E841-9A34-4B61-8D25-51E9A3F4B710}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=PrintSetu
DefaultDirName={localappdata}\PrintSetuAdmin
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=output
OutputBaseFilename=PrintSetu-Admin-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupIconFile=admin.ico
UninstallDisplayIcon={app}\admin.ico

[Files]
Source: "admin.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "launch-app-url.vbs"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userdesktop}\PrintSetu Super Admin"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#AdminPortalUrl}"""; IconFilename: "{app}\admin.ico"; Comment: "Open PrintSetu Super Admin Console"
Name: "{userprograms}\PrintSetu Super Admin\PrintSetu Super Admin"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#AdminPortalUrl}"""; IconFilename: "{app}\admin.ico"
Name: "{userprograms}\PrintSetu Super Admin\PrintSetu Downloads Hub"; Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#DownloadsUrl}"""; IconFilename: "{app}\admin.ico"

[Run]
Filename: "{sys}\wscript.exe"; Parameters: """{app}\launch-app-url.vbs"" ""{#AdminPortalUrl}"""; Description: "Launch PrintSetu Super Admin"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}"
