/**
 * Most do WinHost.ps1.
 *
 * PowerShell běží jako jeden dlouhoběžící proces a mluví se s ním po řádcích
 * JSONu. Důvod, proč to není jednorázové volání na každý dotaz:
 * `SetThreadExecutionState` platí jen dokud žije vlákno, které ho zavolalo.
 * Kdyby se PowerShell po každém příkazu ukončil, bdění by zmizelo s ním.
 */
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { WINHOST_PS1 } from "./config.js";

const RESTART_DELAY_MS = 2000;

export class WinHost extends EventEmitter {
  #proc = null;
  #buffer = "";
  #stopping = false;
  #restartTimer = null;

  /** Poslední známý stav, ať má HTTP na co odpovědět i mezi takty. */
  status = null;

  constructor(options = {}) {
    super();
    this.options = options;
  }

  start() {
    this.#stopping = false;
    this.#spawn();
  }

  stop() {
    this.#stopping = true;
    if (this.#restartTimer) clearTimeout(this.#restartTimer);
    if (this.#proc) {
      this.send({ cmd: "quit" });
      // Kdyby se nechtěl rozloučit po dobrém.
      const p = this.#proc;
      setTimeout(() => p.kill(), 1000).unref?.();
      this.#proc = null;
    }
  }

  #spawn() {
    this.#proc = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        WINHOST_PS1,
        "-Serve",
        "-Method",
        String(this.options.nudgeMethod ?? "mouse"),
        "-IdleThresholdSeconds",
        String(this.options.idleThresholdSeconds ?? 240),
        "-MaxMinutes",
        String(this.options.maxAwakeMinutes ?? 480),
      ],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    );

    this.#proc.stdout.setEncoding("utf8");
    this.#proc.stdout.on("data", (chunk) => this.#onData(chunk));

    this.#proc.stderr.setEncoding("utf8");
    this.#proc.stderr.on("data", (text) => {
      const msg = text.trim();
      if (msg) this.emit("stderr", msg);
    });

    this.#proc.on("exit", (code) => {
      this.#proc = null;
      if (this.#stopping) return;
      // Spadl sám od sebe - bdění tím zmizelo, takže je potřeba ho postavit
      // znovu, ne to jen zalogovat.
      this.emit("stderr", `WinHost skončil (kód ${code}), restartuji`);
      this.#restartTimer = setTimeout(() => this.#spawn(), RESTART_DELAY_MS);
    });

    this.send({ cmd: "status" });
  }

  #onData(chunk) {
    this.#buffer += chunk;
    let nl;
    while ((nl = this.#buffer.indexOf("\n")) >= 0) {
      const line = this.#buffer.slice(0, nl).trim();
      this.#buffer = this.#buffer.slice(nl + 1);
      if (!line) continue;

      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this.emit("stderr", `nečitelný řádek z WinHost: ${line.slice(0, 200)}`);
        continue;
      }

      if (msg.type === "status") {
        this.status = msg;
        this.emit("status", msg);
      } else if (msg.type === "event") {
        this.emit("winevent", msg);
      } else if (msg.type === "error") {
        this.emit("stderr", msg.message);
      }
    }
  }

  send(obj) {
    if (!this.#proc?.stdin.writable) return false;
    this.#proc.stdin.write(JSON.stringify(obj) + "\n");
    return true;
  }

  setAwake(on) {
    return this.send({ cmd: "awake", on: Boolean(on) });
  }

  configure(patch) {
    return this.send({ cmd: "config", ...patch });
  }

  refresh() {
    return this.send({ cmd: "status" });
  }
}
