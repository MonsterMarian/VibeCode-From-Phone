<#
.SYNOPSIS
    Win32 vrstva Amphetamine Remote — drží počítač vzhůru a odemčený.

.DESCRIPTION
    Dvě věci, které se pletou dohromady, ale mají každá jinou příčinu:

    1. USPÁNÍ A ZHASNUTÍ řeší `SetThreadExecutionState`. Je to oficiální cesta,
       jak Windows říct „teď mě neuspávej", a `powercfg /requests` ji ukáže.

    2. ZAMČENÍ OBRAZOVKY tím zastavit NEJDE. Zámek si hlídá vlastní časovač
       nečinnosti (`GetLastInputInfo`) a ten nuluje jedině skutečný vstup.
       Proto se do systému posílá vstup přes `SendInput`.

    Pozor na rozdíl: `SetCursorPos` kurzorem pohne, ale časovač nečinnosti
    NENULUJE — na tomhle tiše selže většina jigglerů, co se válí po internetu.
    Nulují ho jen `SendInput`, `mouse_event` a `keybd_event`.

    Vstup se posílá jen tehdy, když už uživatel nečinný JE. Dokud u počítače
    pracuje, skript nedělá vůbec nic a do práce mu nešahá.

.PARAMETER KeepAwake
    Samostatný režim. Běží, dokud ho nezavřeš. Nepotřebuje ani server, ani práva
    administrátora.

.PARAMETER Serve
    Řídí ho agent přes stdin/stdout, jeden JSON na řádek. Viz PROTOKOL níž.

.PARAMETER Status
    Vypíše stav jako JSON a skončí.

.PARAMETER Method
    Čím se nuluje časovač nečinnosti:
      mouse — posun o pixel a hned zpátky, kurzor skončí, kde byl (výchozí)
      key   — F15, klávesa, kterou běžná klávesnice nemá a aplikace ji ignorují

.PARAMETER IdleThresholdSeconds
    Po jaké nečinnosti poslat vstup. Musí být bezpečně pod limitem, po kterém
    se stroj zamyká. Na tomhle počítači je limit 600 s (doménová politika
    InactivityTimeoutSecs), takže výchozích 240 s má velkou rezervu.

.PARAMETER MaxMinutes
    Po kolika minutách se bdění samo vypne. Zavřený notebook, který nespí,
    se v tašce přehřívá — proto to není napořád. 0 = bez omezení.

.EXAMPLE
    .\WinHost.ps1 -KeepAwake
    .\WinHost.ps1 -KeepAwake -Method key -MaxMinutes 120
    .\WinHost.ps1 -Status

.NOTES
    PROTOKOL režimu -Serve (jeden JSON na řádek, oběma směry)

    dovnitř:
      {"cmd":"status"}
      {"cmd":"awake","on":true}
      {"cmd":"config","method":"key","idleThresholdSeconds":240,"maxMinutes":480}
      {"cmd":"quit"}

    ven:
      {"type":"status","awake":true,"idleSeconds":12,...}
      {"type":"event","event":"nudge","idleSeconds":241,...}
      {"type":"error","message":"..."}
#>

[CmdletBinding(DefaultParameterSetName = 'KeepAwake')]
param(
    [Parameter(ParameterSetName = 'KeepAwake')][switch]$KeepAwake,
    [Parameter(ParameterSetName = 'Serve')][switch]$Serve,
    [Parameter(ParameterSetName = 'Status')][switch]$Status,

    [ValidateSet('mouse', 'key')][string]$Method = 'mouse',
    [ValidateRange(30, 590)][int]$IdleThresholdSeconds = 240,
    [ValidateRange(5, 120)][int]$PollSeconds = 15,
    [ValidateRange(0, 10080)][int]$MaxMinutes = 480
)

$ErrorActionPreference = 'Stop'

# Protokol s agentem jede v UTF-8. Bez tohohle by PowerShell použil kódování
# konzole a diakritika by se cestou rozsypala.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false

# --------------------------------------------------------------------------
# Win32
# --------------------------------------------------------------------------

Add-Type -Namespace Amp -Name Win -MemberDefinition @'
    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT {
        public int dx; public int dy; public uint mouseData;
        public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT {
        public ushort wVk; public ushort wScan; public uint dwFlags;
        public uint time; public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HARDWAREINPUT {
        public uint uMsg; public ushort wParamL; public ushort wParamH;
    }

    // Union - vsechny tri varianty sdili stejne misto v pameti.
    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT { public uint type; public INPUTUNION u; }

    [StructLayout(LayoutKind.Sequential)]
    private struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    [DllImport("kernel32.dll")]
    private static extern uint SetThreadExecutionState(uint esFlags);

    private const uint ES_CONTINUOUS       = 0x80000000;
    private const uint ES_SYSTEM_REQUIRED  = 0x00000001;
    private const uint ES_DISPLAY_REQUIRED = 0x00000002;

    private const uint   INPUT_MOUSE      = 0;
    private const uint   INPUT_KEYBOARD   = 1;
    private const uint   MOUSEEVENTF_MOVE = 0x0001;
    private const uint   KEYEVENTF_KEYUP  = 0x0002;
    private const ushort VK_F15           = 0x7E;

    /// Drzi system i displej vzhuru. Plati pro vlakno, ktere to zavolalo,
    /// dokud ho nezrusi nebo dokud proces nezhasne.
    public static bool KeepAwakeOn() {
        return SetThreadExecutionState(
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED) != 0;
    }

    public static bool KeepAwakeOff() {
        return SetThreadExecutionState(ES_CONTINUOUS) != 0;
    }

    /// Jak dlouho uz nikdo nesahl na mys ani klavesnici.
    /// Pretypovani pres uint je schvalne - TickCount preteka po ~49 dnech
    /// a bez nej by vysledek vysel zaporne.
    public static uint IdleMilliseconds() {
        LASTINPUTINFO lii = new LASTINPUTINFO();
        lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref lii)) { return 0; }
        return unchecked((uint)Environment.TickCount - lii.dwTime);
    }

    /// Mys o pixel tam a hned zpatky. Kurzor skonci tam, kde zacal.
    public static uint NudgeMouse() {
        INPUT[] inputs = new INPUT[2];
        inputs[0].type = INPUT_MOUSE;
        inputs[0].u.mi.dx = 1;
        inputs[0].u.mi.dwFlags = MOUSEEVENTF_MOVE;
        inputs[1].type = INPUT_MOUSE;
        inputs[1].u.mi.dx = -1;
        inputs[1].u.mi.dwFlags = MOUSEEVENTF_MOVE;
        return SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    /// F15 na bezne klavesnici neni a aplikace ji ignoruji, takze nic nerozbije.
    public static uint NudgeKey() {
        INPUT[] inputs = new INPUT[2];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].u.ki.wVk = VK_F15;
        inputs[1].type = INPUT_KEYBOARD;
        inputs[1].u.ki.wVk = VK_F15;
        inputs[1].u.ki.dwFlags = KEYEVENTF_KEYUP;
        return SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
'@

# --------------------------------------------------------------------------
# Stav
# --------------------------------------------------------------------------

$script:State = [pscustomobject]@{
    Awake                = $false
    Method               = $Method
    IdleThresholdSeconds = $IdleThresholdSeconds
    MaxMinutes           = $MaxMinutes
    AwakeSince           = $null
    AwakeUntil           = $null
    NudgeCount           = 0
    LastNudge            = $null
    LastError            = $null
}

<#
    Limit, po kterém se stroj zamyká. Tenhle skript ho nemění ani měnit
    nechce — čte ho jen proto, aby šlo ověřit, že práh nulování je pod ním.
    Když klíč není, žádná taková politika nastavená není.
#>
function Get-LockTimeoutSeconds {
    $paths = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System',
        'HKCU:\Control Panel\Desktop'
    )
    foreach ($p in $paths) {
        try {
            $v = (Get-ItemProperty -Path $p -Name 'InactivityTimeoutSecs' -ErrorAction Stop).InactivityTimeoutSecs
            if ($v -gt 0) { return [int]$v }
        } catch { }
    }
    return 0
}

function Get-IdleSeconds {
    return [int][Math]::Floor([Amp.Win]::IdleMilliseconds() / 1000)
}

function Enable-Awake {
    if (-not [Amp.Win]::KeepAwakeOn()) {
        $script:State.LastError = 'SetThreadExecutionState selhalo'
        return $false
    }
    $script:State.Awake = $true
    $script:State.AwakeSince = Get-Date
    $script:State.AwakeUntil = if ($script:State.MaxMinutes -gt 0) {
        (Get-Date).AddMinutes($script:State.MaxMinutes)
    } else { $null }
    $script:State.LastError = $null
    return $true
}

function Disable-Awake {
    [void][Amp.Win]::KeepAwakeOff()
    $script:State.Awake = $false
    $script:State.AwakeSince = $null
    $script:State.AwakeUntil = $null
}

<#
    Pošle vstup, ale jen když je uživatel nečinný dost dlouho. Dokud u počítače
    pracuje, vrací $false a nic nedělá — do práce mu tenhle skript nešahá.
#>
function Invoke-NudgeIfIdle {
    $idle = Get-IdleSeconds
    if ($idle -lt $script:State.IdleThresholdSeconds) { return $false }

    $sent = if ($script:State.Method -eq 'key') {
        [Amp.Win]::NudgeKey()
    } else {
        [Amp.Win]::NudgeMouse()
    }

    if ($sent -eq 0) {
        # Nejcasteji zablokovala UIPI - treba kdyz je vpredu okno bezici
        # s vyssimi pravy, nez ma tenhle proces.
        $script:State.LastError = "SendInput odmitnut (Win32 chyba $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))"
        return $false
    }

    $script:State.NudgeCount++
    $script:State.LastNudge = Get-Date
    $script:State.LastError = $null
    return $true
}

function Get-StatusObject {
    $battery = $null
    try {
        $b = Get-CimInstance Win32_Battery -ErrorAction Stop | Select-Object -First 1
        if ($b) {
            $battery = @{
                percent   = [int]$b.EstimatedChargeRemaining
                onBattery = ($b.BatteryStatus -eq 1)
            }
        }
    } catch { }

    return [ordered]@{
        type                 = 'status'
        awake                = $script:State.Awake
        method               = $script:State.Method
        idleSeconds          = Get-IdleSeconds
        idleThresholdSeconds = $script:State.IdleThresholdSeconds
        lockTimeoutSeconds   = Get-LockTimeoutSeconds
        nudgeCount           = $script:State.NudgeCount
        lastNudge            = if ($script:State.LastNudge) { $script:State.LastNudge.ToString('o') } else { $null }
        awakeUntil           = if ($script:State.AwakeUntil) { $script:State.AwakeUntil.ToString('o') } else { $null }
        minutesLeft          = if ($script:State.AwakeUntil) {
                                   [Math]::Max(0, [int]([Math]::Round((($script:State.AwakeUntil) - (Get-Date)).TotalMinutes)))
                               } else { $null }
        battery              = $battery
        lastError            = $script:State.LastError
        pid                  = $PID
    }
}

function Write-Json($obj) {
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 6))
    [Console]::Out.Flush()
}

# --------------------------------------------------------------------------
# Společná smyčka
# --------------------------------------------------------------------------

<#
    Jeden takt: přepotvrdí požadavek na bdění a případně pošle vstup.

    Přepotvrzuje se schválně pokaždé. `SetThreadExecutionState` platí pro
    vlákno, které ho zavolalo, a PowerShell nezaručuje, že smyčka zůstane
    na stejném vlákně. Opakované volání nic nestojí.
#>
function Step-Awake {
    if (-not $script:State.Awake) { return $null }

    if ($script:State.AwakeUntil -and (Get-Date) -ge $script:State.AwakeUntil) {
        Disable-Awake
        return @{ type = 'event'; event = 'expired' }
    }

    [void][Amp.Win]::KeepAwakeOn()

    $idleBefore = Get-IdleSeconds
    if (Invoke-NudgeIfIdle) {
        return [ordered]@{
            type        = 'event'
            event       = 'nudge'
            method      = $script:State.Method
            idleSeconds = $idleBefore
            nudgeCount  = $script:State.NudgeCount
        }
    }
    return $null
}

# --------------------------------------------------------------------------
# Režimy
# --------------------------------------------------------------------------

if ($Status) {
    Write-Json (Get-StatusObject)
    return
}

if ($Serve) {
    # Čte se neblokujícím způsobem: rozečtený úkol si smyčka drží mezi takty,
    # takže se čekáním na příkaz nezdrží periodická práce.
    $pending = $null
    try {
        while ($true) {
            if (-not $pending) { $pending = [Console]::In.ReadLineAsync() }

            if ($pending.Wait([Math]::Min($PollSeconds * 1000, 2000))) {
                $line = $pending.Result
                $pending = $null

                if ($null -eq $line) { break }   # zavřený stdin = konec
                if ([string]::IsNullOrWhiteSpace($line)) { continue }

                try {
                    $msg = $line | ConvertFrom-Json
                    switch ($msg.cmd) {
                        'status' { Write-Json (Get-StatusObject) }
                        'awake'  {
                            if ($msg.on) { [void](Enable-Awake) } else { Disable-Awake }
                            Write-Json (Get-StatusObject)
                        }
                        'config' {
                            if ($msg.PSObject.Properties['method']) { $script:State.Method = [string]$msg.method }
                            if ($msg.PSObject.Properties['idleThresholdSeconds']) { $script:State.IdleThresholdSeconds = [int]$msg.idleThresholdSeconds }
                            if ($msg.PSObject.Properties['maxMinutes']) {
                                $script:State.MaxMinutes = [int]$msg.maxMinutes
                                if ($script:State.Awake) {
                                    $script:State.AwakeUntil = if ($script:State.MaxMinutes -gt 0) {
                                        $script:State.AwakeSince.AddMinutes($script:State.MaxMinutes)
                                    } else { $null }
                                }
                            }
                            Write-Json (Get-StatusObject)
                        }
                        'quit'   { return }
                        default  { Write-Json @{ type = 'error'; message = "neznamy prikaz: $($msg.cmd)" } }
                    }
                } catch {
                    Write-Json @{ type = 'error'; message = $_.Exception.Message }
                }
            }

            $ev = Step-Awake
            if ($ev) { Write-Json $ev }
        }
    } finally {
        Disable-Awake
    }
    return
}

# Výchozí: samostatné bdění
$lock = Get-LockTimeoutSeconds
Write-Host ""
Write-Host "  Amphetamine — bdění zapnuto" -ForegroundColor Cyan
Write-Host "  ---------------------------"
Write-Host "  metoda        : $Method"
Write-Host "  práh          : $IdleThresholdSeconds s nečinnosti"
if ($lock -gt 0) {
    if ($IdleThresholdSeconds -ge $lock) {
        Write-Host "  zámek         : $lock s  ZKRÁTIT PRÁH, je nad limitem!" -ForegroundColor Red
    } else {
        Write-Host "  zámek         : $lock s  (rezerva $($lock - $IdleThresholdSeconds) s)" -ForegroundColor DarkGray
    }
} else {
    Write-Host "  zámek         : žádná politika nenalezena" -ForegroundColor DarkGray
}
Write-Host "  samovypnutí   : $(if ($MaxMinutes -gt 0) { "$MaxMinutes min" } else { 'nikdy' })"
Write-Host ""
Write-Host "  Ověřit zvenčí: powercfg /requests" -ForegroundColor DarkGray
Write-Host "  Konec: Ctrl+C" -ForegroundColor DarkGray
Write-Host ""

if (-not (Enable-Awake)) {
    Write-Error "Nepodařilo se zapnout bdění: $($script:State.LastError)"
    return
}

try {
    while ($script:State.Awake) {
        $ev = Step-Awake
        if ($ev -and $ev.event -eq 'nudge') {
            Write-Host ("  {0}  vstup poslán po {1} s nečinnosti  (celkem {2}x)" -f `
                (Get-Date -Format 'HH:mm:ss'), $ev.idleSeconds, $ev.nudgeCount) -ForegroundColor DarkGray
        } elseif ($ev -and $ev.event -eq 'expired') {
            Write-Host "  $(Get-Date -Format 'HH:mm:ss')  uplynulo $MaxMinutes min, bdění vypnuto" -ForegroundColor Yellow
            break
        }
        if ($script:State.LastError) {
            Write-Host "  $(Get-Date -Format 'HH:mm:ss')  $($script:State.LastError)" -ForegroundColor Yellow
        }
        Start-Sleep -Seconds $PollSeconds
    }
} finally {
    Disable-Awake
    Write-Host ""
    Write-Host "  Bdění vypnuto. Počítač se zase chová normálně." -ForegroundColor Cyan
    Write-Host ""
}
