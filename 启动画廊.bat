@echo off
setlocal
cd /d "%~dp0"
chcp 65001 > nul
title Lumina Gallery
set PYTHONUTF8=1
if exist ".venv\Scripts\python.exe" (
  ".venv\Scripts\python.exe" start.py
) else (
  python start.py
)
if errorlevel 1 pause
