$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'preview-app.ps1') -ClientHost '127.0.0.1' -ClientPort 5175
