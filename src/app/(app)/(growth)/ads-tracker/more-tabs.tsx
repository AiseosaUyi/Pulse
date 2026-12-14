"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, ImageOff, Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/Toaster";
import { listAdPagesAction, saveAdsProfile } from "@/lib/actions/ads-control";
import { createBudgetRuleAction, savePixelConfigAction } from "@/lib/actions/ads-platform";
import { count, money, pct } from "@/lib/ads/metrics";
import type { AdsProfile, BusinessNumbers } from "@/lib/ads/profile";
import type { CampaignRow, ChangeLogRow } from "@/lib/services/ads-dashboard";
import type { AdAccountRecord, AdBudgetRuleRecord } from "@/lib/types/ads-platform";
import { useAdsUi, type AdsTab } from "./ads-ui";
import { UtmMappingButton } from "./utm-mapping-button";
import { PlaybookEditor } from "./playbook-editor";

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
          <SetupTab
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

// ─── Setup ───────────────────────────────────────────────────────────

const input = "mt-1 h-9 w-full rounded-lg border border-border bg-card px-3 text-sm text-foreground placeholder:text-text-muted";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-text-muted">{hint}</span>}
    </label>
  );
}

/** Scrolls the section into view when "Today's moves" or the setup strip points at it. */
function useFocusRef(ids: string[]) {
  const { focus } = useAdsUi();
  const ref = useRef<HTMLDivElement>(null);
  const key = ids.join("|");
  useEffect(() => {
    if (focus && key.split("|").includes(focus)) ref.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [focus, key]);
  return ref;
}

function SetupTab({
  accounts,
  profile,
  playbookConfigured,
  market,
  business,
  currency,
  campaigns,
  hasOrders,
  changes,
}: {
  accounts: AdAccountRecord[];
  profile: AdsProfile;
  playbookConfigured: boolean;
  market: { country: string; currency: string; timezone: string };
  business: BusinessNumbers;
  currency: string;
  campaigns: CampaignRow[];
  hasOrders: boolean;
  changes: ChangeLogRow[];
}) {
  const router = useRouter();
  const { canEdit, playbook } = useAdsUi();
  const [pending, start] = useTransition();
  const [form, setForm] = useState({
    targetCost: profile.targetCost?.toString() ?? "",
    monthlyBudget: profile.monthlyBudget?.toString() ?? "",
    averageOrderValue: profile.averageOrderValue?.toString() ?? "",
    marginPct: profile.marginPct?.toString() ?? "",
    cities: profile.cities.join(", "),
    ageMin: String(profile.ageMin),
    ageMax: String(profile.ageMax),
    defaultLandingUrl: profile.defaultLandingUrl ?? "",
  });
  const { focus } = useAdsUi();
  const numbersRef = useFocusRef(["target", "orders"]);
  const trackingRef = useFocusRef(["tracking"]);
  const pageRef = useFocusRef(["page"]);
  const playbookRef = useFocusRef(["playbook"]);

  const num = (v: string) => (v.trim() ? Number(v.replace(/[^\d.]/g, "")) : null);
  const save = () =>
    start(async () => {
      const res = await saveAdsProfile({
        targetCost: num(form.targetCost),
        monthlyBudget: num(form.monthlyBudget),
        averageOrderValue: num(form.averageOrderValue),
        marginPct: num(form.marginPct),
        cities: form.cities.split(",").map((s) => s.trim()).filter(Boolean),
        ageMin: Number(form.ageMin) || 21,
        ageMax: Number(form.ageMax) || 45,
        defaultLandingUrl: form.defaultLandingUrl.trim() || null,
      });
      if (!res.success) toast.error("Couldn't save", res.error);
      else {
        toast.success("Saved", "Pulse will judge your ads against these numbers.");
        router.refresh();
      }
    });

  const ring = (on: boolean) => `transition-shadow duration-700 ${on ? "ring-2 ring-primary-500/40" : "ring-0"}`;
  const metaAccounts = accounts.filter((a) => a.platform === "meta");

  return (
    <div className="space-y-8">
      {/* What the ads are for */}
      <div ref={playbookRef} className={`rounded-xl ${ring(focus === "playbook")}`}>
        <PlaybookEditor configured={playbookConfigured} market={market} />
      </div>

      {/* Business numbers */}
      <div ref={numbersRef} className={`rounded-xl ${ring(focus === "target" || focus === "orders")}`}>
        <h3 className="text-sm font-semibold text-foreground">Your business numbers</h3>
        <p className="text-xs text-text-muted mt-0.5">Pulse uses these to say what is working. Only owners and admins can change them.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={`Target cost per ${playbook.win.singular}`} hint={`The most you are happy to pay to win one ${playbook.win.singular}.`}>
            <input inputMode="numeric" value={form.targetCost} onChange={(e) => setForm({ ...form, targetCost: e.target.value })} placeholder="e.g. 1500" className={input} disabled={!canEdit} />
          </Field>
          <Field label="Monthly ad budget" hint="For pacing. Pulse warns before you overspend.">
            <input inputMode="numeric" value={form.monthlyBudget} onChange={(e) => setForm({ ...form, monthlyBudget: e.target.value })} placeholder="e.g. 100000" className={input} disabled={!canEdit} />
          </Field>
          <Field
            label="Average order value"
            hint={business.aovSource === "orders" ? `From your Pulse orders: ${money(business.averageOrderValue ?? 0, currency)}.` : "Pulse has no orders for you, so add it here."}
          >
            <input
              inputMode="numeric"
              value={form.averageOrderValue}
              onChange={(e) => setForm({ ...form, averageOrderValue: e.target.value })}
              placeholder="e.g. 25000"
              className={input}
              disabled={!canEdit || business.aovSource === "orders"}
            />
          </Field>
          <Field label="Gross margin %" hint="What you keep from a sale after the cost of the product.">
            <input inputMode="numeric" value={form.marginPct} onChange={(e) => setForm({ ...form, marginPct: e.target.value })} placeholder="e.g. 30" className={input} disabled={!canEdit} />
          </Field>
          <Field label="Where your customers are" hint="Comma separated. Used as the default audience for new ads.">
            <input value={form.cities} onChange={(e) => setForm({ ...form, cities: e.target.value })} placeholder={playbook.examples.places || "Cities or states"} className={input} disabled={!canEdit} />
          </Field>
          <Field label="Age range">
            <div className="flex items-center gap-2">
              <input inputMode="numeric" value={form.ageMin} onChange={(e) => setForm({ ...form, ageMin: e.target.value })} className={input} disabled={!canEdit} aria-label="Minimum age" />
              <span className="mt-1 text-text-muted">to</span>
              <input inputMode="numeric" value={form.ageMax} onChange={(e) => setForm({ ...form, ageMax: e.target.value })} className={input} disabled={!canEdit} aria-label="Maximum age" />
            </div>
          </Field>
          <Field label="Default link for ads" hint="Your shop, menu or order page.">
            <input value={form.defaultLandingUrl} onChange={(e) => setForm({ ...form, defaultLandingUrl: e.target.value })} placeholder="https://" className={input} disabled={!canEdit} />
          </Field>
        </div>
        {(business.breakEvenCost || business.breakEvenRoas) && (
          <p className="mt-3 rounded-lg bg-sidebar/50 px-3 py-2 text-xs text-text-secondary">
            {business.breakEvenCost ? <>You break even paying up to <b className="text-foreground">{money(business.breakEvenCost, currency)}</b> per {playbook.win.singular}. </> : null}
            {business.breakEvenRoas ? <>You need <b className="text-foreground">{business.breakEvenRoas}x</b> return on ad spend to break even.</> : null}
            {!profile.targetCost && business.breakEvenCost ? " Pulse uses the break-even cost as your target until you set one." : ""}
          </p>
        )}
        <Button size="sm" className="mt-3" onClick={save} disabled={!canEdit || pending}>
          {pending && <Loader2 className="animate-spin" />} Save
        </Button>
      </div>

      {/* Facebook Page */}
      <div ref={pageRef} className={`rounded-xl ${ring(focus === "page")}`}>
        <h3 className="text-sm font-semibold text-foreground">Facebook Page for new ads</h3>
        <p className="text-xs text-text-muted mt-0.5">Ads run under a Page. Pick the one your customers know.</p>
        <PagePicker accounts={metaAccounts} current={profile.defaultPageId} />
      </div>

      {/* Tracking */}
      <div ref={trackingRef} className={`rounded-xl ${ring(focus === "tracking")}`}>
        <h3 className="text-sm font-semibold text-foreground">Tracking {playbook.win.plural} (Meta pixel)</h3>
        <p className="text-xs text-text-muted mt-0.5">
          Without it Meta optimises for clicks, not people who become {playbook.win.plural}, and they never show here. Steps: open Meta Events Manager, copy your pixel (dataset) id, paste it below, then add the pixel to your website.
        </p>
        <ul className="mt-3 space-y-2">
          {metaAccounts.map((a) => (
            <PixelRow key={a.id} account={a} />
          ))}
          {metaAccounts.length === 0 && <li className="text-xs text-text-muted">No Meta account connected.</li>}
        </ul>
      </div>

      {/* Orders matching */}
      <div>
        <h3 className="text-sm font-semibold text-foreground">Match campaigns to orders</h3>
        <p className="text-xs text-text-muted mt-0.5">
          {hasOrders
            ? "Pulse matches orders to campaigns by the utm_campaign tag on your ad links. Confirm the tag for each campaign."
            : "Pulse has no orders for this workspace yet. Send orders to Pulse (Settings, Integrations, orders webhook) to see real return on ad spend."}
        </p>
        {hasOrders && (
          <ul className="mt-2 divide-y divide-border/40">
            {campaigns
              .filter((c) => c.cur.spend > 0 || c.prev.spend > 0)
              .map((c) => (
                <li key={c.externalId} className="flex items-center justify-between gap-3 py-2">
                  <span className="truncate text-sm text-foreground">{c.name}</span>
                  <UtmMappingButton adAccountId={c.adAccountId} campaignExternalId={c.externalId} confidence={c.utmCampaign ? (c.utmConfirmed ? "confirmed" : "guessed") : "unmatched"} matchedUtm={c.utmCampaign} />
                </li>
              ))}
          </ul>
        )}
      </div>

      {/* History */}
      <div>
        <h3 className="text-sm font-semibold text-foreground">Change history</h3>
        <p className="text-xs text-text-muted mt-0.5">Every pause, budget change and launch made from Pulse.</p>
        {changes.length === 0 ? (
          <p className="mt-2 text-xs text-text-muted">No changes yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-border/40 text-xs">
            {changes.map((ch) => (
              <li key={ch.id} className="flex items-center justify-between gap-3 py-1.5">
                <span className="text-foreground">
                  {describeChange(ch, campaigns, currency)}
                  {!ch.ok && <span className="ml-1 text-status-red">failed: {ch.error}</span>}
                </span>
                <span className="shrink-0 text-text-muted">{new Date(ch.createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

    </div>
  );
}

function describeChange(ch: ChangeLogRow, campaigns: CampaignRow[], currency: string): string {
  const name = campaigns.find((c) => c.externalId === ch.externalId)?.name ?? (ch.after.name as string | undefined) ?? `${ch.level} ${ch.externalId}`;
  if (ch.changeType === "launch") return `Launched "${name}" (paused)`;
  if (ch.changeType === "budget") return `Budget for "${name}": ${money(Number(ch.before.budget ?? 0), currency)} to ${money(Number(ch.after.budget ?? 0), currency)}`;
  return `${ch.after.status === "active" ? "Turned on" : "Paused"} "${name}"`;
}

function PixelRow({ account }: { account: AdAccountRecord }) {
  const router = useRouter();
  const { canEdit } = useAdsUi();
  const [value, setValue] = useState(account.metaPixelId ?? "");
  const [pending, start] = useTransition();
  return (
    <li className="flex flex-wrap items-center gap-2">
      <span className="w-40 truncate text-sm text-foreground">{account.accountName ?? account.externalAccountId}</span>
      {account.metaPixelId ? <span className="inline-flex items-center gap-1 text-xs text-status-green"><Check className="size-3.5" /> Connected</span> : <span className="text-xs text-status-red">Not connected</span>}
      <input value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, ""))} placeholder="Pixel id, numbers only" className="h-8 w-48 rounded-lg border border-border bg-card px-2 text-xs text-foreground" disabled={!canEdit} />
      <Button
        size="xs"
        variant="outline"
        disabled={!canEdit || pending || value === (account.metaPixelId ?? "")}
        onClick={() =>
          start(async () => {
            const res = await savePixelConfigAction(account.id, { metaPixelId: value || null });
            if (!res.success) toast.error("Couldn't save", res.error);
            else {
              toast.success("Pixel saved");
              router.refresh();
            }
          })
        }
      >
        Save
      </Button>
    </li>
  );
}

function PagePicker({ accounts, current }: { accounts: AdAccountRecord[]; current: string | null }) {
  const router = useRouter();
  const { canEdit } = useAdsUi();
  const [pages, setPages] = useState<Array<{ id: string; name: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [manual, setManual] = useState(current ?? "");

  const find = () =>
    start(async () => {
      setError(null);
      const acct = accounts[0];
      if (!acct) return setError("Connect a Meta ad account first");
      const res = await listAdPagesAction(acct.id);
      if (!res.success) setError(res.error);
      else setPages(res.pages);
    });

  const pick = (id: string) =>
    start(async () => {
      const res = await saveAdsProfile({ defaultPageId: id });
      if (!res.success) toast.error("Couldn't save", res.error);
      else {
        toast.success("Page saved");
        router.refresh();
      }
    });

  return (
    <div className="mt-2 space-y-2">
      {current && (
        <p className="text-xs text-status-green inline-flex items-center gap-1">
          <Check className="size-3.5" /> Page {pages?.find((p) => p.id === current)?.name ?? current} is set
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="outline" onClick={find} disabled={!canEdit || pending}>
          {pending && <Loader2 className="animate-spin" />} Find my Pages
        </Button>
        <span className="text-xs text-text-muted">or paste the Page id</span>
        <input value={manual} onChange={(e) => setManual(e.target.value.replace(/\D/g, ""))} className="h-8 w-44 rounded-lg border border-border bg-card px-2 text-xs" placeholder="Page id" disabled={!canEdit} />
        <Button size="xs" variant="outline" onClick={() => pick(manual)} disabled={!canEdit || pending || !manual || manual === current}>
          Save
        </Button>
      </div>
      {error && <p className="text-xs text-status-red">{error}</p>}
      {pages && (
        <ul className="flex flex-wrap gap-2">
          {pages.length === 0 && <li className="text-xs text-text-muted">No Pages found for this login. Paste the id instead.</li>}
          {pages.map((p) => (
            <li key={p.id}>
              <button
                onClick={() => pick(p.id)}
                className={`rounded-full border px-3 py-1 text-xs ${p.id === current ? "border-primary-500 bg-primary-50 text-primary-500" : "border-border text-foreground hover:bg-sidebar"}`}
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
