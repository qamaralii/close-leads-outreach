import Link from "next/link";
import { AuthForm } from "../auth/form";
import { IntugleLogo } from "../brand";

export default function Page() {
  return (
    <div className="auth-shell">
      <section className="auth">
        <div className="auth-brand">
          <IntugleLogo />
          <span>OUTREACH</span>
        </div>
        <h1>Sign in</h1>
        <p>Compose personalized campaigns, review every message, and send through your connected Outlook account.</p>
        <AuthForm mode="login" />
        <p className="auth-footer">
          <Link href="/auth/reset">Forgot your password?</Link>
          <span className="muted">Invite-only workspace</span>
        </p>
      </section>
    </div>
  );
}
