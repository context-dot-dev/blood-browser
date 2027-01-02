@echo off
rem Linux blood-browser inside WSL 2 (serve --cdp, serve --webdriver, mcp, run, agent, or any page command).
setlocal
set "BLOOD_BROWSER_NO_UPDATE_NOTIFIER=1"
if "%BLOOD_WSL_DISTRO%"=="" (
  wsl.exe --exec env BLOOD_BROWSER_NO_UPDATE_NOTIFIER=1 /usr/local/bin/blood-browser %*
) else (
  wsl.exe -d "%BLOOD_WSL_DISTRO%" --exec env BLOOD_BROWSER_NO_UPDATE_NOTIFIER=1 /usr/local/bin/blood-browser %*
)
