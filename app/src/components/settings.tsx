"use client";

import { useState } from "react";
import type { AgentStatus } from "@/lib/types";
import type { AgentClient } from "@/lib/agent-client";
import { Banner, Button, Card } from "./ui";
import { UpdateSection } from "./update-section";

const PERMISSION_MODES = [
  { value: "acceptEdits", label: "Smí upravovat soubory", hint: "Ostatní příkazy se zeptají" },
  { value: "plan", label: "Jen plánovat", hint: "Nic nezmění, jen navrhne postup" },
  { value: "bypassPermissions", label: "Nic se neptá", hint: "Smí cokoli, bez dohledu" },
];

export function Settings({
  status,
  client,
  onRefresh,
  onDisconnect,
}: {
  status: AgentStatus;
  client: AgentClient;
  onRefresh: () => void;
  onDisconnect: () => void;
}) {
  const [workdir, setWorkdir] = useState(status.config.workdir);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  async function patch(p: Record<string, unknown>) {
    setSaving(true);
    setSaved(false);
    try {
      await client.setConfig(p);
      onRefresh();
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  }

  const cfg = status.config;

  return (
    <div className="flex flex-col gap-4">
      <Card title="Kde agenti pracují">
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] text-dim">Pracovní složka na počítači</span>
          <input
            value={workdir}
            onChange={(e) => setWorkdir(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="rounded-xl border border-line bg-card-2 px-3.5 py-3 font-mono text-[13px] outline-none focus:border-on/50"
          />
        </label>
        <div className="mt-3 flex gap-2">
          <Button
            variant="primary"
            disabled={saving || workdir === cfg.workdir}
            onClick={() => patch({ workdir })}
          >
            Uložit
          </Button>
          {saved && <span className="self-center text-[13px] text-on">uloženo</span>}
        </div>
      </Card>

      <Card title="Co smí agent sám">
        <div className="flex flex-col gap-1">
          {PERMISSION_MODES.map((m) => (
            <button
              key={m.value}
              onClick={() => patch({ permissionMode: m.value })}
              disabled={saving}
              className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left ${
                cfg.permissionMode === m.value ? "bg-card-2" : ""
              }`}
            >
              <span>
                <span className="block text-[15px]">{m.label}</span>
                <span className="mt-0.5 block text-xs text-faint">{m.hint}</span>
              </span>
              {cfg.permissionMode === m.value && (
                <span className="h-2 w-2 shrink-0 rounded-full bg-on" />
              )}
            </button>
          ))}
        </div>

        {cfg.permissionMode === "bypassPermissions" && (
          <div className="mt-3">
            <Banner tone="warn">
              Agent běží bez dozoru a teď smí cokoli — mazat soubory, pouštět
              příkazy, sahat na síť. Na pracovním notebooku to nech zapnuté jen
              na dobu, kdy víš, co dělá.
            </Banner>
          </div>
        )}
      </Card>

      <Card title="Bdění">
        <label className="flex flex-col gap-1.5 pb-3">
          <span className="text-[13px] text-dim">
            Poslat vstup po nečinnosti: {cfg.idleThresholdSeconds} s
          </span>
          <input
            type="range"
            min={30}
            max={Math.max(60, (status.power?.lockTimeoutSeconds || 600) - 60)}
            step={10}
            value={cfg.idleThresholdSeconds}
            onChange={(e) => patch({ idleThresholdSeconds: Number(e.target.value) })}
            className="accent-[oklch(0.76_0.15_163)]"
          />
        </label>

        {status.power && status.power.lockTimeoutSeconds > 0 && (
          <p className="pb-3 text-xs text-faint">
            Windows zamykají po {status.power.lockTimeoutSeconds} s. Práh musí
            zůstat pod tím, jinak se zámek stihne dřív.
          </p>
        )}

        <label className="flex flex-col gap-1.5 pb-3">
          <span className="text-[13px] text-dim">
            Samo vypnout po: {cfg.maxAwakeMinutes ? `${cfg.maxAwakeMinutes} min` : "nikdy"}
          </span>
          <input
            type="range"
            min={0}
            max={720}
            step={30}
            value={cfg.maxAwakeMinutes}
            onChange={(e) => patch({ maxAwakeMinutes: Number(e.target.value) })}
            className="accent-[oklch(0.76_0.15_163)]"
          />
        </label>

        <div className="flex gap-2">
          {(["mouse", "key"] as const).map((m) => (
            <button
              key={m}
              onClick={() => patch({ nudgeMethod: m })}
              className={`flex-1 rounded-xl px-3 py-2.5 text-sm ${
                cfg.nudgeMethod === m ? "bg-card-2 text-fg" : "text-dim"
              }`}
            >
              {m === "mouse" ? "Myš o pixel" : "Klávesa F15"}
            </button>
          ))}
        </div>
        <p className="pt-2 text-xs text-faint">
          Obojí funguje. Vstup se posílá jen když u počítače nikdo nesedí —
          při práci ti do toho nic nesahá.
        </p>
      </Card>

      <Card title="Claude přes oficiální appku">
        <p className="text-[13px] leading-relaxed text-dim">
          Claude Code má vlastní Remote Control. Na počítači spustíš{" "}
          <code className="font-mono text-fg">claude remote-control</code>,
          naskenuješ QR kód a řídíš session z oficiální Claude appky — funguje
          i na mobilních datech a chodí do ní push notifikace.
        </p>
        <p className="mt-2 text-[13px] leading-relaxed text-faint">
          Tahle appka je proti tomu záloha pro případ, že by ho firemní účet
          nepovolil, plus ovládání bdění a víka, které Remote Control neumí.
        </p>
      </Card>

      <Card title="Spojení">
        <p className="pb-3 text-[13px] text-dim">
          Připojeno k <span className="font-mono text-fg">{client.base || "tomuto počítači"}</span>
        </p>
        <Button variant="danger" onClick={onDisconnect}>
          Odpojit a zapomenout token
        </Button>
      </Card>

      <UpdateSection />
    </div>
  );
}
