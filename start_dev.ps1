# Start miaoda dev server from PowerShell
# Avoids Git Bash path mapping issues
Set-Location $PSScriptRoot

$env:NODE_ENV = "development"
$env:MIAODA_LOCAL_DEV = "1"

# Load .env.local
Get-Content .env.local | ForEach-Object {
    if ($_ -match '^\s*([^#].+?)\s*=\s*(.+)\s*$') {
        $key = $matches[1]
        $value = $matches[2].Trim('"').Trim("'")
        Set-Item -Path "env:$key" -Value $value
    }
}

Write-Host "Starting dev server + client..."
npx --no-install concurrently --names "server,client" --prefix-colors "blue,green" --kill-others-on-fail "npx nest start --watch --ts" "npx vite --config vite.config.ts"
