// Pure: Meta's launch errors (as Composio passes them on) in plain words.
// Tested in tests/unit/ads-launch-errors.test.ts.

/** Meta's "Missing Page permission ... To create posts for Page <id>" refusal. */
export function isMissingPageRole(msg: string): boolean {
  return /missing page permission|create posts for page|advertiser role or higher/i.test(msg);
}

/** The Page id named in a missing-Page-role error, when there is one. */
export function pageIdFromError(msg: string): string | null {
  return /for Page (\d+)/i.exec(msg)?.[1] ?? null;
}

export function pageRoleFix(page: string): string {
  return `Your Meta login has no role on the Facebook Page ${page}. In Meta Business settings, open Pages, pick the Page, then People, and give yourself Full control or at least Ads.`;
}

export function friendlyLaunchError(err: unknown, ctx: { pageName?: string | null; pageId?: string | null } = {}): string {
  const msg = err instanceof Error ? err.message : String(err);
  // Before the generic permissions check: Meta words this one as a permission error too.
  if (isMissingPageRole(msg)) {
    const id = ctx.pageId ?? pageIdFromError(msg);
    const page = ctx.pageName ? (id ? `${ctx.pageName} (${id})` : ctx.pageName) : (id ?? "you picked");
    return pageRoleFix(page);
  }
  if (/Permissions error|not authorized|\(#200\)|code: 200/i.test(msg))
    return `Meta refused for permissions: the connected Meta login can read this ad account but not create ads on it. Reconnect Meta with ads management permission, as an admin or advertiser on the account. (${msg.replace(/^Composio tool \S+ failed: /, "")})`;
  if (/whatsapp/i.test(msg)) return "Meta refused the WhatsApp setup. Link a WhatsApp number to the Facebook Page first.";
  if (/Meta saved a budget/.test(msg)) return `${msg}. The campaign is paused and nothing was spent. Tell the Pulse team so they can fix the budget format.`;
  if (/pixel/i.test(msg)) return "Meta refused the pixel. Check the pixel id in Setup.";
  if (/3858558/.test(msg)) return "Meta says the daily budget is below its minimum for this ad account. Raise it and try again.";
  return msg.replace(/^Composio tool \S+ failed: /, "Meta said: ").slice(0, 300);
}
