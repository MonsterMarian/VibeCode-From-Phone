"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AgentClient,
  clearConnection,
  consumeHashToken,
  loadConnection,
  saveConnection,
  type Connection,
} from "./agent-client";
import type { AgentStatus, EngineKey, RunEvent, Turn } from "./types";

/**
 * Text chodí po tokenech, klidně stokrát za vteřinu. Překreslovat na každý
 * kousek by telefon zbytečně vytěžoval, tak se přírůstky slévají a sázejí
 * po dávkách. 60 ms je pod hranicí, kdy to oko pozná.
 */
const FLUSH_MS = 60;

export function useAgent() {
  const [conn, setConn] = useState<Connection | null>(null);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [booted, setBooted] = useState(false);

  /** Poslední session u každého agenta, aby prompt navázal na předchozí. */
  const sessions = useRef<Partial<Record<EngineKey, string>>>({});

  /** Události, které dorazily dřív, než POST /api/run vrátil runId. */
  const orphans = useRef<Map<string, RunEvent[]>>(new Map());

  /** Nedopsaný text čekající na vykreslení, klíčem je runId. */
  const pendingText = useRef<Map<string, string>>(new Map());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const client = useMemo(() => (conn ? new AgentClient(conn) : null), [conn]);

  // --- načtení uloženého spojení / párovacího odkazu ----------------------

  useEffect(() => {
    setConn(consumeHashToken() ?? loadConnection());
    setBooted(true);
  }, []);

  // --- proud událostí ----------------------------------------------------

  const flush = useCallback(() => {
    flushTimer.current = null;
    if (!pendingText.current.size) return;

    const batch = new Map(pendingText.current);
    pendingText.current.clear();

    setTurns((prev) =>
      prev.map((t) =>
        t.runId && batch.has(t.runId)
          ? { ...t, text: t.text + batch.get(t.runId)! }
          : t,
      ),
    );
  }, []);

  const applyEvent = useCallback(
    (ev: RunEvent) => {
      if (ev.kind === "text") {
        const soFar = pendingText.current.get(ev.runId) ?? "";
        pendingText.current.set(ev.runId, soFar + ev.text);
        if (!flushTimer.current) flushTimer.current = setTimeout(flush, FLUSH_MS);
        return;
      }

      setTurns((prev) =>
        prev.map((t) => {
          if (t.runId !== ev.runId) return t;

          switch (ev.kind) {
            case "session":
              if (ev.sessionId) sessions.current[t.engine] = ev.sessionId;
              return t;

            case "tool": {
              if (ev.phase === "start") {
                return {
                  ...t,
                  tools: [
                    ...t.tools,
                    { id: ev.id, summary: ev.summary ?? ev.name ?? "nástroj", done: false, ok: true },
                  ],
                };
              }
              return {
                ...t,
                tools: t.tools.map((x) =>
                  x.id === ev.id ? { ...x, done: true, ok: ev.ok !== false } : x,
                ),
              };
            }

            case "notice":
              return { ...t, notices: [...t.notices, ev.text].slice(-20) };

            case "raw":
              // Neznámý tvar události se schválně nezahazuje - lepší ho
              // ukázat než tiše ztratit kus průběhu.
              return {
                ...t,
                notices: [...t.notices, JSON.stringify(ev.payload).slice(0, 300)].slice(-20),
              };

            case "error":
              return { ...t, error: ev.message };

            case "result":
              if (ev.sessionId) sessions.current[t.engine] = ev.sessionId;
              return {
                ...t,
                // Když nedorazily průběžné kousky, vezme se aspoň výsledek.
                text: t.text || ev.text,
                costUsd: ev.costUsd,
              };

            case "done":
              return { ...t, running: false, durationMs: ev.durationMs };

            default:
              return t;
          }
        }),
      );
    },
    [flush],
  );

  const onRun = useCallback(
    (ev: RunEvent) => {
      setTurns((prev) => {
        // Běh, o kterém ještě nevíme (POST se nestihl vrátit) - odložíme si ho.
        if (!prev.some((t) => t.runId === ev.runId)) {
          const list = orphans.current.get(ev.runId) ?? [];
          list.push(ev);
          orphans.current.set(ev.runId, list);
          return prev;
        }
        return prev;
      });
      applyEvent(ev);
    },
    [applyEvent],
  );

  useEffect(() => {
    if (!client) return;

    let alive = true;

    // Token se ověří napřed obyčejným dotazem: EventSource stavový kód
    // nevidí, takže s neplatným tokenem by se donekonečna přepojoval.
    client
      .status()
      .then((s) => {
        if (!alive) return;
        setStatus(s);
        setError(null);
      })
      .catch((e: Error) => {
        if (!alive) return;
        setError(e.message);
        setConnected(false);
      });

    const stop = client.subscribe({
      onStatus: (s) => setStatus(s),
      onPower: (p) => setStatus((prev) => (prev ? { ...prev, power: p } : prev)),
      onRun,
      onOpen: () => {
        setConnected(true);
        setError(null);
      },
      onError: () => setConnected(false),
    });

    return () => {
      alive = false;
      stop();
    };
  }, [client, onRun]);

  // --- akce --------------------------------------------------------------

  const send = useCallback(
    async (engine: EngineKey, prompt: string) => {
      if (!client) return;
      const localId = `t${Date.now()}`;

      setTurns((prev) => [
        ...prev,
        {
          id: localId,
          runId: null,
          engine,
          prompt,
          text: "",
          tools: [],
          notices: [],
          error: null,
          running: true,
          startedAt: Date.now(),
          durationMs: null,
          costUsd: null,
        },
      ]);

      try {
        const { runId } = await client.run(engine, prompt, sessions.current[engine]);
        setTurns((prev) => prev.map((t) => (t.id === localId ? { ...t, runId } : t)));

        // Doručit, co přišlo dřív než odpověď.
        const buffered = orphans.current.get(runId);
        if (buffered) {
          orphans.current.delete(runId);
          for (const ev of buffered) applyEvent(ev);
        }
      } catch (e) {
        const message = (e as Error).message;
        setTurns((prev) =>
          prev.map((t) => (t.id === localId ? { ...t, running: false, error: message } : t)),
        );
      }
    },
    [client, applyEvent],
  );

  const abort = useCallback(
    async (runId: string) => {
      if (!client) return;
      await client.abort(runId).catch(() => {});
    },
    [client],
  );

  const refresh = useCallback(async () => {
    if (!client) return;
    try {
      setStatus(await client.status());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [client]);

  const connect = useCallback((c: Connection) => {
    saveConnection(c);
    setConn(c);
    setError(null);
  }, []);

  const disconnect = useCallback(() => {
    clearConnection();
    setConn(null);
    setStatus(null);
    setConnected(false);
    setTurns([]);
    sessions.current = {};
  }, []);

  const newConversation = useCallback((engine: EngineKey) => {
    delete sessions.current[engine];
    setTurns((prev) => prev.filter((t) => t.engine !== engine));
  }, []);

  useEffect(
    () => () => {
      if (flushTimer.current) clearTimeout(flushTimer.current);
    },
    [],
  );

  return {
    booted,
    conn,
    client,
    status,
    connected,
    error,
    turns,
    send,
    abort,
    refresh,
    connect,
    disconnect,
    newConversation,
    hasSession: (e: EngineKey) => Boolean(sessions.current[e]),
  };
}
