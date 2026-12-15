"use client";

// Shared client state for the Ads page: which bottom tab is open, the New ad
// wizard, and the pause / budget controls used by both "Today's moves" and
// the campaigns table, so a change made in one place behaves the same in both.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useDialogs } from "@/components/ui/Dialog";
import { toast } from "@/components/ui/Toaster";
import { changeCampaignBudget, setAdObjectStatus, getPausedChildren, turnOnCampaignWithChildren } from "@/lib/actions/ads-control";
import { stepBudget } from "@/lib/ads/control-guards";
import { money, resultLabelFor, type ResultKind, type ResultLabel } from "@/lib/ads/metrics";
import type { Playbook } from "@/lib/ads/playbook";

export type AdsTab = "creatives" | "guardrails" | "critic" | "competitors" | "setup";

/** Which Ads page a tab lives on. Setup and guardrails are settings; the rest are tools. */
export type AdsRoute = "overview" | "setup" | "tools";
export function routeForTab(t: AdsTab): Exclude<AdsRoute, "overview"> {
  return t === "setup" || t === "guardrails" ? "setup" : "tools";
}

export interface WizardPrefill {
  primaryText?: string;
  headline?: string;
  brief?: string;
  /** Set by openWizard so each open remounts the form. */
  nonce?: number;
}

export interface CriticPrefill {
  primaryText?: string;
  headline?: string;
  nonce?: number;
}

interface Ctx {
  canEdit: boolean;
  currency: string;
  /** What this tenant's ads are for. All wording about results comes from here. */
  playbook: Playbook;
  /** Wording for a result kind, in the playbook's words for the tenant's win. */
  labelFor: (kind: ResultKind) => ResultLabel;
  tab: AdsTab;
  openTab: (tab: AdsTab, focus?: string) => void;
  focus: string | null;
  wizard: WizardPrefill | null;
  openWizard: (prefill?: WizardPrefill) => void;
  closeWizard: () => void;
  critic: CriticPrefill | null;
  /** Opens the critic tab with an ad already filled in. */
  openCritic: (prefill: CriticPrefill) => void;
  helpOpen: boolean;
  setHelpOpen: (open: boolean) => void;
}

const AdsUiContext = createContext<Ctx | null>(null);

export function AdsUiProvider({
  canEdit,
  currency,
  playbook,
  initialTab = "creatives",
  initialFocus = null,
  route = "overview",
  children,
}: {
  canEdit: boolean;
  currency: string;
  playbook: Playbook;
  initialTab?: AdsTab;
  initialFocus?: string | null;
  /** The page this provider sits on. "all" keeps every tab on one page (no ad account yet). */
  route?: AdsRoute | "all";
  children: React.ReactNode;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const pathname = usePathname();
  const [tab, setTab] = useState<AdsTab>(initialTab);
  const [focus, setFocus] = useState<string | null>(initialFocus);
  const [wizard, setWizard] = useState<WizardPrefill | null>(null);
  const [critic, setCritic] = useState<CriticPrefill | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  // A highlighted step fades after a few seconds instead of staying ringed.
  useEffect(() => {
    if (!focus) return;
    const id = window.setTimeout(() => setFocus(null), 3000);
    return () => window.clearTimeout(id);
  }, [focus]);

  const openTab = useCallback(
    (t: AdsTab, f?: string) => {
      const page = routeForTab(t);
      if (route !== "all" && route !== page) {
        // The tab lives on another Ads page: go there, keeping account and period.
        const next = new URLSearchParams();
        for (const k of ["account", "period"]) {
          const v = params.get(k);
          if (v) next.set(k, v);
        }
        next.set("tab", t);
        if (f) next.set("focus", f);
        router.push(`/ads-tracker/${page}?${next.toString()}`);
        return;
      }
      setTab(t);
      setFocus(f ?? null);
      const qs = new URLSearchParams(params.toString());
      qs.set("tab", t);
      qs.delete("focus");
      if (route !== "all") router.replace(`${pathname}?${qs.toString()}`, { scroll: false });
      requestAnimationFrame(() => document.getElementById("ads-more")?.scrollIntoView({ behavior: "smooth", block: "start" }));
    },
    [route, params, pathname, router]
  );

  const value = useMemo<Ctx>(
    () => ({
      canEdit,
      currency,
      playbook,
      labelFor: (kind: ResultKind) => resultLabelFor(kind, playbook),
      tab,
      openTab,
      focus,
      wizard,
      openWizard: (p) => setWizard({ ...(p ?? {}), nonce: Date.now() }),
      closeWizard: () => setWizard(null),
      critic,
      openCritic: (p) => {
        setCritic({ ...p, nonce: Date.now() });
        openTab("critic");
      },
      helpOpen,
      setHelpOpen,
    }),
    [canEdit, currency, playbook, tab, openTab, focus, wizard, critic, helpOpen]
  );
  return <AdsUiContext.Provider value={value}>{children}</AdsUiContext.Provider>;
}

export function useAdsUi(): Ctx {
  const ctx = useContext(AdsUiContext);
  if (!ctx) throw new Error("useAdsUi must be used inside AdsUiProvider");
  return ctx;
}

export interface ControlTarget {
  adAccountId: string;
  level: "campaign" | "adset" | "ad";
  externalId: string;
  name: string;
}

/** Pause / resume / budget with a confirm step, a toast and an undo. */
export function useAdControls() {
  const { canEdit, currency } = useAdsUi();
  const dialogs = useDialogs();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);

  const denied = useCallback(() => {
    toast.info("Your role can't run ads. Ask the workspace owner.");
  }, []);

  const setStatus = useCallback(
    async (t: ControlTarget, status: "active" | "paused", opts: { source?: "user" | "insight"; skipConfirm?: boolean } = {}) => {
      if (!canEdit) return denied();

      // A campaign only runs when an ad set and an ad under it are on too.
      // Pulse launches all three paused, so offer to turn them on together.
      if (t.level === "campaign" && status === "active") {
        setBusyId(t.externalId);
        const kids = await getPausedChildren({ adAccountId: t.adAccountId, externalId: t.externalId });
        setBusyId(null);
        const children = kids.success ? kids.children : [];
        if (children.length > 0) {
          const sets = children.filter((c) => c.level === "adset").length;
          const ads = children.length - sets;
          const parts = [sets ? `${sets} ad set${sets === 1 ? "" : "s"}` : "", ads ? `${ads} ad${ads === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
          const ok = await dialogs.confirm({
            title: `Turn on "${t.name}"?`,
            subtitle: `Its ${parts} ${children.length === 1 ? "is" : "are"} off too, so the campaign would not run on its own. Pulse turns ${children.length === 1 ? "it" : "them"} on with it.`,
            body: (
              <ul className="mt-1 space-y-0.5 text-xs text-text-secondary">
                {children.slice(0, 6).map((c) => (
                  <li key={c.externalId} className="truncate">
                    {c.level === "adset" ? "Ad set" : "Ad"}: {c.name}
                  </li>
                ))}
                {children.length > 6 && <li>and {children.length - 6} more</li>}
              </ul>
            ),
            confirmLabel: `Turn on all ${children.length + 1}`,
          });
          if (!ok) return;
          setBusyId(t.externalId);
          start(async () => {
            const res = await turnOnCampaignWithChildren({ adAccountId: t.adAccountId, externalId: t.externalId, source: opts.source });
            setBusyId(null);
            if (!res.success) {
              toast.error("Couldn't turn it all on", res.error);
              router.refresh();
              return;
            }
            toast.success("Turned on", `${t.name} and its ${parts}. Meta may review new ads first.`, {
              label: "Undo",
              onClick: () => {
                void setAdObjectStatus({ adAccountId: t.adAccountId, level: "campaign", externalId: t.externalId, status: "paused" }).then(
                  (r) => (r.success ? router.refresh() : toast.error("Couldn't undo", r.error))
                );
              },
            });
            router.refresh();
          });
          return;
        }
      }

      if (!opts.skipConfirm) {
        const ok = await dialogs.confirm({
          title: status === "paused" ? `Pause "${t.name}"?` : `Turn on "${t.name}"?`,
          subtitle:
            status === "paused"
              ? "It stops spending within a few minutes. You can turn it back on any time."
              : "It starts spending its budget again on Meta right away.",
          tone: status === "paused" ? "warning" : "default",
          confirmLabel: status === "paused" ? "Pause" : "Turn on",
        });
        if (!ok) return;
      }
      setBusyId(t.externalId);
      start(async () => {
        const res = await setAdObjectStatus({ adAccountId: t.adAccountId, level: t.level, externalId: t.externalId, status, source: opts.source });
        setBusyId(null);
        if (!res.success) {
          toast.error("Couldn't change it", res.error);
          return;
        }
        toast.success(status === "paused" ? "Paused" : "Turned on", t.name, {
          label: "Undo",
          onClick: () => {
            void setAdObjectStatus({ adAccountId: t.adAccountId, level: t.level, externalId: t.externalId, status: status === "paused" ? "active" : "paused" }).then(
              (r) => (r.success ? router.refresh() : toast.error("Couldn't undo", r.error))
            );
          },
        });
        router.refresh();
      });
    },
    [canEdit, denied, dialogs, router]
  );

  const changeBudget = useCallback(
    async (t: ControlTarget, current: number, opts: { pct?: number; source?: "user" | "insight"; mode?: string | null } = {}) => {
      if (!canEdit) return denied();
      let next: number | null;
      if (opts.pct != null) {
        next = stepBudget(current, opts.pct);
        const ok = await dialogs.confirm({
          title: `${opts.pct > 0 ? "Raise" : "Lower"} the budget?`,
          subtitle: `${t.name}: ${money(current, currency)} to ${money(next, currency)} ${opts.mode === "lifetime" ? "in total" : "a day"}.`,
          body: "Small steps keep Meta from restarting its learning. Pulse logs every change.",
          confirmLabel: "Change budget",
        });
        if (!ok) return;
      } else {
        const raw = await dialogs.prompt({
          title: `${opts.mode === "lifetime" ? "Total" : "Daily"} budget for "${t.name}"`,
          subtitle: `Now ${money(current, currency)}. Change by 50% or less at a time.`,
          defaultValue: String(Math.round(current)),
          confirmLabel: "Save",
          validate: (v) => {
            const x = Number(v.replace(/[^\d.]/g, ""));
            if (!Number.isFinite(x) || x <= 0) return "Enter an amount";
            if (Math.abs(x - current) / current > 0.5) return "Change by 50% or less at a time";
            return null;
          },
        });
        if (raw == null) return;
        next = Math.round(Number(raw.replace(/[^\d.]/g, "")));
        if (next === Math.round(current)) return;
      }
      setBusyId(t.externalId);
      start(async () => {
        const res = await changeCampaignBudget({ adAccountId: t.adAccountId, externalId: t.externalId, newAmount: next as number, source: opts.source });
        setBusyId(null);
        if (!res.success) {
          toast.error("Couldn't change the budget", res.error);
          return;
        }
        toast.success("Budget updated", `${money(res.before, currency)} to ${money(res.after, currency)}`);
        router.refresh();
      });
    },
    [canEdit, currency, denied, dialogs, router]
  );

  return { setStatus, changeBudget, pending, busyId, canEdit };
}
