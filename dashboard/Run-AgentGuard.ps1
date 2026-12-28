param(
  [string]$EngineRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
  [string]$ConfigPath = (Join-Path $EngineRoot "agentguard.runtime.json"),
  [string]$DesktopExe = (Join-Path $PSScriptRoot "src-tauri\target\release\agentguard-dashboard.exe"),
  [int]$StartupTimeoutSeconds = 30
)
$ErrorActionPreference = "Stop"

$node = (Get-Command node.exe -ErrorAction Stop).Source
$nodeVersionText = (& $node --version).Trim().TrimStart("v")
$nodeVersion = [version]$nodeVersionText
if ($nodeVersion -lt [version]"22.13.0") {
  throw "AgentGuard requires Node.js 22.13.0 or newer. Found $nodeVersionText."
}
if (!(Test-Path -LiteralPath $ConfigPath)) {
  throw "Missing local engine config: $ConfigPath. Copy agentguard.config.example.json to agentguard.runtime.json and set a strong inspectionToken."
}
if (!(Test-Path -LiteralPath (Join-Path $EngineRoot "dist\cli.js"))) {
  throw "Engine build missing. From the repository root run: npm ci; npm run build."
}
if (!(Test-Path -LiteralPath $DesktopExe)) {
  throw "Desktop executable missing: $DesktopExe. Build it with dashboard\Build-Production.ps1."
}

$config = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace([string]$config.inspectionToken)) {
  throw "inspectionToken is required in the local engine config."
}
$port = [int]$config.listenPort
if ($port -lt 1 -or $port -gt 65535) { throw "Invalid listenPort in engine config." }
$engineUrl = "http://127.0.0.1:$port"
$healthUrl = "$engineUrl/__agentguard/health"
$headers = @{ "x-agentguard-token" = [string]$config.inspectionToken }

function Test-AgentGuardHealth {
  try {
    $health = Invoke-RestMethod -Method Get -Uri $healthUrl -Headers $headers -TimeoutSec 2
    return ($health.name -eq "agentguard" -and $health.ok -eq $true)
  } catch { return $false }
}

if (!(Test-AgentGuardHealth)) {
  $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
  if ($listener) {
    throw "Port $port is already occupied, but the process did not authenticate as this AgentGuard instance. Refusing to start a second engine."
  }

  $logDir = Join-Path $env:LOCALAPPDATA "AgentGuard\logs"
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  $stdout = Join-Path $logDir "engine.stdout.log"
  $stderr = Join-Path $logDir "engine.stderr.log"

  $previousUrl = $env:AGENTGUARD_ENGINE_URL
  $previousToken = $env:AGENTGUARD_INSPECTION_TOKEN
  $previousConfig = $env:AGENTGUARD_CONFIG_PATH
  try {
    $env:AGENTGUARD_ENGINE_URL = $engineUrl
    $env:AGENTGUARD_INSPECTION_TOKEN = [string]$config.inspectionToken
    $env:AGENTGUARD_CONFIG_PATH = (Resolve-Path -LiteralPath $ConfigPath).Path
    $quotedConfig = '"' + (Resolve-Path -LiteralPath $ConfigPath).Path + '"'
    $engineProcess = Start-Process -FilePath $node -ArgumentList "dist/cli.js start --config $quotedConfig" -WorkingDirectory $EngineRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $deadline = (Get-Date).AddSeconds($StartupTimeoutSeconds)
    $ready = $false
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Seconds 1
      if ($engineProcess.HasExited) {
        throw "AgentGuard engine exited during startup. Check $stderr."
      }
      if (Test-AgentGuardHealth) { $ready = $true; break }
    }
    if (!$ready) { throw "AgentGuard did not become healthy within $StartupTimeoutSeconds seconds. Check $stderr." }
  } finally {
    $env:AGENTGUARD_ENGINE_URL = $previousUrl
    $env:AGENTGUARD_INSPECTION_TOKEN = $previousToken
    $env:AGENTGUARD_CONFIG_PATH = $previousConfig
  }
}

$oldUrl = $env:AGENTGUARD_ENGINE_URL
$oldToken = $env:AGENTGUARD_INSPECTION_TOKEN
try {
  $env:AGENTGUARD_ENGINE_URL = $engineUrl
  $env:AGENTGUARD_INSPECTION_TOKEN = [string]$config.inspectionToken
  Start-Process -FilePath $DesktopExe -WorkingDirectory (Split-Path -Parent $DesktopExe) | Out-Null
} finally {
  $env:AGENTGUARD_ENGINE_URL = $oldUrl
  $env:AGENTGUARD_INSPECTION_TOKEN = $oldToken
}
Write-Output "AgentGuard Desktop launched against $engineUrl."
