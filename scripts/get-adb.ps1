[CmdletBinding()]
param(
    [string]$Proxy = '',
    [string]$ZipPath = '',
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

if (-not $env:LOCALAPPDATA) {
    Write-Error 'LOCALAPPDATA is not available. This script only supports Windows.'
    exit 1
}

$adbRoot = Join-Path $env:LOCALAPPDATA 'Kuaipai\adb'
$adbExe = Join-Path $adbRoot 'platform-tools\adb.exe'
if ((Test-Path -LiteralPath $adbExe) -and -not $Force) {
    Write-Host "[get-adb] ADB already exists: $adbExe"
    Write-Host '[get-adb] Use -Force to download a fresh copy.'
    exit 0
}

$url = 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip'
$work = Join-Path ([System.IO.Path]::GetTempPath()) ('kuaipai-adb-' + [guid]::NewGuid().ToString('N'))
$zip = Join-Path $work 'platform-tools.zip'
[System.IO.Directory]::CreateDirectory($work) | Out-Null

try {
    if ($ZipPath) {
        if (-not (Test-Path -LiteralPath $ZipPath -PathType Leaf)) {
            throw "Local archive not found: $ZipPath"
        }
        Write-Host "[get-adb] Using local archive: $ZipPath"
        Copy-Item -LiteralPath $ZipPath -Destination $zip -Force
    } else {
        Write-Host '[get-adb] Downloading official Android platform-tools for Windows...'
        $request = @{ Uri = $url; OutFile = $zip; UseBasicParsing = $true }
        if ($Proxy) { $request.Proxy = $Proxy }
        Invoke-WebRequest @request
    }

    Write-Host '[get-adb] Extracting...'
    $extract = Join-Path $work 'extract'
    Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force
    $source = Join-Path $extract 'platform-tools'
    if (-not (Test-Path -LiteralPath (Join-Path $source 'adb.exe'))) {
        throw 'The downloaded archive did not contain platform-tools\adb.exe.'
    }

    if (Test-Path -LiteralPath $adbRoot) {
        Remove-Item -LiteralPath $adbRoot -Recurse -Force
    }
    [System.IO.Directory]::CreateDirectory($adbRoot) | Out-Null
    Copy-Item -LiteralPath $source -Destination $adbRoot -Recurse -Force
    if (-not (Test-Path -LiteralPath $adbExe)) {
        throw "ADB was extracted but adb.exe was not found at $adbExe"
    }

    Write-Host "[get-adb] Installed: $adbExe"
    $firstLine = & $adbExe version 2>&1 | Select-Object -First 1
    if ($firstLine) { Write-Host "[get-adb] $firstLine" }
    Write-Host '[get-adb] Done. Restart DSH so the Kuaipai plugin can find ADB.'
} catch {
    Write-Error ("[get-adb] Failed: " + $_.Exception.Message + "`nYou can also download manually from: $url")
    exit 1
} finally {
    if (Test-Path -LiteralPath $work) {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
}
