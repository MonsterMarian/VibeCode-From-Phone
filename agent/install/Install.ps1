<#
.SYNOPSIS
    Nastaví agenta tak, aby se spouštěl sám a byl vidět z telefonu.

.DESCRIPTION
    Tři nezávislé kroky, každý jde zapnout zvlášť:

      -Autostart   naplánovaná úloha "při přihlášení" (nepotřebuje admina)
      -Firewall    povolení příchozích spojení na portu agenta (CHCE admina)
      -Uninstall   odstraní obojí

    Bez parametru jen vypíše, co je hotové a co ne.

.NOTES
    Na doménovém stroji může firemní politika příchozí pravidlo zakázat.
    Pak zbývá Tailscale — ten příchozí port nepotřebuje, protože si spojení
    navazuje sám ven.
#>

[CmdletBinding()]
param(
    [switch]$Autostart,
    [switch]$Firewall,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

$TaskName = 'AmphetamineRemoteAgent'
$RuleName = 'Amphetamine Remote Agent'

$AgentDir = Split-Path -Parent $PSScriptRoot
$EntryJs = Join-Path $AgentDir 'src\index.js'
$ConfigFile = Join-Path $env:LOCALAPPDATA 'AmphetamineWindows\config.json'

function Get-AgentPort {
    if (Test-Path $ConfigFile) {
        try { return [int](Get-Content $ConfigFile -Raw | ConvertFrom-Json).port } catch { }
    }
    return 8765
}

function Test-Admin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return ([Security.Principal.WindowsPrincipal]$id).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-NodePath {
    $n = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $n) { throw 'node.exe není na PATH. Nainstaluj Node.js.' }
    return $n.Source
}

# --------------------------------------------------------------------------

function Install-Autostart {
    $node = Get-NodePath

    # wscript spousti node schovane, jinak by pri kazdem prihlaseni probliklo
    # cerne okno konzole. Alternativa -WindowStyle Hidden u powershellu okno
    # stejne na zlomek vteriny ukaze.
    $vbs = Join-Path $env:LOCALAPPDATA 'AmphetamineWindows\start-agent.vbs'
    $vbsBody = @"
' Spousti agenta bez viditelneho okna. Generovano Install.ps1.
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$AgentDir"
sh.Run """$node"" ""$EntryJs""", 0, False
"@
    Set-Content -Path $vbs -Value $vbsBody -Encoding UTF8

    $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$vbs`""
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $settings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 1)

    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
        -Settings $settings -Description 'Amphetamine Remote — agent pro ovládání z telefonu' `
        -Force | Out-Null

    Write-Host "  Autostart zapnut. Úloha: $TaskName" -ForegroundColor Green
    Write-Host "  Spustit hned: Start-ScheduledTask -TaskName $TaskName" -ForegroundColor DarkGray
}

function Install-Firewall {
    $port = Get-AgentPort

    if (-not (Test-Admin)) {
        Write-Host "  Pravidlo firewallu chce administrátora." -ForegroundColor Yellow
        Write-Host "  Spusť znovu ze zvýšeného PowerShellu:" -ForegroundColor Yellow
        Write-Host "    .\Install.ps1 -Firewall" -ForegroundColor DarkGray
        return
    }

    Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue |
        Remove-NetFirewallRule -ErrorAction SilentlyContinue

    # Schvalne jen Private a Domain. Na verejne siti (letiste, kavarna) by
    # agent posloucham byt nemel - tam vede cesta pres Tailscale.
    New-NetFirewallRule -DisplayName $RuleName `
        -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port `
        -Profile Private, Domain `
        -Description 'Amphetamine Remote — přístup z telefonu na místní síti' | Out-Null

    Write-Host "  Firewall povolen na portu $port (profily Private a Domain)." -ForegroundColor Green
    Write-Host "  Na veřejné wifi agent schválně neposlouchá." -ForegroundColor DarkGray
}

function Uninstall-All {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "  Autostart zrušen." -ForegroundColor Green
    } else {
        Write-Host "  Autostart nebyl nastavený." -ForegroundColor DarkGray
    }

    $vbs = Join-Path $env:LOCALAPPDATA 'AmphetamineWindows\start-agent.vbs'
    if (Test-Path $vbs) { Remove-Item $vbs -Force }

    if (Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue) {
        if (Test-Admin) {
            Remove-NetFirewallRule -DisplayName $RuleName
            Write-Host "  Pravidlo firewallu smazáno." -ForegroundColor Green
        } else {
            Write-Host "  Pravidlo firewallu zůstalo — smazání chce administrátora." -ForegroundColor Yellow
        }
    }
}

function Show-Status {
    $port = Get-AgentPort
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    $rule = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
    $listening = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    $tailscale = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -match '^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.' }

    Write-Host ""
    Write-Host "  Amphetamine Remote — instalace" -ForegroundColor Cyan
    Write-Host "  ------------------------------"
    Write-Host "  port          : $port"
    Write-Host "  agent běží    : $(if ($listening) { 'ano' } else { 'ne' })" `
        -ForegroundColor $(if ($listening) { 'Green' } else { 'DarkGray' })
    Write-Host "  autostart     : $(if ($task) { "ano ($($task.State))" } else { 'ne' })" `
        -ForegroundColor $(if ($task) { 'Green' } else { 'DarkGray' })
    Write-Host "  firewall      : $(if ($rule) { 'povoleno' } else { 'nenastaveno' })" `
        -ForegroundColor $(if ($rule) { 'Green' } else { 'DarkGray' })
    Write-Host "  Tailscale     : $(if ($tailscale) { $tailscale[0].IPAddress } else { 'není' })" `
        -ForegroundColor $(if ($tailscale) { 'Green' } else { 'DarkGray' })
    Write-Host ""
    Write-Host "  Zapnout: .\Install.ps1 -Autostart -Firewall" -ForegroundColor DarkGray
    Write-Host "  Zrušit : .\Install.ps1 -Uninstall" -ForegroundColor DarkGray
    Write-Host ""
}

# --------------------------------------------------------------------------

if (-not (Test-Path $EntryJs)) {
    throw "Nenašel jsem agenta na $EntryJs — spouštíš skript z jeho složky?"
}

if ($Uninstall) {
    Uninstall-All
} elseif ($Autostart -or $Firewall) {
    if ($Autostart) { Install-Autostart }
    if ($Firewall) { Install-Firewall }
} else {
    Show-Status
}
