param(
  [switch]$SkipNodeTests,
  [switch]$SkipMsi
)
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $repo

$node = (Get-Command node.exe -ErrorAction Stop).Source
$versionText = (& $node --version).Trim().TrimStart("v")
if ([version]$versionText -lt [version]"22.13.0") {
  throw "Node.js 22.13.0+ is required. Found $versionText."
}

Write-Host "== Engine dependencies and build =="
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw "npm ci failed." }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw "Engine build failed." }

if (!$SkipNodeTests) {
  $listener = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue
  if ($listener) { throw "Port 8080 is occupied. Stop the local AgentGuard engine before running the full test suite." }
  npm.cmd test
  if ($LASTEXITCODE -ne 0) { throw "Engine test suite failed." }
}
npm.cmd audit
if ($LASTEXITCODE -ne 0) { throw "Engine npm audit failed." }
npm.cmd pack --dry-run
if ($LASTEXITCODE -ne 0) { throw "Engine package dry-run failed." }

Write-Host "== Desktop frontend =="
Set-Location (Join-Path $repo "dashboard")
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw "Desktop npm ci failed." }
npm.cmd audit
if ($LASTEXITCODE -ne 0) { throw "Desktop npm audit failed." }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw "Desktop frontend build failed." }

Write-Host "== Rust formatting, lint and tests =="
Set-Location (Join-Path $repo "dashboard\src-tauri")
cargo fmt --check
if ($LASTEXITCODE -ne 0) { throw "Rust formatting check failed." }
cargo clippy --all-targets -- -D warnings
if ($LASTEXITCODE -ne 0) { throw "Rust clippy failed." }
cargo test
if ($LASTEXITCODE -ne 0) { throw "Rust bridge tests failed." }

if (!$SkipMsi) {
  Write-Host "== Windows MSI package =="
  Set-Location (Join-Path $repo "dashboard")
  npm.cmd run tauri -- build --bundles msi
  if ($LASTEXITCODE -ne 0) { throw "Tauri MSI build failed." }
  Write-Host "MSI artifacts:"
  $msiFiles = Get-ChildItem (Join-Path $repo "dashboard\src-tauri\target\release\bundle\msi") -Filter *.msi
  if (!$msiFiles) { throw "Tauri build completed without producing an MSI." }
  $msiFiles | Select-Object FullName,Length
  $msiFiles | Get-FileHash -Algorithm SHA256 | Format-Table -AutoSize
}

Write-Host "Production candidate build checks completed."
