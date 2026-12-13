// Composer: draft a take in your voice for each platform, then copy it and
// post it yourself. Pulse does not post to social accounts.

import { getCurrentTenant } from "@/lib/auth";
import { listSocialDrafts } from "@/lib/actions/compose";
import { Composer } from "./client";

export const metadata = { title: "Composer" };

export default async function ComposerPage({
  searchParams,
}: {
  searchParams: Promise<{ angle?: string; date?: string }>;
}) {
  const tenant = await getCurrentTenant();
  if (!tenant) return null; // (app)/layout already guarantees a membership
  const [params, initialDrafts] = await Promise.all([searchParams, listSocialDrafts(tenant.slug)]);
  const initialAngle = params.angle ? decodeURIComponent(params.angle) : undefined;
  const initialDate = params.date ?? undefined;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-4 md:py-8">
      <Composer tenantSlug={tenant.slug} initialAngle={initialAngle} initialDate={initialDate} initialDrafts={initialDrafts} />
    </div>
  );
}
