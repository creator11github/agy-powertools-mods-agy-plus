param(
  [switch]$NoCustomI18n,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error '未检测到 Node.js，请先安装 Node.js >= 22.13 后重试。'
  exit 1
}

$scriptPath = Join-Path $PSScriptRoot 'scripts\install.mjs'
$nodeArgs = @($scriptPath)
if ($NoCustomI18n) { $nodeArgs += '--no-custom-i18n' }
if ($DryRun) { $nodeArgs += '--dry-run' }

& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
