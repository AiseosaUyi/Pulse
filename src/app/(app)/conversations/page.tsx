import { getCurrentTenant, getCurrentUser } from "@/lib/auth";
import { getEngagementItems, summarize } from "@/lib/services/engagement";
import { listConversations } from "@/lib/services/conversations";
import { ConversationsClient } from "./ConversationsClient";

export const metadata = { title: "Conversations" };

export default async function ConversationsPage() {
  const tenant = await getCurrentTenant();
  if (!tenant) return null;
  const user = await getCurrentUser();

  const [items, conversations] = await Promise.all([
    getEngagementItems(tenant.slug),
    listConversations(tenant.slug),
  ]);

  const summary = summarize(items);

  return (
    <ConversationsClient
      accountType={tenant.accountType}
      inboxItems={items}
      inboxSummary={summary}
      conversations={conversations}
      currentUserId={user?.id ?? ""}
    />
  );
}
