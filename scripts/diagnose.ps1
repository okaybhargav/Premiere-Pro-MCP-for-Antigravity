<#
.SYNOPSIS
    Diagnoses the Premiere Pro 2019 MCP environment, CEP installation, Antigravity config, and live bridge health.
#>
[CmdletBinding()]
param(
    [switch]$Json
)

$ErrorActionPreference = "Continue"

$projectRoot = Split-Path -Parent $PSScriptRoot
$report = [ordered]@{
    timestamp = (Get-Date).ToString("o")
    nodeVersion = $null
    npmVersion = $null
    premiereInstalled = $false
    premierePath = "C:\Program Files\Adobe\Adobe Premiere Pro CC 2019\Adobe Premiere Pro.exe"
    premiereVersion = $null
    premiereRunning = $false
    premiereProcessId = $null
    ameInstalled = $false
    amePath = "C:\Program Files\Adobe\Adobe Media Encoder CC 2019\Adobe Media Encoder.exe"
    ameVersion = $null
    cepEngineVersion = $null
    csxs9PlayerDebugMode = $null
    cepExtensionInstalled = $false
    cepExtensionPath = (Join-Path $env:APPDATA "Adobe\CEP\extensions\com.antigravity.premiere.mcp")
    antigravityConfigPath = (Join-Path $env:USERPROFILE ".gemini\config\mcp_config.json")
    antigravityConfigured = $false
    bridgeStateFileExists = $false
    bridgeReachable = $false
    bridgeStatus = $null
}

# 1. Node & npm
try {
    $report.nodeVersion = (& node --version 2>$null).Trim()
} catch {}
try {
    $report.npmVersion = (& npm.cmd --version 2>$null).Trim()
} catch {}

# 2. Premiere Pro 2019 & AME 2019
if (Test-Path -LiteralPath $report.premierePath -PathType Leaf) {
    $report.premiereInstalled = $true
    $report.premiereVersion = (Get-Item -LiteralPath $report.premierePath).VersionInfo.ProductVersion
}
$cepEngineExe = "C:\Program Files\Adobe\Adobe Premiere Pro CC 2019\CEPHtmlEngine\CEPHtmlEngine.exe"
if (Test-Path -LiteralPath $cepEngineExe -PathType Leaf) {
    $report.cepEngineVersion = (Get-Item -LiteralPath $cepEngineExe).VersionInfo.ProductVersion
}
if (Test-Path -LiteralPath $report.amePath -PathType Leaf) {
    $report.ameInstalled = $true
    $report.ameVersion = (Get-Item -LiteralPath $report.amePath).VersionInfo.ProductVersion
}

# 3. Running Premiere Process
$pproProc = Get-Process -Name "Adobe Premiere Pro" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -ne $pproProc) {
    $report.premiereRunning = $true
    $report.premiereProcessId = $pproProc.Id
}

# 4. CSXS.9 PlayerDebugMode
$csxs9Key = "HKCU:\Software\Adobe\CSXS.9"
if (Test-Path -Path $csxs9Key) {
    $prop = Get-ItemProperty -Path $csxs9Key -Name "PlayerDebugMode" -ErrorAction SilentlyContinue
    if ($null -ne $prop) {
        $report.csxs9PlayerDebugMode = [string]$prop.PlayerDebugMode
    }
}

# 5. CEP Extension Installation
$manifestFile = Join-Path $report.cepExtensionPath "CSXS\manifest.xml"
$hostFile     = Join-Path $report.cepExtensionPath "host\premiere.jsx"
if ((Test-Path -LiteralPath $manifestFile -PathType Leaf) -and (Test-Path -LiteralPath $hostFile -PathType Leaf)) {
    $report.cepExtensionInstalled = $true
}

# 6. Antigravity MCP Configuration
if (Test-Path -LiteralPath $report.antigravityConfigPath -PathType Leaf) {
    try {
        $cfg = Get-Content -LiteralPath $report.antigravityConfigPath -Raw | ConvertFrom-Json
        if ($null -ne $cfg.mcpServers -and $null -ne $cfg.mcpServers.'premiere-pro-2019') {
            $report.antigravityConfigured = $true
        }
    } catch {}
}

# 7. Bridge State & Live HTTP Status
$stateFile = Join-Path $projectRoot ".bridge-state.json"
if (Test-Path -LiteralPath $stateFile -PathType Leaf) {
    $report.bridgeStateFileExists = $true
    try {
        $stateJson = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        $port = if ($stateJson.port) { $stateJson.port } else { 17890 }
        $token = $stateJson.token
        if ($token) {
            $uri = "http://127.0.0.1:$port/api/panel/status"
            $resp = Invoke-RestMethod -Uri $uri -Headers @{ "X-Premiere-Bridge-Token" = $token } -Method Get -TimeoutSec 2 -ErrorAction Stop
            $report.bridgeReachable = $true
            $report.bridgeStatus = $resp
        }
    } catch {}
}

if ($Json) {
    $report | ConvertTo-Json -Depth 6
    exit 0
}

Write-Host "=== Premiere Pro 2019 MCP Diagnostic Report ===" -ForegroundColor Cyan
Write-Host ("Node.js Version         : {0}" -f $(if ($report.nodeVersion) { $report.nodeVersion } else { "MISSING" }))
Write-Host ("npm Version             : {0}" -f $(if ($report.npmVersion) { $report.npmVersion } else { "MISSING" }))
Write-Host ("Premiere Pro 2019       : {0} ({1})" -f $(if ($report.premiereInstalled) { "Installed" } else { "NOT FOUND" }), $(if ($report.premiereVersion) { $report.premiereVersion } else { "N/A" }))
Write-Host ("CEP HtmlEngine          : {0}" -f $(if ($report.cepEngineVersion) { $report.cepEngineVersion } else { "N/A" }))
Write-Host ("Media Encoder 2019      : {0} ({1})" -f $(if ($report.ameInstalled) { "Installed" } else { "NOT FOUND" }), $(if ($report.ameVersion) { $report.ameVersion } else { "N/A" }))
Write-Host ("Premiere Running Now    : {0}" -f $(if ($report.premiereRunning) { "YES (PID $($report.premiereProcessId))" } else { "NO" }))
Write-Host ("CSXS.9 PlayerDebugMode  : {0}" -f $(if ($report.csxs9PlayerDebugMode) { $report.csxs9PlayerDebugMode } else { "NOT SET" }))
Write-Host ("CEP Extension Installed : {0} ({1})" -f $(if ($report.cepExtensionInstalled) { "YES" } else { "NO" }), $report.cepExtensionPath)
Write-Host ("Antigravity MCP Config  : {0} ({1})" -f $(if ($report.antigravityConfigured) { "CONFIGURED" } else { "NOT CONFIGURED" }), $report.antigravityConfigPath)
Write-Host ("Bridge State File       : {0}" -f $(if ($report.bridgeStateFileExists) { "PRESENT" } else { "NOT YET CREATED" }))
Write-Host ("Live Bridge Reachable   : {0}" -f $(if ($report.bridgeReachable) { "YES (Panel Connected: $($report.bridgeStatus.panelConnected))" } else { "NO (Starts when MCP server runs)" }))
