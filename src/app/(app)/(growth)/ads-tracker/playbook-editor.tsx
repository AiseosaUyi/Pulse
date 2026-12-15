"use client";

// Setup, "What your ads are for": the tenant's ads playbook, in its own modal.
// Before it is set, a preset picker; after, the essentials up front and the
// rest under "More options". Saved to tenants.settings.ads.playbook by
// savePlaybookAction (owners and admins). The modal mounts fresh on every
// open, so an abandoned edit never carries over.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDialogs } from "@/components/ui/Dialog";
import { toast } from "@/components/ui/Toaster";
import { savePlaybookAction } from "@/lib/actions/ads-control";
import { GOAL_INFO, LAUNCH_GOALS, type LaunchGoal } from "@/lib/ads/launch-plan";
import { countryName } from "@/lib/ads/market";
import { PRESET_INFO, PRESETS, WIN_KINDS, type Playbook, type PresetId, type WinKind } from "@/lib/ads/playbook";
import { useAdsUi } from "./ads-ui";
import { Field, MoreOptions, StepModal, StepModalBody, StepModalFooter, fieldInput as input } from "./step-modal";

const WIN_KIND_LABEL: Record<WinKind, string> = {
  purchase: "A purchase or order",
  ticket: "A ticket sale",
  signup: "A signup",
  lead: "A lead (someone leaves their details)",
  chat: "A chat",
};

const WIN_SOURCE_LABEL: Record<Playbook["winSource"], string> = {
  orders_webhook: "Pulse orders (the orders webhook)",
  pixel: "The Meta pixel on your site",
  both: "Both",
  none: "Not counted yet",
};

type Market = { country: string; currency: string; timezone: string };

export function PlaybookEditor({ configured, market, onClose }: { configured: boolean; market: Market; onClose: () => void }) {
  const { playbook, canEdit } = useAdsUi();
  const router = useRouter();
  const dialogs = useDialogs();
  const [pending, start] = useTransition();

  const applyPreset = (preset: PresetId, country: string) =>
    start(async () => {
      const res = await savePlaybookAction({ fromPreset: true, preset, country: country.trim().toUpperCase() });
      if (!res.success) toast.error("Couldn't save", res.error);
      else {
        onClose();
        toast.success("Saved", `Pulse now counts ${res.playbook.win.plural} as your result.`);
        router.refresh();
      }
    });

  return (
    <StepModal
      title="What your ads are for"
      subtitle="Pulse uses this for the words on the Ads page, the goals in New ad, what Meta optimises for and the guardrails."
      onClose={onClose}
      locked={pending}
    >
      {configured ? (
        <PlaybookForm
          playbook={playbook}
          market={market}
          canEdit={canEdit}
          onClose={onClose}
          busy={pending}
          onPreset={async (p) => {
            const ok = await dialogs.confirm({
              title: `Start again from "${PRESET_INFO[p].label}"?`,
              subtitle: "This replaces your wording, goals, examples and guardrails with that preset's. Your country stays.",
              confirmLabel: "Start again",
              tone: "warning",
            });
            if (ok) applyPreset(p, playbook.country);
          }}
        />
      ) : (
        <PresetPicker initialCountry={playbook.country} canEdit={canEdit} pending={pending} onClose={onClose} onSave={applyPreset} />
      )}
    </StepModal>
  );
}

function PresetPicker({
  initialCountry,
  canEdit,
  pending,
  onClose,
  onSave,
}: {
  initialCountry: string;
  canEdit: boolean;
  pending: boolean;
  onClose: () => void;
  onSave: (preset: PresetId, country: string) => void;
}) {
  const [country, setCountry] = useState(initialCountry);
  const [preset, setPreset] = useState<PresetId | null>(null);
  const validCountry = /^[A-Z]{2}$/.test(country);
  return (
    <>
      <StepModalBody>
        <p className="text-xs text-text-secondary">Pick the closest one. You can change every part after.</p>
        <div role="radiogroup" aria-label="What your ads are for" className="grid gap-2">
          {PRESETS.map((p) => {
            const on = preset === p;
            return (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setPreset(p)}
                disabled={!canEdit || pending}
                className={`flex w-full items-start gap-2 rounded-xl border p-3 text-left transition-colors disabled:opacity-50 ${on ? "border-primary-500 bg-primary-50" : "border-border bg-card hover:border-primary-500"}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-foreground">{PRESET_INFO[p].label}</span>
                  <span className="mt-0.5 block text-xs text-text-secondary">{PRESET_INFO[p].line}</span>
                </span>
                {on && <Check className="mt-0.5 size-4 shrink-0 text-primary-500" aria-hidden />}
              </button>
            );
          })}
        </div>
        <MoreOptions defaultOpen={!validCountry}>
          <div className="max-w-xs">
            <Field label="Country you advertise in" hint={countryName(country) !== country.toUpperCase() ? countryName(country) : "Two-letter code, e.g. NG, GH, KE, GB, US"}>
              <input value={country} onChange={(e) => setCountry(e.target.value.toUpperCase().slice(0, 2))} className={input} disabled={!canEdit} />
            </Field>
          </div>
        </MoreOptions>
        {!canEdit && <p className="text-xs text-text-muted">Your role can't run ads. Ask the workspace owner.</p>}
      </StepModalBody>
      <StepModalFooter>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button size="sm" onClick={() => preset && onSave(preset, country)} disabled={!canEdit || pending || !preset || !validCountry}>
          {pending && <Loader2 className="animate-spin" />} Save
        </Button>
      </StepModalFooter>
    </>
  );
}

function PlaybookForm({
  playbook,
  market,
  canEdit,
  busy,
  onClose,
  onPreset,
}: {
  playbook: Playbook;
  market: Market;
  canEdit: boolean;
  /** A preset is being applied. */
  busy: boolean;
  onClose: () => void;
  onPreset: (p: PresetId) => void;
}) {
  const router = useRouter();
  const [saving, start] = useTransition();
  const pending = saving || busy;
  const [f, setF] = useState({
    country: playbook.country,
    currency: playbook.currency ?? "",
    timezone: playbook.timezone ?? "",
    winKind: playbook.win.kind,
    singular: playbook.win.singular,
    plural: playbook.win.plural,
    enabled: playbook.goals.enabled,
    defaultGoal: playbook.goals.default,
    winSource: playbook.winSource,
    brief: playbook.examples.brief,
    places: playbook.examples.places,
    maxCostMultiple: String(playbook.guardrails.maxCostMultiple),
    noWinSpendMultiple: String(playbook.guardrails.noWinSpendMultiple),
    watchHours: String(playbook.guardrails.watchHours),
  });

  const toggleGoal = (g: LaunchGoal) => {
    const enabled = f.enabled.includes(g) ? f.enabled.filter((x) => x !== g) : LAUNCH_GOALS.filter((x) => x === g || f.enabled.includes(x));
    setF({ ...f, enabled, defaultGoal: enabled.includes(f.defaultGoal) ? f.defaultGoal : (enabled[0] ?? f.defaultGoal) });
  };

  const save = () =>
    start(async () => {
      const res = await savePlaybookAction({
        country: f.country.trim().toUpperCase(),
        currency: f.currency.trim() ? f.currency.trim().toUpperCase() : null,
        timezone: f.timezone.trim() || null,
        win: { kind: f.winKind, singular: f.singular.trim(), plural: f.plural.trim() },
        goals: { enabled: f.enabled, default: f.defaultGoal, labels: playbook.goals.labels },
        winSource: f.winSource,
        examples: { brief: f.brief.trim(), places: f.places.trim() },
        guardrails: { maxCostMultiple: Number(f.maxCostMultiple), noWinSpendMultiple: Number(f.noWinSpendMultiple), watchHours: Math.round(Number(f.watchHours)) },
      });
      if (!res.success) toast.error("Couldn't save", res.error);
      else {
        onClose();
        toast.success("Saved", "Pulse will use this across the Ads page.");
        router.refresh();
      }
    });

  return (
    <>
      <StepModalBody>
        <Field label="Kind of business" hint={`Started from ${PRESET_INFO[playbook.preset].label}. Picking another replaces your wording, goals and guardrails.`}>
          <select className={input} value="" disabled={!canEdit || pending} onChange={(e) => e.target.value && onPreset(e.target.value as PresetId)}>
            <option value="">{PRESET_INFO[playbook.preset].label}</option>
            {PRESETS.filter((p) => p !== playbook.preset).map((p) => (
              <option key={p} value={p}>
                Start again from {PRESET_INFO[p].label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Where wins are counted">
          <select value={f.winSource} onChange={(e) => setF({ ...f, winSource: e.target.value as Playbook["winSource"] })} className={input} disabled={!canEdit}>
            {(Object.keys(WIN_SOURCE_LABEL) as Array<Playbook["winSource"]>).map((k) => (
              <option key={k} value={k}>
                {WIN_SOURCE_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="One win is" hint="Sales ads ask Meta to find people who do this.">
          <select value={f.winKind} onChange={(e) => setF({ ...f, winKind: e.target.value as WinKind })} className={input} disabled={!canEdit}>
            {WIN_KINDS.map((k) => (
              <option key={k} value={k}>
                {WIN_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Call one" hint='e.g. "order", "ticket", "signup"'>
            <input value={f.singular} onChange={(e) => setF({ ...f, singular: e.target.value })} className={input} disabled={!canEdit} />
          </Field>
          <Field label="Call many" hint='e.g. "orders", "tickets"'>
            <input value={f.plural} onChange={(e) => setF({ ...f, plural: e.target.value })} className={input} disabled={!canEdit} />
          </Field>
        </div>

        <MoreOptions>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Country" hint={countryName(f.country)}>
              <input value={f.country} onChange={(e) => setF({ ...f, country: e.target.value.toUpperCase().slice(0, 2) })} className={input} disabled={!canEdit} />
            </Field>
            <Field label="Currency" hint={`Blank uses the ad account's (${market.currency} now).`}>
              <input value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase().slice(0, 3) })} placeholder={market.currency} className={input} disabled={!canEdit} />
            </Field>
            <Field label="Timezone" hint={`Blank uses the ad account's (${market.timezone} now).`}>
              <input value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} placeholder={market.timezone} className={input} disabled={!canEdit} />
            </Field>
          </div>
          <Field label="Default goal in New ad">
            <select value={f.defaultGoal} onChange={(e) => setF({ ...f, defaultGoal: e.target.value as LaunchGoal })} className={input} disabled={!canEdit}>
              {f.enabled.map((g) => (
                <option key={g} value={g}>
                  {playbook.goals.labels[g]?.label ?? GOAL_INFO[g].label}
                </option>
              ))}
            </select>
          </Field>
          <div>
            <span className="text-xs font-medium text-foreground">Goals New ad offers</span>
            <div className="mt-1 flex flex-wrap gap-2">
              {LAUNCH_GOALS.map((g) => {
                const on = f.enabled.includes(g);
                return (
                  <button
                    key={g}
                    type="button"
                    onClick={() => toggleGoal(g)}
                    disabled={!canEdit || (on && f.enabled.length === 1)}
                    aria-pressed={on}
                    className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs ${on ? "border-primary-500 bg-primary-50 text-primary-500" : "border-border text-foreground hover:bg-sidebar"} disabled:opacity-60`}
                  >
                    {on && <Check className="size-3" />} {playbook.goals.labels[g]?.label ?? GOAL_INFO[g].label}
                  </button>
                );
              })}
            </div>
          </div>
          <Field label="Example ad brief" hint="Shown as the example in New ad.">
            <input value={f.brief} onChange={(e) => setF({ ...f, brief: e.target.value })} maxLength={200} className={input} disabled={!canEdit} />
          </Field>
          <Field label="Example places" hint="Shown as the example audience in New ad.">
            <input value={f.places} onChange={(e) => setF({ ...f, places: e.target.value })} maxLength={120} className={input} disabled={!canEdit} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Too expensive at" hint="Times your target cost per win. Guardrails act above this.">
              <input inputMode="decimal" value={f.maxCostMultiple} onChange={(e) => setF({ ...f, maxCostMultiple: e.target.value })} className={input} disabled={!canEdit} />
            </Field>
            <Field label="No wins after spending" hint="Times your target cost with no win at all.">
              <input inputMode="decimal" value={f.noWinSpendMultiple} onChange={(e) => setF({ ...f, noWinSpendMultiple: e.target.value })} className={input} disabled={!canEdit} />
            </Field>
            <Field label="Watch new ads for (hours)" hint="24 to 336.">
              <input inputMode="numeric" value={f.watchHours} onChange={(e) => setF({ ...f, watchHours: e.target.value })} className={input} disabled={!canEdit} />
            </Field>
          </div>
        </MoreOptions>
        {!canEdit && <p className="text-xs text-text-muted">Your role can't run ads. Ask the workspace owner.</p>}
      </StepModalBody>
      <StepModalFooter>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} disabled={!canEdit || pending}>
          {pending && <Loader2 className="animate-spin" />} Save
        </Button>
      </StepModalFooter>
    </>
  );
}

/** One line for the step card, e.g. "Delivery and ordering · wins counted by the Meta pixel". */
export function playbookSummary(playbook: Playbook): string {
  const where: Record<Playbook["winSource"], string> = {
    orders_webhook: "wins counted from Pulse orders",
    pixel: "wins counted by the Meta pixel",
    both: "wins counted from Pulse orders and the Meta pixel",
    none: "wins not counted yet",
  };
  return `${PRESET_INFO[playbook.preset].label} · ${where[playbook.winSource]}`;
}
