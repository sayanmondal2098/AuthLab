import { Check, Database, KeyRound, LockKeyhole, ShieldAlert } from "lucide-react";

export function SetupGuide() {
  return <div className="setup-guide">
    <section className="panel setup-intro">
      <div className="panel-head"><div><p className="mini-label">LOCAL DEVELOPMENT ONLY</p>
        <h2>Set up AuthLab with Neon</h2></div><div className="panel-icon"><Database size={18} /></div></div>
      <p className="panel-intro">Use the local <code>start-neon.ps1</code> or <code>start-neon.sh</code> launcher for an isolated development database. This shared web console is guidance only: it never asks for, receives, or stores your Neon owner URL or password.</p>
      <div className="warning-note"><ShieldAlert size={18} /><span><strong>Never use a production branch.</strong> Confirm the branch and database in Neon before running a setup mode that changes schema or creates a role.</span></div>
    </section>
    <div className="setup-options">
      <section className="panel setup-option">
        <span className="setup-step">01</span><h2>Initialize an empty database</h2>
        <p>Choose the empty-schema option when the target database has no existing tables or AuthLab installation. The launcher applies migrations and provisions a restricted runtime role and one IDENTITY operator.</p>
        <p>To manage groups, roles, permissions and policies, grant your saved IDENTITY admin ACCESS with <code>npm run db:operator:access -- grant</code> on an approved development database. Use a separate REVIEW operator for permission simulation.</p>
        <ul><li>Choose a new AuthLab email and password (not your Neon password).</li>
          <li>Password policy: 15–256 characters; no uppercase, number, or symbol requirement. Typing is hidden.</li>
          <li>Save the AuthLab email, password, tenant ID, and platform application ID for browser sign-in.</li></ul>
      </section>
      <section className="panel setup-option">
        <span className="setup-step">02</span><h2>Keep unrelated existing data</h2>
        <p>Choose the additive setup mode only for an isolated development database. It preserves unrelated tables and rows, checks for conflicting AuthLab object names, and stops before migration if conflicts are found.</p>
        <p>Back up first. This mode does not import existing records into AuthLab. If the database already contains AuthLab objects, use recovery instead of rerunning migrations.</p>
      </section>
      <section className="panel setup-option">
        <span className="setup-step">03</span><h2>Recover an existing AuthLab setup</h2>
        <p>Use recovery only when AuthLab was already initialized and its local configuration file was lost. It verifies migration history and the existing operator, creates a restricted runtime role, and saves local configuration without rerunning migrations.</p>
        <p>Have the original tenant and platform application IDs available. Recovery does not recreate the operator or change existing tenant and application data.</p>
      </section>
    </div>
    <section className="panel setup-confirmation">
      <div className="panel-head"><div><p className="mini-label">BEFORE CONFIRMING</p><h2>Check the target, then approve explicitly</h2></div>
        <div className="panel-icon"><Check size={18} /></div></div>
      <ol>
        <li>In Neon, verify the project, isolated development branch, endpoint hostname, and database name. A branch may inherit production data.</li>
        <li>Confirm it contains no sensitive data and is safe to modify. Approve the schema changes and restricted login-role creation.</li>
        <li>The local launcher shows the target again. Type <strong>YES</strong> only after those checks. <strong>NO</strong> or Enter cancels without setup changes.</li>
      </ol>
      <p className="setup-secret-note"><LockKeyhole size={16} /> Keep the privileged Neon URL in the local ignored <code>.env</code> file only. The runtime configuration in <code>backend/.authlab-remote/config.json</code> is also local and secret. Do not paste either into this console, screenshots, chat, or source control.</p>
      <p className="docs-note"><KeyRound size={15} /> On later starts, the launcher verifies the saved AuthLab operator credentials; it does not create another account or rerun migrations.</p>
    </section>
  </div>;
}
