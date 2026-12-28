"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logout } from "./auth/actions";
import { Icon } from "./icons";

export function UserMenu({ email, isAdmin = false }: { email: string; isAdmin?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const path = usePathname();
  const initials = email
    .split(/[@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0]!.toUpperCase())
    .join("") || "U";

  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [path]);

  useEffect(() => {
    const close = (event: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        menu.open = false;
        menu.querySelector("summary")?.focus();
        return;
      }
      if (menu.contains(event.target as Node)) return;
      menu.open = false;
      const swallow = (click: Event) => {
        click.preventDefault();
        click.stopPropagation();
      };
      document.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => document.removeEventListener("click", swallow, { capture: true }), 400);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  return (
    <details className="user-menu" ref={ref}>
      <summary aria-label="Account menu">
        <span className="avatar">{initials}</span>
      </summary>
      <div className="menu">
        <p className="who">
          <strong>{isAdmin ? "Workspace admin" : "Outreach member"}</strong>
          <br />
          <span className="muted">{email}</span>
        </p>
        <hr />
        <Link className="menu-item" href="/settings/outlook">
          <Icon name="mail" size={16} />
          Outlook connection
        </Link>
        {isAdmin && (
          <Link className="menu-item" href="/settings/team">
            <Icon name="users" size={16} />
            Team &amp; invites
          </Link>
        )}
        <form action={logout}>
          <button type="submit" className="menu-item">
            <Icon name="logout" size={16} />
            Sign out
          </button>
        </form>
      </div>
    </details>
  );
}
