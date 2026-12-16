@echo off
title Spending Tracker - Manage Users
cd /d "%~dp0"
echo Spending Tracker - User Management
echo.
node scripts/create-user.js %*
echo.
pause
