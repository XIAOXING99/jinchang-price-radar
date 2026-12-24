Option Explicit
Dim shell, fileSystem, root, command, exitCode
Set shell = CreateObject("WScript.Shell")
Set fileSystem = CreateObject("Scripting.FileSystemObject")
root = fileSystem.GetParentFolderName(WScript.ScriptFullName)
command = "node.exe " & Chr(34) & root & "\scripts\ensure-server.mjs" & Chr(34)
exitCode = shell.Run(command, 0, True)
WScript.Quit exitCode
