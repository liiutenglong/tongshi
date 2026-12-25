@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 24 first. & pause & exit /b 1)
node scripts\release.mjs --check || (echo Files changed or missing. Run pnpm run verify to rebuild. & pause & exit /b 1)
node scripts\local-lab.mjs
pause
