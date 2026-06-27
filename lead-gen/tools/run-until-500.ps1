#!/usr/bin/env pwsh
## Run loop: repeatedly run the pipeline in 10-minute chunks until we have 500 leads.
## This script is intended to be executed in a persistent PowerShell terminal.

while ($true) {
    $count = (Get-ChildItem -Path "storage\datasets\default" -Filter "lead_*.json" -ErrorAction SilentlyContinue | Measure-Object).Count
    Write-Host "Current Clean Dental Lead Count: $count" -ForegroundColor Cyan

    if ($count -ge 500) {
        Write-Host "Target Milestone of 500 Reached! Initiating final export compilation..." -ForegroundColor Green
        npx tsx src/scripts/compileLeads.ts
        break
    }

    Write-Host "Launching next 10-minute processing chunk (legacy engine ON)..." -ForegroundColor Yellow
    $env:PLAYWRIGHT_HEADLESS = "true"
    $env:LEAD_TARGET = "500"
    # Ensure legacy engine is enabled for faster extraction
    $env:LEGACY_ENGINE = "1"

    npx tsx src/index.ts

    # Optional short pause to let the system settle before the next iteration
    Start-Sleep -Seconds 5
}
