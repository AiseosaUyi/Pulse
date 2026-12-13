import { getCurrentTenant } from "@/lib/auth";
import { TrendingUp } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { ScoutConfigEditor } from "@/components/trends/ScoutConfigEditor";
import { readTrendConfig } from "@/lib/trends/config";
import { SettingsPageHeading } from "../_shared";

export default async function TrendScoutsPage() {
  const currentTenant = await getCurrentTenant();
  const tenantSlug = currentTenant?.slug ?? "";

  const supabase = await createClient();
  const { data: tenant } = await supabase.from("tenants").select("name, settings").eq("slug", tenantSlug).single();
  const cfg = readTrendConfig((tenant?.settings as Record<string, unknown> | null) ?? {});
  const canEdit = currentTenant?.role === "owner" || currentTenant?.role === "admin";

  return (
    <div className="max-w-[760px] space-y-6">
      <SettingsPageHeading
        icon={TrendingUp}
        title="Trends"
        subtitle={`Each morning Pulse checks what people are searching for and keeps the trends ${tenant?.name ?? "your brand"} can join, each with an idea. They show on Competitor intel, under Trends.`}
      />

      <section className="bg-card border border-border rounded-2xl p-6">
        <ScoutConfigEditor
          canEdit={canEdit}
          initialEnabled={cfg.enabled}
          initialCountry={cfg.country}
          initialTopics={cfg.topics}
        />
      </section>
    </div>
  );
}
