@echo off
rem Native Windows blood-browser CLI wrapper (html, text, markdown, links, eval, screenshot, pdf).
rem For serve --cdp / mcp / run / agent use blood-wsl.cmd (Linux binary inside WSL 2).
setlocal
set "BLOOD_BROWSER_NO_UPDATE_NOTIFIER=1"
if "%BLOOD_BROWSER_EXE%"=="" set "BLOOD_BROWSER_EXE=%LOCALAPPDATA%\Programs\Blood Browser\blood-browser.exe"
if not exist "%BLOOD_BROWSER_EXE%" (
  echo blood-browser is not installed at "%BLOOD_BROWSER_EXE%". Run install.ps1 -AddToPath first. 1>&2
  exit /b 2
)
"%BLOOD_BROWSER_EXE%" %*
