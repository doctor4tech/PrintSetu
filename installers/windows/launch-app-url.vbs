' PrintSetu desktop app-mode URL launcher (zero console flash)
' Prefers Microsoft Edge / Google Chrome in frameless --app mode, falls back to default browser.
Option Explicit

Dim sh, fso, url, pf, pf86, la, candidates, i, p
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

If WScript.Arguments.Count < 1 Then WScript.Quit 1
url = WScript.Arguments(0)

pf = sh.ExpandEnvironmentStrings("%ProgramFiles%")
pf86 = sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%")
la = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%")

candidates = Array( _
  pf86 & "\Microsoft\Edge\Application\msedge.exe", _
  pf & "\Microsoft\Edge\Application\msedge.exe", _
  pf & "\Google\Chrome\Application\chrome.exe", _
  pf86 & "\Google\Chrome\Application\chrome.exe", _
  la & "\Google\Chrome\Application\chrome.exe" _
)

For i = 0 To UBound(candidates)
  p = candidates(i)
  If fso.FileExists(p) Then
    sh.Run """" & p & """ --app=""" & url & """", 1, False
    WScript.Quit 0
  End If
Next

' Fallback to system default browser
sh.Run """" & url & """", 1, False
