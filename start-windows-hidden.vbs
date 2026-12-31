Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
AppDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = AppDir

If Not fso.FileExists(AppDir & "\server\dist\index.js") Or Not fso.FileExists(AppDir & "\client\dist\index.html") Then
  ' Pertama kali jalan: tampilkan jendela agar progres instalasi/build terlihat
  WshShell.Run "cmd /c """ & AppDir & "\start-windows.bat""", 1, False
Else
  ' Sudah terpasang: jalankan di background tanpa jendela hitam
  WshShell.Run "cmd /c start-windows.bat", 0, False
End If
