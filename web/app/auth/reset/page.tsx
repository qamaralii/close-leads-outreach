import Link from "next/link";
import { AuthForm } from "../form";
import { IntugleLogo } from "../../brand";

export default function Page() {
  return (
    <div className="auth-shell">
      <section className="auth">
        <div className="auth-brand">
          <IntugleLogo />
          <span>OUTREACH</span>
        </div>
        <h1>Reset your password</h1>
        <p>Enter your account email and we’ll send a secure recovery link.</p>
        <AuthForm mode="reset" />
        <p className="auth-footer">
          <Link href="/login">Back to sign in</Link>
        </p>
      </section>
    </div>
  );
}
