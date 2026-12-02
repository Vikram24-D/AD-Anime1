@echo off
title AnimeDex Local Server
echo Starting AnimeDex on http://localhost:8888/AD-Anime.html ...
start "" http://localhost:8888/AD-Anime.html
where python >nul 2>nul
if %errorlevel%==0 (
  python -m http.server 8888
) else (
  npx --yes serve -l 8888
)
