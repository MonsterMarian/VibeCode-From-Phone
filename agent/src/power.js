/**
 * Obal kolem PowerProtect.ps1 (akce při zavření víka).
 *
 * Na rozdíl od WinHost se tenhle skript pouští jednorázově - mění trvalé
 * nastavení ve schématu, takže nemá co držet mezi voláními.
 */
import { execFile } from "node:child_process";
import { POWERPROTECT_PS1 } from "./config.js";

const TIMEOUT_MS = 60_000;

function run(action) {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        POWERPROTECT_PS1,
        action,
        "-Json",
      ],
      { timeout: TIMEOUT_MS, windowsHide: true },
      (err, stdout, stderr) => {
        const text = String(stdout || "").trim();

        // Skript umí skončit nenulově a přesto vypsat použitelný JSON.
        const line = text.split("\n").filter(Boolean).pop();
        if (line) {
          try {
            return resolve(JSON.parse(line));
          } catch {
            /* spadne to níž na obecnou chybu */
          }
        }

        resolve({
          type: "lid",
          ok: false,
          message:
            String(stderr || "").trim() ||
            err?.message ||
            "PowerProtect.ps1 nic nevrátil",
        });
      },
    );
  });
}

export const power = {
  status: () => run("status"),

  /**
   * Pozor: když je nastavení víka skryté (a na doménovém stroji bývá),
   * skript si vyžádá UAC. Uživatel u počítače musí potvrdit dialog —
   * z telefonu to nejde odklikat, takže appka na to musí umět upozornit.
   */
  enable: () => run("enable"),
  disable: () => run("disable"),
};
