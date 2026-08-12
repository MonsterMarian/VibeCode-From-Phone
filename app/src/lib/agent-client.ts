/**
 * Klient k agentovi na PC.
 *
 * Appka běží ve dvou prostředích a v každém zjišťuje adresu jinak:
 *   - jako PWA ze samotného agenta -> adresa je stejná jako té stránky
 *   - jako APK v telefonu          -> adresa se uloží při párování
 *
 * Token nejde poslat v hlavičce u `EventSource` (ten hlavičky neumí), takže
 * u proudu událostí jde v query. Jinde v hlavičce.
 */
import type { AgentStatus, EngineKey, RunEvent } from "./types";

const STORAGE_KEY = "amphetamine:connection";

export type Connection = { host: string; token: string };

function isBrowser() {
  return typeof window !== "undefined";
}

export function loadConnection(): Connection | null {
  if (!isBrowser()) return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as Connection;
    return c?.token ? c : null;
  } catch {
    return null;
  }
}

export function saveConnection(c: Connection) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(c));
}

export function clearConnection() {
  localStorage.removeItem(STORAGE_KEY);
}

/**
 * Párování odkazem `http://10.0.1.160:8765/#t=<token>`, který agent vypíše
 * do konzole. Token se z adresy hned uklidí, ať nezůstane v historii
 * prohlížeče ani ve sdíleném odkazu.
 */
export function consumeHashToken(): Connection | null {
  if (!isBrowser()) return null;
  const hash = window.location.hash;
  if (!hash.includes("t=")) return null;

  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("t");
  if (!token) return null;

  const host = params.get("h") || window.location.origin;
  const conn = { host, token };
  saveConnection(conn);

  history.replaceState(null, "", window.location.pathname + window.location.search);
  return conn;
}

/** Doplní schéma a port, když uživatel napsal jen IP. */
export function normalizeHost(input: string): string {
  let h = input.trim();
  if (!h) return h;
  if (!/^https?:\/\//i.test(h)) h = "http://" + h;
  const url = new URL(h);
  if (!url.port && url.protocol === "http:") url.port = "8765";
  return url.origin;
}

export class AgentClient {
  constructor(private conn: Connection) {}

  get base() {
    // Prázdný host = servíruje nás sám agent, takže stačí relativní cesty.
    return this.conn.host || (isBrowser() ? window.location.origin : "");
  }

  private async api<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(this.base + path, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
        authorization: `Bearer ${this.conn.token}`,
        ...(init?.body ? { "content-type": "application/json" } : {}),
      },
    });

    if (res.status === 401) throw new Error("Neplatný token — spáruj znovu.");
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
    }
    return res.json() as Promise<T>;
  }

  status() {
    return this.api<AgentStatus>("/api/status");
  }

  setAwake(on: boolean) {
    return this.api<{ ok: boolean }>("/api/awake", {
      method: "POST",
      body: JSON.stringify({ on }),
    });
  }

  setLid(action: "enable" | "disable") {
    return this.api<AgentStatus["lid"]>("/api/lid", {
      method: "POST",
      body: JSON.stringify({ action }),
    });
  }

  setConfig(patch: Record<string, unknown>) {
    return this.api<AgentStatus>("/api/config", {
      method: "POST",
      body: JSON.stringify(patch),
    });
  }

  run(engine: EngineKey, prompt: string, sessionId?: string | null) {
    return this.api<{ runId: string; engine: EngineKey }>("/api/run", {
      method: "POST",
      body: JSON.stringify({ engine, prompt, sessionId: sessionId ?? null }),
    });
  }

  abort(runId: string) {
    return this.api<{ ok: boolean }>("/api/abort", {
      method: "POST",
      body: JSON.stringify({ runId }),
    });
  }

  /**
   * Proud událostí. Znovupřipojení řeší prohlížeč sám, takže telefon, který
   * na chvíli usne nebo přeskočí z wifi na data, se vrátí bez našeho přičinění.
   */
  subscribe(handlers: {
    onStatus?: (s: AgentStatus) => void;
    onPower?: (p: AgentStatus["power"]) => void;
    onRun?: (e: RunEvent) => void;
    onOpen?: () => void;
    onError?: () => void;
  }) {
    const url = `${this.base}/api/events?t=${encodeURIComponent(this.conn.token)}`;
    const es = new EventSource(url);

    const on = <T,>(name: string, fn?: (data: T) => void) => {
      if (!fn) return;
      es.addEventListener(name, (ev) => {
        try {
          fn(JSON.parse((ev as MessageEvent).data) as T);
        } catch {
          /* poškozený rámec se přeskočí, další už bude celý */
        }
      });
    };

    on("status", handlers.onStatus);
    on("power", handlers.onPower);
    on("run", handlers.onRun);

    es.onopen = () => handlers.onOpen?.();
    es.onerror = () => handlers.onError?.();

    return () => es.close();
  }
}
