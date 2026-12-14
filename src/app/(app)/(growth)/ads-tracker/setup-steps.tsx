"use client";

// The Setup tab: a short list of steps, each with a done mark, one line about
// what is set now and one button that opens the step in its own modal. Every
// modal mounts fresh when it opens, so its form starts from the stored values
// and an abandoned edit never carries over. "Today's moves" and the setup
// checklist link here with ?focus=<id>, which opens the matching step.

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, CheckCircle2, Circle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/Toaster";
import { listAdPagesAction, saveAdsProfile } from "@/lib/actions/ads-control";
import { savePixelConfigAction } from "@/lib/actions/ads-platform";
import { money } from "@/lib/ads/metrics";
import type { AdsProfile, BusinessNumbers } from "@/lib/ads/profile";
import type { CampaignRow, ChangeLogRow } from "@/lib/services/ads-dashboard";
import type { AdAccountRecord } from "@/lib/types/ads-platform";
import { useAdsUi } from "./ads-ui";
import { PlaybookEditor, playbookSummary } from "./playbook-editor";
import { Field, MoreOptions, StepModal, StepModalBody, StepModalFooter, fieldInput as input } from "./step-modal";
import { UtmMappingButton } from "./utm-mapping-button";

type StepId = "playbook" | "numbers" | "page" | "pixel" | "match";

/** ?focus= values (SetupItem ids) to the step that handles them. */
const FOCUS_TO_STEP: Record<string, StepId> = {
  playbook: "playbook",
  target: "numbers",
  orders: "numbers",
  page: "page",
  tracking: "pixel",
};

type Market = { country: string; currency: string; timezone: string };

export function SetupSteps({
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
  market: Market;
  business: BusinessNumbers;
  currency: string;
  campaigns: CampaignRow[];
  hasOrders: boolean;
  changes: ChangeLogRow[];
}) {
  const { playbook, focus } = useAdsUi();
  const [open, setOpen] = useState<StepId | null>(null);

  // A link with ?focus=, or openTab("setup", id) from elsewhere on the page,
  // opens that step's modal.
  useEffect(() => {
    const step = focus ? FOCUS_TO_STEP[focus] : undefined;
    if (!step) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- opening a modal in response to an outside request
    setOpen(step);
    // Drop ?focus= so a reload does not open the modal again.
    const url = new URL(window.location.href);
    if (url.searchParams.has("focus")) {
      url.searchParams.delete("focus");
      window.history.replaceState(window.history.state, "", url.toString());
    }
  }, [focus]);

  const close = () => setOpen(null);
  const metaAccounts = accounts.filter((a) => a.platform === "meta");
  const withPixel = metaAccounts.filter((a) => a.metaPixelId);
  const matchable = campaigns.filter((c) => c.cur.spend > 0 || c.prev.spend > 0);
  const confirmed = matchable.filter((c) => c.utmCampaign && c.utmConfirmed).length;

  const numberParts = [
    profile.targetCost ? `${money(profile.targetCost, currency)} per ${playbook.win.singular}` : null,
    profile.monthlyBudget ? `${money(profile.monthlyBudget, currency)} a month` : null,
  ].filter(Boolean);
  const numbersDone = !!business.targetCost && (hasOrders || !!profile.averageOrderValue);

  const steps: Array<{ id: StepId; title: string; summary: string; done: boolean }> = [
    {
      id: "playbook",
      title: "What your ads are for",
      summary: playbookConfigured ? playbookSummary(playbook) : "Not set",
      done: playbookConfigured,
    },
    {
      id: "numbers",
      title: "Your business numbers",
      summary: numberParts.length ? numberParts.join(" · ") : business.targetCost ? `Using break-even ${money(business.targetCost, currency)} per ${playbook.win.singular}` : "Not set",
      done: numbersDone,
    },
    {
      id: "page",
      title: "Facebook Page",
      summary: profile.defaultPageId ? `Page ${shortId(profile.defaultPageId)} set` : "Not set",
      done: !!profile.defaultPageId,
    },
    {
      id: "pixel",
      title: `Tracking ${playbook.win.plural} (Meta pixel)`,
      summary:
        metaAccounts.length === 0
          ? "No Meta account connected"
          : withPixel.length === 0
            ? "Not set"
            : [
                `${withPixel.map((a) => a.accountName ?? a.externalAccountId).join(", ")} connected`,
                metaAccounts.length > withPixel.length
                  ? `${metaAccounts.length - withPixel.length} account${metaAccounts.length - withPixel.length === 1 ? "" : "s"} not connected`
                  : null,
              ]
                .filter(Boolean)
                .join(" · "),
      done: withPixel.length > 0,
    },
    {
      id: "match",
      title: "Match campaigns to orders",
      summary: !hasOrders
        ? "No orders sent to Pulse yet"
        : matchable.length === 0
          ? "No campaigns with spend yet"
          : `${confirmed} of ${matchable.length} campaign${matchable.length === 1 ? "" : "s"} confirmed`,
      done: hasOrders && matchable.length > 0 && confirmed === matchable.length,
    },
  ];

  return (
    <div className="space-y-6">
      <ol className="divide-y divide-border/50 rounded-xl border border-border/50">
        {steps.map((s) => (
          <li key={s.id} className="flex items-center gap-3 px-4 py-3">
            {s.done ? (
              <CheckCircle2 className="size-5 shrink-0 text-status-green" aria-label="Done" />
            ) : (
              <Circle className="size-5 shrink-0 text-text-muted" aria-label="Not done" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{s.title}</p>
              <p className="truncate text-xs text-text-secondary">{s.summary}</p>
            </div>
            <Button size="xs" variant={s.done ? "outline" : "default"} className="shrink-0" onClick={() => setOpen(s.id)}>
              {s.done ? "Edit" : "Set up"}
            </Button>
          </li>
        ))}
      </ol>

      <ChangeHistory changes={changes} campaigns={campaigns} currency={currency} />

      {open === "playbook" && <PlaybookEditor configured={playbookConfigured} market={market} onClose={close} />}
      {open === "numbers" && <NumbersModal profile={profile} business={business} currency={currency} onClose={close} />}
      {open === "page" && <PageModal accounts={metaAccounts} current={profile.defaultPageId} onClose={close} />}
      {open === "pixel" && <PixelModal accounts={metaAccounts} onClose={close} />}
      {open === "match" && <MatchModal campaigns={matchable} hasOrders={hasOrders} onClose={close} />}
    </div>
  );
}

function shortId(id: string) {
  return id.length > 8 ? `${id.slice(0, 4)}…` : id;
}

// ─── Business numbers ────────────────────────────────────────────────

function NumbersModal({ profile, business, currency, onClose }: { profile: AdsProfile; business: BusinessNumbers; currency: string; onClose: () => void }) {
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
        onClose();
        toast.success("Saved", "Pulse will judge your ads against these numbers.");
        router.refresh();
      }
    });

  return (
    <StepModal title="Your business numbers" subtitle="Pulse uses these to say what is working. Only owners and admins can change them." onClose={onClose} locked={pending}>
      <StepModalBody>
        <div className="grid gap-3 sm:grid-cols-2">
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
        </div>
        {(business.breakEvenCost || business.breakEvenRoas) && (
          <p className="rounded-lg bg-sidebar/50 px-3 py-2 text-xs text-text-secondary">
            {business.breakEvenCost ? <>You break even paying up to <b className="text-foreground">{money(business.breakEvenCost, currency)}</b> per {playbook.win.singular}. </> : null}
            {business.breakEvenRoas ? <>You need <b className="text-foreground">{business.breakEvenRoas}x</b> return on ad spend to break even.</> : null}
            {!profile.targetCost && business.breakEvenCost ? " Pulse uses the break-even cost as your target until you set one." : ""}
          </p>
        )}
        <MoreOptions>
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
        </MoreOptions>
      </StepModalBody>
      <StepModalFooter>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} disabled={!canEdit || pending}>
          {pending && <Loader2 className="animate-spin" />} Save
        </Button>
      </StepModalFooter>
    </StepModal>
  );
}

// ─── Facebook Page ───────────────────────────────────────────────────

function PageModal({ accounts, current, onClose }: { accounts: AdAccountRecord[]; current: string | null; onClose: () => void }) {
  const router = useRouter();
  const { canEdit } = useAdsUi();
  const [pages, setPages] = useState<Array<{ id: string; name: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finding, startFind] = useTransition();
  const [saving, startSave] = useTransition();
  const [picked, setPicked] = useState(current ?? "");

  const find = () =>
    startFind(async () => {
      setError(null);
      const acct = accounts[0];
      if (!acct) return setError("Connect a Meta ad account first");
      const res = await listAdPagesAction(acct.id);
      if (!res.success) setError(res.error);
      else setPages(res.pages);
    });

  const save = () =>
    startSave(async () => {
      const res = await saveAdsProfile({ defaultPageId: picked });
      if (!res.success) toast.error("Couldn't save", res.error);
      else {
        onClose();
        toast.success("Page saved");
        router.refresh();
      }
    });

  return (
    <StepModal title="Facebook Page" subtitle="Ads run under a Page. Pick the one your customers know." onClose={onClose} locked={saving}>
      <StepModalBody>
        {current && (
          <p className="inline-flex items-center gap-1 text-xs text-status-green">
            <Check className="size-3.5" /> Page {pages?.find((p) => p.id === current)?.name ?? current} is set
          </p>
        )}
        <div>
          <Button size="xs" variant="outline" onClick={find} disabled={!canEdit || finding || saving}>
            {finding && <Loader2 className="animate-spin" />} Find my Pages
          </Button>
          {error && <p className="mt-2 text-xs text-status-red">{error}</p>}
          {pages && (
            <ul className="mt-3 flex flex-wrap gap-2">
              {pages.length === 0 && <li className="text-xs text-text-muted">No Pages found for this login. Paste the id instead.</li>}
              {pages.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => setPicked(p.id)}
                    aria-pressed={p.id === picked}
                    className={`rounded-full border px-3 py-1 text-xs ${p.id === picked ? "border-primary-500 bg-primary-50 text-primary-500" : "border-border text-foreground hover:bg-sidebar"}`}
                  >
                    {p.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Field label="Or paste the Page id" hint="Numbers only. You find it in your Page's About section.">
          <input value={picked} onChange={(e) => setPicked(e.target.value.replace(/\D/g, ""))} className={input} placeholder="Page id" inputMode="numeric" disabled={!canEdit} />
        </Field>
      </StepModalBody>
      <StepModalFooter>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} disabled={!canEdit || saving || !picked || picked === current}>
          {saving && <Loader2 className="animate-spin" />} Save
        </Button>
      </StepModalFooter>
    </StepModal>
  );
}

// ─── Meta pixel ──────────────────────────────────────────────────────

function PixelModal({ accounts, onClose }: { accounts: AdAccountRecord[]; onClose: () => void }) {
  const router = useRouter();
  const { canEdit, playbook } = useAdsUi();
  const [pending, start] = useTransition();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(accounts.map((a) => [a.id, a.metaPixelId ?? ""])));
  const changed = accounts.filter((a) => (values[a.id] ?? "") !== (a.metaPixelId ?? ""));

  const save = () =>
    start(async () => {
      for (const a of changed) {
        const res = await savePixelConfigAction(a.id, { metaPixelId: values[a.id] || null });
        if (!res.success) {
          toast.error("Couldn't save", `${a.accountName ?? a.externalAccountId}: ${res.error}`);
          router.refresh();
          return;
        }
      }
      onClose();
      toast.success(changed.length === 1 ? "Pixel saved" : "Pixels saved");
      router.refresh();
    });

  return (
    <StepModal
      title={`Tracking ${playbook.win.plural} (Meta pixel)`}
      subtitle={`Without it Meta optimises for clicks, not people who become ${playbook.win.plural}, and they never show here.`}
      onClose={onClose}
      locked={pending}
    >
      <StepModalBody>
        <ol className="list-decimal space-y-1 pl-4 text-xs text-text-secondary">
          <li>Open Meta Events Manager.</li>
          <li>Copy your pixel (dataset) id.</li>
          <li>Paste it below and save.</li>
          <li>Add the pixel to your website.</li>
        </ol>
        {accounts.length === 0 ? (
          <p className="text-xs text-text-muted">No Meta account connected.</p>
        ) : (
          <ul className="space-y-3">
            {accounts.map((a) => (
              <li key={a.id}>
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-sm text-foreground">{a.accountName ?? a.externalAccountId}</span>
                  {a.metaPixelId ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-status-green">
                      <Check className="size-3.5" /> Connected
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs text-status-red">Not connected</span>
                  )}
                </div>
                <input
                  value={values[a.id] ?? ""}
                  onChange={(e) => setValues({ ...values, [a.id]: e.target.value.replace(/\D/g, "") })}
                  placeholder="Pixel id, numbers only"
                  inputMode="numeric"
                  aria-label={`Pixel id for ${a.accountName ?? a.externalAccountId}`}
                  className={input}
                  disabled={!canEdit}
                />
              </li>
            ))}
          </ul>
        )}
      </StepModalBody>
      <StepModalFooter>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} disabled={!canEdit || pending || changed.length === 0}>
          {pending && <Loader2 className="animate-spin" />} Save
        </Button>
      </StepModalFooter>
    </StepModal>
  );
}

// ─── Orders matching ─────────────────────────────────────────────────

function MatchModal({ campaigns, hasOrders, onClose }: { campaigns: CampaignRow[]; hasOrders: boolean; onClose: () => void }) {
  return (
    <StepModal
      title="Match campaigns to orders"
      subtitle={
        hasOrders
          ? "Pulse matches orders to campaigns by the utm_campaign tag on your ad links. Confirm the tag for each campaign."
          : "Pulse has no orders for this workspace yet."
      }
      onClose={onClose}
    >
      <StepModalBody>
        {!hasOrders ? (
          <p className="text-sm text-text-secondary">
            Send orders to Pulse (Settings, Integrations, orders webhook) to see real return on ad spend. Then come back here to match each campaign.
          </p>
        ) : campaigns.length === 0 ? (
          <p className="text-sm text-text-secondary">No campaigns spent money in this period or the one before.</p>
        ) : (
          <ul className="divide-y divide-border/40">
            {campaigns.map((c) => (
              <li key={c.externalId} className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                <span className="min-w-0 truncate text-sm text-foreground">{c.name}</span>
                <UtmMappingButton adAccountId={c.adAccountId} campaignExternalId={c.externalId} confidence={c.utmCampaign ? (c.utmConfirmed ? "confirmed" : "guessed") : "unmatched"} matchedUtm={c.utmCampaign} />
              </li>
            ))}
          </ul>
        )}
      </StepModalBody>
      <StepModalFooter>
        <Button size="sm" onClick={onClose}>
          Done
        </Button>
      </StepModalFooter>
    </StepModal>
  );
}

// ─── Change history ──────────────────────────────────────────────────

function ChangeHistory({ changes, campaigns, currency }: { changes: ChangeLogRow[]; campaigns: CampaignRow[]; currency: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? changes : changes.slice(0, 5);
  return (
    <section aria-labelledby="ads-change-history">
      <h3 id="ads-change-history" className="text-xs font-medium text-text-secondary">
        Change history
      </h3>
      {changes.length === 0 ? (
        <p className="mt-1 text-xs text-text-muted">No pauses, budget changes or launches from Pulse yet.</p>
      ) : (
        <>
          <ul className="mt-1 divide-y divide-border/40 text-xs">
            {shown.map((ch) => (
              <li key={ch.id} className="flex items-start justify-between gap-3 py-1.5">
                <span className="min-w-0 break-words text-text-secondary">
                  {describeChange(ch, campaigns, currency)}
                  {!ch.ok && <span className="ml-1 text-status-red">failed: {ch.error}</span>}
                </span>
                <span className="shrink-0 text-text-muted">{new Date(ch.createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
              </li>
            ))}
          </ul>
          {changes.length > 5 && (
            <button type="button" onClick={() => setAll((a) => !a)} className="mt-1 text-xs font-medium text-text-secondary hover:text-foreground">
              {all ? "Show fewer" : `Show all ${changes.length}`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function describeChange(ch: ChangeLogRow, campaigns: CampaignRow[], currency: string): string {
  const name = campaigns.find((c) => c.externalId === ch.externalId)?.name ?? (ch.after.name as string | undefined) ?? `${ch.level} ${ch.externalId}`;
  if (ch.changeType === "launch") return `Launched "${name}" (paused)`;
  if (ch.changeType === "budget") return `Budget for "${name}": ${money(Number(ch.before.budget ?? 0), currency)} to ${money(Number(ch.after.budget ?? 0), currency)}`;
  return `${ch.after.status === "active" ? "Turned on" : "Paused"} "${name}"`;
}
