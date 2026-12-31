# Prints one JSON object for sweep.mjs: every process (pid, parent pid, name, command line, program path,
# Windows session, start time) and every listening TCP socket (owning pid, local address, port).
# Read-only; safe to run by hand: powershell -NoProfile -NonInteractive -WindowStyle Hidden -File snapshot.ps1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$processes = @(Get-CimInstance Win32_Process | ForEach-Object {
  [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name; cmd = $_.CommandLine;
    exe = $_.ExecutablePath; session = $_.SessionId;
    created = $(if ($_.CreationDate) { $_.CreationDate.ToString('o') } else { '' }) }
})
$listening = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  [pscustomobject]@{ pid = $_.OwningProcess; address = $_.LocalAddress; port = $_.LocalPort }
})
[Console]::Out.WriteLine((@{ processes = $processes; listening = $listening } | ConvertTo-Json -Compress -Depth 3))
