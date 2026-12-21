@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
pushd "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" if exist "dist\preview\app\TraceAttention.exe" (
  start "" "%~dp0dist\preview\app\TraceAttention.exe" "--user-data-dir=%APPDATA%\TraceAttention-P4-Preview" --records
  popd
  exit /b 0
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Electron is missing. Run npm ci in this folder first.
  pause
  exit /b 1
)
start "" "node_modules\electron\dist\electron.exe" "." --records
popd
endlocal
