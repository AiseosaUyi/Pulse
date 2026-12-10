"use client";

import { useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

export function MonthPicker({ value, options }: { value: string; options: Array<{ value: string; label: string }> }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="text-text-muted">Period</span>
      <select
        value={value}
        disabled={pending}
        aria-label="Spend period"
        onChange={(e) => {
          const params = new URLSearchParams(searchParams.toString());
          params.set("month", e.target.value);
          startTransition(() => router.push(`${pathname}?${params.toString()}`, { scroll: false }));
        }}
        className="text-sm rounded-lg border border-border/50 bg-background px-2 py-1.5 text-foreground disabled:opacity-60"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
