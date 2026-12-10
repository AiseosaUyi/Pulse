// Per-tenant switch for the nightly discover-prospects cron:
// tenants.settings.prospectDiscovery.enabled. On unless explicitly false.
// Migration 123 sets it to false for Sippy. Turn back on in the SQL editor:
//   update tenants set settings = jsonb_set(settings, '{prospectDiscovery,enabled}', 'true') where slug = '<slug>';
export function isProspectDiscoveryEnabled(settings: Record<string, unknown> | null | undefined): boolean {
  const cfg = settings?.prospectDiscovery as { enabled?: unknown } | undefined;
  return cfg?.enabled !== false;
}
