import Link from "next/link";

export function Navigation({ current, children }: { current: "campaigns" | "compose" | "outlook"; children?: React.ReactNode }) {
  return <nav className="app-nav" aria-label="Main navigation">
    <div className="nav-links"><Link href="/" aria-current={current === "campaigns" ? "page" : undefined}>Campaigns</Link>
    <Link href="/compose" aria-current={current === "compose" ? "page" : undefined}>Create campaign</Link>
    <Link href="/settings/outlook" aria-current={current === "outlook" ? "page" : undefined}>Outlook</Link></div>
    {children}
  </nav>;
}
