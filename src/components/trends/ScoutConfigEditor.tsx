"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/Toaster";
import { updateScoutConfig } from "@/lib/actions/scout-config";

const COUNTRIES: Array<[string, string]> = [
  ["NG", "Nigeria"],
  ["GH", "Ghana"],
  ["KE", "Kenya"],
  ["ZA", "South Africa"],
  ["EG", "Egypt"],
  ["GB", "United Kingdom"],
  ["US", "United States"],
  ["CA", "Canada"],
  ["AE", "United Arab Emirates"],
  ["IN", "India"],
];

interface Props {
  canEdit: boolean;
  initialEnabled: boolean;
  initialCountry: string;
  initialTopics: string[];
}

export function ScoutConfigEditor({ canEdit, initialEnabled, initialCountry, initialTopics }: Props) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [country, setCountry] = useState(initialCountry);
  const [topics, setTopics] = useState(initialTopics.join("\n"));
  const [isPending, startTransition] = useTransition();
  const options = COUNTRIES.some(([c]) => c === initialCountry) ? COUNTRIES : [[initialCountry, initialCountry] as [string, string], ...COUNTRIES];

  function save() {
    startTransition(async () => {
      const res = await updateScoutConfig({
        enabled,
        country,
        topics: topics.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
      });
      if (!res.success) toast.error("Couldn't save", res.error);
      else toast.success("Trend settings saved", "Tomorrow morning's check uses them.");
    });
  }

  return (
    <div className="space-y-6">
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          disabled={!canEdit || isPending}
          className="mt-1 size-4 accent-primary-500"
        />
        <span>
          <span className="block text-sm font-medium text-foreground">Check trends every morning</span>
          <span className="block text-xs text-text-muted mt-0.5">
            Pulse reads what your country is searching for on Google today, and keeps only what your brand can join.
          </span>
        </span>
      </label>

      <div>
        <Label htmlFor="trend-country">Country to watch</Label>
        <select
          id="trend-country"
          value={country}
          onChange={(e) => setCountry(e.target.value)}
          disabled={!canEdit || isPending}
          className="mt-1.5 w-full max-w-xs rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
        >
          {options.map(([code, name]) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <Label htmlFor="trend-topics">What your brand cares about (one per line)</Label>
        <Textarea
          id="trend-topics"
          value={topics}
          onChange={(e) => setTopics(e.target.value)}
          placeholder={"weekend plans\nfootball\nparties and celebrations"}
          rows={5}
          disabled={!canEdit || isPending}
          className="text-sm"
        />
        <p className="text-xs text-text-muted mt-1.5">
          A hint for judging fit. A trend doesn&apos;t have to mention these words to be kept.
        </p>
      </div>

      {canEdit ? (
        <Button onClick={save} disabled={isPending}>
          {isPending ? "Saving..." : "Save"}
        </Button>
      ) : (
        <p className="text-xs text-text-muted">Only owners and admins can change this.</p>
      )}
    </div>
  );
}
