@echo off
title AnimeDex Local Server
echo Starting AnimeDex on http://localhost:8888/Login.html ...
start "" http://localhost:8888/Login.html
where python >nul 2>nul
if %errorlevel%==0 (
  python -m http.server 8888
) else (
  npx --yes serve -l 8888
)
