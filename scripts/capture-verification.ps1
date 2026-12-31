# AgentGuard Evidence Capture (Windows PowerShell)
# Captures local build, test, and dependency-audit output for the exact current checkout.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/capture-verification.ps1
# Optional: -SkipAudit or -SkipTests. Skipped gates are recorded as NOT RUN.
[CmdletBinding()]
param(
  [switch]$SkipAudit,
  [switch]$SkipTests
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repo
$sha = (git rev-parse HEAD).Trim()
$branch = (git branch --show-current).Trim()
$dirty = [bool](git status --porcelain)
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$outDir = Join-Path $repo "evidence\runs\$stamp-$($sha.Substring(0,12))"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$records = [System.Collections.Generic.List[object]]::new()
function Invoke-Gate([string]$Name, [string]$Command, [scriptblock]$Action, [bool]$Skip = $false) {
  $log = Join-Path $outDir "$Name.log"
  if ($Skip) {
    $records.Add([pscustomobject]@{ name=$Name; status='NOT RUN'; command=$Command; exitCode=$null; log=(Split-Path $log -Leaf) })
    return
  }
  "# $Name`n# Command: $Command`n# Commit: $sha`n" | Set-Content -Encoding utf8 $log
  try {
    & $Action *>&1 | Tee-Object -FilePath $log -Append | Out-Host
    $code = $LASTEXITCODE
    if ($null -eq $code) { $code = 0 }
    $status = if ($code -eq 0) { 'PASS' } else { 'FAIL' }
  } catch {
    $_ | Out-String | Add-Content -Encoding utf8 $log
    $code = 1; $status = 'FAIL'
  }
  $records.Add([pscustomobject]@{ name=$Name; status=$status; command=$Command; exitCode=$code; log=(Split-Path $log -Leaf) })
}
$envInfo = [ordered]@{
  capturedAtUtc=(Get-Date).ToUniversalTime().ToString('o')
  repository='agi-guard/agentguard'; branch=$branch; commit=$sha; workingTreeClean=(-not $dirty)
  os=[System.Runtime.InteropServices.RuntimeInformation]::OSDescription
  architecture=[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
  powershell=$PSVersionTable.PSVersion.ToString(); node=(node --version); npm=((npm.cmd --version | Out-String).Trim()); git=((git --version | Out-String).Trim())
}
Invoke-Gate 'build' 'npm run build' { npm run build }
Invoke-Gate 'tests' 'npm test' { npm test } ([bool]$SkipTests)
Invoke-Gate 'npm-audit-full' 'npm audit' { npm audit } ([bool]$SkipAudit)
Invoke-Gate 'npm-audit-production' 'npm audit --omit=dev' { npm audit --omit=dev } ([bool]$SkipAudit)
$manifest = [ordered]@{ schemaVersion=1; capturedAtUtc=$envInfo.capturedAtUtc; repository=$envInfo.repository; branch=$branch; commit=$sha; workingTreeClean=(-not $dirty); environment=$envInfo; gates=@($records); note='Local evidence only. CI, independent review, deployment validation, and any skipped gates must be recorded separately.' }
$manifest | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 (Join-Path $outDir 'manifest.json')
$summary = @('# Local Verification Summary', '', "- Commit: ``$sha``", "- Branch: ``$branch``", "- Captured (UTC): $($envInfo.capturedAtUtc)", "- Working tree clean at capture start: $(-not $dirty)", '', '| Gate | Status | Exit | Log |', '|---|---|---:|---|')
foreach ($g in $records) { $summary += "| $($g.name) | $($g.status) | $($g.exitCode) | $($g.log) |" }
$summary | Set-Content -Encoding utf8 (Join-Path $outDir 'README.md')
Write-Host "Evidence saved to: $outDir"
if (@($records | Where-Object status -eq 'FAIL').Count -gt 0) { exit 1 }

