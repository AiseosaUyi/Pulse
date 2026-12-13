import { createAdminClient } from "@/lib/supabase/admin";

export interface AnomalyAlert {
  id: string;
  tenantId: string;
  intelCardId: string;
  competitorName: string;
  platform: string;
  type: "engagement_spike" | "new_platform" | "viral_post";
  message: string;
  multiplier: number;
  dismissed: boolean;
  detectedAt: string;
}

// Cross-brand pattern detection — uses service-role client to bypass RLS
export async function detectAnomalies(tenantSlug: string): Promise<AnomalyAlert[]> {
  const supabaseAdmin = createAdminClient();
  const { data: cards, error } = await supabaseAdmin
    .from("intel_cards")
    .select("*")
    .eq("tenant_id", tenantSlug)
    .order("detected_at", { ascending: false })
    .limit(50);

  if (error || !cards) return [];

  const alerts: AnomalyAlert[] = [];

  for (const card of cards) {
    const vsAvg = card.metrics?.vsAverage;
    if (vsAvg && vsAvg >= 3) {
      alerts.push({
        id: `alert-${card.id}`,
        tenantId: card.tenant_id,
        intelCardId: card.id,
        competitorName: card.competitor_name,
        platform: card.platform,
        type: "engagement_spike",
        message: `${card.competitor_name} posted a ${card.content_type} on ${card.platform} that got ${vsAvg}x their average engagement. This is unusual — worth investigating.`,
        multiplier: vsAvg,
        dismissed: false,
        detectedAt: card.detected_at,
      });
    }

    // Viral post detection (100K+ views)
    if (card.metrics?.views && card.metrics.views >= 100000) {
      // Don't duplicate if already flagged as engagement spike
      if (!alerts.find((a) => a.intelCardId === card.id)) {
        alerts.push({
          id: `alert-viral-${card.id}`,
          tenantId: card.tenant_id,
          intelCardId: card.id,
          competitorName: card.competitor_name,
          platform: card.platform,
          type: "viral_post",
          message: `${card.competitor_name}'s ${card.content_type} on ${card.platform} hit ${(card.metrics.views / 1000).toFixed(0)}K views. Viral content in your space — study what they did differently.`,
          multiplier: vsAvg ?? 0,
          dismissed: false,
          detectedAt: card.detected_at,
        });
      }
    }
  }

  return alerts.sort((a, b) => b.multiplier - a.multiplier);
}
