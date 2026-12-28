"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "./icons";

export type NavLink = {
  href: string;
  label: string;
  icon: IconName;
  exact?: boolean;
  also?: string[];
  count?: number;
  statusDot?: "ok" | "off";
};

const under = (path: string, href: string) => path === href || path.startsWith(href + "/");

export function NavLinks({ links }: { links: NavLink[] }) {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Main">
      {links.map(link => {
        const active =
          (link.exact ? path === link.href : under(path, link.href)) ||
          (link.also ?? []).some(prefix => under(path, prefix));
        return (
          <Link
            key={link.href}
            href={link.href}
            className={active ? "active" : ""}
            aria-current={active ? "page" : undefined}
          >
            <Icon name={link.icon} />
            <span className="label">{link.label}</span>
            {link.count ? (
              <span className="count" aria-label={`${link.count} drafts`}>
                {link.count}
              </span>
            ) : link.statusDot ? (
              <span
                className={`side-dot ${link.statusDot === "ok" ? "is-ok" : "is-off"}`}
                aria-label={link.statusDot === "ok" ? "Connected" : "Not connected"}
              />
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
