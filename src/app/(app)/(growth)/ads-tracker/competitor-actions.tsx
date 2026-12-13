"use client";

import { Swords, ScanSearch } from "lucide-react";
import { useAdsUi } from "./ads-ui";

/** Opens New ad with a brief that answers this competitor. */
export function BeatThisButton({ name, adText, weakSpot }: { name: string; adText?: string | null; weakSpot?: string | null }) {
  const { openWizard, canEdit } = useAdsUi();
  if (!canEdit) return null;
  const brief = adText
    ? `Answer this ${name} ad with a sharper offer for our customers. Their ad says: "${adText.slice(0, 220)}"`
    : `An ad that gives people a clear reason to choose us over ${name}.${weakSpot ? ` Their weak spot: ${weakSpot}.` : ""}`;
  return (
    <button onClick={() => openWizard({ brief })} className="inline-flex items-center gap-1 text-xs font-medium text-primary-500 hover:underline">
      <Swords className="size-3.5" /> Beat this
    </button>
  );
}

/** Sends a competitor's ad text to the critic, to learn why it works. */
export function CritiqueThisButton({ text }: { text: string }) {
  const { openCritic } = useAdsUi();
  return (
    <button onClick={() => openCritic({ primaryText: text })} className="inline-flex items-center gap-1 text-xs font-medium text-text-secondary hover:text-foreground">
      <ScanSearch className="size-3.5" /> Why it works
    </button>
  );
}
