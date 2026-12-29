"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./icons";

export type SelectOption<T extends string = string> = {
  value: T;
  label: string;
  hint?: string;
};

type MenuPosition = {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  minWidth: number;
};

export function SelectMenu<T extends string = string>({
  id,
  name,
  value,
  defaultValue,
  onChange,
  options,
  placeholder = "Select…",
  ariaLabel,
  disabled = false,
  compact = false,
  active = false,
  searchable = false,
  align = "left",
  className,
}: {
  id?: string;
  name?: string;
  value?: T;
  defaultValue?: T;
  onChange?: (next: T) => void;
  options: SelectOption<T>[];
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  compact?: boolean;
  active?: boolean;
  searchable?: boolean;
  align?: "left" | "right";
  className?: string;
}) {
  const controlled = value !== undefined;
  const [internal, setInternal] = useState<T>((defaultValue ?? options[0]?.value ?? "") as T);
  const current = (controlled ? value : internal) as T;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focusIndex, setFocusIndex] = useState(-1);
  const [pos, setPos] = useState<MenuPosition | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Sync uncontrolled value when a parent <form> resets.
  useEffect(() => {
    if (controlled) return;
    const form = rootRef.current?.closest("form");
    if (!form) return;
    const onReset = () => setInternal((defaultValue ?? options[0]?.value ?? "") as T);
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, [controlled, defaultValue, options]);

  const filtered = useMemo(() => {
    if (!searchable || !query.trim()) return options;
    const needle = query.trim().toLowerCase();
    return options.filter(
      opt => opt.label.toLowerCase().includes(needle) || opt.value.toLowerCase().includes(needle),
    );
  }, [options, searchable, query]);

  const computePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const minWidth = Math.max(rect.width, 168);
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < 240 && rect.top > spaceBelow;
    const preferRight = align === "right" || rect.left + minWidth > window.innerWidth - 12;
    setPos({
      ...(openUpward ? { bottom: Math.max(8, window.innerHeight - rect.top + 6) } : { top: rect.bottom + 6 }),
      ...(preferRight ? { right: Math.max(8, window.innerWidth - rect.right) } : { left: Math.max(8, rect.left) }),
      minWidth,
    });
  }, [align]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setFocusIndex(-1);
      setPos(null);
      return;
    }
    computePosition();
    const idx = filtered.findIndex(opt => opt.value === current);
    setFocusIndex(idx >= 0 ? idx : 0);
    if (searchable) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onReposition = () => computePosition();
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onReposition);
    window.addEventListener("scroll", onReposition, true);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, computePosition]);

  useEffect(() => {
    if (!open || focusIndex < 0) return;
    const el = listRef.current?.children[focusIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [open, focusIndex]);

  function selectOption(nextValue: T) {
    if (!controlled) setInternal(nextValue);
    onChange?.(nextValue);
    setOpen(false);
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (disabled) return;
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setFocusIndex(i => (filtered.length ? (i + 1) % filtered.length : -1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setFocusIndex(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : -1));
    } else if (event.key === "Home") {
      event.preventDefault();
      if (filtered.length) setFocusIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      if (filtered.length) setFocusIndex(filtered.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = filtered[focusIndex];
      if (target) selectOption(target.value);
    }
  }

  const selectedOption = options.find(opt => opt.value === current);

  return (
    <div
      className={`select-menu${open ? " open" : ""}${className ? ` ${className}` : ""}`}
      ref={rootRef}
      onKeyDown={handleKeyDown}
    >
      {name && <input type="hidden" name={name} value={current} />}
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={`select-menu-trigger${active ? " active" : ""}${compact ? " compact" : ""}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(v => !v)}
      >
        <span className={`select-menu-label${!selectedOption ? " is-placeholder" : ""}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <span className="select-menu-chevron">
          <Icon name="chevronDown" size={14} />
        </span>
      </button>

      {open && pos && (
        <div
          className="select-menu-popover"
          role="listbox"
          aria-label={ariaLabel || placeholder}
          style={{
            position: "fixed",
            top: pos.top,
            bottom: pos.bottom,
            left: pos.left,
            right: pos.right,
            minWidth: pos.minWidth,
          }}
        >
          {searchable && (
            <div className="select-menu-search">
              <input
                ref={searchRef}
                type="search"
                placeholder="Search…"
                value={query}
                onChange={e => {
                  setQuery(e.target.value);
                  setFocusIndex(0);
                }}
              />
            </div>
          )}
          <div className="select-menu-options" ref={listRef}>
            {filtered.length === 0 ? (
              <div className="multi-filter-empty">No matching options</div>
            ) : (
              filtered.map((opt, idx) => {
                const isSelected = opt.value === current;
                const isFocused = idx === focusIndex;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`select-menu-option${isSelected ? " selected" : ""}${isFocused ? " focused" : ""}`}
                    onMouseEnter={() => setFocusIndex(idx)}
                    onClick={() => selectOption(opt.value)}
                  >
                    <span className="select-menu-option-text">
                      <span>{opt.label}</span>
                      {opt.hint && <small>{opt.hint}</small>}
                    </span>
                    {isSelected && (
                      <span className="select-menu-check">
                        <Icon name="check" size={14} />
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
