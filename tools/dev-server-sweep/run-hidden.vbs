' Starts sweep.mjs --apply with no window (window style 0) and waits for it,
' so a scheduled run never flashes a console on screen and the task's Last Result is node's exit code.
' Any arguments given to this script (such as --idle-hours 6) are passed on to sweep.mjs.
' The script writes what it did to log\sweep.jsonl beside this file.
Option Explicit
Dim shell, folder, args, i, exitCode
Set shell = CreateObject("WScript.Shell")
folder = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = folder
args = ""
For i = 0 To WScript.Arguments.Count - 1
  args = args & " """ & WScript.Arguments(i) & """"
Next
exitCode = shell.Run("node """ & folder & "\sweep.mjs"" --apply" & args, 0, True)
WScript.Quit exitCode
