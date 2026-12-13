import { createClient } from "@/lib/supabase/server";

export interface WhatsappConnectionStatus {
  connected: boolean;
  displayPhone: string | null;
  lastError: string | null;
}

/** Whether this workspace has a WhatsApp Cloud API number connected (whatsapp_accounts). */
export async function getWhatsappConnectionStatus(tenantSlug: string): Promise<WhatsappConnectionStatus> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("whatsapp_accounts")
    .select("status, display_phone, last_error")
    .eq("tenant_slug", tenantSlug)
    .maybeSingle();
  if (!data) return { connected: false, displayPhone: null, lastError: null };
  const row = data as { status: string; display_phone: string | null; last_error: string | null };
  return { connected: row.status === "connected", displayPhone: row.display_phone, lastError: row.last_error };
}
