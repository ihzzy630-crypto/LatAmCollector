@echo off
setlocal
set "REPO=ihzzy630-crypto/LatAmCollector"
set "SRC=%USERPROFILE%\source\LatAmCollector"
where git >nul 2>&1
if errorlevel 1 (
  winget install --id Git.Git --exact --source winget
  goto restart
)
where gh >nul 2>&1
if errorlevel 1 (
  winget install --id GitHub.cli --exact --source winget
  goto restart
)
gh auth status --hostname github.com >nul 2>&1
if errorlevel 1 (
  gh auth login --hostname github.com --git-protocol https --web || goto failed
)
gh auth setup-git --hostname github.com || goto failed
gh api repos/%REPO% --jq ".permissions.push" | findstr /x true >nul
if errorlevel 1 (
  echo This account has no push permission. Check gh auth status.
  goto failed
)
if exist "%~dp0..\.git" set "SRC=%~dp0.."
if not exist "%SRC%\.git" (
  git clone "https://github.com/%REPO%.git" "%SRC%" || goto failed
)
cd /d "%SRC%" || goto failed
git remote get-url --push origin | findstr /i /x /l "https://github.com/%REPO%.git" >nul || goto failed
git remote get-url origin | findstr /i /x /l "https://github.com/%REPO%.git" >nul || goto failed
git fetch origin main || goto failed
git push --dry-run origin HEAD:refs/heads/main || echo Sync your local branch with main before pushing.
echo Source directory: %CD%
git status --short --branch
echo [1] Pull main (fast-forward only)  [2] Push committed changes to main  [3] Exit
choice /c 123
if errorlevel 3 goto finish
if errorlevel 2 goto push
git merge --ff-only FETCH_HEAD || goto failed
goto finish
:push
git log --oneline FETCH_HEAD..HEAD || goto failed
git diff --stat FETCH_HEAD...HEAD || goto failed
choice /m "Publish the listed commits to the public main branch"
if errorlevel 2 goto finish
git push origin HEAD:refs/heads/main || goto failed
goto finish
:restart
echo After installation, reopen this file. If winget is unavailable, install Git for Windows and GitHub CLI first.
goto finish
:failed
echo Setup or sync failed. Review the error above.
pause
exit /b 1
:finish
pause
