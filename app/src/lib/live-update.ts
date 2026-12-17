import { WebView } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { isNative } from "./native";

/**
 * Živé aktualizace.
 *
 * Celá appka je hromada statických souborů, které Capacitor servíruje
 * z telefonu. Když se ty soubory vymění, po restartu běží nová verze -
 * bez instalace APK. Nativní část (pluginy, ikona, oprávnění) se takhle
 * vyměnit nedá, na tu je potřeba nové APK.
 *
 * Průběh:
 *   start appky -> nasadí se balík stažený minule -> na pozadí se zkontroluje,
 *   jestli není novější -> stáhne se a nasadí až při dalším startu
 *
 * Nasazuje se schválně až při dalším startu, ne hned: přepnutí za běhu by
 * uživateli zmizela obrazovka pod rukama. Data zůstávají, localStorage patří
 * k adrese `localhost`, kterou výměna souborů nemění.
 */

const URL_KEY = "amphetamine:ota:url";
const CURRENT_KEY = "amphetamine:ota:current";
const PENDING_KEY = "amphetamine:ota:pending";
const BOOTING_KEY = "amphetamine:ota:booting";
/** Balík, který appku nespustil. Znovu se nestahuje, čeká se na novější. */
const BAD_KEY = "amphetamine:ota:bad";

/** Soubory balíku: cesta -> obsah. */
export interface BundleFile {
  path: string;
  content: string;
  /** Obrázky a písma. Jako text by se cestou rozbily. */
  encoding?: "base64";
}

export interface UpdateManifest {
  version: string;
  /** Adresa souboru s balíkem. Může být relativní k manifestu. */
  bundle: string;
  notes?: string;
  /** Minimální versionCode APK, kterou balík potřebuje (nepovinné). */
  minAppVersion?: number;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // soukromý režim - aktualizace se prostě nebude pamatovat
  }
}

/**
 * Odkud se berou aktualizace, když si uživatel nenastaví nic vlastního.
 * Je to natvrdo v kódu schválně: appka se má aktualizovat sama a uživatel
 * o tom nemusí vědět.
 *
 * Přes API, ne přes `raw.githubusercontent.com`: raw drží soubor pět minut
 * v keši a query parametry z klíče keše zahazuje, takže se čerstvost nedá
 * vynutit. API vrací aktuální stav hned. Když API selže (výpadek, limit
 * dotazů), zkusí se raw jako záložní cesta - pomalejší, ale funguje.
 */
export const DEFAULT_UPDATE_URL =
  "https://api.github.com/repos/MonsterMarian/VibeCode-From-Phone/contents/app/ota/latest.json?ref=main";

const FALLBACK_UPDATE_URL =
  "https://raw.githubusercontent.com/MonsterMarian/VibeCode-From-Phone/main/app/ota/latest.json";

export function getUpdateUrl(): string {
  return read(URL_KEY) ?? DEFAULT_UPDATE_URL;
}

export function setUpdateUrl(url: string): void {
  const trimmed = url.trim();
  // Výchozí adresu neukládáme - když se v budoucím buildu změní, ať se
  // uložená hodnota nepere s novou.
  write(URL_KEY, !trimmed || trimmed === DEFAULT_UPDATE_URL ? null : trimmed);
}

/**
 * Verze, která právě běží.
 *
 * Když se ještě nic nestáhlo, platí verze zabalená v APK - vypéká ji
 * `scripts/release.mjs` do buildu. Bez toho by si čerstvě nainstalovaná
 * appka pokaždé stáhla balík, který už uvnitř má.
 */
export function currentBundleVersion(): string | null {
  return read(CURRENT_KEY) ?? process.env.NEXT_PUBLIC_BUNDLE_VERSION ?? null;
}

/**
 * Je balík `version` starší než `than`? Verze jsou časy UTC
 * `YYYY.MM.DD.HH.MM` s nulami (scripts/release.mjs), takže stačí porovnat text.
 * Bez `than` (vývojový build bez verze) nic starší není.
 */
export function isOlderBundle(version: string, than: string | null | undefined): boolean {
  return !!than && version < than;
}

export function pendingBundleVersion(): string | null {
  const raw = read(PENDING_KEY);
  if (!raw) return null;
  try {
    return (JSON.parse(raw) as { version: string }).version;
  } catch {
    return null;
  }
}

/*
 * Pluginy se importují staticky, ne přes `await import()`.
 *
 * Dynamický import si tahá samostatný JS kus přes <script>. Když ho místní
 * server Capacitoru nenajde a vrátí místo něj index.html, skript se "načte"
 * úspěšně, jenže je to HTML - kus se nezaregistruje a promise se nikdy
 * nevyřeší ani neodmítne. Nasazení pak viselo bez jediné stopy.
 *
 * Ušetřené kilobajty za to nestojí.
 */

/**
 * Záchranná brzda: běží v <head> dřív než appka, protože rozbitý balík by ji nespustil a telefon by zůstal
 * u bílé obrazovky. Most `window.Capacitor` vstřikuje WebView, takže je k dispozici i tehdy.
 *
 * Když appka do deseti vteřin na očích nenaběhne, vrátí se verze z APK a rozbitý balík se už nestáhne.
 * Počítají se jen vteřiny na očích: na pozadí Android stránku uspí i s časovači a zdravý balík by vypadal rozbitě.
 * Soubory z APK jsou "public". setServerBasePath({path:""}) by servíroval kořen disku.
 */
export const RESCUE_SCRIPT = `try{(function(){
var bad=localStorage.getItem("${BOOTING_KEY}"),left=10;
if(!bad)return;
var timer=setInterval(function(){
if(window.__mwBooted)return clearInterval(timer);
if(document.hidden||--left>0)return;
clearInterval(timer);
var web=window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.WebView;
if(!web)return;
localStorage.setItem("${BAD_KEY}",bad);
localStorage.removeItem("${BOOTING_KEY}");
localStorage.removeItem("${CURRENT_KEY}");
localStorage.removeItem("${PENDING_KEY}");
web.setServerAssetPath({path:"public"});
web.persistServerBasePath();
setTimeout(function(){location.reload()},400);
},1000);
})()}catch(e){}`;

/** Appka naběhla, takže nasazený balík umí nastartovat a `RESCUE_SCRIPT` nemá co zachraňovat. */
export function markBootSucceeded(): void {
  write(BOOTING_KEY, null);
  (window as unknown as { __mwBooted?: boolean }).__mwBooted = true;
}

/**
 * Nasadí balík stažený při minulém běhu. Volá se co nejdřív po startu,
 * ještě než uživatel začne něco dělat.
 *
 * Vrací nasazenou verzi, nebo `null`, když není co nasazovat.
 */
export interface ApplyResult {
  applied: string | null;
  /** Vyplněno, když nasazení selhalo - jinak by chyba zmizela beze stopy. */
  error?: string;
}

/**
 * Strop na volání nativní vrstvy.
 *
 * Plugin, který se nevrátí, umí zaseknout celé nasazení potichu - žádná chyba,
 * žádná změna, uživatel jen kouká na tlačítko, které "nic nedělá". Strop z toho
 * udělá chybu se jménem volání, takže je hned vidět, kdo se zasekl.
 */
function withTimeout<T>(work: Promise<T>, label: string, ms = 6000): Promise<T> {
  return Promise.race([
    work,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} se neozvalo do ${ms / 1000} s`)), ms),
    ),
  ]);
}

/** Cesta k adresáři balíku, jak ji chce nativní most (bez file://). */
async function bundleDir(version: string): Promise<string> {
  const path = `bundles/${version}`;
  // Bez index.html by se appka neotevřela vůbec.
  await withTimeout(
    Filesystem.stat({ path: `${path}/index.html`, directory: Directory.Data }),
    "Filesystem.stat",
  );
  const uri = await withTimeout(
    Filesystem.getUri({ path, directory: Directory.Data }),
    "Filesystem.getUri",
  );
  return uri.uri.replace(/^file:\/\//, "");
}

/** Smaže staré balíky, každý má megabajty. Volá se, až když appka prokazatelně běží z `keep`. */
async function removeOldBundles(keep: string): Promise<void> {
  try {
    const { files } = await withTimeout(Filesystem.readdir({ path: "bundles", directory: Directory.Data }), "Filesystem.readdir");
    for (const { name } of files) {
      if (name === keep || name === pendingBundleVersion()) continue;
      await Filesystem.rmdir({ path: `bundles/${name}`, directory: Directory.Data, recursive: true });
    }
  } catch (e) {
    console.error("Úklid starých balíků selhal:", e);
  }
}

export async function applyPendingUpdate(): Promise<ApplyResult> {
  // Celé v try: cokoli, co spadne mimo něj, skončí jako tlačítko, které
  // "nic nedělá" - žádná hláška, žádná změna, žádná stopa.
  try {
    if (!isNative()) return { applied: null };

    const raw = read(PENDING_KEY);
    const pending = raw ? (JSON.parse(raw) as { version: string }).version : null;
    // Když nic nečeká, stejně zkontrolujeme, jestli sedí nasazená verze:
    // uložení cesty na nativní straně se nemusí povést a appka by se po
    // restartu tiše vrátila k verzi z APK.
    const target = pending ?? read(CURRENT_KEY);
    if (!target) return { applied: null };

    // Nové APK nese novější web než dřív stažený balík - ten by ho hned po
    // instalaci přebil a appka by spadla o verzi zpátky.
    if (isOlderBundle(target, process.env.NEXT_PUBLIC_BUNDLE_VERSION)) {
      write(CURRENT_KEY, null);
      write(PENDING_KEY, null);
      return { applied: null };
    }

    const dir = await bundleDir(target);

    const active = await withTimeout(
      WebView.getServerBasePath(),
      "WebView.getServerBasePath",
    ).catch(() => ({ path: "" }));

    if (active.path === dir) {
      // Už běžíme z tohohle balíku. Jen dorovnat záznamy a nesahat na WebView,
      // jinak by se appka překreslovala pořád dokola.
      write(CURRENT_KEY, target);
      write(PENDING_KEY, null);
      write(BOOTING_KEY, null);
      await removeOldBundles(target);
      return { applied: null };
    }

    // Zapsat dřív než se sáhne na WebView: setServerBasePath appku okamžitě
    // překreslí a další kód už nemusí doběhnout.
    write(CURRENT_KEY, target);
    write(PENDING_KEY, null);
    write(BOOTING_KEY, target);

    // Na setServerBasePath se schválně NEČEKÁ.
    //
    // Bridge.setServerBasePath dělá tohle:
    //     localServer.hostFiles(path);                   // synchronně
    //     webView.post(() -> webView.loadUrl(appUrl));   // překreslení do fronty
    // a teprve pak plugin zavolá call.resolve(). Překreslení je ve frontě dřív
    // než doručení odpovědi do JS, takže odpověď z principu nikdy nedorazí -
    // `await` na tomhle volání čeká navždy.
    //
    // Podstatné je, že `hostFiles` doběhne hned: nový adresář se servíruje
    // okamžitě. Stačí tedy překreslit a nečekat na potvrzení.
    void WebView.setServerBasePath({ path: dir });
    void WebView.persistServerBasePath();

    // Když se nativní překreslení nedostaví, dotlačíme ho z JS. Soubory už
    // servíruje nový adresář, takže obyčejné znovunačtení stačí.
    setTimeout(() => {
      try {
        window.location.reload();
      } catch {
        // nic lepšího už neuděláme
      }
    }, 400);

    return { applied: target };
  } catch (e) {
    // Pending schválně nemažeme: balík je stažený, chyba může být dočasná
    // a uživatel to má moct zkusit znovu.
    return { applied: null, error: String(e).slice(0, 200) };
  }
}

/**
 * Stáhne manifest. Zvládne obojí: prostý JSON (raw) i odpověď GitHub API,
 * která obsah nese zabalený v base64.
 */
async function fetchManifest(url: string): Promise<UpdateManifest> {
  // ŽÁDNÉ vlastní hlavičky.
  //
  // Hlavička mimo bezpečný seznam CORS (třeba Cache-Control) si vynutí
  // předletový OPTIONS dotaz. GitHub API ho sice zodpoví, ale Cache-Control
  // v access-control-allow-headers nemá, a raw na OPTIONS vrací rovnou 403.
  // Obě cesty tím padnou naráz a stahování skončí na "Failed to fetch".
  //
  // `cache: "no-store"` je volba fetche, ne hlavička - preflight nespouští.
  const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const body = (await res.json()) as UpdateManifest & { content?: string; encoding?: string };
  if (body.encoding === "base64" && body.content) {
    // Přes bajty, ne přímo z atob: atob vrací znaky po bajtech a diakritika
    // v poznámce by se rozsypala.
    const bytes = Uint8Array.from(atob(body.content.replace(/\s/g, "")), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as UpdateManifest;
  }
  return body;
}

export type UpdateCheck =
  | { kind: "disabled" }
  | { kind: "up-to-date"; version: string | null }
  | { kind: "downloaded"; version: string; notes?: string }
  | { kind: "failed"; message: string };

const CHECK_EVERY_MS = 5 * 60_000;
/** Kratší odchod je výběr souboru nebo skok do jiné appky, po něm uživatel pokračuje v rozdělané věci. */
const AWAY_MS = 60_000;

/**
 * Plně automatické aktualizace.
 *  - start: nasadí balík stažený minule, jinak zkontroluje a stáhne nový
 *  - návrat do appky: znovu kontrola (appka v paměti žije dny, studený start je vzácný)
 *  - aspoň minuta mimo appku: stažený balík se nasadí na pozadí, nebo nejpozději při návratu,
 *    protože uspané appce časovač nedoběhne
 * Vrací úklid posluchače.
 */
export function startAutoUpdate(): () => void {
  if (!isNative()) return () => {};
  let lastCheck = 0;
  let hiddenAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    lastCheck = Date.now();
    void checkForUpdate();
  };
  const applyWhenAway = () => {
    if (!hiddenAt || Date.now() - hiddenAt < AWAY_MS || !pendingBundleVersion()) return false;
    void applyPendingUpdate();
    return true;
  };
  const onVisibility = () => {
    clearTimeout(timer);
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      timer = setTimeout(applyWhenAway, AWAY_MS);
      return;
    }
    const applying = applyWhenAway();
    hiddenAt = 0;
    if (!applying && Date.now() - lastCheck > CHECK_EVERY_MS) check();
  };

  void applyPendingUpdate().then((res) => {
    if (res.applied) return; // WebView se překresluje, kontrola počká na nový start
    if (res.error) console.error("Nasazení aktualizace selhalo:", res.error);
    check();
  });
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

/** Stáhne novější balík, pokud je. Nasadí ho `startAutoUpdate`. */
export async function checkForUpdate(): Promise<UpdateCheck> {
  if (!isNative()) return { kind: "disabled" };
  const url = getUpdateUrl();
  if (!url) return { kind: "disabled" };

  try {
    let manifest: UpdateManifest;
    try {
      manifest = await fetchManifest(url);
    } catch (e) {
      if (url !== DEFAULT_UPDATE_URL) throw e;
      manifest = await fetchManifest(FALLBACK_UPDATE_URL);
    }
    if (!manifest?.version || !manifest?.bundle) {
      return { kind: "failed", message: "Manifest nemá version nebo bundle." };
    }

    const current = currentBundleVersion();
    if (
      manifest.version === current ||
      manifest.version === pendingBundleVersion() ||
      manifest.version === read(BAD_KEY) ||
      // Starší manifest, než co běží (APK novější než poslední push) - nestahovat.
      isOlderBundle(manifest.version, current)
    ) {
      return { kind: "up-to-date", version: current };
    }

    // Relativní jméno balíku se skládá vůči raw, ne vůči adrese manifestu -
    // ta může mířit na API, kde balík neleží.
    const base = url === DEFAULT_UPDATE_URL ? FALLBACK_UPDATE_URL : url;
    const bundleUrl = new URL(manifest.bundle, base).toString();
    const bundleRes = await fetch(bundleUrl, { cache: "no-store" });
    if (!bundleRes.ok) return { kind: "failed", message: `Balík: HTTP ${bundleRes.status}` };
    const files = (await bundleRes.json()) as BundleFile[];
    if (!Array.isArray(files) || !files.some((f) => f.path === "index.html")) {
      return { kind: "failed", message: "Balík neobsahuje index.html." };
    }

    const dir = `bundles/${manifest.version}`;

    // Zbytek po nepovedeném stahování by se míchal s novým balíkem.
    try {
      await Filesystem.rmdir({ path: dir, directory: Directory.Data, recursive: true });
    } catch {
      // ještě neexistuje
    }

    for (const file of files) {
      await Filesystem.writeFile({
        path: `${dir}/${file.path}`,
        data: file.content,
        directory: Directory.Data,
        // Bez `encoding` bere Capacitor obsah jako base64 a zapíše ho bajt po bajtu.
        ...(file.encoding === "base64" ? {} : { encoding: Encoding.UTF8 }),
        recursive: true,
      });
    }

    write(PENDING_KEY, JSON.stringify({ version: manifest.version, path: dir }));
    return { kind: "downloaded", version: manifest.version, notes: manifest.notes };
  } catch (e) {
    return { kind: "failed", message: String(e).slice(0, 160) };
  }
}
