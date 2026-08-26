#Requires -Version 5.1
<#
    Local Mistral Chat - launcher

    Creates/uses a local virtual environment, installs dependencies if needed,
    and starts the FastAPI server which also serves the frontend.
#>

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RootDir

# 1. Check Python availability
$pythonCmd = $null
foreach ($candidate in @("python", "py")) {
    if (Get-Command $candidate -ErrorAction SilentlyContinue) {
        $pythonCmd = $candidate
        break
    }
}
if (-not $pythonCmd) {
    Write-Error "Python was not found on PATH. Install Python 3.10+ and try again."
    exit 1
}

Write-Host "Using Python: $(& $pythonCmd --version)" -ForegroundColor Cyan

# 2. Create .venv if it doesn't exist
$venvDir = Join-Path $RootDir ".venv"
$venvPython = Join-Path $venvDir "Scripts\python.exe"

if (-not (Test-Path $venvPython)) {
    Write-Host "Creating virtual environment at .venv ..." -ForegroundColor Cyan
    & $pythonCmd -m venv $venvDir
}

# 3. "Activate" (just invoke the venv's python/pip directly, no need to dot-source Activate.ps1)
$venvPip = Join-Path $venvDir "Scripts\pip.exe"

# 4. Install requirements if necessary (marker file avoids reinstalling every run)
$reqFile = Join-Path $RootDir "requirements.txt"
$marker = Join-Path $venvDir ".requirements-installed"
$needsInstall = $true
if ((Test-Path $marker) -and (Get-Item $marker).LastWriteTime -ge (Get-Item $reqFile).LastWriteTime) {
    $needsInstall = $false
}

if ($needsInstall) {
    Write-Host "Installing dependencies..." -ForegroundColor Cyan
    & $venvPython -m pip install --upgrade pip | Out-Null
    & $venvPython -m pip install -r $reqFile
    New-Item -ItemType File -Path $marker -Force | Out-Null
} else {
    Write-Host "Dependencies already installed." -ForegroundColor DarkGray
}

# 5. Ensure data directory exists
$dataDir = Join-Path $RootDir "data"
if (-not (Test-Path $dataDir)) {
    New-Item -ItemType Directory -Path $dataDir | Out-Null
}

# 6. Start FastAPI (backend/main.py) with backend/ on the path
$env:PYTHONPATH = Join-Path $RootDir "backend"

Write-Host ""
Write-Host "Starting Local Mistral Chat..." -ForegroundColor Green
Write-Host "Open: http://127.0.0.1:8000" -ForegroundColor Green
Write-Host "Press Ctrl+C to stop." -ForegroundColor DarkGray
Write-Host ""

& $venvPython -m uvicorn main:app --host 127.0.0.1 --port 8000 --app-dir backend
