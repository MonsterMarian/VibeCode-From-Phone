/**
 * Vstupní bod agenta.
 *
 *   npm start              spustí server
 *   node src/index.js --status   vypíše stav a skončí
 */
import { loadConfig, listAddresses, WEB_DIR } from "./config.js";
import { WinHost } from "./winhost.js";
import { createAgentServer } from "./server.js";
import { power } from "./power.js";
import { renderQr } from "./qr.js";
import { existsSync } from "node:fs";

const config = loadConfig();

function log(msg) {
  const t = new Date().toTimeString().slice(0, 8);
  console.log(`  ${t}  ${msg}`);
}

// --- jednorázový výpis stavu ---------------------------------------------

if (process.argv.includes("--status")) {
  const lid = await power.status();
  console.log(
    JSON.stringify(
      { config: { ...config, token: "(skryto)" }, lid, addresses: listAddresses() },
      null,
      2,
    ),
  );
  process.exit(0);
}

// --- start ----------------------------------------------------------------

const winhost = new WinHost(config);
winhost.start();

const { server, probeEngines } = createAgentServer({ config, winhost, log });

server.listen(config.port, "0.0.0.0", () => {
  const addrs = listAddresses();

  console.log("");
  console.log("  Amphetamine Remote — agent běží");
  console.log("  ================================");
  console.log("");

  if (!addrs.length) {
    console.log("  Žádná použitelná síťová adresa. Připojený k wifi?");
  } else {
    console.log("  Otevři v telefonu:");
    for (const a of addrs) {
      const url = `http://${a.address}:${config.port}/#t=${config.token}`;
      const tag = a.tailscale ? "  (Tailscale — funguje i mimo wifi)" : "";
      console.log(`    ${url}${tag}`);
      console.log(`      ${a.name}`);
    }
    if (!addrs.some((a) => a.tailscale)) {
      console.log("");
      console.log("  Mimo wifi to zatím nepojede — na to je potřeba Tailscale.");
    }

    /* QR na první adresu v pořadí (Tailscale první, jinak wifi). Token má
       43 náhodných znaků a opisovat ho do telefonu je trest - tohle je ta
       jediná věc, kterou uživatel po spuštění opravdu potřebuje. */
    const primary = `http://${addrs[0].address}:${config.port}/#t=${config.token}`;
    try {
      console.log("");
      console.log("  Naskenuj telefonem:");
      console.log("");
      console.log(renderQr(primary));
    } catch (e) {
      console.log(`  (QR kód se nepovedlo vykreslit: ${e.message})`);
    }
  }

  console.log("");
  if (!existsSync(WEB_DIR)) {
    console.log("  Appka není sestavená — zatím jede jen API.");
    console.log("  Sestavit: cd app && npm install && npm run build");
    console.log("");
  }
  console.log("  Konec: Ctrl+C");
  console.log("");
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`\n  Port ${config.port} už někdo zabral.`);
    console.error(`  Změň "port" v %LOCALAPPDATA%\\AmphetamineWindows\\config.json\n`);
  } else {
    console.error(`\n  Server se nerozjel: ${err.message}\n`);
  }
  process.exit(1);
});

probeEngines().then(() => {
  // Až po startu, ať se na to nečeká - dotaz na PATH přes PowerShell
  // umí trvat i vteřinu.
  log("hotovo: zjištěna dostupnost claude a agy");
});

// --- ukončení -------------------------------------------------------------

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  console.log("\n  Vypínám…");
  // Bdění drží běžící PowerShell, takže se musí zavřít on - jinak by
  // požadavek na Windows zůstal viset do konce jeho procesu.
  winhost.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
