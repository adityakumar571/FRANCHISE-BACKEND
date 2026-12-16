@echo off
echo ════════════════════════════════════════
echo  Backend Restart Script
echo ════════════════════════════════════════

echo.
echo [1/3] Killing all Node processes...
taskkill /F /IM node.exe /T 2>nul
timeout /t 2 /nobreak >nul

echo.
echo [2/3] Cleaning up...
cd /d "D:\FranchiseAllproject\FRANCHISE-BACKEND"

echo.
echo [3/3] Starting backend server...
echo.
echo ════════════════════════════════════════
echo  Backend is starting...
echo  Watch for "Server running on port 9001"
echo ════════════════════════════════════════
echo.

start cmd /k "cd /d D:\FranchiseAllproject\FRANCHISE-BACKEND && npm start"

echo.
echo ✅ Backend restart initiated!
echo ✅ Check the new console window for logs
echo.
echo Next: Try login with:
echo   Username: admin_manglam
echo   Password: m81av8tk
echo.
pause
