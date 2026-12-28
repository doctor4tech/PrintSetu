@echo off
setlocal EnableExtensions
title PrintSetu Agent

for %%I in ("%~dp0..\..\..") do set "APP_ROOT=%%~fI"
cd /d "%APP_ROOT%"

if not defined PRINTSETU_DATA_DIR set "PRINTSETU_DATA_DIR=%LOCALAPPDATA%\PrintSetuData"
if not defined PRINTSETU_BACKUP_DIR set "PRINTSETU_BACKUP_DIR=%PRINTSETU_DATA_DIR%\backups"
if not defined PRINTSETU_HOST set "PRINTSETU_HOST=127.0.0.1"
if not defined PRINTSETU_PORT set "PRINTSETU_PORT=4780"
if not defined PRINTSETU_DRY_RUN set "PRINTSETU_DRY_RUN=false"

if not exist "%PRINTSETU_DATA_DIR%\logs" mkdir "%PRINTSETU_DATA_DIR%\logs"
if not exist "%PRINTSETU_DATA_DIR%\uploads" mkdir "%PRINTSETU_DATA_DIR%\uploads"
if not exist "%PRINTSETU_BACKUP_DIR%" mkdir "%PRINTSETU_BACKUP_DIR%"

if exist "%APP_ROOT%\SumatraPDF.exe" (
  if not defined PRINTSETU_SUMATRA_PATH set "PRINTSETU_SUMATRA_PATH=%APP_ROOT%\SumatraPDF.exe"
)

set "LOG_FILE=%PRINTSETU_DATA_DIR%\logs\agent.log"

if exist "%APP_ROOT%\node.exe" (
  set "NODE_BIN=%APP_ROOT%\node.exe"
) else (
  set "NODE_BIN=node"
)

echo [%DATE% %TIME%] Starting PrintSetu Agent from "%APP_ROOT%" (data: "%PRINTSETU_DATA_DIR%") >> "%LOG_FILE%"
"%NODE_BIN%" "%APP_ROOT%\apps\windows-agent\src\cli.js" >> "%LOG_FILE%" 2>&1
