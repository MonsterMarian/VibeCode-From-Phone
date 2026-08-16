# Zadání z poznámek (16. 8. 2026)

**Poznámka:** „Amfet — jednoduchý setup pro PC, nejlépe udělej jeden script,
co spustím a app bude ready."

## Kde to dnes drhne

Rozjet agenta na počítači znamená přečíst README a udělat čtyři věci ručně:

```bash
cd agent && npm start
cd app && npm install && npm run build
```

k tomu ověřit, že jsou nainstalované `claude` a `agy`, a najít v tom výpisu
odkaz s tokenem. `agent/install/Install.ps1` už něco umí, ale není to ta
jedna věc, která se spustí a je hotovo.

## Co má vzniknout

Jeden skript v kořeni projektu — `setup.ps1` (PowerShell, protože cílový
stroj je Windows) — který provede celý rozjezd a skončí tím, co uživatel
potřebuje: **odkaz s tokenem pro telefon**.

Kroky, které má udělat sám:

1. Ověřit Node.js. Když chybí, říct to jasně a skončit — neinstalovat ho
   potají za uživatele.
2. Postavit appku (`app`: `npm install` + `npm run build`), a to jen tehdy,
   když `app/out` chybí nebo je starší než zdrojáky. Druhé spuštění skriptu
   nemá čekat na build, který se nezměnil.
3. Zkontrolovat, jestli jsou po ruce `claude` a `agy`, a vypsat, co z toho
   chybí (README popisuje, kde se hledají).
4. Nastartovat agenta.
5. Na konec vypsat velkým písmem adresu s tokenem — a k ní QR kód, ať se
   nemusí na telefonu opisovat.

Vlastnosti, na kterých záleží:

- **Spustitelné opakovaně.** Druhý běh nesmí nic rozbít ani duplikovat.
- **Bez závislostí navíc.** Agent je schválně bez `node_modules`; skript to
  má respektovat.
- **Když něco selže, řekne co a jak dál** — ne stacktrace.
- **Nesahá na bezpečnostní nastavení Windows.** README to říká výslovně
  u `InactivityTimeoutSecs`; skript se drží stejné čáry.

## Hotovo, když

Na čistě zapnutém počítači stačí spustit

```powershell
.\setup.ps1
```

a na konci je vidět odkaz i QR kód, telefon se přes něj připojí a appka jede.
Druhé spuštění dojde ke stejnému konci během pár sekund.
