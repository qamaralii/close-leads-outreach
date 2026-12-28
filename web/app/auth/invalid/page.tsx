import Link from "next/link";
import { IntugleLogo } from "../../brand";
import { Icon } from "../../icons";

export default function Page() {
  return (
    <div className="auth-shell">
      <section className="auth auth-state">
        <div className="auth-brand" style={{ justifyContent: "center" }}>
          <IntugleLogo />
        </div>
        <span className="ic wait">
          <Icon name="alert" />
        </span>
        <h1>This link has expired</h1>
        <p>Ask your administrator for a fresh invitation, or request a new password reset link.</p>
        <Link className="button" href="/auth/reset">
          Request password reset
        </Link>
        <Link className="text-link" href="/login">
          Back to sign in
        </Link>
      </section>
    </div>
  );
}
