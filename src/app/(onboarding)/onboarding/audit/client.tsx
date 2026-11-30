"use client";

// The 60-second brand audit wizard. One URL in → populated brand voice,
// positioning, competitors, keywords, and 5 starter content briefs
// out → straight into a dashboard that's full of real data.
//
// The server side runs as a 4-phase state machine (brand-audit.ts):
// voice → competitors → keywords → briefs. The client polls
// advanceFullAudit() between phases so the ~60s total can fit inside
// multiple <25s function invocations under Vercel Hobby's 60s cap.

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Sparkles,
  Globe,
  ArrowRight,
  AlertTriangle,
  Check,
  Loader2,
  Mic,
  Users,
  Search,
  FileText,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  startFullAudit,
  advanceFullAudit,
  cancelFullAudit,
  skipBrandAudit,
  type AuditPhase,
  type AuditState,
} from "@/lib/actions/brand-audit";

interface Props {
  tenantSlug: string;
  tenantName: string;
}

type ViewPhase =
  | { kind: "idle" }
  | { kind: "running"; live: AuditState | null; startedAt: number; site: string }
  | { kind: "done"; state: AuditState }
  | { kind: "error"; message: string };

/**
 * One step per server phase, so the highlighted step is the one actually
 * running. The server reads the site and works out the voice in the same
 * phase ("starting" → runVoicePhase), so they are one step here.
 */
const STEPS = [
  { label: "Reading your site and voice", detail: "How you sound and what you stand for", icon: Mic },
  { label: "Finding your competitors", detail: "3 to 5 brands you are compared with", icon: Users },
  { label: "Choosing your keywords", detail: "15 to 25 searches worth ranking for", icon: Search },
  { label: "Drafting your first briefs", detail: "5 content ideas for your first month", icon: FileText },
] as const;

/** Which step is running, from the phase the server last reported. */
export function activeStepIndex(phase: AuditPhase | null): number {
  switch (phase) {
    case null:
    case "starting":
      return 0;
    case "voice_done":
      return 1;
    case "competitors_done":
      return 2;
    case "keywords_done":
      return 3;
    case "ok":
      return STEPS.length;
    case "failed":
      return -1;
  }
}

/** What the person gets, shown before they start. */
const OUTCOMES = [
  { icon: Mic, label: "Brand voice" },
  { icon: Users, label: "Competitors" },
  { icon: Search, label: "SEO keywords" },
  { icon: FileText, label: "5 content briefs" },
];

// Cap polling to avoid runaway loops if a phase returns without
// advancing (shouldn't happen — belts and suspenders).
const MAX_POLL_STEPS = 8;

const domainOf = (raw: string) => raw.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, "");

export function AuditWizardClient({ tenantSlug, tenantName }: Props) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [view, setView] = useState<ViewPhase>({ kind: "idle" });
  const [, startTransition] = useTransition();
  const abortRef = useRef(false);

  const isRunning = view.kind === "running";

  const runLoop = async (initialUrl: string, startedAt: number, site: string) => {
    abortRef.current = false;

    const startRes = await startFullAudit(tenantSlug, initialUrl);
    if (!startRes.success) {
      setView({ kind: "error", message: startRes.error });
      return;
    }

    let current: AuditState = startRes.state;
    setView({ kind: "running", live: current, startedAt, site });

    // Poll advance until terminal or cap reached.
    for (let step = 0; step < MAX_POLL_STEPS; step++) {
      if (abortRef.current) {
        await cancelFullAudit(tenantSlug);
        setView({ kind: "idle" });
        return;
      }

      const res = await advanceFullAudit(tenantSlug);
      if (!res.success) {
        setView({ kind: "error", message: res.error });
        return;
      }
      current = res.state;
      setView({ kind: "running", live: current, startedAt, site });

      if (current.phase === "ok") {
        setView({ kind: "done", state: current });
        return;
      }
      if (current.phase === "failed") {
        setView({
          kind: "error",
          message: current.error ?? "Audit failed. Please try again.",
        });
        return;
      }
    }

    setView({
      kind: "error",
      message: "This is taking longer than it should. Cancel and try again.",
    });
  };

  const submit = () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    const startedAt = Date.now();
    const site = domainOf(trimmed);
    setView({ kind: "running", live: null, startedAt, site });
    startTransition(async () => {
      try {
        await runLoop(trimmed, startedAt, site);
      } catch (err) {
        setView({
          kind: "error",
          message: err instanceof Error ? err.message : "Audit failed.",
        });
      }
    });
  };

  const cancel = () => {
    abortRef.current = true;
  };

  const [skipping, startSkipping] = useTransition();

  const handleSkip = () => {
    startSkipping(async () => {
      const res = await skipBrandAudit(tenantSlug);
      if (!res.success) {
        setView({ kind: "error", message: res.error });
        return;
      }
      router.push("/dashboard");
      router.refresh();
    });
  };

  const enterApp = () => {
    router.push("/dashboard");
  };

  return (
    <div className="space-y-8">
      <header className="text-center">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-primary-50 px-3 py-1 text-xs [font-family:'Satoshi-700',var(--font-sans)] text-primary-500 mb-4">
          <Sparkles size={13} aria-hidden />
          <span>Your AI marketing team</span>
        </div>
        <h1 className="text-2xl md:text-2_5xl text-gray-1100 dark:text-foreground leading-[1.1] tracking-tight">
          {view.kind === "done" ? (
            <>Your team is ready, {tenantName}.</>
          ) : view.kind === "running" ? (
            <>Building your brand profile</>
          ) : (
            <>Welcome to Pulse, {tenantName}.</>
          )}
        </h1>
        <p className="mt-3 text-text-secondary text-base max-w-md mx-auto leading-relaxed">
          {view.kind === "running" ? (
            <>
              Reading <span className="font-medium text-foreground">{view.site}</span>. Stay on this page, it takes about a
              minute.
            </>
          ) : view.kind === "done" ? (
            <>Everything below is already in your workspace.</>
          ) : (
            <>Paste your website and in about a minute your team knows your brand, your rivals and what to post first.</>
          )}
        </p>
      </header>

      {view.kind === "idle" || view.kind === "error" ? (
        <section className="bg-card rounded-2xl border border-border shadow-sm p-5 md:p-7">
          <label htmlFor="audit-url" className="text-sm font-semibold text-foreground">
            Your website
          </label>
          <form
            className="mt-2 flex flex-col sm:flex-row gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!isRunning) submit();
            }}
          >
            <div className="relative flex-1">
              <Globe
                size={16}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
                aria-hidden
              />
              <Input
                id="audit-url"
                type="text"
                inputMode="url"
                autoComplete="url"
                placeholder="yourbrand.com"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                disabled={isRunning}
                className="pl-10 h-11 text-base"
                autoFocus
              />
            </div>
            <Button type="submit" disabled={!url.trim() || isRunning} className="shrink-0">
              Build my profile
              <ArrowRight size={15} aria-hidden />
            </Button>
          </form>
          <p className="mt-2 text-xs text-text-muted">Your homepage is enough. We find the rest.</p>

          {view.kind === "error" && (
            <div role="alert" className="mt-4 rounded-xl border border-status-red/30 bg-status-red/10 p-3 flex items-start gap-2">
              <AlertTriangle size={15} className="text-status-red mt-0.5 shrink-0" aria-hidden />
              <p className="text-sm text-status-red">{view.message}</p>
            </div>
          )}

          <div className="mt-6 pt-5 border-t border-border/60">
            <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">You get</p>
            <ul className="mt-3 grid grid-cols-2 gap-2.5">
              {OUTCOMES.map(({ icon: Icon, label }) => (
                <li key={label} className="flex items-center gap-2.5 text-sm text-foreground">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-primary-50 text-primary-500 shrink-0">
                    <Icon size={15} aria-hidden />
                  </span>
                  {label}
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-6 flex justify-center">
            <button
              type="button"
              onClick={handleSkip}
              disabled={skipping || isRunning}
              className="text-sm text-text-muted underline-offset-4 hover:text-foreground hover:underline transition-colors disabled:opacity-50"
            >
              {skipping ? "Skipping…" : "Skip for now, I will do this later"}
            </button>
          </div>
        </section>
      ) : view.kind === "running" ? (
        <RunningPanel live={view.live} startedAt={view.startedAt} onCancel={cancel} />
      ) : (
        <DonePanel state={view.state} onEnter={enterApp} />
      )}

      <p className="text-xs text-center text-text-muted">
        Nothing is published. We only read what is already public on your site.
      </p>
    </div>
  );
}

function useElapsedSeconds(startedAt: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

function RunningPanel({
  live,
  startedAt,
  onCancel,
}: {
  live: AuditState | null;
  startedAt: number;
  onCancel: () => void;
}) {
  const active = activeStepIndex(live?.phase ?? null);
  const elapsed = useElapsedSeconds(startedAt);
  // Each finished step is a quarter; the running one creeps forward with time so the bar never sits still.
  const creep = Math.min(0.85, elapsed / 60) * (1 / STEPS.length);
  const pct = Math.round(Math.min(0.97, active / STEPS.length + creep) * 100);

  return (
    <section className="bg-card rounded-2xl border border-border shadow-sm overflow-hidden" aria-live="polite">
      <div className="h-1.5 bg-sidebar">
        <div className="h-full bg-primary-500 transition-[width] duration-700 ease-out" style={{ width: `${pct}%` }} />
      </div>

      <div className="p-5 md:p-7">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-text-secondary">
            Step <span className="font-semibold text-foreground">{Math.min(active + 1, STEPS.length)}</span> of {STEPS.length}
            <span className="text-text-muted"> · {elapsed}s</span>
          </p>
          <button
            type="button"
            onClick={onCancel}
            className="text-sm text-text-muted hover:text-foreground transition-colors"
          >
            Cancel
          </button>
        </div>

        <ol className="mt-5">
          {STEPS.map((step, i) => {
            const done = i < active;
            const current = i === active;
            const last = i === STEPS.length - 1;
            return (
              <li key={step.label} className="relative flex gap-3.5 pb-5 last:pb-0">
                {!last && (
                  <span
                    aria-hidden
                    className={cn("absolute left-[15px] top-8 bottom-1 w-px", done ? "bg-status-green/50" : "bg-border")}
                  />
                )}
                <span
                  className={cn(
                    "relative z-10 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border",
                    done && "bg-status-green border-status-green text-white",
                    current && "bg-primary-50 border-primary-500 text-primary-500",
                    !done && !current && "bg-card border-border text-text-muted",
                  )}
                >
                  {done ? (
                    <Check size={15} strokeWidth={3} aria-hidden />
                  ) : current ? (
                    <Loader2 size={15} className="animate-spin" aria-hidden />
                  ) : (
                    <step.icon size={14} aria-hidden />
                  )}
                </span>
                <div className={cn("min-w-0 pt-1", current && "rounded-lg")}>
                  <p
                    className={cn(
                      "text-[15px] leading-tight",
                      current ? "font-semibold text-foreground" : done ? "text-foreground" : "text-text-muted",
                    )}
                  >
                    {step.label}
                    <span className="sr-only">{done ? " (done)" : current ? " (in progress)" : ""}</span>
                  </p>
                  <p className="text-[13px] text-text-muted mt-1">{step.detail}</p>
                </div>
              </li>
            );
          })}
        </ol>

        <div className="mt-6 grid grid-cols-3 gap-2.5">
          <Found label="Competitors" value={live?.competitors_added ?? 0} ready={active > 1} />
          <Found label="Keywords" value={live?.keywords_added ?? 0} ready={active > 2} />
          <Found label="Briefs" value={live?.briefs_added ?? 0} ready={active > 3} />
        </div>
      </div>
    </section>
  );
}

/** A result tile: a number once its step is done, a soft placeholder before. */
function Found({ label, value, ready }: { label: string; value: number; ready: boolean }) {
  return (
    <div className="rounded-xl bg-sidebar/60 px-3 py-3 text-center">
      {ready ? (
        <p className="text-lg [font-family:'Satoshi-700',var(--font-sans)] text-foreground tabular-nums">{value}</p>
      ) : (
        <span aria-hidden className="mx-auto mt-1.5 mb-1.5 block h-4 w-8 rounded bg-border/70 animate-pulse" />
      )}
      <p className="mt-0.5 text-xs text-text-muted">{label}</p>
    </div>
  );
}

function DonePanel({
  state,
  onEnter,
}: {
  state: AuditState;
  onEnter: () => void;
}) {
  return (
    <section className="bg-card rounded-2xl border border-border shadow-sm p-5 md:p-7 space-y-6">
      <div className="flex items-center gap-3">
        <span className="inline-flex items-center justify-center h-10 w-10 rounded-full bg-status-green/15 text-status-green shrink-0">
          <Check size={18} strokeWidth={3} aria-hidden />
        </span>
        <div>
          <p className="text-base font-semibold text-foreground">Your marketing team is ready.</p>
          <p className="text-sm text-text-muted">You can change any of this later in Settings.</p>
        </div>
      </div>

      {state.summary && (
        <blockquote className="rounded-xl bg-primary-50/60 border-l-4 border-primary-500 px-4 py-3 text-foreground text-[15px] leading-relaxed">
          {state.summary}
        </blockquote>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
        <Tile icon={Mic} label="Brand voice" value="Saved" />
        <Tile icon={Users} label="Competitors" value={state.competitors_added} />
        <Tile icon={Search} label="Keywords" value={state.keywords_added} />
        <Tile icon={FileText} label="Briefs" value={state.briefs_added} />
      </div>

      <Button onClick={onEnter} className="w-full">
        Open my dashboard
        <ArrowRight size={16} aria-hidden />
      </Button>
    </section>
  );
}

function Tile({ icon: Icon, label, value }: { icon: typeof Mic; label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-border px-3 py-3">
      <Icon size={15} className="text-primary-500" aria-hidden />
      <p className="mt-2 text-lg [font-family:'Satoshi-700',var(--font-sans)] text-foreground tabular-nums">{value}</p>
      <p className="text-xs text-text-muted">{label}</p>
    </div>
  );
}
