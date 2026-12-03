Clear-Host
$ErrorActionPreference = 'Stop'

$SourceDir = $PSScriptRoot
$TargetDir = Join-Path $env:LOCALAPPDATA 'xExtensions\SiteTunnel'

if (-not (Test-Path $TargetDir)) {
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}

# Mirror extension files to LocalAppData\xExtensions\SiteTunnel
$RobocopyArgs = @(
    $SourceDir,
    $TargetDir,
    '/MIR',
    '/XD', 'tests', '.git', '.idea',
    '/XF', '.build.ps1', '*.test.js',
    '/NFL', '/NDL', '/NJH', '/NJS', '/NP'
)

& robocopy @RobocopyArgs | Out-Null
# Robocopy exit codes 0-7 indicate success (with varying levels of changes copied).
if ($LASTEXITCODE -ge 8) {
    throw "robocopy failed with exit code $LASTEXITCODE"
}

$RequiredFiles = @(
    'manifest.json',
    'background.js',
    'lib\regions.js',
    'lib\scraper.js',
    'lib\xprivacySync.js',
    'popup.html',
    'popup.js',
    'popup.css',
    'options.html',
    'options.js',
    'options.css'
)

foreach ($f in $RequiredFiles) {
    $full = Join-Path $TargetDir $f
    if (-not (Test-Path $full)) {
        throw "Verification failed: missing $full"
    }
}

Write-Host "SiteTunnel deployed and verified at $TargetDir" -ForegroundColor Green
