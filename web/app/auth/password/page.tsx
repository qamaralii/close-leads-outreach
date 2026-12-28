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
        <h1>Set your password</h1>
        <p>Choose a strong password to finish setting up your Intugle Outreach account.</p>
        <AuthForm mode="password" />
      </section>
    </div>
  );
}
