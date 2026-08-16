# Amphetamine Remote

Ovládání počítače z telefonu: držet Windows vzhůru a odemčené (i se zavřeným
víkem) a psát prompty do Claude Code a Antigravity, které běží na tom počítači.

```
Telefon (PWA / APK)
   │  HTTP + SSE, Bearer token
   │  doma: http://<ip>:8765      mimo: přes Tailscale
   ▼
Windows: amp-agent (Node.js, bez závislostí)
   ├── bdění         WinHost.ps1     SetThreadExecutionState + SendInput
   ├── víko          PowerProtect.ps1  akce při zavření víka
   └── agenti        claude -p │ agy -p  → jednotný proud událostí
```

## Co se ukázalo při stavbě

**Zámek po 10 minutách nedělá powercfg.** Dělá ho doménová politika
`InactivityTimeoutSecs = 600` v
`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System`. Tenhle
projekt na ni nesahá — je to bezpečnostní nastavení firemního IT. Místo toho
posílá skutečný vstup, aby stroj nebyl nečinný. Na doménovém notebooku
stojí za to si u IT ověřit, že jim to nevadí.

**`SetCursorPos` časovač nečinnosti nenuluje, `SendInput` ano.** Změřeno na
tomhle stroji ve třech ověřených oknech klidu: posun `dwTime` po `SetCursorPos`
byl pokaždé 0 ms, po `SendInput` 1,5–4,3 s. Na tomhle padá většina jigglerů,
co se válí po internetu.

**Claude Code má vlastní Remote Control.** `claude remote-control` ukáže QR kód
a session se dá řídit z oficiální Claude appky — jen odchozí HTTPS, žádný
otevřený port, funguje na mobilních datech, chodí push notifikace. Pro Claude
je to lepší cesta než tahle appka; ta je záloha pro případ, že by ho firemní
účet nepovolil, a hlavně řeší bdění a víko, které Remote Control neumí.

**Antigravity má CLI `agy`** s headless režimem, který sdílí nastavení
i historii s IDE. Proto se ovládá textem a ne screenshoty.

## Instalace

### Jedním spuštěním

```powershell
.\setup.ps1
```

Ověří Node.js, sestaví appku (jen když je build starý), řekne, které z CLI
chybí, a nastartuje agenta. Na konci je odkaz s tokenem a QR kód — telefonem
naskenovat a je spárováno. Druhý běh je hotový za pár sekund, protože build
přeskočí.

Přepínače: `-Rebuild` (sestavit vždy), `-SkipBuild`, `-NoStart`.

Skript **nesahá na bezpečnostní nastavení Windows** — `InactivityTimeoutSecs`
zůstává, jak je, viz výš. Node.js za tebe taky neinstaluje; když chybí, řekne to
a skončí.

Kroky ručně, kdyby bylo potřeba:

### 1. Agent

```bash
cd agent && npm start
```

Nemá žádné závislosti, takže `npm install` netřeba. Po startu vypíše odkaz
i s tokenem — otevři ho v telefonu a spárováno.

### 2. Mobilní appka jako PWA

```bash
cd app && npm install && npm run build
```

Agent pak servíruje `app/out` na svojí adrese. V telefonu otevřít odkaz
z výpisu agenta a přidat na plochu.

### 3. Agenti, kteří budou pracovat

Oba jsou už nainstalované:
`claude` v `%APPDATA%\npm`, `agy` v `%LOCALAPPDATA%\agy\bin`.
Kdyby bylo potřeba znovu:

```bash
npm i -g @anthropic-ai/claude-code
```

```bash
irm https://antigravity.google/cli/install.ps1 | iex
```

Claude se musí jednou přihlásit: spustit `claude` a projít `/login`.
Bez toho vrací `Not logged in`. Antigravity přihlášený je.

### 4. Autostart a firewall

```bash
cd agent/install && ./Install.ps1
```

Bez parametru jen ukáže stav. Zapnutí:

```bash
./Install.ps1 -Autostart -Firewall
```

Autostart admina nepotřebuje, pravidlo firewallu ano. Pravidlo je schválně
jen pro profily Private a Domain — na veřejné wifi agent poslouchat nemá.

### 5. Mimo domácí wifi

Na mobilních datech je potřeba [Tailscale](https://tailscale.com/download).
Po instalaci a přihlášení na počítači i v telefonu agent Tailscale adresu
sám najde a vypíše ji. Příchozí port se tím pádem otevírat nemusí.

## Ovládání

| Skript | K čemu |
|---|---|
| `agent/win/WinHost.ps1 -KeepAwake` | bdění samostatně, bez serveru i bez admina |
| `agent/win/WinHost.ps1 -Status` | stav jako JSON |
| `PowerProtect.ps1 status` | akce při zavření víka |
| `PowerProtect.ps1 enable` | víko nebude uspávat (vyžádá si UAC) |
| `PowerProtect.ps1 disable` | vrátí původní nastavení |
| `agent/install/Install.ps1` | autostart a firewall |

## Jak to funguje

### Bdění

Dvě různé věci, které se pletou dohromady:

- **uspání a zhasnutí** řeší `SetThreadExecutionState`. Oficiální cesta,
  `powercfg /requests` ji ukáže. Platí jen dokud žije vlákno, které o ni
  požádalo — proto WinHost.ps1 běží pořád a neukončuje se po každém příkazu.
- **zamčení** tím zastavit nejde. Zámek si hlídá vlastní časovač nečinnosti
  (`GetLastInputInfo`) a ten nuluje jedině skutečný vstup přes `SendInput`.

Vstup se posílá **jen když u počítače nikdo nesedí**. Dokud na něm pracuješ,
skript nedělá vůbec nic a do práce ti nešahá.

### Víko

Nastavení „akce při zavření víka" je na doménovém stroji skryté
(`Attributes = 1`), takže ho `powercfg /query` nevrací a nejde nastavit.
`PowerProtect.ps1` ho nejdřív odkryje — a na to potřebuje administrátora.

Původní schéma se **neduplikuje**. `powercfg /l` tady ukazuje jediné schéma,
i když jich registr zná sedm, takže duplikát by se nemusel v seznamu objevit
a úklid by po sobě nechával smetí. Místo toho se změní jedna hodnota
na aktivním schématu a ta původní se uloží do
`%LOCALAPPDATA%\AmphetamineWindows\lid-state.json`.

### Agenti

Obě CLI umí `-p` a `--output-format stream-json`, jen jinak pojmenovávají
události. `agent/src/cli-adapter.js` obojí převádí na jeden tvar, který appka
vykreslí, aniž by věděla, s kým mluví. Mapování Antigravity odpovídá
skutečnému výstupu `agy` 1.1.12, ne dokumentaci — kroky chodí jako
`step_update` se `step_type` `user_input` / `agent_response` / `tool` /
`checkpoint`, stav nástroje je `ACTIVE` → `DONE` a parametry mají PascalCase
klíče (`DirectoryPath`).

**Oprávnění.** Claude dostává `--permission-mode`. Antigravity takovou
stupnici nemá: v headless režimu nástroj vyžadující souhlas tiše zamítne
a nic neudělá. Přepínač „Nic se neptá" v Nastavení proto u Antigravity
znamená `--dangerously-skip-permissions`. Trvalejší cesta je allow-rule
v `~/.gemini/antigravity-cli/settings.json`.

CLI se hledá nejdřív na PATH, pak na obvyklých místech instalace
(`%APPDATA%\npm`, `%LOCALAPPDATA%\agy\bin`). To druhé proto, že agent
startuje při přihlášení a drží si PATH z té chvíle — CLI doinstalované
později by jinak neviděl.

Prompt **nejde přes příkazovou řádku** — putuje v proměnné prostředí, takže
uvozovky, `%` ani `&` v textu nedělají problém. Spouští se přes PowerShell,
protože `claude` i `agy` jsou na Windows jen `.ps1`/`.cmd` zástupci a Node
je od verze 20 přímo spustit neumí.

## APK: build blokuje ESET

Android SDK i JDK 21 **jsou nainstalované** (`C:\Android\sdk`,
`C:\Android\jdk\jdk-21.0.12+8`), projekt je hotový včetně `usesCleartextTraffic`.
Gradle přesto na tomhle stroji nerozjede nic, co potřebuje démona:

```
java.io.IOException: Unable to establish loopback connection
    at org.gradle.internal.remote.internal.inet.SocketConnection.<init>
```

Není to Gradle ani projekt. Ta hláška pochází z JDK: `Selector.open()` si na
Windows vytváří loopback dvojici soketů (`sun.nio.ch.PipeImpl`) a ověřuje,
že na druhém konci je on sám. Změřeno:

| Test | Výsledek |
|---|---|
| TCP loopback z Javy | funguje |
| UDP loopback z Javy | funguje |
| `Selector.open()` | **selže** (i s `-Djava.net.preferIPv4Stack=true`) |

Na stroji běží **ESET Security**, jehož síťová ochrana loopback spojení
zachytává — známý konflikt, který stejně postihuje Elasticsearch a další
aplikace na Java NIO. Potřeba je výjimka pro `java.exe` v ESETu, což je
na správci.

Do té doby funguje **PWA**, která na telefonu umí prakticky totéž.
Až výjimka bude, stačí:

```bash
cd app && npm run android:apk
```

## Co ještě není hotové

- **`PowerProtect.ps1 enable` není ověřený od začátku do konce.** Potřebuje
  UAC, což si musí odklikat člověk u počítače. Čtení stavu ověřené je.
- **Párování v APK je ruční** (adresa + token). Sken QR kódu by chtěl další
  nativní plugin.
- **Claude není přihlášený** — vrací `Not logged in`. Jednou spustit `claude`
  a projít `/login`. Antigravity přihlášený je.

## Poznámka k bezpečnosti

Agent otevírá na počítači port, přes který jde spouštět kód. Proto:

- token má 256 bitů a bez něj neprojde žádný požadavek
- pravidlo firewallu je jen pro Private a Domain profil
- výchozí režim oprávnění je `acceptEdits`, ne „nic se neptá" —
  agent běží bez dozoru a na pracovním notebooku by neměl smět cokoli
- appka se servíruje ze stejné adresy jako API, takže se neposílají CORS
  hlavičky nikomu dalšímu

Na firemním notebooku je rozumné vědět, že tohle běží, a mít to zapnuté jen
když je potřeba.
