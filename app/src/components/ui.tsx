"use client";

/** Pár drobností, které se opakují na každé obrazovce. */

export function Card({
  title,
  children,
  right,
}: {
  title?: string;
  children: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-line bg-card">
      {title && (
        <header className="flex items-center justify-between px-4 pt-3.5 pb-2">
          <h2 className="text-[13px] font-medium tracking-wide text-dim uppercase">
            {title}
          </h2>
          {right}
        </header>
      )}
      <div className="px-4 pt-1 pb-4">{children}</div>
    </section>
  );
}

export function Row({
  label,
  value,
  tone = "normal",
}: {
  label: string;
  value: React.ReactNode;
  tone?: "normal" | "on" | "warn" | "bad";
}) {
  const color =
    tone === "on"
      ? "text-on"
      : tone === "warn"
        ? "text-warn"
        : tone === "bad"
          ? "text-bad"
          : "text-fg";

  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <span className="text-sm text-dim">{label}</span>
      <span className={`text-sm font-medium tabular-nums text-right ${color}`}>
        {value}
      </span>
    </div>
  );
}

export function Toggle({
  on,
  onChange,
  label,
  hint,
  disabled,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!on)}
      disabled={disabled}
      className="flex w-full items-center justify-between gap-4 py-2 text-left disabled:opacity-45"
    >
      <span className="min-w-0">
        <span className="block text-[15px]">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-faint">{hint}</span>}
      </span>
      <span
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
          on ? "bg-on" : "bg-card-2"
        }`}
      >
        <span
          className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-transform ${
            on ? "translate-x-6" : "translate-x-1"
          }`}
        />
      </span>
    </button>
  );
}

export function Button({
  children,
  onClick,
  variant = "normal",
  disabled,
  type = "button",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  variant?: "normal" | "primary" | "danger" | "ghost";
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  const styles = {
    normal: "bg-card-2 text-fg active:bg-line",
    primary: "bg-on text-[#0b2a1e] font-medium active:opacity-85",
    danger: "bg-transparent text-bad border border-line active:bg-card-2",
    ghost: "bg-transparent text-dim active:bg-card-2",
  }[variant];

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-xl px-4 py-2.5 text-sm transition-colors disabled:opacity-40 ${styles}`}
    >
      {children}
    </button>
  );
}

export function Banner({
  tone = "warn",
  children,
}: {
  tone?: "warn" | "bad" | "info";
  children: React.ReactNode;
}) {
  const styles = {
    warn: "border-warn/30 bg-warn/10 text-warn",
    bad: "border-bad/30 bg-bad/10 text-bad",
    info: "border-line bg-card text-dim",
  }[tone];

  return (
    <div className={`rounded-xl border px-3.5 py-2.5 text-[13px] leading-snug ${styles}`}>
      {children}
    </div>
  );
}

/** Sekundy jako „4 min 12 s", ať se to dá přečíst jedním pohledem. */
export function formatSeconds(s: number | null | undefined) {
  if (s == null) return "—";
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}
