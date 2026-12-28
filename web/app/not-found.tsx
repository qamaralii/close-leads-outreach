import Link from "next/link";
import { Icon } from "./icons";

export default function NotFound() {
  return (
    <div className="auth-shell">
      <section className="auth auth-state">
        <span className="ic n">
          <Icon name="search" />
        </span>
        <h1>Page not found</h1>
        <p>The campaign or page may have moved, or you may not have access to it.</p>
        <Link className="button" href="/">
          Return to campaigns
        </Link>
      </section>
    </div>
  );
}
