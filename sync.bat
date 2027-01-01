@echo off
setlocal
cd /d "%~dp0"

REM ==================================
REM Account Settings
REM ==================================

REM Default account (empty = clasp default)
set "ACCOUNT="

REM Set account directly in BAT if desired:
REM set "ACCOUNT=accountB"

REM account.txt overrides BAT settings
if exist "%~dp0account.txt" (
    set /p "ACCOUNT="<"%~dp0account.txt"
)

REM ==================================
REM Check Project
REM ==================================

if not exist ".clasp.json" (
    echo ERROR: .clasp.json not found.
    pause
    exit /b 1
)

where clasp >nul 2>&1
if errorlevel 1 (
    echo ERROR: clasp not found.
    pause
    exit /b 1
)

echo.
echo ================================
echo       GAS Sync Tool
echo ================================
echo.

if defined ACCOUNT (
    echo Account: %ACCOUNT%
) else (
    echo Account: default
)

echo Directory: %CD%
echo.
echo 1. Pull  [GAS to PC]
echo 2. Push  [PC to GAS]
echo 3. Exit
echo.

choice /c 123 /n /m "Select [1/2/3]: "

if errorlevel 3 goto END
if errorlevel 2 goto PUSH
if errorlevel 1 goto PULL
goto END

:PULL
echo.
echo Pulling...

if defined ACCOUNT (
    call clasp pull --user "%ACCOUNT%"
) else (
    call clasp pull
)

goto RESULT

:PUSH
echo.
echo WARNING: Remote source will be overwritten.
choice /c YN /m "Continue?"

if errorlevel 2 goto END
if not errorlevel 1 goto END

echo.
echo Pushing...

if defined ACCOUNT (
    call clasp push --user "%ACCOUNT%"
) else (
    call clasp push
)

goto RESULT

:RESULT
echo.
if errorlevel 1 (
    echo ERROR: Operation failed.
) else (
    echo SUCCESS: Operation completed.
)
echo.
pause

:END
endlocal
