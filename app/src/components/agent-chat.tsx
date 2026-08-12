"use client";

import { useEffect, useRef, useState } from "react";
import type { AgentStatus, EngineKey, Turn } from "@/lib/types";
import { Banner, Button } from "./ui";

const ENGINE_STYLE: Record<EngineKey, { dot: string; ring: string }> = {
  claude: { dot: "bg-claude", ring: "border-claude/40 text-claude" },
  antigravity: { dot: "bg-antigravity", ring: "border-antigravity/40 text-antigravity" },
};

export function AgentChat({
  engine,
  status,
  turns,
  onSend,
  onAbort,
  onNewConversation,
  hasSession,
}: {
  engine: EngineKey;
  status: AgentStatus;
  turns: Turn[];
  onSend: (prompt: string) => void;
  onAbort: (runId: string) => void;
  onNewConversation: () => void;
  hasSession: boolean;
}) {
  const [draft, setDraft] = useState("");
  const bottom = useRef<HTMLDivElement>(null);

  const info = status.engines[engine];
  const mine = turns.filter((t) => t.engine === engine);
  const running = mine.find((t) => t.running);
  const installed = Boolean(info?.path);

  // Držet se u dna, jak přitéká text.
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [mine.length, mine[mine.length - 1]?.text, mine[mine.length - 1]?.tools.length]);

  function submit() {
    const text = draft.trim();
    if (!text || running) return;
    onSend(text);
    setDraft("");
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!installed && (
        <div className="pb-3">
          <Banner tone="bad">
            <strong>{info?.label}</strong> není na počítači nainstalovaný —{" "}
            <code className="font-mono">{info?.bin}</code> není na PATH.
            {engine === "claude" ? (
              <> Nainstaluj: <code className="font-mono">npm i -g @anthropic-ai/claude-code</code></>
            ) : (
              <> Nainstaluj: <code className="font-mono">irm https://antigravity.google/cli/install.ps1 | iex</code></>
            )}
          </Banner>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pb-3">
        {!mine.length && (
          <p className="px-1 pt-6 text-center text-sm text-faint">
            Napiš prompt. Poběží u tebe na počítači, tady uvidíš průběh.
          </p>
        )}

        {mine.map((turn) => (
          <TurnView key={turn.id} turn={turn} onAbort={onAbort} />
        ))}
        <div ref={bottom} />
      </div>

      <div className="border-t border-line pt-3">
        {hasSession && !running && (
          <button
            onClick={onNewConversation}
            className="mb-2 text-xs text-faint underline underline-offset-2"
          >
            Začít novou konverzaci
          </button>
        )}

        <div className="flex items-end gap-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Enter odesílá, Shift+Enter dělá nový řádek — na telefonu
              // se stejně používá tlačítko.
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            rows={2}
            placeholder={hasSession ? "Navázat na konverzaci…" : "Co má udělat?"}
            disabled={!installed}
            className="max-h-40 min-h-[52px] flex-1 resize-none rounded-xl border border-line bg-card px-3.5 py-3 text-[15px] outline-none focus:border-on/50 disabled:opacity-40"
          />
          {running ? (
            <Button variant="danger" onClick={() => running.runId && onAbort(running.runId)}>
              Stop
            </Button>
          ) : (
            <Button variant="primary" onClick={submit} disabled={!draft.trim() || !installed}>
              Poslat
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function TurnView({ turn, onAbort }: { turn: Turn; onAbort: (id: string) => void }) {
  const style = ENGINE_STYLE[turn.engine];

  return (
    <article className="space-y-2">
      <div className="ml-8 rounded-2xl rounded-br-md bg-card-2 px-3.5 py-2.5">
        <p className="text-[15px] whitespace-pre-wrap break-words">{turn.prompt}</p>
      </div>

      {turn.tools.length > 0 && (
        <ul className="space-y-1 pl-0.5">
          {turn.tools.map((t) => (
            <li key={t.id} className="flex items-center gap-2 text-[13px]">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  !t.done ? `${style.dot} dot-live` : t.ok ? "bg-on" : "bg-bad"
                }`}
              />
              <span className="truncate font-mono text-faint">{t.summary}</span>
            </li>
          ))}
        </ul>
      )}

      {turn.text && (
        <div className="text-[15px] leading-relaxed whitespace-pre-wrap break-words">
          {turn.text}
          {turn.running && <Caret />}
        </div>
      )}

      {turn.running && !turn.text && !turn.tools.length && (
        <p className="flex items-center gap-2 text-[13px] text-faint">
          <span className={`h-1.5 w-1.5 rounded-full ${style.dot} dot-live`} />
          přemýšlí…
        </p>
      )}

      {turn.notices.length > 0 && (
        <details className="text-[12px] text-faint">
          <summary className="cursor-pointer select-none">
            {turn.notices.length}× hlášení z CLI
          </summary>
          <pre className="mt-1 overflow-x-auto rounded-lg bg-card p-2 font-mono text-[11px] whitespace-pre-wrap">
            {turn.notices.join("\n")}
          </pre>
        </details>
      )}

      {turn.error && <Banner tone="bad">{turn.error}</Banner>}

      {!turn.running && turn.durationMs != null && (
        <p className="text-[11px] text-faint">
          {(turn.durationMs / 1000).toFixed(1)} s
          {turn.costUsd != null && ` · $${turn.costUsd.toFixed(4)}`}
        </p>
      )}

      {turn.running && turn.runId && (
        <button
          onClick={() => onAbort(turn.runId!)}
          className="text-[11px] text-faint underline underline-offset-2"
        >
          zastavit
        </button>
      )}
    </article>
  );
}

function Caret() {
  return (
    <span className="ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[2px] bg-dim dot-live" />
  );
}
