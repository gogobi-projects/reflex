<#
.SYNOPSIS
Repeatable root verification script for Reflex.

.DESCRIPTION
Runs mobile strict TypeScript checking, mobile Jest tests, Node tsx tests
(root integration tests and mobile unit/engine tests), companion pytest, and
optionally the iOS production Expo export.

All enabled checks run even if an earlier check fails. Exits non-zero if any
enabled check fails.

.PARAMETER IosExport
Also run `npx.cmd expo export --platform ios --output-dir <OutputDir>` from apps/mobile.

.PARAMETER OutputDir
Output directory (relative to apps/mobile, or absolute) for the optional iOS export.
Defaults to `dist`.
#>
[CmdletBinding()]
param(
    [switch]$IosExport,
    [string]$OutputDir = 'dist'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$MobileDir = Join-Path $RepoRoot 'apps\mobile'
$CompanionDir = Join-Path $RepoRoot 'apps\companion'
$TsxBin = Join-Path $MobileDir 'node_modules\.bin\tsx.cmd'
$CompanionPython = Join-Path $CompanionDir '.venv\Scripts\python.exe'
$RootTestsDir = Join-Path $RepoRoot 'tests'
$MobileSrcDir = Join-Path $MobileDir 'src'

$Results = New-Object System.Collections.Generic.List[object]

function Invoke-Check {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [Parameter(Mandatory = $true)][scriptblock]$Command
    )

    Write-Host ""
    Write-Host "=== $Name ===" -ForegroundColor Cyan
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $exitCode = 1

    Push-Location $WorkingDirectory
    try {
        $global:LASTEXITCODE = 0
        & $Command
        if ($null -eq $LASTEXITCODE) {
            $exitCode = 0
        } else {
            $exitCode = [int]$LASTEXITCODE
        }
    } catch {
        Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
        $exitCode = 1
    } finally {
        Pop-Location
        $sw.Stop()
    }

    $status = if ($exitCode -eq 0) { 'PASS' } else { 'FAIL' }
    $color = if ($exitCode -eq 0) { 'Green' } else { 'Red' }
    Write-Host ("[{0}] {1} (exit {2}, {3:N2}s)" -f $status, $Name, $exitCode, $sw.Elapsed.TotalSeconds) -ForegroundColor $color

    $Results.Add([pscustomobject]@{
        Check    = $Name
        Status   = $status
        ExitCode = $exitCode
        Seconds  = [math]::Round($sw.Elapsed.TotalSeconds, 2)
    })
}

function Get-TsxTestFiles {
    param([Parameter(Mandatory = $true)][string]$Directory)

    if (-not (Test-Path -LiteralPath $Directory)) {
        return @()
    }

    $files = Get-ChildItem -Path $Directory -Recurse -File -Filter '*.test.ts' |
        Where-Object {
            $_.FullName -notmatch '\\(node_modules|dist|\.expo)\\'
        } |
        Sort-Object -Property FullName |
        Select-Object -ExpandProperty FullName

    return @($files)
}

# 1. Mobile strict TypeScript typecheck
Invoke-Check -Name 'Mobile typecheck' -WorkingDirectory $MobileDir -Command {
    if (-not (Test-Path -LiteralPath (Join-Path $MobileDir 'package.json'))) {
        throw "Missing apps/mobile/package.json"
    }
    & npm.cmd run typecheck
}

# 2. Mobile Jest tests
Invoke-Check -Name 'Mobile Jest' -WorkingDirectory $MobileDir -Command {
    if (-not (Test-Path -LiteralPath (Join-Path $MobileDir 'package.json'))) {
        throw "Missing apps/mobile/package.json"
    }
    & npm.cmd test
}

# 3. Root tsx tests (tests/**/*.test.ts)
Invoke-Check -Name 'Root tsx tests' -WorkingDirectory $RepoRoot -Command {
    if (-not (Test-Path -LiteralPath $TsxBin)) {
        throw "Local tsx binary not found at $TsxBin. Run npm.cmd install in apps/mobile."
    }
    $testFiles = Get-TsxTestFiles -Directory $RootTestsDir
    if ($testFiles.Count -eq 0) {
        throw "No *.test.ts files found under $RootTestsDir"
    }
    & $TsxBin --test @testFiles
}

# 4. Mobile tsx tests (apps/mobile/src/**/*.test.ts)
Invoke-Check -Name 'Mobile tsx tests' -WorkingDirectory $RepoRoot -Command {
    if (-not (Test-Path -LiteralPath $TsxBin)) {
        throw "Local tsx binary not found at $TsxBin. Run npm.cmd install in apps/mobile."
    }
    $testFiles = Get-TsxTestFiles -Directory $MobileSrcDir
    if ($testFiles.Count -eq 0) {
        throw "No *.test.ts files found under $MobileSrcDir"
    }
    & $TsxBin --test @testFiles
}

# 5. Companion pytest
Invoke-Check -Name 'Companion pytest' -WorkingDirectory $CompanionDir -Command {
    if (-not (Test-Path -LiteralPath $CompanionPython)) {
        throw "Companion virtualenv python not found at $CompanionPython. Sync apps/companion/.venv first."
    }
    & $CompanionPython -m pytest
}

# 6. Optional iOS production Expo export
if ($IosExport) {
    Invoke-Check -Name 'iOS Expo export' -WorkingDirectory $MobileDir -Command {
        & npx.cmd expo export --platform ios --output-dir $OutputDir
        if ($LASTEXITCODE -ne 0) {
            return
        }

        $resolvedOut = if ([System.IO.Path]::IsPathRooted($OutputDir)) {
            $OutputDir
        } else {
            Join-Path $MobileDir $OutputDir
        }
        $metadataPath = Join-Path $resolvedOut 'metadata.json'
        $hbcBundles = @(Get-ChildItem -Path $resolvedOut -Recurse -File -Filter '*.hbc' -ErrorAction SilentlyContinue)

        if (-not (Test-Path -LiteralPath $metadataPath)) {
            Write-Host "ERROR: Expected metadata.json not found at $metadataPath" -ForegroundColor Red
            $global:LASTEXITCODE = 1
            return
        }
        if ($hbcBundles.Count -eq 0) {
            Write-Host "ERROR: Expected Hermes (.hbc) bundle not found under $resolvedOut" -ForegroundColor Red
            $global:LASTEXITCODE = 1
            return
        }
        $global:LASTEXITCODE = 0
    }
}

Write-Host ""
Write-Host "=== Summary ===" -ForegroundColor Cyan
$Results | Format-Table -AutoSize | Out-String | Write-Host

$Failed = @($Results | Where-Object { $_.ExitCode -ne 0 })
if ($Failed.Count -gt 0) {
    Write-Host ("{0} of {1} check(s) failed." -f $Failed.Count, $Results.Count) -ForegroundColor Red
    exit 1
}

Write-Host ("All {0} check(s) passed." -f $Results.Count) -ForegroundColor Green
exit 0
