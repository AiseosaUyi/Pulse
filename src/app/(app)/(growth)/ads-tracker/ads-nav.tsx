"use client";

// Overview / Setup / Tools links for the Ads pages. Keeps the chosen
// account and period when moving between them.

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

export function AdsNav({ setupLeft }: { setupLeft: number }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const keep = new URLSearchParams();
  for (const k of ["account", "period"]) {
    const v = params.get(k);
    if (v) keep.set(k, v);
  }
  const qs = keep.toString() ? `?${keep.toString()}` : "";
  const items = [
    { href: "/ads-tracker", label: "Overview" },
    { href: "/ads-tracker/setup", label: "Setup", badge: setupLeft > 0 ? `${setupLeft} left` : null },
    { href: "/ads-tracker/tools", label: "Tools" },
  ];
  return (
    <nav aria-label="Ads pages" className="flex items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-border/50 [scrollbar-width:none]">
      {items.map((it) => {
        const on = pathname === it.href;
        return (
          <Link
            key={it.href}
            href={`${it.href}${qs}`}
            aria-current={on ? "page" : undefined}
            className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
              on ? "border-primary-500 text-foreground" : "border-transparent text-text-secondary hover:text-foreground"
            }`}
          >
            {it.label}
            {it.badge && <span className="rounded-full bg-status-yellow/15 px-1.5 py-0.5 text-[11px] font-medium text-status-yellow">{it.badge}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
