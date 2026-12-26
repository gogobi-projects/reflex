<#
.SYNOPSIS
Interactive Windows launcher for the Reflex iPhone (Expo Go LAN) dev server.

.DESCRIPTION
Enters apps/mobile, runs `npm.cmd ci` only if local dependencies are missing,
checks whether an active Metro/Expo server for this exact project is already
serving on the target port, and either:
  - Reuses the verified active server and prints a scannable QR code from its
    live iOS Expo manifest (replacing any loopback hostUri with a verified
    reachable LAN hostname and updating apps/mobile/.expo/iphone.png safely
    when local toqr/pngjs modules are present), or
  - Starts `node.exe node_modules/expo/bin/cli start --go --lan --port <Port>`
    interactively in the foreground without CI mode.

.PARAMETER Port
Metro port to check or bind. Defaults to 8081.

.PARAMETER Clear
Pass `--clear` to Expo CLI when starting a new Metro server.
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 65535)]
    [int]$Port = 8081,
    [switch]$Clear
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$MobileDir = Join-Path $RepoRoot 'apps\mobile'
$PackageJsonPath = Join-Path $MobileDir 'package.json'
$ExpoCliRel = 'node_modules/expo/bin/cli'
$ExpoCliPath = Join-Path $MobileDir 'node_modules\expo\bin\cli'

function Get-OptionalPropertyValue {
    param(
        [Parameter(Mandatory = $false)]$Object,
        [Parameter(Mandatory = $true)][string]$Name
    )

    if ($null -eq $Object) {
        return $null
    }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop) {
        return $null
    }
    return $prop.Value
}

function Get-HttpResponseText {
    param([Parameter(Mandatory = $false)]$Response)

    if ($null -eq $Response) {
        return ''
    }
    $content = $Response.Content
    if ($content -is [byte[]]) {
        return [System.Text.Encoding]::UTF8.GetString($content)
    }
    if ($null -ne $content) {
        return [string]$content
    }
    return ''
}

function Normalize-FsPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    return [System.IO.Path]::GetFullPath($Path).TrimEnd('\', '/')
}

function Test-IsLoopbackHost {
    param([Parameter(Mandatory = $false)][string]$HostOrUri)

    if ([string]::IsNullOrWhiteSpace($HostOrUri)) {
        return $true
    }
    $h = $HostOrUri -replace '^[a-zA-Z][a-zA-Z0-9+.-]*://', ''
    $h = ($h -split '/')[0]
    if ($h -match '^\[([^\]]+)\](?::\d+)?$') {
        $h = $Matches[1]
    } elseif ($h -match '^([^:]+):\d+$') {
        $h = $Matches[1]
    }
    return $h -in @('localhost', '127.0.0.1', '::1', '0.0.0.0')
}

function Get-CandidateProbeHosts {
    param([int]$TargetPort)

    $hosts = New-Object System.Collections.Generic.List[string]

    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
        $listeners = @(Get-NetTCPConnection -LocalPort $TargetPort -State Listen -ErrorAction SilentlyContinue)
        foreach ($conn in $listeners) {
            $addr = $conn.LocalAddress
            if ([string]::IsNullOrWhiteSpace($addr)) { continue }
            if ($addr -eq '0.0.0.0' -or $addr -eq '::' -or $addr -eq '127.0.0.1' -or $addr -eq '::1') { continue }
            if (-not $hosts.Contains($addr)) {
                $hosts.Add($addr)
            }
        }
    }

    if (Get-Command Get-NetIPAddress -ErrorAction SilentlyContinue) {
        $ipv4s = @(
            Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Where-Object {
                    $_.IPAddress -and
                    $_.IPAddress -ne '127.0.0.1' -and
                    $_.IPAddress -notlike '169.254.*' -and
                    $_.AddressState -eq 'Preferred'
                } |
                Sort-Object -Property @{
                    Expression = { $_.InterfaceAlias -match 'vEthernet|WSL|Hyper-V|Loopback|Virtual|Docker' }
                }, InterfaceMetric, IPAddress
        )
        foreach ($ip in $ipv4s) {
            if (-not $hosts.Contains($ip.IPAddress)) {
                $hosts.Add($ip.IPAddress)
            }
        }
    }

    if (-not $hosts.Contains('127.0.0.1')) {
        $hosts.Add('127.0.0.1')
    }

    return @($hosts)
}

function Test-ExpoManifestAtBaseUrl {
    param(
        [Parameter(Mandatory = $true)][string]$BaseUrl,
        [Parameter(Mandatory = $true)][int]$TargetPort,
        [Parameter(Mandatory = $true)][string]$ExpectedMobileDir
    )

    $expectedNormalized = Normalize-FsPath -Path $ExpectedMobileDir

    try {
        $statusResp = Invoke-WebRequest -Uri "$BaseUrl/status" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
    } catch {
        return [pscustomobject]@{
            Reachable = $false
            Verified  = $false
        }
    }

    $statusText = (Get-HttpResponseText -Response $statusResp).Trim()
    if ($statusResp.StatusCode -ne 200 -or ($statusText -notmatch 'packager-status:running')) {
        return [pscustomobject]@{
            Reachable = $true
            Verified  = $false
            BaseUrl   = $BaseUrl
            Reason    = "Port $TargetPort responded at $BaseUrl/status without Metro packager-status:running ($statusText)."
        }
    }

    try {
        $manifestResp = Invoke-WebRequest `
            -Uri "$BaseUrl/" `
            -Headers @{ 'expo-platform' = 'ios'; 'Accept' = 'application/expo+json, application/json' } `
            -UseBasicParsing `
            -TimeoutSec 4 `
            -ErrorAction Stop
        $manifestText = Get-HttpResponseText -Response $manifestResp
        $manifest = $manifestText | ConvertFrom-Json
    } catch {
        return [pscustomobject]@{
            Reachable = $true
            Verified  = $false
            BaseUrl   = $BaseUrl
            Reason    = "Metro on $BaseUrl failed to return a valid iOS Expo manifest: $($_.Exception.Message)"
        }
    }

    $extra = Get-OptionalPropertyValue -Object $manifest -Name 'extra'
    $expoClient = Get-OptionalPropertyValue -Object $extra -Name 'expoClient'
    $internal = Get-OptionalPropertyValue -Object $expoClient -Name '_internal'
    $projectRoot = Get-OptionalPropertyValue -Object $internal -Name 'projectRoot'
    $expoGo = Get-OptionalPropertyValue -Object $extra -Name 'expoGo'
    $debuggerHost = Get-OptionalPropertyValue -Object $expoGo -Name 'debuggerHost'
    $hostUri = Get-OptionalPropertyValue -Object $expoClient -Name 'hostUri'
    if ([string]::IsNullOrWhiteSpace($hostUri)) {
        $hostUri = $debuggerHost
    }

    if ([string]::IsNullOrWhiteSpace($projectRoot)) {
        return [pscustomobject]@{
            Reachable = $true
            Verified  = $false
            BaseUrl   = $BaseUrl
            Reason    = "Server on $BaseUrl returned a manifest without extra.expoClient._internal.projectRoot."
        }
    }

    $actualNormalized = Normalize-FsPath -Path $projectRoot
    if (-not [string]::Equals($actualNormalized, $expectedNormalized, [System.StringComparison]::OrdinalIgnoreCase)) {
        return [pscustomobject]@{
            Reachable = $true
            Verified  = $false
            BaseUrl   = $BaseUrl
            Reason    = "Port $TargetPort is serving a different project: $projectRoot (expected $ExpectedMobileDir)."
        }
    }

    $launchAsset = Get-OptionalPropertyValue -Object $manifest -Name 'launchAsset'
    $bundleUrl = Get-OptionalPropertyValue -Object $launchAsset -Name 'url'
    $runtimeVersion = Get-OptionalPropertyValue -Object $manifest -Name 'runtimeVersion'

    return [pscustomobject]@{
        Reachable      = $true
        Verified       = $true
        BaseUrl        = $BaseUrl
        ProjectRoot    = $projectRoot
        HostUri        = $hostUri
        RuntimeVersion = $runtimeVersion
        BundleUrl      = $bundleUrl
    }
}

function Get-VerifiedExpoServer {
    param(
        [int]$TargetPort,
        [string]$ExpectedMobileDir
    )

    $probeHosts = Get-CandidateProbeHosts -TargetPort $TargetPort
    $firstNonVerified = $null

    foreach ($probeHost in $probeHosts) {
        $formattedHost = if ($probeHost -match ':') { "[$probeHost]" } else { $probeHost }
        $baseUrl = "http://${formattedHost}:${TargetPort}"
        $probe = Test-ExpoManifestAtBaseUrl -BaseUrl $baseUrl -TargetPort $TargetPort -ExpectedMobileDir $ExpectedMobileDir
        if (-not $probe.Reachable) {
            continue
        }
        if (-not $probe.Verified) {
            if ($null -eq $firstNonVerified) {
                $firstNonVerified = $probe
            }
            continue
        }

        $effectiveHostUri = $probe.HostUri
        if (Test-IsLoopbackHost -HostOrUri $effectiveHostUri) {
            if (-not (Test-IsLoopbackHost -HostOrUri $probeHost)) {
                $effectiveHostUri = "${formattedHost}:${TargetPort}"
            } else {
                foreach ($lanCandidate in $probeHosts) {
                    if (Test-IsLoopbackHost -HostOrUri $lanCandidate) { continue }
                    $lanFormatted = if ($lanCandidate -match ':') { "[$lanCandidate]" } else { $lanCandidate }
                    $lanBase = "http://${lanFormatted}:${TargetPort}"
                    $lanProbe = Test-ExpoManifestAtBaseUrl -BaseUrl $lanBase -TargetPort $TargetPort -ExpectedMobileDir $ExpectedMobileDir
                    if ($lanProbe.Verified) {
                        $effectiveHostUri = if (-not (Test-IsLoopbackHost -HostOrUri $lanProbe.HostUri)) {
                            $lanProbe.HostUri
                        } else {
                            "${lanFormatted}:${TargetPort}"
                        }
                        $probe = $lanProbe
                        break
                    }
                }
            }
        }

        return [pscustomobject]@{
            Found          = $true
            Verified       = $true
            BaseUrl        = $probe.BaseUrl
            ProjectRoot    = $probe.ProjectRoot
            HostUri        = $effectiveHostUri
            RuntimeVersion = $probe.RuntimeVersion
            BundleUrl      = $probe.BundleUrl
        }
    }

    if ($null -ne $firstNonVerified) {
        return [pscustomobject]@{
            Found    = $true
            Verified = $false
            BaseUrl  = $firstNonVerified.BaseUrl
            Reason   = $firstNonVerified.Reason
        }
    }

    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
        $listening = @(Get-NetTCPConnection -LocalPort $TargetPort -State Listen -ErrorAction SilentlyContinue)
        if ($listening.Count -gt 0) {
            $pids = ($listening | Select-Object -ExpandProperty OwningProcess -Unique) -join ', '
            return [pscustomobject]@{
                Found    = $true
                Verified = $false
                BaseUrl  = "http://127.0.0.1:$TargetPort"
                Reason   = "Port $TargetPort is already in use by PID(s) [$pids] and did not answer as a Reflex Metro server."
            }
        }
    }

    return [pscustomobject]@{
        Found    = $false
        Verified = $false
    }
}

function Show-LiveManifestQr {
    param(
        [Parameter(Mandatory = $true)][string]$NodeExe,
        [Parameter(Mandatory = $true)][string]$ExpUrl,
        [Parameter(Mandatory = $true)][string]$MobileRoot,
        [switch]$AllowPngUpdate
    )

    $toqrDir = Join-Path $MobileRoot 'node_modules\toqr'
    if (-not (Test-Path -LiteralPath $toqrDir)) {
        Write-Host "Open in Expo Go: $ExpUrl" -ForegroundColor Yellow
        return
    }

    $pngPath = Join-Path $MobileRoot '.expo\iphone.png'
    $prevQrUrl = $env:REFLEX_QR_URL
    $prevPngOut = $env:REFLEX_QR_PNG
    $prevAllowPng = $env:REFLEX_QR_WRITE_PNG
    $env:REFLEX_QR_URL = $ExpUrl
    $env:REFLEX_QR_PNG = $pngPath
    $env:REFLEX_QR_WRITE_PNG = if ($AllowPngUpdate) { '1' } else { '0' }

    $js = @'
const fs = require('fs');
const path = require('path');
const { toQR } = require('./node_modules/toqr');

const url = process.env.REFLEX_QR_URL;
const outPng = process.env.REFLEX_QR_PNG;
const writePng = process.env.REFLEX_QR_WRITE_PNG === '1';
const qr = toQR(url);
const n = Math.sqrt(qr.length);
const quiet = 2;
const mod = (x, y) => (x >= 0 && x < n && y >= 0 && y < n ? qr[y * n + x] === 1 : false);

for (let y = -quiet; y < n + quiet; y += 2) {
  let line = '\x1b[47;30m';
  for (let x = -quiet; x < n + quiet; x++) {
    const top = mod(x, y);
    const bot = y + 1 < n + quiet ? mod(x, y + 1) : false;
    if (top && bot) line += '\u2588';
    else if (top && !bot) line += '\u2580';
    else if (!top && bot) line += '\u2584';
    else line += ' ';
  }
  console.log(line + '\x1b[0m');
}

if (writePng) {
  try {
    const { PNG } = require('./node_modules/pngjs');
    const pngQuiet = 4;
    const scale = 12;
    const dim = (n + pngQuiet * 2) * scale;
    const png = new PNG({ width: dim, height: dim, colorType: 2 });
    for (let py = 0; py < dim; py++) {
      for (let px = 0; px < dim; px++) {
        const mx = Math.floor(px / scale) - pngQuiet;
        const my = Math.floor(py / scale) - pngQuiet;
        const v = mod(mx, my) ? 0 : 255;
        const idx = (dim * py + px) << 2;
        png.data[idx] = v;
        png.data[idx + 1] = v;
        png.data[idx + 2] = v;
        png.data[idx + 3] = 255;
      }
    }
    const buf = PNG.sync.write(png);
    const parsed = PNG.sync.read(buf);
    if (parsed.width !== dim || parsed.height !== dim) {
      throw new Error('Generated PNG failed dimension check');
    }
    for (let my = 0; my < n; my++) {
      for (let mx = 0; mx < n; mx++) {
        const cx = (mx + pngQuiet) * scale + Math.floor(scale / 2);
        const cy = (my + pngQuiet) * scale + Math.floor(scale / 2);
        const dark = parsed.data[(parsed.width * cy + cx) << 2] === 0;
        if (dark !== mod(mx, my)) {
          throw new Error('Generated PNG failed module roundtrip check');
        }
      }
    }
    fs.mkdirSync(path.dirname(outPng), { recursive: true });
    const tmpPng = outPng + '.tmp';
    fs.writeFileSync(tmpPng, buf);
    fs.renameSync(tmpPng, outPng);
    console.log('QR PNG verified: ' + outPng + ' (' + dim + 'x' + dim + ')');
  } catch (err) {
    console.warn('Warning: could not update QR PNG (' + (err && err.message ? err.message : err) + ')');
  }
}
'@

    try {
        $js | & $NodeExe
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "Could not render terminal QR (node exited with $LASTEXITCODE). URL: $ExpUrl"
        }
    } finally {
        $env:REFLEX_QR_URL = $prevQrUrl
        $env:REFLEX_QR_PNG = $prevPngOut
        $env:REFLEX_QR_WRITE_PNG = $prevAllowPng
    }
}

if (-not (Test-Path -LiteralPath $PackageJsonPath)) {
    throw "Mobile package.json not found at $PackageJsonPath"
}

$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
}
if (-not $nodeCmd) {
    throw "node.exe was not found on PATH."
}
$NodeExe = $nodeCmd.Source

$exitCode = 0
Push-Location $MobileDir
try {
    if (-not (Test-Path -LiteralPath $ExpoCliPath)) {
        $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
        if (-not $npmCmd) {
            throw "npm.cmd was not found on PATH; cannot install apps/mobile dependencies."
        }
        Write-Host "Installing apps/mobile dependencies with npm.cmd ci..." -ForegroundColor Cyan
        & $npmCmd.Source ci
        if ($LASTEXITCODE -ne 0) {
            throw "npm.cmd ci failed with exit code $LASTEXITCODE"
        }
    }

    if (-not (Test-Path -LiteralPath $ExpoCliPath)) {
        throw "Expo CLI not found at $ExpoCliPath after dependency check."
    }

    $server = Get-VerifiedExpoServer -TargetPort $Port -ExpectedMobileDir $MobileDir
    if ($server.Found) {
        if (-not $server.Verified) {
            throw $server.Reason
        }

        $hostUri = if (-not [string]::IsNullOrWhiteSpace($server.HostUri)) {
            $server.HostUri
        } else {
            "127.0.0.1:$Port"
        }
        $isLoopback = Test-IsLoopbackHost -HostOrUri $hostUri
        $expUrl = if ($hostUri -match '^[a-zA-Z][a-zA-Z0-9+.-]*://') {
            $hostUri
        } else {
            "exp://$hostUri"
        }

        Write-Host "Reusing active verified Reflex Metro server on port $Port." -ForegroundColor Green
        Write-Host "  Project Root    : $($server.ProjectRoot)"
        Write-Host "  Manifest URL    : $($server.BaseUrl)/"
        if ($server.RuntimeVersion) {
            Write-Host "  Runtime Version : $($server.RuntimeVersion)"
        }
        if ($server.BundleUrl) {
            Write-Host "  iOS Bundle URL  : $($server.BundleUrl)"
        }
        Write-Host "  Expo Go URL     : $expUrl" -ForegroundColor Cyan
        if ($isLoopback) {
            Write-Warning "Active Metro server only resolved a loopback host ($hostUri); skipping iphone.png overwrite."
        }
        Write-Host ""
        Show-LiveManifestQr -NodeExe $NodeExe -ExpUrl $expUrl -MobileRoot $MobileDir -AllowPngUpdate:(-not $isLoopback)
        return
    }

    # Ensure Metro watches files interactively instead of running in CI mode.
    Remove-Item Env:CI -ErrorAction SilentlyContinue

    $expoArgs = @($ExpoCliRel, 'start', '--go', '--lan', '--port', [string]$Port)
    if ($Clear) {
        $expoArgs += '--clear'
    }

    Write-Host "Starting interactive Expo Go LAN server in $MobileDir on port $Port..." -ForegroundColor Cyan
    & $NodeExe @expoArgs
    if ($null -ne $LASTEXITCODE) {
        $exitCode = [int]$LASTEXITCODE
    }
} finally {
    Pop-Location
}
exit $exitCode
