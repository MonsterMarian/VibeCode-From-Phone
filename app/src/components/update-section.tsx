"use client";

import { useEffect, useState } from "react";
import {
  applyPendingUpdate,
  checkForUpdate,
  currentBundleVersion,
  DEFAULT_UPDATE_URL,
  getUpdateUrl,
  pendingBundleVersion,
  revertToBundled,
  setUpdateUrl,
} from "@/lib/live-update";
import { isNative } from "@/lib/native";
import { Button, Card } from "./ui";

export function UpdateSection() {
  const [url, setUrl] = useState("");
  const [current, setCurrent] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: "info" | "win" | "warn" | "bad" } | null>(null);

  useEffect(() => {
    setUrl(getUpdateUrl());
    setCurrent(currentBundleVersion());
    setPending(pendingBundleVersion());
  }, []);

  const onApply = async () => {
    const res = await applyPendingUpdate();
    if (res.error) {
      setMessage({ text: `Nasazení selhalo: ${res.error}`, type: "bad" });
      setPending(pendingBundleVersion());
      setCurrent(currentBundleVersion());
    } else if (!res.applied) {
      setMessage({ text: "Tahle verze už běží", type: "info" });
      setPending(null);
    }
  };

  const onCheck = async () => {
    setUpdateUrl(url);
    setChecking(true);
    setMessage(null);
    const res = await checkForUpdate();
    setChecking(false);
    setPending(pendingBundleVersion());

    if (res.kind === "downloaded") {
      setMessage({ text: `Aktualizace ${res.version} stažena. Nasadí se po zavření a otevření appky.`, type: "win" });
    } else if (res.kind === "up-to-date") {
      setMessage({ text: "Máš nejnovější verzi", type: "info" });
    } else if (res.kind === "disabled") {
      setMessage({ text: "Chybí adresa aktualizací", type: "warn" });
    } else {
      setMessage({ text: `Aktualizace se nepovedla: ${res.message}`, type: "bad" });
    }
  };

  if (!isNative()) return null;

  return (
    <Card title="Aktualizace (OTA)">
      <p className="text-[13px] leading-relaxed text-dim pb-3">
        Appka si při startu sama stáhne novou verzi. Nové APK je potřeba jen při zásahu do nativní části.
      </p>

      <details className="text-xs mb-3">
        <summary className="cursor-pointer text-dim hover:text-fg">
          Adresa manifestu {url === DEFAULT_UPDATE_URL ? "(výchozí)" : "(vlastní)"}
        </summary>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => setUpdateUrl(url)}
          placeholder={DEFAULT_UPDATE_URL}
          autoComplete="off"
          spellCheck={false}
          className="mt-2 w-full rounded-xl border border-line bg-card-2 px-3.5 py-3 font-mono text-xs outline-none focus:border-on/50"
        />
        {url !== DEFAULT_UPDATE_URL && (
          <button
            type="button"
            onClick={() => {
              setUrl(DEFAULT_UPDATE_URL);
              setUpdateUrl(DEFAULT_UPDATE_URL);
            }}
            className="mt-1.5 text-dim hover:text-fg"
          >
            Vrátit výchozí adresu
          </button>
        )}
      </details>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <Button variant="normal" disabled={checking} onClick={onCheck}>
          {checking ? "Hledám…" : "Zkontrolovat teď"}
        </Button>
        {pending && (
          <Button variant="primary" onClick={onApply}>
            Nasadit {pending}
          </Button>
        )}
        <span className="tabular-nums text-xs text-faint">
          {pending ? `čeká ${pending}` : current ? `verze ${current}` : "verze z APK"}
        </span>
      </div>

      {message && (
        <p className={`text-[13px] ${message.type === "bad" ? "text-bad" : message.type === "win" ? "text-on" : "text-fg"}`}>
          {message.text}
        </p>
      )}

      {(current || pending) && (
        <button
          type="button"
          onClick={async () => {
            await revertToBundled();
            setCurrent(null);
            setPending(null);
            setMessage({ text: "Zpět na verzi z APK. Restartuj appku.", type: "info" });
          }}
          className="mt-3 block text-xs text-dim hover:text-fg"
        >
          Vrátit se k verzi z APK
        </button>
      )}
    </Card>
  );
}
