param(
  [string]$AppId = 'app_4kdhcp0vhyv59',
  [int]$ServerPort = 3002,
  [int]$ClientPort = 5175,
  [string]$ClientHost = '127.0.0.1',
  [string]$ExpectedRole = 'Superadmin',
  [switch]$NoOpenBrowser
)

$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$urlHost = if ($ClientHost -eq '0.0.0.0' -or $ClientHost -eq '::') { '127.0.0.1' } else { $ClientHost }
$previewUrl = "http://$urlHost`:$ClientPort/app/$AppId/"

function Stop-ProjectListener([int]$port) {
  $lines = & cmd.exe /d /c "netstat -ano | findstr LISTENING | findstr :$port"
  foreach ($line in @($lines)) {
    if ($line -notmatch ":$port\s+.*LISTENING\s+(\d+)\s*$") { continue }
    $processId = [int]$Matches[1]
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -eq 'node') {
      Stop-Process -Id $processId -Force -ErrorAction Stop
      continue
    }
    throw "Port $port is occupied by a process outside this Node.js project."
  }
}

function Start-HiddenNode([string[]]$arguments, [string]$stdoutLog, [string]$stderrLog) {
  return Start-Process -FilePath 'node.exe' -ArgumentList $arguments -WorkingDirectory $projectRoot `
    -WindowStyle Hidden -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog -PassThru
}

Stop-ProjectListener $ServerPort
Stop-ProjectListener $ClientPort

$runStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$serverLog = Join-Path $projectRoot "dev-preview-server-$ServerPort-$runStamp.log"
$serverErrorLog = Join-Path $projectRoot "dev-preview-server-$ServerPort-$runStamp.error.log"
$clientLog = Join-Path $projectRoot "dev-preview-client-$ClientPort-$runStamp.log"
$clientErrorLog = Join-Path $projectRoot "dev-preview-client-$ClientPort-$runStamp.error.log"

Start-Sleep -Seconds 1

Set-Content -LiteralPath $serverLog -Value '' -Encoding UTF8
Set-Content -LiteralPath $serverErrorLog -Value '' -Encoding UTF8
Set-Content -LiteralPath $clientLog -Value '' -Encoding UTF8
Set-Content -LiteralPath $clientErrorLog -Value '' -Encoding UTF8

$env:NODE_ENV = 'development'
& node (Join-Path $projectRoot 'node_modules\@nestjs\cli\bin\nest.js') build
if ($LASTEXITCODE -ne 0) {
  throw 'Backend build failed.'
}

$env:MIAODA_LOCAL_DEV = '1'
$env:MIAODA_APP_ID = $AppId
$env:MIAODA_APP_TYPE = '3'
$env:SERVER_HOST = 'localhost'
$env:SERVER_PORT = [string]$ServerPort
$serverProcess = Start-HiddenNode @('dist\server\main.js') $serverLog $serverErrorLog

$env:CLIENT_BASE_PATH = "/app/$AppId"
$env:CLIENT_DEV_PORT = [string]$ClientPort
$clientProcess = Start-HiddenNode @('node_modules\vite\bin\vite.js', '--config', 'vite.config.ts', '--host', $ClientHost, '--port', [string]$ClientPort) $clientLog $clientErrorLog

$page = $null
Write-Output "Waiting for preview services at $previewUrl"
for ($attempt = 1; $attempt -le 45; $attempt += 1) {
  try {
    $page = Invoke-WebRequest -Uri $previewUrl -Headers @{ Accept = 'text/html' } -UseBasicParsing -TimeoutSec 5
    if ($page.StatusCode -eq 200) { break }
  } catch {
    Start-Sleep -Seconds 1
  }
}
if (-not $page -or $page.StatusCode -ne 200) {
  throw "Preview did not become ready. Check $clientLog, $clientErrorLog, $serverLog and $serverErrorLog."
}

$setCookie = [string]$page.Headers['Set-Cookie']
if ($setCookie -notmatch 'suda-csrf-token=([^;]+)') {
  throw 'Preview page did not return a CSRF token.'
}
$csrfToken = $Matches[1]
$dashboardUrl = "http://localhost`:$ServerPort/app/$AppId/api/model-sync/dashboard"
$dashboardJson = & curl.exe -sS `
  -H "Cookie: suda-csrf-token=$csrfToken" `
  -H "x-suda-csrf-token: $csrfToken" `
  $dashboardUrl
if ($LASTEXITCODE -ne 0) {
  throw 'Dashboard verification request failed.'
}
$dashboard = $dashboardJson | ConvertFrom-Json
if ($dashboard.error) {
  throw "Dashboard verification failed: $($dashboard.error.message)"
}
$demoProject = $dashboard.projects | Where-Object { $_.code -eq 'DEMO' } | Select-Object -First 1
if ($dashboard.user.role -ne $ExpectedRole -or -not $demoProject) {
  throw "Preview verification failed: expected role $ExpectedRole and DEMO project. Actual role: $($dashboard.user.role)."
}

if (-not $NoOpenBrowser) {
  Start-Process $previewUrl
}

Write-Output "Preview ready: $previewUrl"
Write-Output "Role: $($dashboard.user.role)"
Write-Output "Demo project: $($demoProject.name) / $($demoProject.code)"
Write-Output "Server log: $serverLog"
Write-Output "Server error log: $serverErrorLog"
Write-Output "Client log: $clientLog"
Write-Output "Client error log: $clientErrorLog"
