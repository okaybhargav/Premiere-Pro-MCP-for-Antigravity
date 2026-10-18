<#
.SYNOPSIS
    Uninstalls the Premiere MCP Bridge CEP extension for Adobe Premiere Pro 2019.

.DESCRIPTION
    Cleanly removes %APPDATA%\Adobe\CEP\extensions\com.antigravity.premiere.mcp
    without modifying any other Adobe extensions or user projects.
#>
[CmdletBinding()]
param(
    [string]$ExtensionId = "com.antigravity.premiere.mcp",
    [switch]$RemoveBridgeState
)

$ErrorActionPreference = "Stop"

Write-Host "=== Premiere Pro 2019 MCP CEP Extension Uninstaller ===" -ForegroundColor Cyan

$cepRoot = Join-Path $env:APPDATA "Adobe\CEP\extensions"
$targetDir = Join-Path $cepRoot $ExtensionId

if (Test-Path -LiteralPath $targetDir -PathType Container) {
    Remove-Item -LiteralPath $targetDir -Recurse -Force
    Write-Host "[OK] Removed CEP extension directory: $targetDir" -ForegroundColor Green
} else {
    Write-Host "[INFO] CEP extension directory not present (already uninstalled): $targetDir" -ForegroundColor Yellow
}

if ($RemoveBridgeState) {
    $stateFile = Join-Path (Split-Path -Parent $PSScriptRoot) ".bridge-state.json"
    if (Test-Path -LiteralPath $stateFile -PathType Leaf) {
        Remove-Item -LiteralPath $stateFile -Force
        Write-Host "[OK] Removed bridge state file: $stateFile" -ForegroundColor Green
    }
}

Write-Host "Uninstall complete." -ForegroundColor Cyan
