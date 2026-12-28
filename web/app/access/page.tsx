import { logout } from "../auth/actions";
import { IntugleLogo } from "../brand";
import { Icon } from "../icons";

export default function Page() {
  return (
    <div className="auth-shell">
      <section className="auth auth-state">
        <div className="auth-brand" style={{ justifyContent: "center" }}>
          <IntugleLogo />
        </div>
        <span className="ic wait">
          <Icon name="users" />
        </span>
        <h1>Membership required</h1>
        <p>Your account is valid, but your Outreach membership has not been activated yet. Ask your administrator for access.</p>
        <form action={logout}>
          <button className="secondary">Sign out</button>
        </form>
      </section>
    </div>
  );
}
