"use client";

import { useEffect, useState } from "react";
import { useAgent } from "@/lib/use-agent";
import { applyPendingUpdate, checkForUpdate, markBootSucceeded } from "@/lib/live-update";
import { ConnectScreen } from "@/components/connect-screen";
import { Overview } from "@/components/overview";
import { AgentChat } from "@/components/agent-chat";
import { Settings } from "@/components/settings";
import { Banner } from "@/components/ui";
import type { EngineKey } from "@/lib/types";

type Tab = "prehled" | "claude" | "antigravity" | "nastaveni";

const TABS: { key: Tab; label: string }[] = [
  { key: "prehled", label: "Přehled" },
  { key: "claude", label: "Claude" },
  { key: "antigravity", label: "Antigravity" },
  { key: "nastaveni", label: "Nastavení" },
];

export default function Page() {
  const agent = useAgent();
  const [tab, setTab] = useState<Tab>("prehled");

  useEffect(() => {
    markBootSucceeded();
    void applyPendingUpdate().then((res) => {
      if (res.error) console.error("OTA nasazení selhalo:", res.error);
    });
    setTimeout(() => {
      void checkForUpdate();
    }, 5000);
  }, []);

  // Než se přečte localStorage, nic se nekreslí — jinak by na chvíli
  // probliklo párování i tomu, kdo je dávno připojený.
  if (!agent.booted) return null;

  if (!agent.conn) {
    return <ConnectScreen onConnect={agent.connect} error={agent.error} />;
  }

  const isChat = tab === "claude" || tab === "antigravity";

  return (
    <div className="mx-auto flex h-screen max-w-md flex-col px-4">
      <header className="flex items-center justify-between py-3">
        <h1 className="text-[15px] font-semibold">Amphetamine Remote</h1>
        <span className="flex items-center gap-1.5 text-[11px] text-faint">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              agent.connected ? "bg-on" : "bg-bad dot-live"
            }`}
          />
          {agent.connected ? "spojeno" : "spojuji…"}
        </span>
      </header>

      <nav className="flex gap-1 pb-3">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex-1 rounded-lg px-2 py-1.5 text-[12px] transition-colors ${
              tab === t.key ? "bg-card-2 text-fg" : "text-faint"
            }`}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <main className={`min-h-0 flex-1 ${isChat ? "flex flex-col" : "overflow-y-auto"} pb-4`}>
        {agent.error && !agent.status && (
          <Banner tone="bad">
            {agent.error}
            <button
              onClick={agent.disconnect}
              className="ml-2 underline underline-offset-2"
            >
              spárovat znovu
            </button>
          </Banner>
        )}

        {!agent.status && !agent.error && (
          <p className="pt-10 text-center text-sm text-faint">Načítám stav…</p>
        )}

        {agent.status && agent.client && (
          <>
            {tab === "prehled" && (
              <Overview
                status={agent.status}
                client={agent.client}
                onRefresh={agent.refresh}
              />
            )}

            {isChat && (
              <AgentChat
                engine={tab as EngineKey}
                status={agent.status}
                turns={agent.turns}
                onSend={(prompt) => agent.send(tab as EngineKey, prompt)}
                onAbort={agent.abort}
                onNewConversation={() => agent.newConversation(tab as EngineKey)}
                hasSession={agent.hasSession(tab as EngineKey)}
              />
            )}

            {tab === "nastaveni" && (
              <Settings
                status={agent.status}
                client={agent.client}
                onRefresh={agent.refresh}
                onDisconnect={agent.disconnect}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
