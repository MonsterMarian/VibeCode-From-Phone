/**
 * Nastavení agenta a párovací token.
 *
 * Všechno leží v %LOCALAPPDATA%\AmphetamineWindows\ vedle stavu, který si tam
 * ukládají i PowerShell skripty — jedno místo, jedna záloha.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

export const AGENT_ROOT = join(HERE, "..");
export const REPO_ROOT = join(AGENT_ROOT, "..");

export const APP_DIR = join(
  process.env.LOCALAPPDATA || process.env.HOME || ".",
  "AmphetamineWindows",
);
const CONFIG_FILE = join(APP_DIR, "config.json");

/** Skripty, které agent spouští. */
export const WINHOST_PS1 = join(AGENT_ROOT, "win", "WinHost.ps1");
export const POWERPROTECT_PS1 = join(REPO_ROOT, "PowerProtect.ps1");

/** Statický export mobilní appky. Když chybí, agent běží jen jako API. */
export const WEB_DIR = join(REPO_ROOT, "app", "out");

const DEFAULTS = {
  port: 8765,
  // Pod 600 s, což je limit doménové politiky pro zamčení. Rezerva je schválně
  // velká - kdyby se takt o pár desítek sekund zpozdil, pořád se to stihne.
  idleThresholdSeconds: 240,
  // Zavřený notebook, který nespí, se v tašce přehřívá. Proto ne "napořád".
  maxAwakeMinutes: 480,
  nudgeMethod: "mouse",
  // Výchozí pracovní adresář pro agenty. Prompt z telefonu poběží tady.
  workdir: process.env.USERPROFILE || process.env.HOME || ".",
  // bypassPermissions se schválně nenabízí jako výchozí: agent běží bez dozoru
  // a na firemním notebooku by neměl smět cokoli. Přepínač je v appce.
  permissionMode: "acceptEdits",
};

function load() {
  if (!existsSync(CONFIG_FILE)) return {};
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    // Rozbitý soubor nesmí shodit start - přepíše se při prvním uložení.
    return {};
  }
}

function save(cfg) {
  mkdirSync(APP_DIR, { recursive: true });
  writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), "utf8");
}

/**
 * Načte nastavení a při prvním spuštění vyrobí token.
 * 32 bajtů z crypto.randomBytes, base64url - dost na to, aby se nedal uhodnout.
 */
export function loadConfig() {
  const stored = load();
  const cfg = { ...DEFAULTS, ...stored };

  if (!cfg.token) {
    cfg.token = randomBytes(32).toString("base64url");
    save(cfg);
  } else if (Object.keys(stored).length < Object.keys(cfg).length) {
    // Přibyla nová volba - dopíše se, ať je soubor úplný a dá se ručně upravit.
    save(cfg);
  }

  return cfg;
}

export function updateConfig(patch) {
  const cfg = { ...loadConfig(), ...patch };
  save(cfg);
  return cfg;
}

/**
 * Adresy, na kterých je agent vidět. Odfiltruje loopback a APIPA (169.254.*),
 * což jsou tady adresy nepřipojených VPN adaptérů a do telefonu nevedou.
 *
 * Tailscale dává adresy ze 100.64.0.0/10 a ty se označí zvlášť - jsou to
 * jediné, které fungují i mimo domácí wifi.
 */
export function listAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (a.address.startsWith("169.254.")) continue;

      const first = Number(a.address.split(".")[0]);
      const second = Number(a.address.split(".")[1]);
      const isTailscale = first === 100 && second >= 64 && second <= 127;

      out.push({ name, address: a.address, tailscale: isTailscale });
    }
  }
  // Tailscale nahoru - je to ta adresa, kterou uživatel bude chtít na cesty.
  return out.sort((x, y) => Number(y.tailscale) - Number(x.tailscale));
}
