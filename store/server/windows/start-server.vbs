' Starts store\server\local-server.mjs silently in the background on Windows.
' Safe to run multiple times: exits quietly if port 8787 is already listening.
Option Explicit

Dim fso, shell, scriptDir, serverScript, nodeExe, candidates, candidate, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
serverScript = fso.BuildPath(fso.GetParentFolderName(scriptDir), "local-server.mjs")

nodeExe = ""
candidates = Array( _
  shell.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe"), _
  shell.ExpandEnvironmentStrings("%ProgramFiles(x86)%\nodejs\node.exe"), _
  shell.ExpandEnvironmentStrings("%LocalAppData%\Programs\nodejs\node.exe") _
)
For Each candidate In candidates
  If fso.FileExists(candidate) Then
    nodeExe = """" & candidate & """"
    Exit For
  End If
Next

If nodeExe = "" Then
  On Error Resume Next
  Dim execObj, found
  Set execObj = shell.Exec("where node")
  If Err.Number = 0 Then
    found = Trim(execObj.StdOut.ReadLine())
    If found <> "" And fso.FileExists(found) Then
      nodeExe = """" & found & """"
    End If
  End If
  On Error GoTo 0
End If

If nodeExe = "" Then
  MsgBox "Node.js (v18+) is not installed on Windows." & vbCrLf & vbCrLf & _
         "Install it with: winget install OpenJS.NodeJS.LTS" & vbCrLf & _
         "or from https://nodejs.org, then run install-startup.bat again.", _
         vbExclamation, "1337 Discord Profile Hover"
  WScript.Quit 1
End If

cmd = nodeExe & " """ & serverScript & """ --quiet-if-running"
shell.Run cmd, 0, False
