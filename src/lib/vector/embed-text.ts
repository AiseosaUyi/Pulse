// What a published post's embedding is made from. Pure, no server imports.
//
// body_rich_text is usually a Contentful rich-text document. Stringifying it
// whole sends every nodeType, marks and data key to the embedding model, which
// pushed long posts past the model's 8,192 token input limit and failed the
// publish at "embed". Only the words matter for internal-link similarity.

/** About 6,000 tokens of English: safely under the 8,192 token input limit. */
export const MAX_EMBED_CHARS = 24_000;

/** Collects the text values of a rich-text tree, in reading order. */
function collectText(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out);
    return;
  }
  const n = node as { nodeType?: unknown; value?: unknown; content?: unknown };
  if (n.nodeType === "text" && typeof n.value === "string") out.push(n.value);
  if (n.content) collectText(n.content, out);
}

/** Plain words of a post body (rich-text JSON, its string form, or markdown), capped for the embedding model. */
export function embeddingText(body: unknown): string {
  let source: unknown = body;
  if (typeof body === "string") {
    const trimmed = body.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        source = JSON.parse(trimmed);
      } catch {
        source = body;
      }
    }
  }
  let text: string;
  if (typeof source === "string") {
    text = source;
  } else {
    const parts: string[] = [];
    collectText(source, parts);
    text = parts.join(" ");
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > MAX_EMBED_CHARS ? text.slice(0, MAX_EMBED_CHARS) : text;
}
