"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, CheckCircle2, ExternalLink, ImagePlus, Loader2, Sparkles, X } from "lucide-react";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/Toaster";
import { createAdImageUpload, getLaunchReadinessAction, launchAdAction, type LaunchReadiness, previewLaunchAction, turnOnLaunchAction, writeAdCopyAction } from "@/lib/actions/ads-control";
import { CTA_LABEL, CTA_OPTIONS, dailyBudgetProblem, GOAL_INFO, HEADLINE_MAX, PRIMARY_TEXT_VISIBLE, suggestedDailyBudget, type CtaOption, type LaunchGoal } from "@/lib/ads/launch-plan";
import { money } from "@/lib/ads/metrics";
import { countryName } from "@/lib/ads/market";
import { goalCards } from "@/lib/ads/playbook";
import type { AdCopyOption } from "@/lib/ai/ads-coach";
import type { AdsProfile } from "@/lib/ads/profile";
import { useAdsUi, type WizardPrefill } from "./ads-ui";

interface Account {
  id: string;
  name: string;
  hasPixel: boolean;
  externalId: string;
}

const STEPS = ["Goal", "Ad", "Audience & budget", "Review"] as const;
const inputCls = "mt-1 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground placeholder:text-text-muted";

interface WizardProps {
  accounts: Account[];
  profile: AdsProfile;
  targetCost: number | null;
  currency: string;
  pageName: string;
  /** Country, currency and timezone in use for this tenant. */
  market: { country: string; currency: string; timezone: string };
}

/** Mounted fresh every time it opens, so the form always starts from the prefill. */
export function NewAdWizard(props: WizardProps) {
  const { wizard } = useAdsUi();
  if (!wizard) return null;
  return <WizardBody key={wizard.nonce ?? 0} prefill={wizard} {...props} />;
}

function WizardBody({ accounts, profile, targetCost, currency, pageName, market, prefill }: WizardProps & { prefill: WizardPrefill }) {
  const { closeWizard, openTab, playbook } = useAdsUi();
  const place = countryName(market.country);
  const cards = goalCards(playbook, GOAL_INFO);
  const router = useRouter();
  const open = true;

  const [step, setStep] = useState(prefill.brief || prefill.primaryText ? 1 : 0);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const account = accounts.find((a) => a.id === accountId);
  const goalUsable = (g: LaunchGoal) => !GOAL_INFO[g].soon && !(GOAL_INFO[g].needsPixel && !account?.hasPixel);
  const [goal, setGoal] = useState<LaunchGoal>(() =>
    goalUsable(playbook.goals.default) ? playbook.goals.default : (cards.find((c) => goalUsable(c.goal))?.goal ?? "traffic")
  );
  const [brief, setBrief] = useState(prefill.brief ?? "");
  const [primaryText, setPrimaryText] = useState(prefill.primaryText ?? "");
  const [headline, setHeadline] = useState(prefill.headline ?? "");
  const [description, setDescription] = useState("");
  const [cta, setCta] = useState<CtaOption>("SHOP_NOW");
  const [link, setLink] = useState(profile.defaultLandingUrl ?? "");
  const [image, setImage] = useState<{ key: string; preview: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [cities, setCities] = useState(profile.cities.join(", "));
  const [ageMin, setAgeMin] = useState(profile.ageMin);
  const [ageMax, setAgeMax] = useState(profile.ageMax);
  const [budgetText, setBudgetText] = useState(() => {
    const v = suggestedDailyBudget(targetCost, null, profile.monthlyBudget);
    return v ? String(v) : "";
  });
  const budget = Number(budgetText) || 0;
  const [endDate, setEndDate] = useState("");
  const [name, setName] = useState(() => `Pulse · ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`);
  const [options, setOptions] = useState<AdCopyOption[] | null>(null);
  const [writing, startWriting] = useTransition();
  const [launching, startLaunch] = useTransition();
  const [launchId, setLaunchId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ launchId: string; campaignId?: string } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Ask Meta up front whether this login can create ads on the account, so a
  // view-only role or a missing card shows here, not after four steps.
  // Results are keyed by account, so a late answer is never stale: each account
  // is asked once, and "checking" is simply "no answer yet".
  const [readiness, setReadiness] = useState<Record<string, LaunchReadiness>>({});
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!accountId || asked.current.has(accountId)) return;
    asked.current.add(accountId);
    const failOpen: LaunchReadiness = { ready: true, blockers: [] };
    // Fail open after 15s: a slow Meta answer must never stall the wizard.
    const timeout = new Promise<{ success: false }>((resolve) => setTimeout(() => resolve({ success: false }), 15_000));
    Promise.race([getLaunchReadinessAction(accountId), timeout])
      .then((res) => setReadiness((r) => ({ ...r, [accountId]: res.success ? res.readiness : failOpen })))
      .catch(() => setReadiness((r) => ({ ...r, [accountId]: failOpen })));
  }, [accountId]);
  const ready = (accountId ? (readiness[accountId] ?? "checking") : undefined) as LaunchReadiness | "checking" | undefined;
  const blocked = !!ready && ready !== "checking" && !ready.ready;
  // Meta's own minimum for this account. Unknown never blocks.
  const minDaily = ready && ready !== "checking" ? (ready.minDailyBudget ?? null) : null;
  const budgetProblem = dailyBudgetProblem(budget, minDaily, (n) => money(n, currency));

  const noPage = !profile.defaultPageId;
  const firstLine = primaryText.split("\n")[0] ?? "";
  const checks = [
    { ok: !!image, label: "Has an image" },
    { ok: primaryText.length > 0 && firstLine.length <= PRIMARY_TEXT_VISIBLE, label: `First line fits before "See more" (${firstLine.length}/${PRIMARY_TEXT_VISIBLE})`, soft: primaryText.length > 0 },
    { ok: goal === "messages" || /^https:\/\//.test(link), label: "Link starts with https://" },
  ];
  const stepValid = [
    !!account && !(GOAL_INFO[goal].needsPixel && !account.hasPixel) && !blocked,
    checks.every((c) => c.ok || ("soft" in c && c.soft)),
    !budgetProblem && ageMin <= ageMax,
    !blocked,
  ];
  const weekly = targetCost ? Math.round((budget * 7) / targetCost) : null;

  const upload = async (file: File) => {
    setUploading(true);
    setError(null);
    const res = await createAdImageUpload({ contentType: file.type, size: file.size });
    if (!res.success) {
      setUploading(false);
      return setError(res.error);
    }
    const put = await fetch(res.url, { method: "PUT", body: file, headers: { "Content-Type": file.type } }).catch(() => null);
    setUploading(false);
    if (!put || !put.ok) return setError("The image didn't upload. Check your connection and try again.");
    setImage({ key: res.key, preview: URL.createObjectURL(file) });
  };

  const write = () =>
    startWriting(async () => {
      setError(null);
      const res = await writeAdCopyAction({ goal, brief, cities: cities.split(",").map((s) => s.trim()).filter(Boolean) });
      if (!res.success) setError(res.error);
      else setOptions(res.options);
    });

  const launch = () =>
    startLaunch(async () => {
      setError(null);
      if (!image) return;
      const res = await launchAdAction({
        adAccountId: accountId,
        goal,
        name: name.trim() || "Pulse ad",
        primaryText,
        headline,
        description: description.trim() || null,
        cta,
        link: goal === "messages" ? null : link.trim(),
        imageKey: image.key,
        pageId: profile.defaultPageId ?? "",
        cities: cities.split(",").map((s) => s.trim()).filter(Boolean),
        ageMin,
        ageMax,
        dailyBudget: budget,
        endDate: endDate || null,
        launchId,
      });
      if (!res.success) {
        if ("launchId" in res && res.launchId) setLaunchId(res.launchId);
        return setError(res.error);
      }
      setDone({ launchId: res.launchId, campaignId: res.steps.campaignId });
      router.refresh();
      const p = await previewLaunchAction(res.launchId);
      if (p.success) setPreview(p.html);
    });

  const turnOn = () =>
    startLaunch(async () => {
      if (!done) return;
      const res = await turnOnLaunchAction(done.launchId);
      if (!res.success) return setError(res.error);
      toast.success("Your ad is live", "Meta reviews new ads, usually within a few hours.");
      router.refresh();
      closeWizard();
    });

  return (
    <Dialog open={open} onClose={closeWizard} locked={launching || uploading} size="lg" className="md:max-w-4xl!">
      <div className="flex items-center justify-between border-b border-border/50 px-5 py-3">
        <div>
          <h2 className="text-base font-semibold text-foreground">{done ? "Your ad is ready" : "New ad"}</h2>
          {!done && (
            <ol className="mt-1 flex gap-3 text-[11px]">
              {STEPS.map((s, i) => (
                <li key={s} className={i === step ? "font-semibold text-primary-500" : i < step ? "text-foreground" : "text-text-muted"}>
                  {i + 1}. {s}
                </li>
              ))}
            </ol>
          )}
        </div>
        <button onClick={closeWizard} disabled={launching} className="p-1.5 rounded-md text-text-muted hover:text-foreground" aria-label="Close">
          <X className="size-4" />
        </button>
      </div>

      <div className="grid flex-1 overflow-y-auto md:grid-cols-[1fr_300px]">
        <div className="p-5 space-y-4">
          {blocked && !done && <ReadinessNote state={ready} />}
          {noPage && !done && (
            <div className="rounded-lg bg-status-yellow/10 p-3 text-xs text-foreground">
              Pick the Facebook Page your ads run from first.{" "}
              <button
                className="font-medium text-primary-500 hover:underline"
                onClick={() => {
                  closeWizard();
                  openTab("setup", "page");
                }}
              >
                Pick a Page
              </button>
            </div>
          )}

          {done ? (
            <div className="space-y-3">
              <p className="inline-flex items-center gap-2 text-sm text-status-green">
                <Check className="size-4" /> Created on Meta, paused. Nothing is spending yet.
              </p>
              <p className="text-sm text-text-secondary">Check the preview, then turn it on. Meta reviews new ads before they run, usually within a few hours.</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={turnOn} disabled={launching}>
                  {launching && <Loader2 className="animate-spin" />} Turn it on ({money(budget, currency)} a day)
                </Button>
                {done.campaignId && account && (
                  <Button asChild variant="tertiary">
                    <a href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${account.externalId.replace(/^act_/, "")}&selected_campaign_ids=${done.campaignId}`} target="_blank" rel="noreferrer">
                      Open in Ads Manager <ExternalLink />
                    </a>
                  </Button>
                )}
                <Button variant="ghost" onClick={closeWizard}>
                  Keep it paused
                </Button>
              </div>
            </div>
          ) : step === 0 ? (
            <>
              {accounts.length > 1 && (
                <label className="block">
                  <span className="text-xs font-medium text-foreground">Ad account</span>
                  <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputCls}>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!blocked && <ReadinessNote state={ready} />}
              <p className="text-sm font-medium text-foreground">What should this ad get you?</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {cards.map(({ goal: g, label, line }) => {
                  const info = GOAL_INFO[g];
                  const blocked = !goalUsable(g);
                  return (
                    <button
                      key={g}
                      onClick={() => !blocked && setGoal(g)}
                      disabled={blocked}
                      className={`rounded-xl border p-3 text-left transition-colors disabled:opacity-50 ${goal === g ? "border-primary-500 bg-primary-50" : "border-border hover:bg-sidebar/50"}`}
                    >
                      <p className="text-sm font-semibold text-foreground">{label}</p>
                      <p className="text-xs text-text-secondary mt-0.5">{line}</p>
                      {info.soon ? (
                        <p className="text-[11px] text-text-muted mt-1">Soon. Make WhatsApp ads in Meta Ads Manager for now.</p>
                      ) : (
                        blocked && <p className="text-[11px] text-status-red mt-1">Connect the pixel in Setup to use this.</p>
                      )}
                    </button>
                  );
                })}
              </div>
              {!account?.hasPixel && (
                <p className="text-xs text-text-muted">
                  Tip: without the pixel, <b>Site visits</b> is the honest choice. Meta will find people who actually load your page, not just tap.
                </p>
              )}
            </>
          ) : step === 1 ? (
            <>
              <div className="rounded-xl border border-dashed border-border p-3">
                <label className="block">
                  <span className="text-xs font-medium text-foreground">What is this ad about?</span>
                  <textarea value={brief} onChange={(e) => setBrief(e.target.value)} rows={2} placeholder={playbook.examples.brief ? `e.g. ${playbook.examples.brief}` : "e.g. What you sell, who it is for and why now"} className={inputCls} />
                </label>
                <Button size="xs" variant="outline" className="mt-2" onClick={write} disabled={writing}>
                  {writing ? <Loader2 className="animate-spin" /> : <Sparkles />} Write it for me
                </Button>
                {options && (
                  <ul className="mt-3 grid gap-2">
                    {options.map((o) => (
                      <li key={o.angle}>
                        <button
                          onClick={() => {
                            setPrimaryText(o.primaryText);
                            setHeadline(o.headline);
                            setDescription(o.description ?? "");
                          }}
                          className="w-full rounded-lg border border-border p-2.5 text-left hover:border-primary-500 hover:bg-primary-50"
                        >
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-primary-500">{o.angle}</p>
                          <p className="text-xs text-foreground mt-0.5 line-clamp-2">{o.primaryText}</p>
                          <p className="text-xs font-medium text-foreground mt-0.5">{o.headline}</p>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <span className="text-xs font-medium text-foreground">Image</span>
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
                <button
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                  className="mt-1 flex w-full items-center gap-3 rounded-lg border border-border p-2.5 text-left hover:bg-sidebar/50"
                >
                  {image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={image.preview} alt="" className="size-12 rounded-md object-cover" />
                  ) : (
                    <span className="grid size-12 place-items-center rounded-md bg-sidebar">{uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4 text-text-muted" />}</span>
                  )}
                  <span className="text-xs text-text-secondary">{image ? "Change image" : "Upload a square or 4:5 image. Real product photos beat stock images."}</span>
                </button>
              </div>

              <label className="block">
                <span className="text-xs font-medium text-foreground">Main text</span>
                <textarea value={primaryText} onChange={(e) => setPrimaryText(e.target.value)} rows={4} className={inputCls} placeholder="Open with a moment, a number or a question" />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs font-medium text-foreground">Headline (preview only)</span>
                  <input value={headline} onChange={(e) => setHeadline(e.target.value)} maxLength={HEADLINE_MAX * 2} className={inputCls} />
                  <span className="text-[11px] text-text-muted">Meta shows your link&apos;s page title here. Pulse can&apos;t set it yet.</span>
                </label>
                {goal !== "messages" && (
                  <label className="block">
                    <span className="text-xs font-medium text-foreground">Button</span>
                    <select value={cta} onChange={(e) => setCta(e.target.value as typeof cta)} className={inputCls}>
                      {CTA_OPTIONS.map((c) => (
                        <option key={c} value={c}>
                          {CTA_LABEL[c]}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {goal !== "messages" && (
                <label className="block">
                  <span className="text-xs font-medium text-foreground">Link</span>
                  <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" className={inputCls} />
                </label>
              )}
              <ul className="space-y-1">
                {checks.map((c) => (
                  <li key={c.label} className={`flex items-center gap-1.5 text-xs ${c.ok ? "text-status-green" : "soft" in c && c.soft ? "text-status-yellow" : "text-text-muted"}`}>
                    <Check className={`size-3.5 ${c.ok ? "" : "opacity-30"}`} /> {c.label}
                  </li>
                ))}
              </ul>
            </>
          ) : step === 2 ? (
            <>
              <label className="block">
                <span className="text-xs font-medium text-foreground">Where</span>
                <input value={cities} onChange={(e) => setCities(e.target.value)} placeholder={`${playbook.examples.places ? `${playbook.examples.places}. ` : ""}Leave empty for all of ${place}`} className={inputCls} />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-medium text-foreground">Age from</span>
                  <input type="number" min={18} max={65} value={ageMin} onChange={(e) => setAgeMin(Number(e.target.value))} className={inputCls} />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-foreground">Age to</span>
                  <input type="number" min={18} max={65} value={ageMax} onChange={(e) => setAgeMax(Number(e.target.value))} className={inputCls} />
                </label>
              </div>
              <p className="text-xs text-text-muted">{ageMax === 65 ? "Advantage+ audience is on: Meta treats these as a starting point and finds more people like your customers." : "Meta shows the ad only to these ages. Set the top age to 65 to let Advantage+ audience find more people like your customers."} Ads run on Facebook and Instagram only, never Audience Network, which brings accidental clicks.</p>
              <label className="block">
                <span className="text-xs font-medium text-foreground">Daily budget ({currency})</span>
                <input
                  type="number"
                  min={minDaily ?? 0}
                  step="any"
                  value={budgetText}
                  onChange={(e) => setBudgetText(e.target.value)}
                  placeholder={minDaily ? `At least ${minDaily}` : "Amount per day"}
                  className={inputCls}
                />
                {budgetText && budgetProblem && <span className="mt-1 block text-[11px] text-status-red">{budgetProblem}</span>}
                <span className="mt-1 block text-[11px] text-text-muted">
                  {weekly != null
                    ? `At your ${money(targetCost ?? 0, currency)} target this buys about ${weekly} ${playbook.win.plural} a week. Meta learns best with 2 or more a day.`
                    : `Start with at least 2 times what you would pay for one ${playbook.win.singular}, so Meta has room to learn.`}
                  {minDaily ? ` Meta's minimum on this account is ${money(minDaily, currency)} a day.` : ""}
                </span>
              </label>
              <label className="block">
                <span className="text-xs font-medium text-foreground">End date (optional)</span>
                <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className={inputCls} />
              </label>
            </>
          ) : (
            <>
              <label className="block">
                <span className="text-xs font-medium text-foreground">Campaign name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
              </label>
              <dl className="grid grid-cols-2 gap-2 rounded-xl bg-sidebar/40 p-3 text-xs">
                <dt className="text-text-muted">Goal</dt>
                <dd className="text-foreground">{cards.find((c) => c.goal === goal)?.label ?? GOAL_INFO[goal].label}</dd>
                <dt className="text-text-muted">Where</dt>
                <dd className="text-foreground">{cities || `All of ${place}`}</dd>
                <dt className="text-text-muted">Who</dt>
                <dd className="text-foreground">
                  Age {ageMin} to {ageMax}, Advantage+ {ageMax === 65 ? "on" : "off"}
                </dd>
                <dt className="text-text-muted">Budget</dt>
                <dd className="text-foreground">
                  {money(budget, currency)} a day{endDate ? `, until ${endDate}` : ", no end date"}
                </dd>
              </dl>
              <p className="text-xs text-text-secondary">Pulse creates this on Meta paused. You check the preview and turn it on yourself.</p>
            </>
          )}

          {error && <p className="rounded-lg bg-status-red/10 p-2.5 text-xs text-status-red">{error}</p>}
        </div>

        {/* Live preview */}
        <aside className="border-t md:border-t-0 md:border-l border-border/50 bg-sidebar/30 p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-text-muted mb-2">{preview ? "Meta preview" : "Preview"}</p>
          {preview ? (
            <div className="overflow-hidden rounded-lg bg-white [&_iframe]:h-[460px] [&_iframe]:w-full" dangerouslySetInnerHTML={{ __html: sanitizePreview(preview) }} />
          ) : (
            <div className="overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-sm">
              <div className="flex items-center gap-2 p-2.5">
                <span className="size-7 rounded-full bg-primary-500/80" />
                <div>
                  <p className="text-xs font-semibold">{pageName}</p>
                  <p className="text-[10px] text-text-muted">Sponsored</p>
                </div>
              </div>
              <p className="px-2.5 pb-2 text-xs whitespace-pre-line">
                {primaryText ? (primaryText.length > PRIMARY_TEXT_VISIBLE ? `${primaryText.slice(0, PRIMARY_TEXT_VISIBLE)}... See more` : primaryText) : <span className="text-text-muted">Your main text shows here</span>}
              </p>
              <div className="aspect-square bg-sidebar grid place-items-center">
                {image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={image.preview} alt="" className="size-full object-cover" />
                ) : (
                  <ImagePlus className="size-6 text-text-muted" />
                )}
              </div>
              <div className="flex items-center justify-between gap-2 bg-sidebar/60 p-2.5">
                <p className="text-xs font-semibold line-clamp-2">{headline || "Your headline"}</p>
                <span className="shrink-0 rounded-md bg-border/60 px-2 py-1 text-[11px] font-semibold">{goal === "messages" ? "Send message" : CTA_LABEL[cta]}</span>
              </div>
            </div>
          )}
        </aside>
      </div>

      {!done && (
        <div className="flex items-center justify-between gap-2 border-t border-border/50 px-5 py-3">
          <Button variant="ghost" size="sm" onClick={() => (step === 0 ? closeWizard() : setStep(step - 1))} disabled={launching}>
            {step === 0 ? "Cancel" : "Back"}
          </Button>
          {step < 3 ? (
            <Button size="sm" onClick={() => setStep(step + 1)} disabled={!stepValid[step] || noPage}>
              Next
            </Button>
          ) : (
            <Button size="sm" onClick={launch} disabled={launching || noPage || !image || blocked}>
              {launching && <Loader2 className="animate-spin" />} {launchId ? "Try again" : "Create paused ad"}
            </Button>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** Meta's preview is an <iframe> pointing at facebook.com. Keep only that iframe. */
function sanitizePreview(html: string): string {
  const m = /<iframe[^>]*src="(https:\/\/www\.facebook\.com\/ads\/api\/preview_iframe\.php\?[^"]+)"/i.exec(html);
  return m ? `<iframe src="${m[1]}" scrolling="yes" style="border:none"></iframe>` : "";
}

function ReadinessNote({ state }: { state: LaunchReadiness | "checking" | undefined }) {
  if (!state || state === "checking") {
    return (
      <p className="flex items-center gap-1.5 text-xs text-text-muted">
        <Loader2 className="size-3.5 animate-spin" /> Checking this account can run new ads...
      </p>
    );
  }
  if (state.ready) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-status-green">
        <CheckCircle2 className="size-3.5" /> Ready to launch on this account
      </p>
    );
  }
  return (
    <div className="space-y-2 rounded-lg border border-status-red/30 bg-status-red/5 p-3">
      {state.blockers.map((b) => (
        <div key={b.title} className="text-xs">
          <p className="flex items-center gap-1.5 font-semibold text-foreground">
            <AlertTriangle className="size-3.5 text-status-red" /> {b.title}
          </p>
          <p className="mt-0.5 text-text-secondary">{b.fix}</p>
          {b.href && (
            <a href={b.href} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 font-medium text-primary-500 hover:underline">
              Fix it in Meta <ExternalLink className="size-3" />
            </a>
          )}
        </div>
      ))}
      <p className="text-[11px] text-text-muted">Pick another account in step 1 (Goal), or fix this in Meta and try again.</p>
    </div>
  );
}
