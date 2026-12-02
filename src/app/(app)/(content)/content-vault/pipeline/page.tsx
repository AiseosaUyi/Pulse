import { redirect } from "next/navigation";
import {
  listContentItems,
  listContentSections,
  listContentTypes,
  listAssignableMembers,
  ensureDefaultContentSetup,
} from "@/lib/services/content-pipeline";
import { getDriveConnectionStatus } from "@/lib/services/drive-connections";
import { getCurrentTenant } from "@/lib/auth";
import { PipelineClient } from "./_components/PipelineClient";
import type {
  ContentItemFilters,
  ContentItemStatus,
  ContentPlatform,
} from "@/lib/types/content-pipeline";

interface PageProps {
  searchParams: Promise<{
    section?: string;
    status?: string;
    platform?: string;
    type?: string;
    assignee?: string;
    cursor?: string;
    seeded?: string;
  }>;
}

const STATUS_VALUES: ContentItemStatus[] = [
  "not_posted",
  "scheduled",
  "posted",
  "archived",
  "draft",
];

const PLATFORM_VALUES: ContentPlatform[] = [
  "instagram",
  "tiktok",
  "linkedin",
  "x",
  "facebook",
  "whatsapp",
  "email",
];

export default async function PipelinePage({ searchParams }: PageProps) {
  const params = await searchParams;
  const tenant = await getCurrentTenant();
  if (!tenant) redirect("/signup?step=company");

  // getCurrentTenant() already validated the tenant cookie against the
  // user's memberships, so use its slug (not the raw cookie).
  const tenantSlug = tenant.slug;

  // Media is stored in Cloudflare R2, so Drive is optional: it only
  // powers "Import from Drive". Seed default sections on first visit.
  const [sections, types, members, driveStatus] = await Promise.all([
    listContentSections(tenantSlug),
    listContentTypes(tenantSlug),
    listAssignableMembers(tenantSlug),
    getDriveConnectionStatus(tenantSlug),
  ]);

  if (sections.length === 0) {
    // Seed, then reload once. Re-reading in this same request would hit
    // Next's per-request fetch memoization and still see zero rows.
    if (params.seeded) {
      throw new Error("Couldn't set up content sections for this workspace");
    }
    await ensureDefaultContentSetup(tenantSlug);
    redirect("/content-vault/pipeline?seeded=1");
  }

  const sectionSlug = params.section ?? sections[0].slug;

  const filters: ContentItemFilters = {
    sectionSlug,
    status: STATUS_VALUES.includes(params.status as ContentItemStatus)
      ? (params.status as ContentItemStatus)
      : undefined,
    platform: PLATFORM_VALUES.includes(params.platform as ContentPlatform)
      ? (params.platform as ContentPlatform)
      : undefined,
    contentTypeSlug: params.type,
    assignedTo: params.assignee,
    limit: 50,
  };
  if (params.cursor) {
    const [createdAt, id] = params.cursor.split("|");
    if (createdAt && id) filters.cursor = { createdAt, id };
  }

  const { items, nextCursor } = await listContentItems(tenantSlug, filters);

  return (
    <PipelineClient
      tenantSlug={tenantSlug}
      sections={sections}
      contentTypes={types}
      members={members}
      driveConnected={driveStatus.connected}
      activeSectionSlug={sectionSlug}
      filters={filters}
      items={items}
      nextCursor={nextCursor}
    />
  );
}
