<#
.SYNOPSIS
    Zavřené víko neuspí počítač.

.DESCRIPTION
    Přepne akci při zavření víka na „nedělat nic" a při vypnutí ji vrátí zpátky.

    Proti dřívější verzi tenhle skript NEDUPLIKUJE napájecí schéma. Na tomhle
    stroji `powercfg /l` ukazuje jediné schéma, i když jich registr zná sedm —
    doména je filtruje. Duplikát by se tak nemusel v seznamu vůbec objevit
    a úklid, který ten seznam parsuje, by po sobě nechával smetí. Změnit jednu
    hodnotu na aktivním schématu a zapamatovat si původní je jednodušší,
    plně vratné a nezávislé na tom, co `powercfg /l` zrovna ukáže.

    Časovače uspání skript schválně nechává být. O ně se stará WinHost.ps1
    přes `SetThreadExecutionState`, což je dočasný požadavek vázaný na běžící
    proces — sám zmizí, když agent skončí. Přepisovat kvůli tomu trvalé
    nastavení schématu by byl zbytečně velký zásah.

    POZOR: akce víka je na tomhle počítači skrytá (Attributes = 1), takže ji
    `powercfg /query` nevrací a nastavit ji nejde. Odkrytí zapisuje do
    HKLM\...\Power\PowerSettings a vyžaduje administrátora — skript si o něj
    řekne přes UAC. Samotná hodnota se zapisuje i bez elevace.

.PARAMETER Action
    enable   akce víka = nedělat nic (uloží původní hodnotu)
    disable  vrátí původní hodnotu
    status   vypíše stav a nic nemění

.PARAMETER Json
    Výstup jako JSON na jeden řádek — pro agenta.

.EXAMPLE
    .\PowerProtect.ps1 status
    .\PowerProtect.ps1 enable
    .\PowerProtect.ps1 disable
#>

[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('enable', 'disable', 'status')]
    [string]$Action = 'status',

    [switch]$Json,

    # Pojistka proti nekonečné smyčce, kdyby elevace neproběhla.
    [switch]$NoElevate
)

$ErrorActionPreference = 'Stop'

# Výstup čte Node, který čeká UTF-8. Bez tohohle by diakritika odešla
# v kódování konzole (CP852) a na druhé straně z ní byly otazníky.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

# --------------------------------------------------------------------------
# Konstanty
# --------------------------------------------------------------------------

$SUB_BUTTONS = '4f971e89-eebd-4455-a8de-9e59040e7347'   # Tlačítka a víko
$LIDACTION   = '5ca83367-6e45-459f-a27b-476b1d01c936'   # Akce při zavření víka

$REG_SCHEMES = 'HKLM:\SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes'
$REG_SETTING = "HKLM:\SYSTEM\CurrentControlSet\Control\Power\PowerSettings\$SUB_BUTTONS\$LIDACTION"

$ATTRIB_HIDE = 1

$LID_LABELS = @{ 0 = 'nedělat nic'; 1 = 'spánek'; 2 = 'hibernace'; 3 = 'vypnout' }

$AppPath   = Join-Path $env:LOCALAPPDATA 'AmphetamineWindows'
$StateFile = Join-Path $AppPath 'lid-state.json'

# --------------------------------------------------------------------------
# Pomocné
# --------------------------------------------------------------------------

function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return ([Security.Principal.WindowsPrincipal]$id).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
}

<#
    Aktivní schéma se čte z registru, ne z `powercfg /getactivescheme`.
    Ten svůj výstup lokalizuje, takže rozebírat ho na české instalaci
    je koledování o problém.
#>
function Get-ActiveSchemeGuid {
    return (Get-ItemProperty -Path $REG_SCHEMES -Name 'ActivePowerScheme').ActivePowerScheme
}

<#
    Jméno schématu. V registru je uložené jako odkaz do DLL
    (@%SystemRoot%\system32\powrprof.dll,-123), takže se čitelné jméno bere
    z powercfg. Vytahuje se jen obsah poslední závorky — na žádné anglické
    slovo se přitom nespoléhá, takže to funguje i na české instalaci.
#>
function Get-SchemeName {
    param([string]$Guid)
    try {
        $line = (& powercfg.exe /getactivescheme 2>$null) -join "`n"
        if ($line -match '\(([^)]*)\)\s*$') { return $Matches[1] }
    } catch { }

    try {
        $v = (Get-ItemProperty -Path (Join-Path $REG_SCHEMES $Guid) -ErrorAction Stop).FriendlyName
        if ($v -and $v -notlike '@*') { return $v }
    } catch { }

    return $Guid
}

function Test-LidHidden {
    try {
        $attr = (Get-ItemProperty -Path $REG_SETTING -Name 'Attributes' -ErrorAction Stop).Attributes
        return (($attr -band $ATTRIB_HIDE) -ne 0)
    } catch {
        return $false
    }
}

<#
    Skutečná akce víka. Když schéma vlastní hodnotu nemá, platí výchozí
    z DefaultPowerSchemeValues — proto se čtou obě místa.
#>
function Get-LidAction {
    param([string]$SchemeGuid)

    # Sit a baterie se sleduji zvlast - schema muze mit vlastni hodnotu
    # jen pro jednu z nich a druha se pak porad ridi vychozi.
    $result = [ordered]@{ AC = $null; DC = $null; ACSource = 'default'; DCSource = 'default' }

    $defKey = Join-Path $REG_SETTING "DefaultPowerSchemeValues\$SchemeGuid"
    if (Test-Path $defKey) {
        $d = Get-ItemProperty $defKey
        $result.AC = [int]$d.ACSettingIndex
        $result.DC = [int]$d.DCSettingIndex
    }

    $ownKey = Join-Path $REG_SCHEMES "$SchemeGuid\$SUB_BUTTONS\$LIDACTION"
    if (Test-Path $ownKey) {
        $o = Get-ItemProperty $ownKey
        if ($null -ne $o.ACSettingIndex) { $result.AC = [int]$o.ACSettingIndex; $result.ACSource = 'scheme' }
        if ($null -ne $o.DCSettingIndex) { $result.DC = [int]$o.DCSettingIndex; $result.DCSource = 'scheme' }
    }

    return [pscustomobject]$result
}

function Invoke-Powercfg {
    param([string[]]$Arguments)
    $out = & powercfg.exe @Arguments 2>&1
    return [pscustomobject]@{
        ExitCode = $LASTEXITCODE
        Output   = ($out | Out-String).Trim()
    }
}

<#
    Zapíše hodnotu pro síť i baterii a schéma znovu aktivuje.
    Bez té aktivace zůstane zápis ležet v registru a systém se pořád
    řídí tím, co platilo předtím.
#>
function Set-LidAction {
    param([string]$SchemeGuid, [int]$AC, [int]$DC)

    $steps = @(
        @('/setacvalueindex', $SchemeGuid, $SUB_BUTTONS, $LIDACTION, $AC),
        @('/setdcvalueindex', $SchemeGuid, $SUB_BUTTONS, $LIDACTION, $DC),
        @('/setactive', $SchemeGuid)
    )
    foreach ($s in $steps) {
        $r = Invoke-Powercfg $s
        if ($r.ExitCode -ne 0) {
            throw "powercfg $($s -join ' ') skoncilo s kodem $($r.ExitCode): $($r.Output)"
        }
    }
}

function Show-LidSetting {
    # -ATTRIB_HIDE nastaveni odkryje, aby ho slo vubec menit a bylo videt
    # i v Ovladacich panelech. Zapisuje do HKLM, takze chce administratora.
    $r = Invoke-Powercfg @('/attributes', $SUB_BUTTONS, $LIDACTION, '-ATTRIB_HIDE')
    if ($r.ExitCode -ne 0) {
        throw "nepodarilo se odkryt nastaveni vika: $($r.Output)"
    }
}

function Save-State($obj) {
    if (-not (Test-Path $AppPath)) { New-Item -ItemType Directory -Path $AppPath -Force | Out-Null }
    $obj | ConvertTo-Json -Depth 5 | Set-Content -Path $StateFile -Encoding UTF8
}

function Get-State {
    if (-not (Test-Path $StateFile)) { return $null }
    try { return Get-Content $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return $null }
}

function Get-StatusObject {
    $guid   = Get-ActiveSchemeGuid
    $lid    = Get-LidAction -SchemeGuid $guid
    $state  = Get-State

    return [ordered]@{
        type          = 'lid'
        scheme        = $guid
        schemeName    = Get-SchemeName $guid
        acAction      = $lid.AC
        dcAction      = $lid.DC
        acLabel       = $LID_LABELS[$lid.AC]
        dcLabel       = $LID_LABELS[$lid.DC]
        acSource      = $lid.ACSource
        dcSource      = $lid.DCSource
        hidden        = Test-LidHidden
        protected     = ($lid.AC -eq 0 -and $lid.DC -eq 0)
        hasSavedState = ($null -ne $state)
        savedAc       = if ($state) { $state.OriginalAC } else { $null }
        savedDc       = if ($state) { $state.OriginalDC } else { $null }
        isAdmin       = Test-Admin
    }
}

function Write-Result($obj) {
    if ($Json) {
        [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 6))
        return
    }

    Write-Host ""
    Write-Host "  Akce při zavření víka" -ForegroundColor Cyan
    Write-Host "  ---------------------"
    Write-Host "  schéma        : $($obj.schemeName)"
    $src = { param($s) if ($s -eq 'scheme') { 'ze schématu' } else { 'výchozí' } }
    Write-Host "  v síti        : $($obj.acLabel)  ($($obj.acAction), $(& $src $obj.acSource))"
    Write-Host "  na baterii    : $($obj.dcLabel)  ($($obj.dcAction), $(& $src $obj.dcSource))"
    if ($obj.hidden) {
        Write-Host "  viditelnost   : skryté — nejdřív je potřeba odkrýt (chce admina)" -ForegroundColor Yellow
    }
    if ($obj.protected) {
        Write-Host "  stav          : CHRÁNĚNO, zavřené víko neuspí" -ForegroundColor Green
    } else {
        Write-Host "  stav          : nechráněno, zavřené víko počítač uspí" -ForegroundColor DarkGray
    }
    if ($obj.message) {
        Write-Host ""
        Write-Host "  $($obj.message)" -ForegroundColor $(if ($obj.ok) { 'Green' } else { 'Red' })
    }
    Write-Host ""
}

<#
    Spustí sám sebe znovu s právy administrátora. Vrací $true, když se to
    povedlo — volající pak jen skončí, práci odvede ten druhý proces.
#>
function Request-Elevation {
    param([string]$ForAction)

    if ($NoElevate) { return $false }

    # Ne $args - to je automaticka promenna PowerShellu.
    $psArgs = @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', $PSCommandPath,
        $ForAction, '-NoElevate'
    )
    try {
        $p = Start-Process -FilePath 'powershell.exe' -ArgumentList $psArgs -Verb RunAs -PassThru -Wait
        return ($p.ExitCode -eq 0)
    } catch {
        # Uzivatel UAC odmitl, nebo elevaci zakazuje politika.
        return $false
    }
}

# --------------------------------------------------------------------------
# Akce
# --------------------------------------------------------------------------

function Enable-PowerProtect {
    $guid = Get-ActiveSchemeGuid
    $lid  = Get-LidAction -SchemeGuid $guid

    if ($lid.AC -eq 0 -and $lid.DC -eq 0) {
        $s = Get-StatusObject
        $s.ok = $true
        $s.message = 'Už je zapnuto, nic se nemění.'
        return $s
    }

    # Puvodni hodnoty se ukladaji driv, nez se cokoli zmeni - aby bylo
    # co vracet i kdyz nasledujici krok spadne.
    Save-State @{
        OriginalAC     = $lid.AC
        OriginalDC     = $lid.DC
        OriginalHidden = (Test-LidHidden)
        Scheme         = $guid
        SavedAt        = (Get-Date).ToString('o')
    }

    if (Test-LidHidden) {
        if (-not (Test-Admin)) {
            if (Request-Elevation 'enable') { return (Get-StatusObject) }
            $s = Get-StatusObject
            $s.ok = $false
            $s.message = 'Nastavení víka je skryté a odkrýt ho jde jen jako správce. Spusť skript znovu a potvrď UAC.'
            return $s
        }
        Show-LidSetting
    }

    Set-LidAction -SchemeGuid $guid -AC 0 -DC 0

    # Overeni z registru, ne z navratoveho kodu. powercfg umi skoncit
    # nulou i kdyz zapis neprosel.
    $after = Get-LidAction -SchemeGuid $guid
    $s = Get-StatusObject
    if ($after.AC -eq 0 -and $after.DC -eq 0) {
        $s.ok = $true
        $s.message = 'Hotovo. Zavřené víko teď počítač neuspí.'
    } else {
        $s.ok = $false
        $s.message = "Zápis neprošel — po nastavení je AC=$($after.AC), DC=$($after.DC). Nejspíš to přebíjí doménová politika."
    }
    return $s
}

function Disable-PowerProtect {
    $guid  = Get-ActiveSchemeGuid
    $state = Get-State

    # Bez ulozeneho stavu se vraci vychozi hodnota schematu, ne nastrelena.
    if ($null -eq $state) {
        $defKey = Join-Path $REG_SETTING "DefaultPowerSchemeValues\$guid"
        if (-not (Test-Path $defKey)) {
            $s = Get-StatusObject
            $s.ok = $false
            $s.message = 'Není uložený původní stav ani výchozí hodnota schématu, takže není co vrátit.'
            return $s
        }
        $d = Get-ItemProperty $defKey
        $ac = [int]$d.ACSettingIndex
        $dc = [int]$d.DCSettingIndex
    } else {
        $ac = [int]$state.OriginalAC
        $dc = [int]$state.OriginalDC
    }

    Set-LidAction -SchemeGuid $guid -AC $ac -DC $dc

    # Skryti se vraci jen kdyz bylo skryte pred nami a mame na to prava.
    # Neni to nutne k funkci, takze kvuli tomu nebudeme otravovat s UAC.
    if ($state -and $state.OriginalHidden -and (Test-Admin)) {
        Invoke-Powercfg @('/attributes', $SUB_BUTTONS, $LIDACTION, '+ATTRIB_HIDE') | Out-Null
    }

    $after = Get-LidAction -SchemeGuid $guid
    if ($after.AC -eq $ac -and $after.DC -eq $dc) {
        if (Test-Path $StateFile) { Remove-Item $StateFile -Force }
        $s = Get-StatusObject
        $s.ok = $true
        $s.message = "Vráceno na původní: v síti $($LID_LABELS[$ac]), na baterii $($LID_LABELS[$dc])."
    } else {
        $s = Get-StatusObject
        $s.ok = $false
        $s.message = "Návrat neprošel — je AC=$($after.AC), DC=$($after.DC), čekalo se AC=$ac, DC=$dc."
    }
    return $s
}

# --------------------------------------------------------------------------

try {
    switch ($Action) {
        'enable'  { Write-Result (Enable-PowerProtect) }
        'disable' { Write-Result (Disable-PowerProtect) }
        'status'  { Write-Result (Get-StatusObject) }
    }
} catch {
    if ($Json) {
        [Console]::Out.WriteLine((@{ type = 'lid'; ok = $false; message = $_.Exception.Message } | ConvertTo-Json -Compress))
    } else {
        Write-Host ""
        Write-Host "  Chyba: $($_.Exception.Message)" -ForegroundColor Red
        Write-Host ""
    }
    exit 1
}
