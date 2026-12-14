"use client";

// The modal each Ads setup step opens in. Full screen on phones, a centred
// max-w-lg card on desktop, with its own scroll region. Focus moves in, Tab
// stays inside, Escape closes and focus goes back to the button that opened
// it. Rendered in place (no portal) so the confirm and prompt dialogs from
// DialogProvider, which mount after the page, still sit on top at z-50.

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const fieldInput = "mt-1 h-9 w-full rounded-lg border border-border bg-card px-3 text-sm text-foreground placeholder:text-text-muted";

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-text-muted">{hint}</span>}
    </label>
  );
}

export function StepModal({
  title,
  subtitle,
  onClose,
  locked,
  children,
}: {
  title: string;
  subtitle?: React.ReactNode;
  onClose: () => void;
  /** Ignore Escape and the backdrop while a save is running. */
  locked?: boolean;
  /** A <StepModalBody> and a <StepModalFooter>. */
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Keep the latest values without re-running the trap (which would move focus).
  const close = useRef(onClose);
  const isLocked = useRef(locked);
  useEffect(() => {
    close.current = onClose;
    isLocked.current = locked;
  });

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const node = ref.current;
    node?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (!node) return;
      // A confirm or prompt dialog is open on top: it owns the keys.
      if (Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).some((el) => el !== node)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (!isLocked.current) close.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!node.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/40" onClick={() => !locked && onClose()} aria-hidden />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative flex h-full w-full flex-col bg-card sm:h-auto sm:max-h-[85vh] sm:max-w-lg sm:rounded-2xl sm:border sm:border-border sm:shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border/50 px-5 py-4">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              {title}
            </h2>
            {subtitle && <p className="mt-0.5 text-xs text-text-muted">{subtitle}</p>}
          </div>
          <button data-autofocus onClick={onClose} disabled={locked} className="-mr-1 shrink-0 rounded-md p-1.5 text-text-muted hover:bg-sidebar hover:text-foreground" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function StepModalBody({ children }: { children: React.ReactNode }) {
  return <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">{children}</div>;
}

export function StepModalFooter({ children }: { children: React.ReactNode }) {
  return <div className="flex items-center justify-end gap-2 border-t border-border/50 px-5 py-3">{children}</div>;
}

/** Hides the less used fields of a step until asked for. */
export function MoreOptions({ children, defaultOpen = false }: { children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className="border-t border-border/50 pt-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={id}
        className="inline-flex items-center gap-1 text-xs font-medium text-text-secondary hover:text-foreground"
      >
        <ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        More options
      </button>
      <div id={id} hidden={!open} className="mt-3 space-y-3">
        {children}
      </div>
    </div>
  );
}
