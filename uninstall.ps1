param(
  [switch]$KeepSettings
)
$ErrorActionPreference = 'Stop'
$pluginId = 'agy-powertools-mods-agy-plus'
$geminiRoot = Join-Path $HOME '.gemini'
$pluginDir = Join-Path $geminiRoot "config\plugins\$pluginId"
$dataDir = Join-Path $geminiRoot "antigravity\plugin_data\$pluginId"
$configPath = Join-Path $geminiRoot 'config\config.json'

# 1. Deregister from config.json first so Antigravity stops the sidecar cleanly
if (Test-Path -LiteralPath $configPath) {
  $raw = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8
  if (-not [string]::IsNullOrWhiteSpace($raw)) {
    $cfg = $raw | ConvertFrom-Json
    if ($cfg -is [System.Management.Automation.PSCustomObject]) {
      $changed = $false
      if ($cfg.plugins -is [System.Management.Automation.PSCustomObject] -and $cfg.plugins.PSObject.Properties[$pluginId]) {
        $cfg.plugins.PSObject.Properties.Remove($pluginId)
        $changed = $true
      }
      if ($cfg.sidecars -is [System.Management.Automation.PSCustomObject]) {
        $toRemove = @($cfg.sidecars.PSObject.Properties | Where-Object { $_.Name -eq $pluginId -or $_.Name -like "$pluginId/*" } | Select-Object -ExpandProperty Name)
        foreach ($k in $toRemove) {
          $cfg.sidecars.PSObject.Properties.Remove($k)
          $changed = $true
        }
      }
      if ($changed) {
        $json = $cfg | ConvertTo-Json -Depth 12
        Copy-Item -LiteralPath $configPath -Destination "$configPath.bak" -Force
        $tmpConfig = "$configPath.$PID.$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()).tmp"
        try {
          [System.IO.File]::WriteAllText($tmpConfig, $json + "`n", [System.Text.UTF8Encoding]::new($false))
          Move-Item -LiteralPath $tmpConfig -Destination $configPath -Force
        } catch {
          if (Test-Path -LiteralPath $tmpConfig) { Remove-Item -LiteralPath $tmpConfig -Force -ErrorAction SilentlyContinue }
          throw
        }
      }
    }
  }
}

# 2. Stop any detached agy-plus sidecar pid if recorded
$pidFile = Join-Path $dataDir 'runtime.pid'
if (Test-Path -LiteralPath $pidFile) {
  try {
    $pidVal = [int](Get-Content -LiteralPath $pidFile -Raw).Trim()
    if ($pidVal -gt 0) {
      $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $pidVal" -ErrorAction SilentlyContinue
      if ($proc -and ($proc.Name -match '^node' -and $proc.CommandLine -like '*agy-plus*main.mjs*')) {
        Stop-Process -Id $pidVal -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {}
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}

# 3. Remove plugin directory and optionally settings
if (Test-Path -LiteralPath $pluginDir) {
  Start-Sleep -Milliseconds 400
  Remove-Item -LiteralPath $pluginDir -Recurse -Force
}
if (-not $KeepSettings -and (Test-Path -LiteralPath $dataDir)) {
  Remove-Item -LiteralPath $dataDir -Recurse -Force
}

Write-Output "已卸载 $pluginId（未改动 agy-powertools 或其他插件）。"
