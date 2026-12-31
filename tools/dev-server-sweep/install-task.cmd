@echo off
setlocal
rem Creates the "dev-server-sweep" scheduled task for the current user; no elevation needed.
rem   install-task.cmd [interval-hours] [idle-hours]
rem interval-hours: how often the sweep runs, 1 to 23 (default 4).
rem idle-hours: the idle limit handed to sweep.mjs --idle-hours (default 4).
rem The task runs run-hidden.vbs through wscript.exe, which starts node with no window; what it did goes to log\sweep.jsonl here.
rem Safe to run again: /F replaces a task of the same name.
rem Remove it with: schtasks /Delete /TN dev-server-sweep /F
set "DIR=%~dp0"
set "EVERY=%~1"
if "%EVERY%"=="" set "EVERY=4"
set "IDLE=%~2"
if "%IDLE%"=="" set "IDLE=4"
for /f "delims=0123456789" %%x in ("%EVERY%%IDLE%") do (
  echo Both values must be whole numbers of hours, for example: install-task.cmd 4 4
  exit /b 1
)
if not exist "%DIR%keep.txt" (
  echo keep.txt is missing beside this script. Copy keep.example.txt to keep.txt and edit it first.
  exit /b 1
)
schtasks /Create /F /TN dev-server-sweep /SC HOURLY /MO %EVERY% /TR "wscript.exe \"%DIR%run-hidden.vbs\" --idle-hours %IDLE%"
if errorlevel 1 exit /b 1
schtasks /Query /TN dev-server-sweep /V /FO LIST
