"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, ImageOff, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/Toaster";
import { createBudgetRuleAction } from "@/lib/actions/ads-platform";
import { count, money, pct } from "@/lib/ads/metrics";
import type { AdsProfile, BusinessNumbers } from "@/lib/ads/profile";
import type { CampaignRow, ChangeLogRow } from "@/lib/services/ads-dashboard";
import type { AdAccountRecord, AdBudgetRuleRecord } from "@/lib/types/ads-platform";
import { useAdsUi, type AdsTab } from "./ads-ui";
import { SetupSteps } from "./setup-steps";

const TABS: Array<{ id: AdsTab; label: string }> = [
  { id: "creatives", label: "Ads that work" },
  { id: "guardrails", label: "Guardrails" },
  { id: "critic", label: "Ad critic" },
  { id: "competitors", label: "Competitors" },
  { id: "setup", label: "Setup" },
];

export function MoreTabs({
  hasAccounts,
  campaigns,
  currency,
  rules,
  accounts,
  profile,
  playbookConfigured,
  market,
  business,
  hasOrders,
  changes,
  critic,
  competitors,
  guardrailsPanel,
  only,
}: {
  hasAccounts: boolean;
  campaigns: CampaignRow[];
  currency: string;
  rules: AdBudgetRuleRecord[];
  accounts: AdAccountRecord[];
  profile: AdsProfile;
  playbookConfigured: boolean;
  market: { country: string; currency: string; timezone: string };
  business: BusinessNumbers;
  hasOrders: boolean;
  changes: ChangeLogRow[];
  critic: React.ReactNode;
  competitors: React.ReactNode;
  guardrailsPanel: React.ReactNode;
  /** The tabs this page shows. Default: all of them. */
  only?: AdsTab[];
}) {
  const { tab, openTab, critic: criticPrefill } = useAdsUi();
  const criticNonce = criticPrefill?.nonce;
  return (
    <section id="ads-more" className="bg-card rounded-2xl border border-border/50 scroll-mt-4" aria-label="More">
      <div className="flex gap-1 overflow-x-auto border-b border-border/50 px-3 pt-2" role="tablist">
        {TABS.filter((t) => (!only || only.includes(t.id)) && (hasAccounts || (t.id !== "creatives" && t.id !== "guardrails"))).map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => openTab(t.id)}
            className={`shrink-0 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${tab === t.id ? "border-primary-500 text-foreground" : "border-transparent text-text-secondary hover:text-foreground"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="p-5" role="tabpanel">
        {tab === "creatives" && <Creatives campaigns={campaigns} currency={currency} />}
        {tab === "guardrails" && (
          <div className="space-y-5">
            <GuardrailPresets rules={rules} targetCost={business.targetCost} currency={currency} />
            {guardrailsPanel}
          </div>
        )}
        {tab === "critic" && <div key={criticNonce ?? 0}>{critic}</div>}
        {tab === "competitors" && competitors}
        {tab === "setup" && (
          <SetupSteps
            accounts={accounts}
            profile={profile}
            playbookConfigured={playbookConfigured}
            market={market}
            business={business}
            currency={currency}
            campaigns={campaigns}
            hasOrders={hasOrders}
            changes={changes}
          />
        )}
      </div>
    </section>
  );
}

// ─── Creatives ───────────────────────────────────────────────────────

/** Ads that spent in the period, best first: lowest cost per result, then highest click rate. */
export function rankAds(campaigns: CampaignRow[]) {
  return campaigns
    .flatMap((c) => c.adSets.flatMap((s) => s.ads.map((a) => ({ ...a, campaign: c.name, kind: c.resultKind }))))
    .filter((a) => a.cur.spend > 0)
    .sort((a, b) => {
      const ca = a.cur.costPerResult ?? Number.POSITIVE_INFINITY;
      const cb = b.cur.costPerResult ?? Number.POSITIVE_INFINITY;
      return ca - cb || (b.cur.linkCtr ?? 0) - (a.cur.linkCtr ?? 0);
    });
}

function Creatives({ campaigns, currency }: { campaigns: CampaignRow[]; currency: string }) {
  const { openWizard, openCritic, labelFor } = useAdsUi();
  const ads = rankAds(campaigns);
  if (ads.length === 0)
    return (
      <p className="text-sm text-text-muted">
        No ads spent money in this period.{" "}
        <a href="?period=last30" className="font-medium text-primary-500 hover:underline">
          Show the last 30 days
        </a>{" "}
        to see past winners.
      </p>
    );
  return (
    <div>
      <p className="text-xs text-text-muted mb-3">Best first: lowest cost per result, then highest click rate. Copy what works into a new ad.</p>
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {ads.slice(0, 12).map((a, i) => (
          <li key={a.externalId} className="rounded-xl border border-border/50 overflow-hidden flex flex-col">
            <div className={`relative bg-sidebar grid place-items-center ${a.imageUrl ? "aspect-[4/3]" : "h-20"}`}>
              {a.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.imageUrl} alt="" className="size-full object-cover" loading="lazy" />
              ) : (
                <ImageOff className="size-6 text-text-muted" />
              )}
              {i === 0 && a.cur.results > 0 && <span className="absolute left-2 top-2 rounded-full bg-status-green px-2 py-0.5 text-[10px] font-semibold text-white">Best</span>}
              {a.health?.severity === "warn" && <span className="absolute right-2 top-2 rounded-full bg-status-yellow px-2 py-0.5 text-[10px] font-semibold text-white">Tired</span>}
            </div>
            <div className="p-3 flex-1 flex flex-col">
              <p className="text-sm font-medium text-foreground line-clamp-1">{a.headline || a.name}</p>
              {a.body && <p className="text-xs text-text-secondary line-clamp-2 mt-0.5">{a.body}</p>}
              <p className="mt-2 text-[11px] text-text-muted">
                {money(a.cur.spend, currency)} · {count(a.cur.results)} {labelFor(a.kind).many}
                {a.cur.costPerResult != null && ` · ${money(a.cur.costPerResult, currency)} each`} · CTR {a.cur.linkCtr != null ? pct(a.cur.linkCtr, 2) : "-"}
              </p>
              <div className="mt-auto flex items-center gap-4 pt-2">
                <button
                  onClick={() => openWizard({ primaryText: a.body ?? "", headline: a.headline ?? "", brief: `A new version of the ad "${a.headline || a.name}" with a different first line.` })}
                  className="text-xs font-medium text-primary-500 hover:underline"
                >
                  Make a variant
                </button>
                {a.body && (
                  <button onClick={() => openCritic({ primaryText: a.body ?? "", headline: a.headline ?? "" })} className="text-xs font-medium text-text-secondary hover:text-foreground">
                    Critique it
                  </button>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─── Guardrail presets ───────────────────────────────────────────────

function GuardrailPresets({ rules, targetCost, currency }: { rules: AdBudgetRuleRecord[]; targetCost: number | null; currency: string }) {
  const router = useRouter();
  const { canEdit, openTab } = useAdsUi();
  const [pending, start] = useTransition();
  const presets = [
    {
      name: "Warn me when people see my ads too often",
      line: "Alerts you when frequency stays above 3 for 2 days. That is when ads start to tire.",
      input: { scope: "campaign" as const, metric: "frequency" as const, comparator: "gt" as const, threshold: 3, holdDays: 2, action: "notify_only" as const },
      needsTarget: false,
    },
    {
      name: "Warn me when results get expensive",
      line: targetCost ? `Alerts you when cost per result stays above ${money(targetCost * 1.5, currency)} for 3 days.` : "Set your target cost in Setup first.",
      input: { scope: "campaign" as const, metric: "cpa" as const, comparator: "gt" as const, threshold: targetCost ? Math.round(targetCost * 1.5) : 0, holdDays: 3, action: "notify_only" as const },
      needsTarget: true,
    },
    {
      name: "Pause campaigns that burn money",
      line: targetCost ? `Pauses a campaign when cost per result stays above ${money(targetCost * 2, currency)} for 3 days in a row.` : "Set your target cost in Setup first.",
      input: { scope: "campaign" as const, metric: "cpa" as const, comparator: "gt" as const, threshold: targetCost ? Math.round(targetCost * 2) : 0, holdDays: 3, action: "pause" as const },
      needsTarget: true,
    },
  ];
  const existing = new Set(rules.map((r) => r.name));
  return (
    <div>
      <h3 className="text-sm font-semibold text-foreground">One-tap guardrails</h3>
      <p className="text-xs text-text-muted mt-0.5">Pulse checks these every 30 minutes. A rule only acts when the number stays bad for every day in its window, so one bad day never fires it.</p>
      <ul className="mt-3 grid gap-2 md:grid-cols-3">
        {presets.map((p) => {
          const added = existing.has(p.name);
          const blocked = p.needsTarget && !targetCost;
          return (
            <li key={p.name} className="rounded-xl border border-border/50 p-3 flex flex-col gap-2">
              <div className="flex items-start gap-2">
                <ShieldCheck className="size-4 shrink-0 text-primary-500 mt-0.5" />
                <div>
                  <p className="text-sm font-medium text-foreground">{p.name}</p>
                  <p className="text-xs text-text-secondary mt-0.5">{p.line}</p>
                </div>
              </div>
              <div className="mt-auto">
                {added ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-status-green">
                    <Check className="size-3.5" /> On
                  </span>
                ) : blocked ? (
                  <Button size="xs" variant="outline" onClick={() => openTab("setup", "target")}>
                    Set target
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    disabled={!canEdit || pending}
                    onClick={() =>
                      start(async () => {
                        const res = await createBudgetRuleAction({ name: p.name, ...p.input });
                        if (!res.success) toast.error("Couldn't add it", res.error);
                        else {
                          toast.success("Guardrail on", p.name);
                          router.refresh();
                        }
                      })
                    }
                  >
                    Turn on
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
