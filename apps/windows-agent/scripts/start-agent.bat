@echo off
title PrintSetu Agent
cd /d "%~dp0"
if exist "%~dp0node.exe" (
  "%~dp0node.exe" "%~dp0apps\windows-agent\src\cli.js" >> "%LOCALAPPDATA%\PrintSetu\logs\agent.log" 2>&1
) else (
  node "%~dp0apps\windows-agent\src\cli.js" >> "%LOCALAPPDATA%\PrintSetu\logs\agent.log" 2>&1
)
