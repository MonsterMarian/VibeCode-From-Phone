"use client";

import { useState } from "react";
import type { AgentStatus } from "@/lib/types";
import type { AgentClient } from "@/lib/agent-client";
import { Banner, Card, Row, Toggle, formatSeconds } from "./ui";

export function Overview({
  status,
  client,
  onRefresh,
}: {
  status: AgentStatus;
  client: AgentClient;
  onRefresh: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [lidMessage, setLidMessage] = useState<string | null>(null);

  const p = status.power;
  const lid = status.lid;

  /** Kolik zbývá do zámku. Když bdění běží, k tomu nikdy nedojde. */
  const toLock =
    p && p.lockTimeoutSeconds > 0 ? p.lockTimeoutSeconds - p.idleSeconds : null;

  async function toggleAwake(next: boolean) {
    setBusy(true);
    try {
      await client.setAwake(next);
    } finally {
      setBusy(false);
    }
  }

  async function toggleLid(next: boolean) {
    setBusy(true);
    setLidMessage(null);
    try {
      const res = await client.setLid(next ? "enable" : "disable");
      setLidMessage(res.message ?? null);
      onRefresh();
    } catch (e) {
      setLidMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Card title="Bdění">
        <Toggle
          on={Boolean(p?.awake)}
          onChange={toggleAwake}
          disabled={busy || !p}
          label="Držet počítač vzhůru"
          hint={
            p?.awake
              ? `Vstup se pošle po ${formatSeconds(p.idleThresholdSeconds)} nečinnosti`
              : "Počítač se uspí a zamkne podle nastavení Windows"
          }
        />

        {p && (
          <div className="mt-2 border-t border-line pt-2">
            <Row label="Nečinnost" value={formatSeconds(p.idleSeconds)} />
            {p.lockTimeoutSeconds > 0 && (
              <Row
                label={p.awake ? "Zámek by byl za" : "Zámek za"}
                value={formatSeconds(Math.max(0, toLock ?? 0))}
                tone={!p.awake && (toLock ?? 999) < 60 ? "warn" : "normal"}
              />
            )}
            <Row label="Posláno vstupů" value={p.nudgeCount} />
            {p.awake && p.minutesLeft != null && (
              <Row
                label="Samo vypne za"
                value={`${p.minutesLeft} min`}
                tone={p.minutesLeft < 15 ? "warn" : "normal"}
              />
            )}
            {p.battery && (
              <Row
                label="Baterie"
                value={`${p.battery.percent} %${p.battery.onBattery ? "" : " · v síti"}`}
                tone={p.battery.onBattery && p.battery.percent < 25 ? "bad" : "normal"}
              />
            )}
          </div>
        )}

        {p?.lastError && (
          <div className="mt-3">
            <Banner tone="bad">{p.lastError}</Banner>
          </div>
        )}

        {p?.awake && p.battery?.onBattery && (
          <div className="mt-3">
            <Banner tone="warn">
              Běží to na baterii. Zavřený notebook, který nespí, se v tašce
              zahřeje a baterie mizí rychleji než obvykle.
            </Banner>
          </div>
        )}
      </Card>

      <Card title="Zavřené víko">
        <Toggle
          on={lid.protected}
          onChange={toggleLid}
          disabled={busy}
          label="Neuspávat při zavření víka"
          hint={`Teď: v síti ${lid.acLabel}, na baterii ${lid.dcLabel}`}
        />

        {lid.hidden && !lid.protected && (
          <div className="mt-3">
            <Banner tone="warn">
              Windows mají tohle nastavení skryté. Při zapnutí vyskočí na
              počítači dotaz správce (UAC) — z telefonu ho neodklikneš, musíš
              k němu.
            </Banner>
          </div>
        )}

        {lidMessage && (
          <div className="mt-3">
            <Banner tone={lid.protected ? "info" : "bad"}>{lidMessage}</Banner>
          </div>
        )}
      </Card>

      <Card title="Počítač">
        <Row label="Schéma napájení" value={lid.schemeName} />
        <Row label="Pracovní složka" value={<Path value={status.config.workdir} />} />
        <div className="mt-2 border-t border-line pt-2">
          {status.addresses.map((a) => (
            <Row
              key={a.address}
              label={a.tailscale ? "Tailscale" : a.name}
              value={a.address}
              tone={a.tailscale ? "on" : "normal"}
            />
          ))}
        </div>
        {!status.addresses.some((a) => a.tailscale) && (
          <div className="mt-3">
            <Banner tone="info">
              Bez Tailscale to jede jen na stejné wifi. Na mobilních datech se
              agent neozve.
            </Banner>
          </div>
        )}
      </Card>
    </div>
  );
}

/** Dlouhé cesty se ořezávají zleva — konec je zajímavější než začátek. */
function Path({ value }: { value: string }) {
  return (
    <span dir="rtl" className="inline-block max-w-[190px] truncate text-left">
      {value}
    </span>
  );
}
