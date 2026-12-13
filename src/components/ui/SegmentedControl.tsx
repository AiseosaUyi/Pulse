"use client";

/**
 * A small pill switch for picking one view (Daily / Monthly, With spend / On
 * / All). Soft grey track, the chosen option raised on a white pill. Focus
 * ring shows for keyboard use only.
 */
export function SegmentedControl<K extends string>({
  options,
  value,
  onChange,
  label,
  size = "sm",
}: {
  options: ReadonlyArray<{ key: K; label: string; count?: number }>;
  value: K;
  onChange: (key: K) => void;
  /** Accessible name for the group. */
  label: string;
  size?: "xs" | "sm";
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex items-center gap-0.5 rounded-full bg-sidebar p-1">
      {options.map((o) => {
        const on = o.key === value;
        return (
          <button
            key={o.key}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(o.key)}
            className={`inline-flex items-center gap-1.5 rounded-full font-medium transition-all outline-none focus-visible:ring-2 focus-visible:ring-primary-500/40 ${
              size === "xs" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-xs"
            } ${on ? "bg-card text-foreground shadow-sm ring-1 ring-border/60" : "text-text-secondary hover:text-foreground"}`}
          >
            {o.label}
            {o.count != null && (
              <span className={`tabular-nums text-[11px] ${on ? "text-text-secondary" : "text-text-muted"}`}>{o.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
