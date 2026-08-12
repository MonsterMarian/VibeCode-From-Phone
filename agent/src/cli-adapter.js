/**
 * Jeden adaptér pro Claude Code i Antigravity.
 *
 * Obě CLI umí totéž: `-p` pro jeden průběh bez interakce a
 * `--output-format stream-json`, které sype NDJSON, jak práce běží. Liší se
 * jen v pojmenování — proto se tady obojí převádí na jeden tvar události,
 * který už umí mobilní appka vykreslit, aniž by věděla, s kým mluví.
 *
 * PROMPT SE NEPŘEDÁVÁ PŘES PŘÍKAZOVOU ŘÁDKU. Jde do proměnné prostředí
 * a PowerShell si ho odtamtud vezme. Text z telefonu tak nikdy neprojde
 * parserem cmd.exe, kde by uvozovky, `%` nebo `&` znamenaly problém.
 * Přes PowerShell se to pouští proto, že `claude` i `agy` jsou na Windows
 * jen .cmd zástupci — Node je od verze 20 přímo spustit neumí.
 */
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";

import { join } from "node:path";

const LOCALAPPDATA = process.env.LOCALAPPDATA || "";
const APPDATA = process.env.APPDATA || "";

/**
 * Co agent umí pustit.
 *
 * `fallbacks` jsou obvyklá místa instalace. Hledá se v nich proto, že agent
 * startuje při přihlášení a drží si PATH z té chvíle — CLI doinstalované
 * později by přes PATH nenašel, dokud by se nerestartoval celý systém.
 */
export const ENGINES = {
  claude: {
    label: "Claude Code",
    bin: "claude",
    fallbacks: [
      join(APPDATA, "npm", "claude.cmd"),
      join(APPDATA, "npm", "claude.ps1"),
      join(LOCALAPPDATA, "Programs", "claude", "claude.exe"),
    ],
    build({ sessionId, permissionMode }) {
      const args = [
        "-p",
        "$env:AMP_PROMPT",
        "--output-format",
        "stream-json",
        // stream-json bez --verbose Claude odmítne
        "--verbose",
        // bez tohohle chodí text až po blocích, ne po tokenech
        "--include-partial-messages",
      ];
      if (sessionId) args.push("--resume", sessionId);
      if (permissionMode) args.push("--permission-mode", permissionMode);
      return args;
    },
  },
  antigravity: {
    label: "Antigravity",
    bin: "agy",
    fallbacks: [join(LOCALAPPDATA, "agy", "bin", "agy.exe")],
    build({ sessionId, permissionMode }) {
      const args = ["-p", "$env:AMP_PROMPT", "--output-format", "stream-json"];
      if (sessionId) args.push("--conversation", sessionId);
      // agy nemá stupnice oprávnění jako Claude — buď se v headless režimu
      // ptát nemůže a nástroj tiše zamítne, nebo se neptá vůbec. Bez tohohle
      // se běh utne hláškou o chybějícím povolení a nic neudělá.
      if (permissionMode === "bypassPermissions") {
        args.push("--dangerously-skip-permissions");
      }
      return args;
    },
  },
};

/**
 * Krátký popisek volání nástroje do seznamu v telefonu.
 *
 * Claude pojmenovává parametry `snake_case` (`file_path`), Antigravity
 * `PascalCase` (`DirectoryPath`) — proto se hledá v obou. Když nesedí nic,
 * vezme se první řetězcová hodnota, ať řádek není jen holé jméno nástroje.
 */
const TOOL_ARG_KEYS = [
  "file_path", "path", "command", "pattern", "url", "query",
  "FilePath", "DirectoryPath", "Path", "Command", "Query", "SearchTerm",
];

function describeTool(name, input) {
  if (!input || typeof input !== "object") return name;

  let first = TOOL_ARG_KEYS.map((k) => input[k]).find((v) => typeof v === "string" && v);
  if (!first) first = Object.values(input).find((v) => typeof v === "string" && v);
  if (!first) return name;

  const text = String(first);
  return `${name} ${text.length > 80 ? text.slice(0, 79) + "…" : text}`;
}

/**
 * Události Claude Code. Tvary vycházejí z dokumentovaného stream-json:
 * system/init, stream_event s content_block_delta, assistant s tool_use,
 * user s tool_result a závěrečný result.
 */
function normalizeClaude(msg) {
  switch (msg.type) {
    case "system":
      if (msg.subtype === "init") {
        return [{ kind: "session", sessionId: msg.session_id, model: msg.model }];
      }
      if (msg.subtype === "api_retry") {
        return [
          {
            kind: "notice",
            text: `opakuji požadavek (${msg.attempt}/${msg.max_retries}): ${msg.error}`,
          },
        ];
      }
      return [];

    case "stream_event": {
      const d = msg.event?.delta;
      if (d?.type === "text_delta" && d.text) return [{ kind: "text", text: d.text }];
      if (d?.type === "thinking_delta" && d.thinking)
        return [{ kind: "thinking", text: d.thinking }];
      return [];
    }

    case "assistant": {
      const out = [];
      for (const block of msg.message?.content ?? []) {
        if (block.type === "tool_use") {
          out.push({
            kind: "tool",
            phase: "start",
            id: block.id,
            name: block.name,
            summary: describeTool(block.name, block.input),
          });
        }
      }
      return out;
    }

    case "user": {
      const out = [];
      for (const block of msg.message?.content ?? []) {
        if (block.type === "tool_result") {
          out.push({
            kind: "tool",
            phase: "end",
            id: block.tool_use_id,
            ok: !block.is_error,
          });
        }
      }
      return out;
    }

    case "result":
      return [
        {
          kind: "result",
          text: msg.result ?? "",
          sessionId: msg.session_id,
          costUsd: msg.total_cost_usd ?? null,
          durationMs: msg.duration_ms ?? null,
          ok: !msg.is_error,
        },
      ];

    default:
      return [{ kind: "raw", payload: msg }];
  }
}

/**
 * Události Antigravity. Odpovídá skutečnému výstupu `agy --output-format
 * stream-json` (ověřeno na verzi 1.1.12), ne dokumentaci — ta je stručnější.
 *
 * Žádná událost `init` nechodí: první je `step_update` se `step_type`
 * `user_input`, a `conversation_id` se veze v každém kroku. Kroky jsou:
 *   user_input      naše vlastní zadání, jen se odrazí zpátky
 *   unknown         přípravný krok bez obsahu
 *   agent_response  text odpovědi a spotřeba tokenů
 *   tool            tool_name + tool_info.parameters, state ACTIVE -> DONE
 *   checkpoint      uzávěrka se spotřebou
 *
 * Kroky bez obsahu se zahazují schválně — jako `raw` by v telefonu jen
 * dělaly šum. Co se nerozpozná, `raw` zůstává.
 */
const AGY_QUIET_STEPS = new Set(["user_input", "unknown", "checkpoint"]);

function normalizeAgy(msg) {
  switch (msg.event ?? msg.type) {
    case "init":
      return [
        {
          kind: "session",
          sessionId: msg.conversation_id ?? msg.init?.conversation_id ?? null,
          model: msg.init?.model ?? null,
        },
      ];

    case "step_update": {
      const s = msg.step_update ?? {};
      const out = [];

      // Session se hlásí jednou, na prvním kroku.
      if (s.step_index === 0 && s.conversation_id) {
        out.push({ kind: "session", sessionId: s.conversation_id, model: null });
      }

      if (s.text_delta) out.push({ kind: "text", text: s.text_delta });

      if (s.step_type === "tool") {
        const name = s.tool_name ?? s.tool_info?.name ?? "nástroj";
        out.push({
          kind: "tool",
          // step_index slouží jako identita: stejný krok přijde nejdřív
          // jako ACTIVE a pak jako DONE.
          id: `step-${s.step_index}`,
          phase: s.state === "DONE" ? "end" : "start",
          name,
          ok: s.state !== "ERROR" && s.state !== "FAILED",
          summary: describeTool(name, s.tool_info?.parameters),
        });
      }

      if (!out.length && !AGY_QUIET_STEPS.has(s.step_type) && s.step_type !== "agent_response") {
        out.push({ kind: "raw", payload: msg });
      }
      return out;
    }

    case "result": {
      const r = msg.result ?? {};
      return [
        {
          kind: "result",
          text: typeof r === "string" ? r : (r.response ?? ""),
          sessionId: r.conversation_id ?? msg.conversation_id ?? null,
          // agy spotřebu v penězích nehlásí, jen v tokenech.
          costUsd: null,
          durationMs: r.duration_seconds ? Math.round(r.duration_seconds * 1000) : null,
          ok: String(r.status ?? "").toUpperCase() === "SUCCESS",
        },
      ];
    }

    default:
      return [{ kind: "raw", payload: msg }];
  }
}

/**
 * Jeden běh agenta. Každý prompt je vlastní proces — je to odolnější než
 * držet jeden dlouho živý (nezůstávají zombie po výpadku sítě) a návaznost
 * konverzace stejně zajišťuje `--resume` / `--conversation`.
 */
export class AgentRun extends EventEmitter {
  #proc = null;
  #buffer = "";

  constructor({ engine, prompt, sessionId, workdir, permissionMode, bin }) {
    super();
    this.engine = engine;
    this.spec = ENGINES[engine];
    if (!this.spec) throw new Error(`neznámý agent: ${engine}`);

    // Cesta zjištěná při startu. Když chybí, zkusí se holé jméno z PATH.
    this.bin = bin || this.spec.bin;
    this.prompt = prompt;
    this.sessionId = sessionId ?? null;
    this.workdir = workdir;
    this.permissionMode = permissionMode;
    this.id = randomUUID();
    this.startedAt = Date.now();
    this.finished = false;
  }

  start() {
    const args = this.spec.build({
      sessionId: this.sessionId,
      permissionMode: this.permissionMode,
    });

    // `&` je call operátor PowerShellu. Do příkazu jde jen konstanta z ENGINES
    // nebo cesta, kterou si agent sám našel — nic z toho nepochází od
    // uživatele, takže tu není co podstrčit. Prompt jde bokem v prostředí.
    const command = `& '${this.bin.replace(/'/g, "''")}' ${args.join(" ")}`;

    this.#proc = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
      {
        cwd: this.workdir,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, AMP_PROMPT: this.prompt },
      },
    );

    this.#proc.stdout.setEncoding("utf8");
    this.#proc.stdout.on("data", (chunk) => this.#onData(chunk));

    this.#proc.stderr.setEncoding("utf8");
    this.#proc.stderr.on("data", (text) => {
      const msg = String(text).trim();
      // stderr je u obou CLI hlavně diagnostika, ne nutně chyba.
      if (msg) this.emit("event", { kind: "notice", text: msg.slice(0, 500) });
    });

    this.#proc.on("error", (err) => {
      this.emit("event", {
        kind: "error",
        message:
          err.code === "ENOENT"
            ? `${this.spec.bin} není na PATH — není nainstalovaný?`
            : err.message,
      });
      this.#finish(false);
    });

    this.#proc.on("exit", (code) => {
      this.#flush();
      if (code !== 0 && !this.finished) {
        this.emit("event", {
          kind: "error",
          message: `${this.spec.bin} skončil s kódem ${code}`,
        });
      }
      this.#finish(code === 0);
    });

    this.emit("event", {
      kind: "started",
      engine: this.engine,
      label: this.spec.label,
      workdir: this.workdir,
    });
  }

  #onData(chunk) {
    this.#buffer += chunk;
    let nl;
    while ((nl = this.#buffer.indexOf("\n")) >= 0) {
      const line = this.#buffer.slice(0, nl);
      this.#buffer = this.#buffer.slice(nl + 1);
      this.#handleLine(line);
    }
  }

  /** Poslední řádek nemusí mít konec řádku, když proces skončí. */
  #flush() {
    if (this.#buffer.trim()) this.#handleLine(this.#buffer);
    this.#buffer = "";
  }

  #handleLine(line) {
    const text = line.trim();
    if (!text) return;

    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      // Ne všechno, co CLI vypíše, je JSON - banner, varování, barvy.
      this.emit("event", { kind: "notice", text: text.slice(0, 500) });
      return;
    }

    const events =
      this.engine === "claude" ? normalizeClaude(msg) : normalizeAgy(msg);

    for (const ev of events) {
      if (ev.kind === "session" && ev.sessionId) this.sessionId = ev.sessionId;
      if (ev.kind === "result" && ev.sessionId) this.sessionId = ev.sessionId;
      this.emit("event", ev);
    }
  }

  #finish(ok) {
    if (this.finished) return;
    this.finished = true;
    this.#proc = null;
    this.emit("event", {
      kind: "done",
      ok,
      sessionId: this.sessionId,
      durationMs: Date.now() - this.startedAt,
    });
    this.emit("done", { ok, sessionId: this.sessionId });
  }

  /** Zastavení z telefonu. */
  abort() {
    if (!this.#proc) return false;
    // Strom procesů: PowerShell je jen obal, samotné CLI je jeho potomek
    // a zabít jen rodiče by ho nechalo běžet dál.
    spawn("taskkill", ["/pid", String(this.#proc.pid), "/t", "/f"], {
      windowsHide: true,
    });
    this.emit("event", { kind: "notice", text: "zastaveno z telefonu" });
    return true;
  }
}
