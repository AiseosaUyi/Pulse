// Onboarding layout — minimal shell, no sidebar, no brand-voice gate.
// Sits between (auth) (pre-account) and (app) (full product). A user
// has signed up and has at least one tenant, but hasn't finished the
// brand audit yet.

import { redirect } from "next/navigation";
import { Logo } from "@/components/ui/Logo";
import { getCurrentUser, getUserTenants, getCurrentTenant } from "@/lib/auth";
import { TenantSwitcher } from "@/components/sidebar/TenantSwitcher";

export default async function OnboardingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const tenants = await getUserTenants();
  if (tenants.length === 0) redirect("/signup?step=company");

  const currentTenant = await getCurrentTenant();
  const currentSlug = currentTenant?.slug ?? tenants[0].slug;

  return (
    <div className="min-h-screen flex flex-col bg-white-50 dark:bg-background">
      <header className="w-full px-4 md:px-8 h-16 flex items-center justify-between border-b border-border/40 bg-card/60 backdrop-blur">
        <Logo size="md" as="span" />
        <div className="w-52 md:w-60">
          <TenantSwitcher tenants={tenants} currentSlug={currentSlug} placement="header" />
        </div>
      </header>
      <main className="flex-1 flex items-start justify-center px-4 pt-10 md:pt-16 pb-12">
        <div className="w-full max-w-xl">{children}</div>
      </main>
    </div>
  );
}
