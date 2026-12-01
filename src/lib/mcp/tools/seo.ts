import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { requireToolScope, mcpToolError, mcpToolResult, type ToolHandlerExtra } from "@/lib/api/mcp-context";
import {
  listSeoRecommendations,
  listKeywordRankingsApi,
  getTopicalMapApi,
  upsertKeywordRankingApi,
  deleteKeywordRankingApi,
} from "@/lib/services/seo";

const REC_STATUSES = ["surfaced", "applied", "dismissed", "snoozed"] as const;

export function registerSeoTools(server: McpServer) {
  server.registerTool(
    "pulse_seo_recommendations",
    {
      title: "List SEO recommendations",
      description: "Open SEO recommendations ranked by score (default status=surfaced). Read-only, paginated.",
      inputSchema: {
        status: z.enum(REC_STATUSES).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.number().int().min(0).optional(),
      },
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "seo:read");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const limit = args.limit ?? 25;
      const offset = args.cursor ?? 0;
      const { data, total } = await listSeoRecommendations(admin, tenantSlug, {
        status: args.status,
        limit,
        offset,
      });
      const nextOffset = offset + data.length;
      return mcpToolResult({ data, nextCursor: nextOffset < total ? nextOffset : null });
    }
  );

  server.registerTool(
    "pulse_seo_ranks",
    {
      title: "List tracked keyword ranks",
      description: "Current tracked-keyword rankings. Read-only, paginated.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.number().int().min(0).optional(),
      },
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "seo:read");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const limit = args.limit ?? 25;
      const offset = args.cursor ?? 0;
      const { data, total } = await listKeywordRankingsApi(admin, tenantSlug, { limit, offset });
      const nextOffset = offset + data.length;
      return mcpToolResult({ data, nextCursor: nextOffset < total ? nextOffset : null });
    }
  );

  server.registerTool(
    "pulse_seo_topical_map",
    {
      title: "Get the latest topical map",
      description:
        "The tenant's latest generated topical map (pre-stored, no LLM call). Read-only.",
      inputSchema: {},
    },
    async (_args: Record<string, never>, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "seo:read");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const map = await getTopicalMapApi(admin, tenantSlug);
      if (!map) return mcpToolError("No topical map generated yet for this tenant");
      return mcpToolResult(map);
    }
  );
  server.registerTool(
    "pulse_upsert_seo_keyword",
    {
      title: "Track an SEO keyword",
      description:
        "Add a keyword to rank tracking, or update its target URL/volume/difficulty/notes if already tracked (matched by exact keyword). Mutates data.",
      inputSchema: {
        keyword: z.string().trim().min(1).max(200),
        url: z.string().trim().min(1).max(500),
        volume: z.number().int().min(0).optional(),
        difficulty: z.enum(["easy", "medium", "hard"]).optional(),
        notes: z.string().max(1000).optional(),
      },
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "seo:write");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const result = await upsertKeywordRankingApi(admin, tenantSlug, args);
      if (!result.ok) return mcpToolError(result.error);
      return mcpToolResult(result.data);
    }
  );

  server.registerTool(
    "pulse_delete_seo_keyword",
    {
      title: "Stop tracking an SEO keyword",
      description: "Remove a tracked keyword by id (from pulse_seo_ranks). Mutates data.",
      inputSchema: {
        id: z.string().uuid(),
      },
    },
    async (args, extra: ToolHandlerExtra) => {
      const gate = requireToolScope(extra, "seo:write");
      if (!gate.ok) return gate.error;
      const { tenantSlug, admin } = gate.context;
      const result = await deleteKeywordRankingApi(admin, tenantSlug, args.id);
      if (!result.ok) return mcpToolError(result.error);
      return mcpToolResult({ deleted: true });
    }
  );
}
