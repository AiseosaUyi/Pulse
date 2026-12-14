import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { requireToolScope, mcpToolResult, mcpToolError, type ToolHandlerExtra } from "@/lib/api/mcp-context";
import { listIntelFeed, listCompetitors } from "@/lib/services/intelligence";
import { listTrendScoutsApi } from "@/lib/services/trends";
import { jsonArg } from "@/lib/mcp/json-arg";
import {
  recordIntelCard,
  recordIntelCardSchema,
  recordTrendItemSchema,
  recordTrends,
  saveBrief,
  saveBriefSchema,
  upsertCompetitor,
  upsertCompetitorSchema,
} from "@/lib/services/intel-writes";

const CONTENT_TYPES = ["reel", "post", "story", "blog", "video", "thread"] as const;
const TREND_PLATFORMS = ["instagram", "tiktok", "twitter", "web"] as const;
const TREND_SOURCES = ["creative_center", "hashtag_scout", "manual", "google_trends"] as const;

export function registerIntelTools(server: McpServer) {
  server.registerTool(
    "pulse_intel_feed",
    {
      title: "List intel feed signals",
      description: "Competitor intel signals, filterable by content type and recency. Read-only, paginated.",
      inputSchema: {
        contentType: z.enum(CONTENT_TYPES).optional(),
        since: z.string().datetime().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.number().int().min(0).optional(),
      },
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "intel:read");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const limit = args.limit ?? 25;
      const offset = args.cursor ?? 0;
      const { data, total } = await listIntelFeed(admin, tenantSlug, {
        contentType: args.contentType,
        since: args.since,
        limit,
        offset,
      });
      const nextOffset = offset + data.length;
      return mcpToolResult({ data, nextCursor: nextOffset < total ? nextOffset : null });
    }
  );

  server.registerTool(
    "pulse_trends",
    {
      title: "List viral/trend signals",
      description:
        "Current viral/trend signals scouted for the tenant's niche: only posts from the last 14 days, one per URL, and (when the workspace set relevance keywords) only on-topic ones. Read-only, paginated.",
      inputSchema: {
        platform: z.enum(TREND_PLATFORMS).optional(),
        source: z.enum(TREND_SOURCES).optional(),
        includeDismissed: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.number().int().min(0).optional(),
      },
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "intel:read");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const limit = args.limit ?? 25;
      const offset = args.cursor ?? 0;
      const { data, total } = await listTrendScoutsApi(admin, tenantSlug, {
        platform: args.platform,
        source: args.source,
        includeDismissed: args.includeDismissed,
        limit,
        offset,
      });
      const nextOffset = offset + data.length;
      return mcpToolResult({ data, nextCursor: nextOffset < total ? nextOffset : null });
    }
  );

  server.registerTool(
    "pulse_competitors",
    {
      title: "List competitors",
      description:
        "The tenant's tracked competitor set. Note: no 'latest deltas' computation exists yet — this returns each competitor's static snapshot (handle, followers, engagement rate, last checked). Read-only.",
      inputSchema: {},
    },
    async (_args: Record<string, never>, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "intel:read");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const data = await listCompetitors(admin, tenantSlug);
      return mcpToolResult({ data });
    }
  );

  server.registerTool(
    "pulse_record_trends",
    {
      title: "Record trend signals",
      description:
        "Save a batch of trend posts found by a research run (1-50 items). Each needs platform, url, title, summary and published_at (ISO). Posts older than 14 days, URLs already stored for this workspace, and posts that miss the workspace's relevance keywords are rejected with a reason; the rest are inserted. Nothing is sent.",
      inputSchema: {
        items: jsonArg(z.array(recordTrendItemSchema).min(1).max(50)),
      },
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "intel:write");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const result = await recordTrends(admin, tenantSlug, args.items);
      return mcpToolResult(result);
    }
  );

  server.registerTool(
    "pulse_record_intel_card",
    {
      title: "Record a competitor intel card",
      description:
        "Add one Intel Feed card for a tracked competitor: a promo, price, post, news item or ad seen at a URL. Give competitor_id or competitor_name (must already be tracked; see pulse_upsert_competitor). published_at must be within 30 days. A URL already recorded returns the existing card (duplicate: true).",
      inputSchema: {
        competitor_id: z.string().uuid().optional(),
        competitor_name: z.string().optional(),
        url: z.string(),
        published_at: z.string(),
        kind: z.enum(["promo", "price", "post", "news", "ad"]),
        summary: z.string(),
        price_ngn: z.number().optional(),
        product: z.string().optional(),
      },
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "intel:write");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const parsed = recordIntelCardSchema.safeParse(args);
      if (!parsed.success) return mcpToolError(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      const result = await recordIntelCard(admin, tenantSlug, parsed.data);
      if (!result.ok) return mcpToolError(result.error);
      return mcpToolResult(result);
    }
  );

  server.registerTool(
    "pulse_upsert_competitor",
    {
      title: "Add or update a competitor",
      description:
        "Create a tracked competitor, or update the one with the same name (case-insensitive): website, instagram_handle, notes, type, active. Never deletes: pass active: false to stop tracking. Changing the Instagram handle keeps the old follower count under `previous` and resets the shown count until the next weekly check.",
      inputSchema: upsertCompetitorSchema.shape,
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "intel:write");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const result = await upsertCompetitor(admin, tenantSlug, args);
      return mcpToolResult(result);
    }
  );

  server.registerTool(
    "pulse_save_brief",
    {
      title: "Save a content brief",
      description:
        "Save a content brief written by the research run as a draft in Content briefs (no AI call). Optionally link the intel card it answers. Drafts only: nothing is published or sent.",
      inputSchema: saveBriefSchema.shape,
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "content:write");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const parsed = saveBriefSchema.safeParse(args);
      if (!parsed.success) return mcpToolError(`Invalid input: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
      const result = await saveBrief(admin, tenantSlug, parsed.data);
      if (!result.ok) return mcpToolError(result.error);
      return mcpToolResult(result);
    }
  );
}
