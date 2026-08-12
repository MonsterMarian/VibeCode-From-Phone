/** Tvary, které posílá agent. Zrcadlí agent/src/server.js. */

export type PowerStatus = {
  awake: boolean;
  method: "mouse" | "key";
  idleSeconds: number;
  idleThresholdSeconds: number;
  /** Po kolika sekundách nečinnosti Windows zamknou. 0 = žádná politika. */
  lockTimeoutSeconds: number;
  nudgeCount: number;
  lastNudge: string | null;
  awakeUntil: string | null;
  minutesLeft: number | null;
  battery: { percent: number; onBattery: boolean } | null;
  lastError: string | null;
};

export type LidStatus = {
  schemeName: string;
  acAction: number;
  dcAction: number;
  acLabel: string;
  dcLabel: string;
  /** Nastavení je ve Windows skryté — odkrýt ho jde jen jako správce. */
  hidden: boolean;
  protected: boolean;
  isAdmin: boolean;
  ok?: boolean;
  message?: string;
};

export type EngineKey = "claude" | "antigravity";

export type EngineInfo = {
  label: string;
  bin: string;
  /** null = CLI není na PATH, takže se nedá spustit. */
  path: string | null;
};

export type AgentStatus = {
  ok: boolean;
  power: PowerStatus | null;
  lid: LidStatus;
  addresses: { name: string; address: string; tailscale: boolean }[];
  engines: Record<EngineKey, EngineInfo>;
  config: {
    workdir: string;
    permissionMode: string;
    idleThresholdSeconds: number;
    maxAwakeMinutes: number;
    nudgeMethod: "mouse" | "key";
  };
  activeRuns: { id: string; engine: EngineKey; startedAt: number }[];
};

/** Znormalizované události z běhu agenta. Viz agent/src/cli-adapter.js. */
export type RunEvent = { runId: string } & (
  | { kind: "started"; engine: EngineKey; label: string; workdir: string }
  | { kind: "session"; sessionId: string | null; model: string | null }
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; phase: "start" | "end"; id: string; name?: string; summary?: string; ok?: boolean }
  | { kind: "notice"; text: string }
  | { kind: "error"; message: string }
  | { kind: "result"; text: string; sessionId: string | null; costUsd: number | null; durationMs: number | null; ok: boolean }
  | { kind: "done"; ok: boolean; sessionId: string | null; durationMs: number }
  | { kind: "raw"; payload: unknown }
);

/** Jeden řádek v přepisu konverzace. */
export type Turn = {
  id: string;
  runId: string | null;
  engine: EngineKey;
  prompt: string;
  text: string;
  tools: { id: string; summary: string; done: boolean; ok: boolean }[];
  notices: string[];
  error: string | null;
  running: boolean;
  startedAt: number;
  durationMs: number | null;
  costUsd: number | null;
};
