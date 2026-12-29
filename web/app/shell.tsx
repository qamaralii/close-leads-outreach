import Link from "next/link";
import { IntugleLogo, IntugleMark } from "./brand";
import { NavLinks, type NavLink } from "./nav-links";
import { UserMenu } from "./user-menu";
import { ShortcutsController } from "./shortcuts-modal";
import { Icon } from "./icons";

export type Crumb = { label: string; href?: string };

export function AppShell({
  userEmail,
  isAdmin = false,
  crumbs,
  hideNewButton = false,
  draftCount,
  outlookConnected,
  children,
}: {
  userEmail: string;
  isAdmin?: boolean;
  crumbs?: Crumb[];
  hideNewButton?: boolean;
  draftCount?: number;
  outlookConnected?: boolean;
  children: React.ReactNode;
}) {
  const links: NavLink[] = [
    { href: "/", label: "Campaigns", icon: "dashboard", exact: true, also: ["/campaigns"], count: draftCount },
    { href: "/compose", label: "New campaign", icon: "send" },
    {
      href: "/settings/outlook",
      label: "Outlook",
      icon: "mail",
      statusDot: outlookConnected === undefined ? undefined : outlookConnected ? "ok" : "off",
    },
    ...(isAdmin ? [{ href: "/settings/team", label: "Team", icon: "users" as const }] : []),
  ];

  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <div className="app-shell">
        <aside className="app-side">
          <Link href="/" className="app-side-brand" aria-label="Intugle Outreach home">
            <IntugleLogo />
            <span className="side-product-tag">OUTREACH</span>
          </Link>
          <NavLinks links={links} />
          <div className="side-foot">
            <span>Intugle Outreach · Close &amp; Outlook</span>
          </div>
          <IntugleMark />
        </aside>
        <div className="app-body">
          <header className="topbar">
            <div className="topbar-inner">
              {crumbs && crumbs.length > 0 ? (
                <nav aria-label="Breadcrumb">
                  <ol className="crumbs">
                    {crumbs.map((item, idx) => (
                      <li key={item.label}>
                        {item.href && idx < crumbs.length - 1 ? (
                          <Link href={item.href}>{item.label}</Link>
                        ) : (
                          <span aria-current={idx === crumbs.length - 1 ? "page" : undefined}>{item.label}</span>
                        )}
                      </li>
                    ))}
                  </ol>
                </nav>
              ) : null}
              <span className="topbar-spacer" />
              <ShortcutsController />
              {!hideNewButton && (
                <Link href="/compose" className="button small" title="New campaign (N or Alt+N)">
                  <Icon name="plus" size={15} />
                  <span>New campaign</span>
                </Link>
              )}
              <UserMenu email={userEmail} isAdmin={isAdmin} />
            </div>
          </header>
          <main id="main-content">{children}</main>
        </div>
      </div>
    </>
  );
}
