Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
appRoot = fso.GetAbsolutePathName(dir & "\..\..\..")
sh.CurrentDirectory = appRoot
sh.Run "cmd.exe /c """ & dir & "\start-agent.bat""", 0, False
