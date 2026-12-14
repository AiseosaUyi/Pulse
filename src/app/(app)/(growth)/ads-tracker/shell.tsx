// The frame shared by the three Ads pages: title, period and account
// controls, the Overview / Setup / Tools links, the status line, and the
// New ad wizard and Help panel that any page can open.

import { AdsUiProvider, type AdsRoute, type AdsTab } from "./ads-ui";
import { AdsNav } from "./ads-nav";
import { HelpPanel } from "./help-panel";
import { NewAdWizard } from "./new-ad-wizard";
import { Toolbar } from "./overview";
import { StatusLine } from "./status-line";
import type { AdsPageData } from "./data";

export function AdsShell({
  data,
  route,
  initialTab,
  subtitle,
  children,
}: {
  data: AdsPageData;
  route: AdsRoute;
  initialTab: AdsTab;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const { tenant, d, canEdit, hasAccounts, metaAccounts, focus } = data;
  return (
    <AdsUiProvider canEdit={canEdit} currency={d.currency} playbook={d.playbook} initialTab={initialTab} initialFocus={focus} route={route}>
      <div className="p-4 md:p-8 max-w-[1440px] space-y-4">
        <header className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-foreground">Ads</h1>
            <p className="text-text-secondary text-sm mt-0.5">
              {subtitle ?? (hasAccounts ? `${d.period.label} · ${fmt(d.period.from)} to ${fmt(d.period.to)}` : "Run and improve your Meta ads from one page.")}
            </p>
          </div>
          {hasAccounts && (
            <Toolbar
              period={d.period.key}
              months={[...d.monthly.map((m) => m.month)].reverse()}
              accounts={d.accounts.map((a) => ({ id: a.id, name: `${a.accountName ?? a.externalAccountId}${a.platform === "tiktok" ? " (TikTok)" : ""}`, platform: a.platform }))}
              accountId={d.selectedAccountId}
              canLaunch={metaAccounts.length > 0}
              showPeriod={route === "overview"}
            />
          )}
        </header>
        <AdsNav setupLeft={d.setup.length} />
        {hasAccounts && <StatusLine accounts={d.accounts} rules={d.rules} campaigns={d.campaigns} />}
        {children}
        <HelpPanel targetCost={d.business.targetCost} currency={d.currency} />
        {metaAccounts.length > 0 && (
          <NewAdWizard
            accounts={metaAccounts.map((a) => ({ id: a.id, name: a.accountName ?? a.externalAccountId, hasPixel: !!a.metaPixelId, externalId: a.externalAccountId }))}
            profile={d.profile}
            market={d.market}
            targetCost={d.business.targetCost}
            currency={d.currency}
            pageName={tenant.name}
          />
        )}
      </div>
    </AdsUiProvider>
  );
}

function fmt(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}
