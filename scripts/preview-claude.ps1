$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'preview-app.ps1') -ClientHost 'localhost' -ClientPort 8080
