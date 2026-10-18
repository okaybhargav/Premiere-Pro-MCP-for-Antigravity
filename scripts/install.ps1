<#
.SYNOPSIS
    Installs the Premiere MCP Bridge CEP extension for Adobe Premiere Pro 2019 (v13.x).

.DESCRIPTION
    Copies C:\PremiereMCP\cep-extension into the current user's CEP extensions folder:
    %APPDATA%\Adobe\CEP\extensions\com.antigravity.premiere.mcp
    Does not touch any other Adobe extensions and does not modify registry security settings
    unless explicitly requested via -EnablePlayerDebugMode.
#>
[CmdletBinding()]
param(
    [string]$SourceDir = "",
    [string]$ExtensionId = "com.antigravity.premiere.mcp",
    [switch]$EnablePlayerDebugMode
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($SourceDir)) {
    $projectRoot = Split-Path -Parent $PSScriptRoot
    $SourceDir = Join-Path $projectRoot "cep-extension"
}

Write-Host "=== Premiere Pro 2019 MCP CEP Extension Installer ===" -ForegroundColor Cyan

# 1. Verify source directory and manifest
if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) {
    throw "CEP source directory not found: $SourceDir"
}

$manifestPath = Join-Path $SourceDir "CSXS\manifest.xml"
$hostJsxPath  = Join-Path $SourceDir "host\premiere.jsx"
$panelJsPath  = Join-Path $SourceDir "panel.js"
$indexPath    = Join-Path $SourceDir "index.html"

foreach ($requiredFile in @($manifestPath, $hostJsxPath, $panelJsPath, $indexPath)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw "Required CEP extension file missing: $requiredFile"
    }
}

# 2. Check Premiere Pro 2019 installation
$premiereExe = "C:\Program Files\Adobe\Adobe Premiere Pro CC 2019\Adobe Premiere Pro.exe"
if (Test-Path -LiteralPath $premiereExe -PathType Leaf) {
    $ver = (Get-Item -LiteralPath $premiereExe).VersionInfo.ProductVersion
    Write-Host "[OK] Found Adobe Premiere Pro 2019 ($ver) at $premiereExe" -ForegroundColor Green
} else {
    Write-Host "[WARN] Adobe Premiere Pro 2019 not found at default path: $premiereExe" -ForegroundColor Yellow
}

# 3. Ensure user CEP extensions directory exists and is writable
$cepRoot = Join-Path $env:APPDATA "Adobe\CEP\extensions"
if (-not (Test-Path -LiteralPath $cepRoot -PathType Container)) {
    Write-Host "Creating user CEP extensions directory: $cepRoot" -ForegroundColor Yellow
    New-Item -Path $cepRoot -ItemType Directory -Force | Out-Null
}

$targetDir = Join-Path $cepRoot $ExtensionId
Write-Host "Installing extension to: $targetDir" -ForegroundColor Cyan

# 4. Copy only this extension directory cleanly
if (Test-Path -LiteralPath $targetDir -PathType Container) {
    Remove-Item -LiteralPath $targetDir -Recurse -Force
}
New-Item -Path $targetDir -ItemType Directory -Force | Out-Null
Copy-Item -Path (Join-Path $SourceDir "*") -Destination $targetDir -Recurse -Force

# Verify installed files
$installedManifest = Join-Path $targetDir "CSXS\manifest.xml"
if (-not (Test-Path -LiteralPath $installedManifest -PathType Leaf)) {
    throw "Installation verification failed: $installedManifest not found after copy."
}
Write-Host "[OK] CEP extension installed successfully to $targetDir" -ForegroundColor Green

# 5. Inspect CEP CSXS.9 unsigned extension development setting (PlayerDebugMode)
$csxs9Key = "HKCU:\Software\Adobe\CSXS.9"
$debugModeVal = $null
if (Test-Path -Path $csxs9Key) {
    $prop = Get-ItemProperty -Path $csxs9Key -Name "PlayerDebugMode" -ErrorAction SilentlyContinue
    if ($null -ne $prop) {
        $debugModeVal = [string]$prop.PlayerDebugMode
    }
}

if ($debugModeVal -eq "1") {
    Write-Host "[OK] HKCU:\Software\Adobe\CSXS.9 PlayerDebugMode is already set to 1." -ForegroundColor Green
} else {
    if ($EnablePlayerDebugMode) {
        if (-not (Test-Path -Path $csxs9Key)) {
            New-Item -Path $csxs9Key -Force | Out-Null
        }
        Set-ItemProperty -Path $csxs9Key -Name "PlayerDebugMode" -Value "1" -Type String
        Write-Host "[OK] Enabled HKCU:\Software\Adobe\CSXS.9 PlayerDebugMode = 1." -ForegroundColor Green
    } else {
        Write-Host "[WARN] HKCU:\Software\Adobe\CSXS.9 PlayerDebugMode is not set to 1." -ForegroundColor Yellow
        Write-Host "       Unsigned CEP panels require PlayerDebugMode=1 in CSXS.9 for Premiere Pro 2019." -ForegroundColor Yellow
        Write-Host "       To enable manually, run:" -ForegroundColor Yellow
        Write-Host "       reg add HKCU\Software\Adobe\CSXS.9 /v PlayerDebugMode /t REG_SZ /d 1 /f" -ForegroundColor White
    }
}

Write-Host ""
Write-Host "Next step in Premiere Pro 2019:" -ForegroundColor Cyan
Write-Host "  Open Premiere Pro 2019 -> Window -> Extensions -> Premiere MCP Bridge" -ForegroundColor White
