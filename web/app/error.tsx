"use client";

import Link from "next/link";
import { Icon } from "./icons";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <div className="auth-shell">
      <section className="auth auth-state">
        <span className="ic bad">
          <Icon name="alert" />
        </span>
        <h1>We couldn’t load this page</h1>
        <p>Your work may still be saved. Try loading the page again before repeating an action.</p>
        <button onClick={reset}>Try again</button>
        <Link className="text-link" href="/">
          Return to campaigns
        </Link>
      </section>
    </div>
  );
}
