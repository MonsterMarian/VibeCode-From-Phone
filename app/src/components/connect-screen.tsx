"use client";

import { useState } from "react";
import { normalizeHost, type Connection } from "@/lib/agent-client";
import { Banner, Button } from "./ui";

/**
 * Párování. Agent po startu vypíše do konzole odkaz včetně tokenu — když ho
 * otevřeš v telefonu, projde se to samo a tahle obrazovka se ani neukáže.
 * Ruční zadání je záchranná cesta hlavně pro APK, kam odkaz nedosáhne.
 */
export function ConnectScreen({
  onConnect,
  error,
}: {
  onConnect: (c: Connection) => void;
  error: string | null;
}) {
  const [host, setHost] = useState("");
  const [token, setToken] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setProblem(null);
    try {
      const normalized = normalizeHost(host);
      if (!normalized) return setProblem("Vyplň adresu počítače.");
      if (!token.trim()) return setProblem("Vyplň token.");
      onConnect({ host: normalized, token: token.trim() });
    } catch {
      setProblem("Adresa nedává smysl. Zkus třeba 10.0.1.160:8765");
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 px-5 py-10">
      <div>
        <h1 className="text-2xl font-semibold">Amphetamine Remote</h1>
        <p className="mt-1.5 text-sm text-dim">
          Spoj se s agentem, který ti běží na počítači.
        </p>
      </div>

      {(error || problem) && <Banner tone="bad">{problem ?? error}</Banner>}

      <form onSubmit={submit} className="flex flex-col gap-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] text-dim">Adresa počítače</span>
          <input
            value={host}
            onChange={(e) => setHost(e.target.value)}
            placeholder="10.0.1.160:8765"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="rounded-xl border border-line bg-card px-3.5 py-3 text-[15px] outline-none focus:border-on/50"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] text-dim">Token</span>
          <input
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="z výpisu agenta"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="rounded-xl border border-line bg-card px-3.5 py-3 font-mono text-[13px] outline-none focus:border-on/50"
          />
        </label>

        <Button type="submit" variant="primary">
          Připojit
        </Button>
      </form>

      <Banner tone="info">
        Agent po spuštění vypíše rovnou celý odkaz i s tokenem. Otevřít ho
        v telefonu je nejrychlejší cesta — tenhle formulář pak nepotřebuješ.
      </Banner>
    </main>
  );
}
