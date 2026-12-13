"use client";

import { EmptyState } from "@/components/ui/EmptyState";
import { ConversationsInbox } from "@/components/conversations/ConversationsInbox";
import { AddEngagementButton } from "@/app/(app)/(social)/engagement/client";
import type { AccountType } from "@/lib/auth";
import type { EngagementItem, EngagementSummary } from "@/lib/types/engagement";
import type { ConversationSummary } from "@/lib/types/conversations";

interface Props {
  accountType: AccountType;
  inboxItems: EngagementItem[];
  inboxSummary: EngagementSummary;
  conversations: ConversationSummary[];
  currentUserId: string;
}

export function ConversationsClient({
  accountType,
  inboxItems,
  inboxSummary,
  conversations,
  currentUserId,
}: Props) {
  return (
    <div className="p-4 md:p-8 max-w-[1200px]">
      <div className="flex items-start justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Conversations</h1>
          <p className="text-text-secondary text-sm mt-0.5">
            Every comment, DM and message from your audience, in one inbox.
          </p>
        </div>
        <AddEngagementButton />
      </div>

      {inboxItems.length === 0 && accountType === "individual" ? (
        <EmptyState
          illustration="inbox"
          title="No messages yet"
          description="Connect Instagram or WhatsApp in Integrations to bring comments, DMs and customer messages here."
          action={{ label: "Connect accounts", href: "/settings/integrations" }}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4 mb-6">
            <div className="bg-card rounded-xl p-4 border border-border/50">
              <p className="text-text-secondary text-xs">Unread</p>
              <p className="text-2xl font-bold text-status-red mt-1">{inboxSummary.unread}</p>
            </div>
            <div className="bg-card rounded-xl p-4 border border-border/50">
              <p className="text-text-secondary text-xs">Needs reply</p>
              <p className="text-2xl font-bold text-status-yellow mt-1">{inboxSummary.unreplied}</p>
            </div>
            <div className="bg-card rounded-xl p-4 border border-border/50">
              <p className="text-text-secondary text-xs">DMs</p>
              <p className="text-2xl font-bold text-foreground mt-1">{inboxSummary.dms}</p>
            </div>
            <div className="bg-card rounded-xl p-4 border border-border/50">
              <p className="text-text-secondary text-xs">Mentions</p>
              <p className="text-2xl font-bold text-primary-500 mt-1">{inboxSummary.mentions}</p>
            </div>
          </div>
          <ConversationsInbox initialConversations={conversations} currentUserId={currentUserId} />
        </>
      )}
    </div>
  );
}
