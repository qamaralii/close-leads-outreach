"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { hasOpenDialog, isTypingTarget } from "@/lib/keyboard";
import { Icon } from "./icons";

type ShortcutRow = { keys: string[]; desc: string };
type ShortcutSection = { title: string; rows: ShortcutRow[] };

const SECTIONS: ShortcutSection[] = [
  {
    title: "Global",
    rows: [
      { keys: ["?"], desc: "Toggle this shortcuts guide" },
      { keys: ["N", "Alt/⌥+N"], desc: "Create a new campaign" },
      { keys: ["Esc"], desc: "Close open drawer, modal, or filter panel" },
    ],
  },
  {
    title: "Campaigns Dashboard (/)",
    rows: [
      { keys: ["↑", "↓"], desc: "Move focus across campaign rows (or J / K)" },
      { keys: ["Enter"], desc: "Open focused campaign" },
      { keys: ["D", "Alt/⌥+D"], desc: "Duplicate focused campaign into a new draft" },
      { keys: ["/"], desc: "Focus campaign subject search" },
      { keys: ["←", "→"], desc: "Previous / next page" },
    ],
  },
  {
    title: "Contact Directory (/compose Step 1)",
    rows: [
      { keys: ["↑", "↓"], desc: "Move focus across contacts inside table (or J / K)" },
      { keys: ["Space"], desc: "Select or deselect focused contact" },
      { keys: ["Shift+↑/↓", "Shift+Click"], desc: "Range-select multiple contacts" },
      { keys: ["Enter", "I", "Alt/⌥+I"], desc: "Open Close CRM detail drawer for focused contact" },
      { keys: ["←", "→"], desc: "Previous / next page" },
      { keys: ["/"], desc: "Focus contact search" },
      { keys: ["F", "Alt/⌥+F"], desc: "Toggle More filters panel" },
    ],
  },
  {
    title: "Compose Step 2 & Campaign Review",
    rows: [
      { keys: ["↑", "↓"], desc: "Previous / next recipient in Review (auto-advances pages)" },
      { keys: ["←", "→"], desc: "Previous / next page of recipients" },
      { keys: ["E", "Alt/⌥+E"], desc: "Edit currently selected recipient message (drafts)" },
      { keys: ["/"], desc: "Focus recipient filter" },
      { keys: ["Alt/⌥+Enter", "⌘/Ctrl+Enter"], desc: "Save inline edit or create saved preview" },
    ],
  },
];

export function ShortcutsController() {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Alt/Option + N works cleanly on Windows, Linux, and macOS (event.code avoids Mac dead-key issues).
      if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.code === "KeyN") {
        event.preventDefault();
        if (pathname !== "/compose") router.push("/compose");
        return;
      }

      if (event.key === "Escape" && open) {
        event.preventDefault();
        setOpen(false);
        return;
      }

      if (isTypingTarget(event.target)) return;

      if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setOpen(v => !v);
        return;
      }

      if (hasOpenDialog()) return;

      if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.code === "KeyN") {
        event.preventDefault();
        if (pathname !== "/compose") router.push("/compose");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, pathname, router]);

  const modal = open && typeof document !== "undefined"
    ? createPortal(
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="shortcuts-modal-title"
          onClick={e => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="shortcuts-modal-card">
            <div className="confirm-modal-head" style={{ background: "color-mix(in srgb, var(--soft) 60%, var(--surface))" }}>
              <div>
                <h2 id="shortcuts-modal-title" style={{ margin: 0, fontSize: 17 }}>
                  Keyboard shortcuts
                </h2>
                <small className="muted">Single-key shortcuts pause while typing · Alt / ⌥ works everywhere</small>
              </div>
              <button type="button" className="quiet" aria-label="Close shortcuts" onClick={() => setOpen(false)}>
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="shortcuts-modal-body">
              {SECTIONS.map(section => (
                <div className="shortcuts-group" key={section.title}>
                  <h3>{section.title}</h3>
                  <ul className="shortcuts-list">
                    {section.rows.map(row => (
                      <li key={`${section.title}:${row.desc}`}>
                        <span>{row.desc}</span>
                        <span className="shortcuts-keys">
                          {row.keys.map(key => (
                            <kbd className="kbd" key={key}>
                              {key}
                            </kbd>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </div>,
        document.body,
      )
    : null;

  return (
    <>
      <button
        type="button"
        className="topbar-shortcut-btn"
        title="Keyboard shortcuts (?)"
        aria-label="Keyboard shortcuts"
        onClick={() => setOpen(true)}
      >
        <span className="kbd">?</span>
        <span>Shortcuts</span>
      </button>
      {modal}
    </>
  );
}
