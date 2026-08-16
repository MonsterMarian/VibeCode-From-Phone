<#
.SYNOPSIS
    Rozjede Amphetamine Remote jedním spuštěním.

.DESCRIPTION
    Ověří Node.js, sestaví mobilní appku (jen když je potřeba), řekne, které
    z CLI (claude, agy) chybí, a nastartuje agenta. Ten na konec vypíše adresu
    s tokenem i QR kód pro telefon.

    Skript se dá pouštět opakovaně. Druhý běh nic nerozbije ani nezduplikuje
    a build přeskočí, pokud se od minula nezměnily zdrojáky.

    Na bezpečnostní nastavení Windows nesahá. Zamykání po nečinnosti řídí
    doménová politika `InactivityTimeoutSecs` a ta zůstává, jak je - viz README.

.PARAMETER SkipBuild
    Nesestavovat appku, ani když je build starý. Užitečné, když se ladí agent.

.PARAMETER Rebuild
    Sestavit appku vždycky, i když se zdrojáky nezměnily.

.PARAMETER NoStart
    Všechno připravit, ale agenta nespouštět.

.EXAMPLE
    .\setup.ps1
#>
[CmdletBinding()]
param(
    [switch]$SkipBuild,
    [switch]$Rebuild,
    [switch]$NoStart
)

$ErrorActionPreference = "Stop"

$Root = $PSScriptRoot
$AppDir = Join-Path $Root "app"
$AgentDir = Join-Path $Root "agent"
$OutDir = Join-Path $AppDir "out"

# --- výpisy ------------------------------------------------------------------

function Write-Step($text) { Write-Host "`n==  $text" -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "    OK    $text" -ForegroundColor Green }
function Write-Info($text) { Write-Host "    ..    $text" -ForegroundColor Gray }
function Write-Warn($text) { Write-Host "    !     $text" -ForegroundColor Yellow }

<#
    Konec s vysvětlením, ne se stacktracem. Uživatel tohohle skriptu řeší
    "co mám udělat", ne "kde v PowerShellu to spadlo".
#>
function Stop-WithReason($problem, $fix) {
    Write-Host ""
    Write-Host "  Nepovedlo se: $problem" -ForegroundColor Red
    if ($fix) { Write-Host "  Co s tím:     $fix" -ForegroundColor Yellow }
    Write-Host ""
    exit 1
}

# --- 1. Node.js --------------------------------------------------------------

Write-Step "Node.js"

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Stop-WithReason "Node.js na tomhle počítači není (nebo není na PATH)." `
        "Nainstaluj LTS z https://nodejs.org a spusť skript znovu. Instalovat ho za tebe nebudu."
}

$nodeVersion = (& node --version).Trim()
$major = 0
if ($nodeVersion -match '^v(\d+)') { $major = [int]$Matches[1] }
if ($major -lt 20) {
    Stop-WithReason "Node.js $nodeVersion je moc starý (agent potřebuje 20 a výš)." `
        "Nainstaluj aktuální LTS z https://nodejs.org."
}
Write-Ok "Node.js $nodeVersion"

$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCmd) {
    Stop-WithReason "npm chybí, i když Node.js je nainstalovaný." `
        "Přeinstaluj Node.js z oficiálního instalátoru - npm je jeho součástí."
}

# --- 2. Mobilní appka --------------------------------------------------------

Write-Step "Mobilní appka"

<#
    Sestavuje se, jen když je to potřeba: build trvá desítky sekund a druhé
    spuštění skriptu má být hotové za pár vteřin.

    Čas buildu si skript zapisuje do vlastní značky, ne že by ho četl z časů
    souborů v `out`. Next tam totiž kopíruje soubory z `public` i s jejich
    původním časem, takže by nejstarší soubor v `out` byl klidně půl roku
    starý a build by se pouštěl pokaždé.
#>
$StampFile = Join-Path $AppDir ".setup-build-stamp"

function Get-NewestWrite($path) {
    if (-not (Test-Path $path)) { return $null }
    $items = Get-ChildItem -Path $path -Recurse -File -ErrorAction SilentlyContinue
    if (-not $items) { return $null }
    ($items | Measure-Object -Property LastWriteTimeUtc -Maximum).Maximum
}

function Test-BuildNeeded {
    if (-not (Test-Path $OutDir)) {
        Write-Info "app/out zatím není"
        return $true
    }
    if (-not (Get-ChildItem -Path $OutDir -Recurse -File -ErrorAction SilentlyContinue)) {
        Write-Info "app/out je prázdný"
        return $true
    }
    if (-not (Test-Path $StampFile)) {
        Write-Info "build je z dřívějška, ověřím ho jednou znovu"
        return $true
    }

    $builtAt = (Get-Item $StampFile).LastWriteTimeUtc

    foreach ($dir in @("src", "public")) {
        $newest = Get-NewestWrite (Join-Path $AppDir $dir)
        if ($newest -and $newest -gt $builtAt) {
            Write-Info "zdrojáky v app/$dir jsou novější než build"
            return $true
        }
    }
    foreach ($file in @("package.json", "next.config.ts", "capacitor.config.ts")) {
        $path = Join-Path $AppDir $file
        if ((Test-Path $path) -and (Get-Item $path).LastWriteTimeUtc -gt $builtAt) {
            Write-Info "app/$file je novější než build"
            return $true
        }
    }
    return $false
}

if (-not (Test-Path $AppDir)) {
    Stop-WithReason "Složka app v projektu chybí." "Stáhni projekt znovu - chybí mu půlka."
}

$needsBuild = $false
if ($SkipBuild) {
    Write-Info "build přeskočen (-SkipBuild)"
} elseif ($Rebuild) {
    $needsBuild = $true
    Write-Info "build vynucen (-Rebuild)"
} else {
    $needsBuild = Test-BuildNeeded
}

if ($needsBuild) {
    Push-Location $AppDir
    try {
        if (-not (Test-Path (Join-Path $AppDir "node_modules"))) {
            Write-Info "instaluju závislosti appky (jednorázově, chvíli to trvá)"
            & npm install
            if ($LASTEXITCODE -ne 0) {
                Stop-WithReason "npm install v app selhal." `
                    "Zkontroluj připojení k internetu a případně smaž app/node_modules a app/package-lock.json."
            }
        }

        Write-Info "sestavuju appku"
        & npm run build
        if ($LASTEXITCODE -ne 0) {
            Stop-WithReason "Build appky selhal." `
                "Výpis výš říká, co je špatně. Znovu jen build: cd app; npm run build"
        }
        # Značka se píše až po úspěchu - přerušený build se příště zopakuje.
        Set-Content -Path $StampFile -Value (Get-Date -Format o) -Encoding utf8
        Write-Ok "appka sestavená do app/out"
    } finally {
        Pop-Location
    }
} elseif (-not $SkipBuild) {
    Write-Ok "build je aktuální, přeskakuju"
}

# --- 3. Agenti, kteří budou pracovat -----------------------------------------

Write-Step "CLI agentů"

<#
    Hledá se stejně jako v `agent/src/cli-adapter.js`: nejdřív PATH, pak obvyklá
    místa instalace. Agent startuje při přihlášení a drží si PATH z té chvíle,
    takže CLI doinstalované později by na PATH být nemuselo.
#>
function Find-Cli($name, $extraDirs) {
    $found = Get-Command $name -ErrorAction SilentlyContinue
    if ($found) { return $found.Source }
    foreach ($dir in $extraDirs) {
        foreach ($ext in @(".cmd", ".ps1", ".exe", "")) {
            $candidate = Join-Path $dir "$name$ext"
            if (Test-Path $candidate) { return $candidate }
        }
    }
    return $null
}

$claude = Find-Cli "claude" @((Join-Path $env:APPDATA "npm"))
$agy = Find-Cli "agy" @((Join-Path $env:LOCALAPPDATA "agy\bin"))

if ($claude) { Write-Ok "claude - $claude" }
else {
    Write-Warn "claude nenalezen. Bez něj pojede appka, jen nebude s kým psát."
    Write-Host "          Instalace:  npm i -g @anthropic-ai/claude-code" -ForegroundColor DarkGray
    Write-Host "          Pak jednou spustit 'claude' a projít /login." -ForegroundColor DarkGray
}

if ($agy) { Write-Ok "agy - $agy" }
else {
    Write-Warn "agy (Antigravity) nenalezen."
    Write-Host "          Instalace:  irm https://antigravity.google/cli/install.ps1 | iex" -ForegroundColor DarkGray
}

if (-not $claude -and -not $agy) {
    Write-Warn "Nenašel se ani jeden agent - appka se spustí, ale nebude co ovládat."
}

# --- 4. Agent ----------------------------------------------------------------

Write-Step "Agent"

if (-not (Test-Path (Join-Path $AgentDir "src\index.js"))) {
    Stop-WithReason "Složka agent v projektu chybí." "Stáhni projekt znovu."
}
Write-Ok "agent je bez závislostí, nic se neinstaluje"

if ($NoStart) {
    Write-Host ""
    Write-Host "  Hotovo. Agenta spustíš: cd agent; npm start" -ForegroundColor Green
    Write-Host ""
    exit 0
}

Write-Host ""
Write-Host "  Startuju agenta. Adresa s tokenem i QR kód jsou hned pod tímhle." -ForegroundColor Green
Write-Host "  Konec: Ctrl+C" -ForegroundColor DarkGray

Push-Location $AgentDir
try {
    # Agent běží v popředí: jeho výpis (odkaz + QR) je to, kvůli čemu se
    # tenhle skript pouští, a Ctrl+C musí ukončit jeho, ne jen skript.
    & node "src/index.js"
    $agentExit = $LASTEXITCODE
} finally {
    Pop-Location
}

if ($agentExit -ne 0 -and $agentExit -ne $null) {
    Stop-WithReason "Agent skončil s chybou (kód $agentExit)." `
        "Nejčastěji zabraný port 8765 - změň 'port' v %LOCALAPPDATA%\AmphetamineWindows\config.json."
}
