"use client";

// One place for "what does this mean" and "what do good advertisers do", so
// tips are not scattered across tooltips the founder never hovers.

import { BookOpen, X } from "lucide-react";
import { Dialog } from "@/components/ui/Dialog";
import { money } from "@/lib/ads/metrics";
import { useAdsUi } from "./ads-ui";

const terms = (win: string): Array<[string, string]> => [
  ["Result", `What the campaign was set up to get: a site visit, a chat or a ${win}. Each campaign is judged on its own result.`],
  ["Cost per result", "Spend divided by results. The one number to watch. Lower is better."],
  ["Link click rate (CTR)", "Out of everyone who saw the ad, the share who tapped the link. 1% or more is healthy. Above 8% usually means accidental taps."],
  ["Landing rate", "Out of those taps, the share whose page actually loaded. Under 50% means slow pages or accidental taps."],
  ["Frequency", "How many times one person saw the ad on average. Above 3 the ad is getting tired."],
  ["Return on ad spend", "Money made from the ad divided by what it cost. Needs the Meta pixel or orders in Pulse."],
];

const RULES: Array<[string, string]> = [
  ["Give a new ad 3 days", "Meta is still learning who to show it to. Editing it in that time restarts the learning."],
  ["Raise budgets slowly", "Up to 20% at a time on a winner, then wait 2 days. Big jumps reset learning. Pulse caps a single change at 50%."],
  ["Test 2 or 3 ads, not 10", "At a small budget, 10 ads each get too little money to show a winner."],
  ["Change the first line first", "The first line and the picture decide most of the result. Keep the first line under 125 characters."],
  ["Use real photos", "Your products, your team, real customers. They beat stock photos almost every time."],
  ["Keep to Facebook and Instagram", "Pulse leaves out Audience Network, where most accidental taps come from."],
  ["Pause on cost, not on feel", "Wait for a cost per result well above your target for 3 days before you pause. One bad day is noise."],
];

export function HelpPanel({ targetCost, currency }: { targetCost: number | null; currency: string }) {
  const { helpOpen, setHelpOpen, openTab, playbook } = useAdsUi();
  return (
    <Dialog open={helpOpen} onClose={() => setHelpOpen(false)} size="lg">
      <div className="flex items-center justify-between border-b border-border/50 px-5 py-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          <BookOpen className="size-4 text-primary-500" /> How to run ads from this page
        </h2>
        <button onClick={() => setHelpOpen(false)} className="p-1.5 rounded-md text-text-muted hover:text-foreground" aria-label="Close">
          <X className="size-4" />
        </button>
      </div>
      <div className="overflow-y-auto px-5 py-4 space-y-5 text-sm">
        <ol className="space-y-1.5 text-text-secondary">
          <li>
            <span className="font-semibold text-foreground">1. Do today&apos;s moves.</span> The card at the top lists the few things worth doing now, each with a button that does it.
          </li>
          <li>
            <span className="font-semibold text-foreground">2. Check one number.</span> Cost per result, against your target
            {targetCost ? ` of ${money(targetCost, currency)}` : ""}.{" "}
            {!targetCost && (
              <button
                className="font-medium text-primary-500 hover:underline"
                onClick={() => {
                  setHelpOpen(false);
                  openTab("setup", "target");
                }}
              >
                Set your target
              </button>
            )}
          </li>
          <li>
            <span className="font-semibold text-foreground">3. Act on campaigns.</span> Pause, resume or change a budget right in the table. Every change is logged and can be undone.
          </li>
          <li>
            <span className="font-semibold text-foreground">4. Launch.</span> New ad builds a full campaign on Meta, paused, so you check the preview before a naira is spent.
          </li>
        </ol>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">What the numbers mean</h3>
          <dl className="mt-2 divide-y divide-border/40">
            {terms(playbook.win.singular).map(([t, d]) => (
              <div key={t} className="grid gap-1 py-2 sm:grid-cols-[160px_1fr]">
                <dt className="font-medium text-foreground">{t}</dt>
                <dd className="text-text-secondary">{d}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">What good advertisers do</h3>
          <ul className="mt-2 space-y-2">
            {RULES.map(([t, d]) => (
              <li key={t}>
                <p className="font-medium text-foreground">{t}</p>
                <p className="text-text-secondary">{d}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Dialog>
  );
}
