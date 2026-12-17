; Inno Setup script: per-user installer for opencode-claude-voice. No admin rights needed.
; Build from the repository root after building bin\rec.exe:
;   set OCV_VERSION=0.1.0
;   iscc installer\windows.iss
#define AppVersion GetEnv("OCV_VERSION")
#if AppVersion == ""
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{B3C1B7E2-6E0B-4F6E-9C55-5A1F0C0E7A11}
AppName=OpenCode Claude Voice
AppVersion={#AppVersion}
AppPublisher=tkirkland
AppPublisherURL=https://github.com/tkirkland/opencode-claude-voice
DefaultDirName={localappdata}\opencode-claude-voice
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=opencode-claude-voice-{#AppVersion}-windows-x64-setup
Compression=lzma2
SolidCompression=yes
UninstallDisplayName=OpenCode Claude Voice

[Files]
Source: "..\tui.js"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\lib\*.js"; DestDir: "{app}\lib"; Flags: ignoreversion
Source: "..\bin\rec.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "cli-config.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\cli-config.ps1"" -Action add -PluginPath ""{app}"""; Flags: runhidden; StatusMsg: "Adding the plugin to OpenCode's cli.json..."

[UninstallRun]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\cli-config.ps1"" -Action remove -PluginPath ""{app}"""; Flags: runhidden; RunOnceId: "RemoveCliEntry"
