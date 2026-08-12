/**
 * HTTP + SSE server.
 *
 * Proč ne WebSocket: potřebujeme streamovat jedním směrem (co agent dělá)
 * a posílat krátké příkazy druhým. Na to stačí SSE plus obyčejný POST.
 * `EventSource` má navíc znovupřipojení zabudované v prohlížeči, takže
 * telefon, který na chvíli usne nebo přeskočí z wifi na data, se vrátí sám.
 * A nulové závislosti znamenají, že se agent nemá o co zaseknout při startu.
 */
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";

import { WEB_DIR, listAddresses, updateConfig } from "./config.js";
import { AgentRun, ENGINES } from "./cli-adapter.js";
import { power } from "./power.js";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

const MAX_BODY_BYTES = 256 * 1024;
const MAX_CONCURRENT_RUNS = 4;
const HEARTBEAT_MS = 20_000;
const STATUS_TICK_MS = 5_000;

/** Porovnání odolné vůči měření času - délka se řeší zvlášť. */
function tokensMatch(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * Kde je CLI. Nejdřív PATH (přes PowerShell, protože `.ps1` a `.cmd` zástupce
 * by `where.exe` našel jen zčásti), pak obvyklá místa instalace.
 *
 * Ta druhá cesta tu není nadarmo: agent startuje při přihlášení a drží si
 * PATH z té chvíle, takže CLI doinstalované později by přes PATH nenašel.
 */
function probeEngine(spec) {
  return new Promise((res) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        // Bez ?? - Windows PowerShell 5.1 null-coalescing operátor nezná.
        `$c = Get-Command ${spec.bin} -ErrorAction SilentlyContinue; if ($c) { if ($c.Source) { $c.Source } else { $c.Name } }`,
      ],
      { timeout: 15_000, windowsHide: true },
      (err, stdout) => {
        const found = String(stdout || "").trim();
        if (found) return res(found);
        for (const p of spec.fallbacks ?? []) {
          if (p && existsSync(p)) return res(p);
        }
        res(null);
      },
    );
  });
}

export function createAgentServer({ config, winhost, log }) {
  /** @type {Set<import('node:http').ServerResponse>} */
  const clients = new Set();
  /** @type {Map<string, AgentRun>} */
  const runs = new Map();
  const enginePaths = {};

  // --- SSE ---------------------------------------------------------------

  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) {
      // Když telefon zmizí bez rozloučení, zápis skončí chybou - klient
      // se prostě zahodí, uklidí ho i 'close'.
      try {
        res.write(payload);
      } catch {
        clients.delete(res);
      }
    }
  }

  winhost.on("status", (s) => broadcast("power", s));
  winhost.on("winevent", (e) => broadcast("power-event", e));
  winhost.on("stderr", (m) => log(`winhost: ${m}`));

  // --- pomocné odpovědi --------------------------------------------------

  function sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
    });
    res.end(body);
  }

  function readBody(req) {
    return new Promise((res, rej) => {
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          rej(new Error("tělo požadavku je příliš velké"));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (!text) return res({});
        try {
          res(JSON.parse(text));
        } catch {
          rej(new Error("tělo požadavku není platný JSON"));
        }
      });
      req.on("error", rej);
    });
  }

  // --- statické soubory --------------------------------------------------

  function serveStatic(req, res, pathname) {
    if (!existsSync(WEB_DIR)) {
      sendJson(res, 404, {
        error: "appka ještě není sestavená",
        hint: "spusť `npm run build` ve složce app/ — agent servíruje app/out",
      });
      return;
    }

    let rel = decodeURIComponent(pathname);
    if (rel.endsWith("/")) rel += "index.html";

    // Ochrana proti ../ - výsledek musí zůstat uvnitř WEB_DIR.
    const target = resolve(join(WEB_DIR, normalize(rel)));
    if (target !== WEB_DIR && !target.startsWith(WEB_DIR + sep)) {
      sendJson(res, 403, { error: "mimo povolený adresář" });
      return;
    }

    let file = target;
    if (!existsSync(file) || statSync(file).isDirectory()) {
      const withIndex = join(target, "index.html");
      file = existsSync(withIndex) ? withIndex : join(WEB_DIR, "index.html");
    }
    if (!existsSync(file)) {
      sendJson(res, 404, { error: "nenalezeno" });
      return;
    }

    res.writeHead(200, {
      "content-type": MIME[extname(file).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache",
    });
    createReadStream(file).pipe(res);
  }

  // --- server ------------------------------------------------------------

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const { pathname } = url;

    // Appka se servíruje ze stejného původu, takže CORS není potřeba.
    // Výjimka je vývoj, kdy běží `next dev` na jiném portu.
    const origin = req.headers.origin;
    if (origin && (config.allowedOrigins || ["http://localhost:3000"]).includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("access-control-allow-headers", "authorization, content-type");
      res.setHeader("vary", "origin");
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }

    if (!pathname.startsWith("/api/")) {
      serveStatic(req, res, pathname);
      return;
    }

    // Token: hlavička pro fetch, query pro EventSource - ten hlavičky neumí.
    const header = req.headers.authorization || "";
    const supplied = header.startsWith("Bearer ")
      ? header.slice(7)
      : url.searchParams.get("t");

    if (!tokensMatch(supplied, config.token)) {
      sendJson(res, 401, { error: "neplatný token" });
      return;
    }

    try {
      await route(req, res, url);
    } catch (err) {
      log(`chyba v ${pathname}: ${err.message}`);
      if (!res.headersSent) sendJson(res, 400, { error: err.message });
    }
  });

  async function buildStatus() {
    return {
      ok: true,
      power: winhost.status,
      lid: await power.status(),
      addresses: listAddresses(),
      engines: Object.fromEntries(
        Object.entries(ENGINES).map(([key, spec]) => [
          key,
          { label: spec.label, bin: spec.bin, path: enginePaths[key] ?? null },
        ]),
      ),
      config: {
        workdir: config.workdir,
        permissionMode: config.permissionMode,
        idleThresholdSeconds: config.idleThresholdSeconds,
        maxAwakeMinutes: config.maxAwakeMinutes,
        nudgeMethod: config.nudgeMethod,
      },
      activeRuns: [...runs.values()].map((r) => ({
        id: r.id,
        engine: r.engine,
        startedAt: r.startedAt,
      })),
    };
  }

  async function route(req, res, url) {
    const p = url.pathname;

    // --- proud událostí ---
    if (p === "/api/events" && req.method === "GET") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        // Nginx a spol. by jinak SSE bufferovaly a stream by se trhal.
        "x-accel-buffering": "no",
      });
      res.write(": připojeno\n\n");
      clients.add(res);

      const beat = setInterval(() => {
        try {
          res.write(": beat\n\n");
        } catch {
          /* uklidí 'close' */
        }
      }, HEARTBEAT_MS);

      req.on("close", () => {
        clearInterval(beat);
        clients.delete(res);
      });

      broadcast("status", await buildStatus());
      return;
    }

    // --- stav ---
    if (p === "/api/status" && req.method === "GET") {
      winhost.refresh();
      return sendJson(res, 200, await buildStatus());
    }

    // --- bdění ---
    if (p === "/api/awake" && req.method === "POST") {
      const body = await readBody(req);
      winhost.setAwake(Boolean(body.on));
      return sendJson(res, 200, { ok: true });
    }

    // --- víko ---
    if (p === "/api/lid" && req.method === "POST") {
      const body = await readBody(req);
      if (!["enable", "disable"].includes(body.action)) {
        throw new Error("action musí být enable nebo disable");
      }
      return sendJson(res, 200, await power[body.action]());
    }

    // --- nastavení ---
    if (p === "/api/config" && req.method === "POST") {
      const body = await readBody(req);
      const patch = {};
      for (const key of [
        "workdir",
        "permissionMode",
        "idleThresholdSeconds",
        "maxAwakeMinutes",
        "nudgeMethod",
      ]) {
        if (body[key] !== undefined) patch[key] = body[key];
      }
      Object.assign(config, updateConfig(patch));

      winhost.configure({
        method: config.nudgeMethod,
        idleThresholdSeconds: config.idleThresholdSeconds,
        maxMinutes: config.maxAwakeMinutes,
      });
      return sendJson(res, 200, await buildStatus());
    }

    // --- spuštění agenta ---
    if (p === "/api/run" && req.method === "POST") {
      const body = await readBody(req);
      const prompt = String(body.prompt ?? "").trim();
      if (!prompt) throw new Error("prompt je prázdný");
      if (!ENGINES[body.engine]) throw new Error(`neznámý agent: ${body.engine}`);
      if (runs.size >= MAX_CONCURRENT_RUNS) {
        throw new Error(`běží už ${runs.size} úloh, počkej na dokončení`);
      }

      const run = new AgentRun({
        engine: body.engine,
        prompt,
        sessionId: body.sessionId ?? null,
        workdir: body.workdir || config.workdir,
        permissionMode: config.permissionMode,
        bin: enginePaths[body.engine],
      });

      runs.set(run.id, run);
      run.on("event", (ev) => broadcast("run", { runId: run.id, ...ev }));
      run.on("done", () => runs.delete(run.id));
      run.start();

      return sendJson(res, 200, { ok: true, runId: run.id, engine: run.engine });
    }

    // --- zastavení ---
    if (p === "/api/abort" && req.method === "POST") {
      const body = await readBody(req);
      const run = runs.get(body.runId);
      if (!run) throw new Error("taková úloha neběží");
      run.abort();
      return sendJson(res, 200, { ok: true });
    }

    sendJson(res, 404, { error: "neznámý endpoint" });
  }

  // Stav se posílá i sám od sebe, ať v telefonu tikají sekundy nečinnosti
  // bez toho, aby se na ně musel ptát.
  const tick = setInterval(() => {
    if (clients.size) winhost.refresh();
  }, STATUS_TICK_MS);
  tick.unref?.();

  /** Zjistí dostupnost CLI na pozadí, ať start serveru nečeká. */
  async function probeEngines() {
    for (const [key, spec] of Object.entries(ENGINES)) {
      enginePaths[key] = await probeEngine(spec);
    }
    broadcast("status", await buildStatus());
  }

  return { server, probeEngines, broadcast };
}
