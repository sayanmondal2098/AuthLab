import { Component, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { AdminApiError, hasDuty, adminOperations, adminRequest, signIn, signOut, beginOidc, completeOidc, supportsOidc,
  type AdminOperation, type AdminSession } from "./admin";
import { GuidedAdminWorkspace } from "./GuidedAdminWorkspace";
import { SetupGuide } from "./SetupGuide";
import {
  Activity, AppWindow, ArrowDownUp, ArrowRight, BookOpen, Boxes, Braces, Check,
  ChevronLeft, ChevronRight, CircleHelp, ClipboardList, Database,
  Fingerprint, GitBranch, Globe2, KeyRound, LayoutDashboard, LockKeyhole, Menu,
  Moon, Network, RefreshCw, Search, Settings2, Shield, ShieldAlert, ShieldCheck,
  Sun, Users, UsersRound, X, type LucideIcon,
} from "lucide-react";
import { apiOrigin, checkProbe, type ProbeState } from "./api";

type Section = {
  id: string;
  label: string;
  group: string;
  icon: LucideIcon;
  description: string;
  availability: string;
};

const sections: Section[] = [
  { id: "overview", label: "Overview", group: "WORKSPACE", icon: LayoutDashboard, description: "Your identity infrastructure at a glance.", availability: "" },
  { id: "tenants", label: "Tenants", group: "DIRECTORY", icon: Globe2, description: "Organize independent identity boundaries.", availability: "Tenant provisioning is currently an offline operator task. There is no tenant management API." },
  { id: "users", label: "Users", group: "DIRECTORY", icon: UsersRound, description: "Manage identities within a tenant.", availability: "" },
  { id: "groups", label: "Groups", group: "DIRECTORY", icon: Users, description: "Organize identities and access together.", availability: "" },
  { id: "roles", label: "Roles", group: "ACCESS CONTROL", icon: ShieldCheck, description: "Define reusable sets of permissions.", availability: "" },
  { id: "permissions", label: "Permissions", group: "ACCESS CONTROL", icon: KeyRound, description: "Define the actions applications can authorize.", availability: "" },
  { id: "review", label: "Permission review", group: "ACCESS CONTROL", icon: ShieldCheck, description: "Inspect effective permissions and simulate an access decision.", availability: "" },
  { id: "policies", label: "Policies", group: "ACCESS CONTROL", icon: GitBranch, description: "Refine access with authorization policies.", availability: "" },
  { id: "applications", label: "Applications", group: "AUTHENTICATION", icon: AppWindow, description: "Register applications that use AuthLab.", availability: "Application registration is not yet available through the console or administrative API." },
  { id: "oauth", label: "OAuth & OIDC", group: "AUTHENTICATION", icon: ArrowDownUp, description: "Configure standards-based identity flows.", availability: "Issuer discovery, JWKS and authorization code flows are available for configured tenants. Client registration is managed offline." },
  { id: "saml", label: "SAML", group: "AUTHENTICATION", icon: Network, description: "Manage enterprise federation.", availability: "SAML identity-provider flows and configuration are not implemented." },
  { id: "sessions", label: "Sessions", group: "AUTHENTICATION", icon: Activity, description: "Review and revoke active sessions.", availability: "" },
  { id: "mfa", label: "Multi-factor auth", group: "AUTHENTICATION", icon: Fingerprint, description: "Add another layer of account protection.", availability: "MFA, recovery codes, and passkeys are not implemented." },
  { id: "health", label: "Site health", group: "MONITORING", icon: Activity, description: "Check service status and browser errors.", availability: "" },
  { id: "audit", label: "Audit logs", group: "MONITORING", icon: ClipboardList, description: "Review administrative activity.", availability: "Audit records are stored by the backend, but an audit log API and console are not yet available." },
  { id: "security", label: "Security events", group: "MONITORING", icon: ShieldAlert, description: "Investigate security-relevant activity.", availability: "Security event storage exists, but an event API and console are not yet available." },
  { id: "playground", label: "API playground", group: "DEVELOPER", icon: Braces, description: "Run scoped administrative API operations.", availability: "" },
  { id: "setup", label: "Neon setup guide", group: "DEVELOPER", icon: Database, description: "Choose a safe local setup or recovery path.", availability: "" },
  { id: "settings", label: "Settings", group: "DEVELOPER", icon: Settings2, description: "Configure your AuthLab deployment.", availability: "System settings are configured by the operator. A settings API is not yet available." },
  { id: "docs", label: "Documentation", group: "DEVELOPER", icon: BookOpen, description: "Explore the administrative API.", availability: "" },
];

const managementPages = new Set(["users", "groups", "roles", "permissions", "policies", "sessions", "review"]);

function probeLabel(state: ProbeState, success: string) {
  return state === "checking" ? "Checking" : state === "available" ? success : "Unavailable";
}

function StatusDot({ state }: { state: ProbeState }) {
  return <span aria-hidden="true" className={`status-dot ${state}`} />;
}

type BrowserIssue = { kind: "browser" | "promise" | "render"; time: string };

class PageBoundary extends Component<{
  children: ReactNode; onError: () => void;
}, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError(); }

  render() {
    if (this.state.failed) return <section className="panel" role="alert">
      <h2>This page could not be displayed</h2>
      <p>Open Site health for more information or reload the page.</p>
    </section>;
    return this.props.children;
  }
}

function App() {
  const [active, setActive] = useState("overview");
  const [session, setSession] = useState<AdminSession | null>(null);
  const [authNotice, setAuthNotice] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [menuOpen, setMenuOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [health, setHealth] = useState<ProbeState>("checking");
  const [ready, setReady] = useState<ProbeState>("checking");
  const [configError, setConfigError] = useState("");
  const [browserIssues, setBrowserIssues] = useState<BrowserIssue[]>([]);
  const current = sections.find(section => section.id === active) ?? sections[0];

  useEffect(() => {
    void completeOidc().then(result => {
      if (!result) return;
      setSession(result);
      setActive(result.user.duty === "IDENTITY" ? "users" : result.user.duty === "ACCESS" ? "roles" : "review");
    }).catch(() => setAuthNotice("OIDC sign-in failed. Check the operator mapping or start sign-in again."));
  }, []);

  function recordBrowserIssue(kind: BrowserIssue["kind"]) {
    setBrowserIssues(issues => [...issues, { kind, time: new Date().toISOString() }].slice(-20));
  }

  useEffect(() => {
    const onError = () => recordBrowserIssue("browser");
    const onRejection = () => recordBrowserIssue("promise");
    window.addEventListener("error", onError, true);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError, true);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setHealth("checking");
    setReady("checking");
    let origin: string;
    try {
      origin = apiOrigin(import.meta.env.VITE_API_ORIGIN);
      setConfigError("");
    } catch {
      setConfigError("The configured API origin is invalid. Use a canonical HTTPS origin.");
      setHealth("unavailable");
      setReady("unavailable");
      return () => controller.abort();
    }
    void checkProbe("health", origin, controller.signal).then(result => {
      if (!controller.signal.aborted) setHealth(result);
    });
    void checkProbe("ready", origin, controller.signal).then(result => {
      if (!controller.signal.aborted) setReady(result);
    });
    return () => controller.abort();
  }, [revision]);

  function navigate(id: string) {
    setActive(id);
    setMenuOpen(false);
  }

  async function handleSignOut() {
    if (!session) return;
    const currentSession = session;
    setSession(null);
    try {
      await signOut(currentSession);
      setAuthNotice("");
    } catch {
      setAuthNotice("This browser is signed out, but the server could not confirm revocation. The session expires automatically.");
    }
  }

  function handleSessionExpired() {
    setSession(null);
    setAuthNotice("Your operator session is no longer valid. Sign in again to continue.");
  }

  useEffect(() => {
    if (!session) return;
    const remaining = Date.parse(session.expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0) {
      handleSessionExpired();
      return;
    }
    const timeout = window.setTimeout(handleSessionExpired, Math.min(remaining, 2_147_483_647));
    return () => window.clearTimeout(timeout);
  }, [session]);

  return (
    <div className="app-shell" data-theme={theme}>
      {menuOpen && <button className="scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}
      <aside className={`sidebar ${menuOpen ? "open" : ""}`} aria-label="Console navigation">
        <div className="brand">
          <div className="brand-mark"><Shield size={22} strokeWidth={2.2} /></div>
          <div><strong>authlab<span>.</span></strong><small>IDENTITY PLATFORM</small></div>
          <button className="icon-button mobile-close" aria-label="Close navigation" onClick={() => setMenuOpen(false)}><X size={19} /></button>
        </div>
        <div className="workspace-box">
          <div className="workspace-icon"><Boxes size={18} /></div>
          <div><strong>AuthLab console</strong><small>Foundation workspace</small></div>
        </div>
        <nav className="nav-list" aria-label="Sections">
          {sections.map((section, index) => {
            const Icon = section.icon;
            return <div key={section.id}>
              {(index === 0 || sections[index - 1].group !== section.group) && <p className="nav-group">{section.group}</p>}
              <button className={`nav-item ${active === section.id ? "selected" : ""}`} aria-current={active === section.id ? "page" : undefined} onClick={() => navigate(section.id)}>
                <Icon size={17} strokeWidth={1.8} /><span>{section.label}</span>
                {active === section.id && <span className="nav-indicator" />}
              </button>
            </div>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-notice"><Shield size={16} /><span>Built for thoughtful<br /><strong>identity security.</strong></span></div>
          <button className="nav-item support-link" onClick={() => navigate("docs")}><CircleHelp size={17} /> Help & documentation <ArrowRight size={14} /></button>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="breadcrumbs">
            <button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMenuOpen(true)}><Menu size={21} /></button>
            <span>Workspace</span><ChevronRight size={14} /><strong>{current.label}</strong>
          </div>
          <div className="top-actions">
            <span className="environment"><span /> FOUNDATION</span>
            <button className="icon-button" aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"} onClick={() => setTheme(theme === "light" ? "dark" : "light")}>
              {theme === "light" ? <Moon size={18} /> : <Sun size={18} />}
            </button>
            {session
              ? <><span className="signed-in-as">{session.user.duties?.join(" + ") ?? session.user.duty} · {session.user.email}</span>
                  <button className="button secondary sign-out" onClick={() => void handleSignOut()}>Sign out</button></>
              : <div className="avatar" aria-label="Not signed in"><LockKeyhole size={15} /></div>}
          </div>
        </header>

        <div className="page">
          <div className="page-heading">
            <div>
              <div className="eyebrow"><span /> IDENTITY OPERATIONS <span className="eyebrow-divider">/</span> {current.group}</div>
              <h1>{current.label}</h1>
              <p>{current.description}</p>
            </div>
            {(active === "overview" || active === "health") && <button className="button secondary" onClick={() => setRevision(value => value + 1)}><RefreshCw size={15} /> Refresh status</button>}
          </div>
          {browserIssues.length > 0 && active !== "health" && <div className="browser-alert" role="status">
            A browser error was detected. <button onClick={() => navigate("health")}>View Site health</button>
          </div>}
          {authNotice && <p className="config-error" role="status">{authNotice}</p>}
          <PageBoundary key={active} onError={() => recordBrowserIssue("render")}>
            {active === "overview"
              ? <Overview health={health} ready={ready} configError={configError} navigate={navigate} />
              : active === "health"
                ? <SiteHealth health={health} ready={ready} configError={configError}
                    issues={browserIssues} clearIssues={() => setBrowserIssues([])} />
                : active === "docs" ? <Documentation />
                  : active === "setup" ? <SetupGuide />
                  : managementPages.has(active)
                    ? session
                      ? <GuidedAdminWorkspace key={`${active}-${session.sessionId}`} section={active} session={session}
                          onSessionExpired={handleSessionExpired} />
                      : <SignIn onSignIn={async values => {
                          const authenticated = await signIn(values);
                          setSession(authenticated);
                          setAuthNotice("");
                        }} />
                    : active === "playground"
                      ? session
                        ? <AdminWorkspace key={`${active}-${session.sessionId}`} section={active} session={session}
                            onSessionExpired={handleSessionExpired} />
                        : <SignIn onSignIn={async values => {
                            const authenticated = await signIn(values);
                            setSession(authenticated);
                            setAuthNotice("");
                          }} />
                    : <Unavailable section={current} navigate={navigate} />}
          </PageBoundary>
          <footer className="footer"><span><span className="footer-mark">◆</span> AUTHLAB <span className="footer-divider">/</span> IDENTITY, CLEARLY.</span><span>FOUNDATION RELEASE <span className="footer-divider">·</span> NO DEMO DATA</span></footer>
        </div>
      </main>
    </div>
  );
}

function apiErrorMessage(error: unknown) {
  if (!(error instanceof AdminApiError)) return "Could not reach the API. Check the service and try again.";
  if (error.code === "invalid_response") return "The API did not return AuthLab JSON. Check that VITE_API_ORIGIN points to the running API service.";
  if (error.status === 401) return "Sign-in failed or this operator does not have access to that application scope.";
  if (error.status === 403) return "This operator duty is not permitted to perform that operation.";
  if (error.status === 404) return "The requested record was not found in this scope.";
  if (error.status === 409) return "The change conflicts with existing data or access rules.";
  if (error.status === 429) return "Too many attempts or password operations are in progress. Try again shortly.";
  if (error.status === 503) return "The API is unavailable or its database is not ready.";
  return `The API request failed (${error.code}).`;
}

function SignIn({ onSignIn }: { onSignIn: (values: {
  tenantId: string; applicationId: string; email: string; password: string;
}) => Promise<void> }) {
  const [oidc, setOidc] = useState(false);
  useEffect(() => { void supportsOidc().then(setOidc); }, []);
  const [tenantId, setTenantId] = useState<string>(import.meta.env.VITE_DEMO_TENANT ?? import.meta.env.VITE_LOCAL_TENANT ?? "");
  const [applicationId, setApplicationId] = useState<string>(import.meta.env.VITE_DEMO_PLATFORM ?? import.meta.env.VITE_LOCAL_PLATFORM ?? "");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await onSignIn({ tenantId, applicationId, email, password });
      setPassword("");
    } catch (error) {
      setMessage(apiErrorMessage(error));
      setPassword("");
    } finally { setBusy(false); }
  }

  return <section className="panel sign-in-panel">
    <div className="panel-head"><div><p className="mini-label">SCOPED OPERATOR ACCESS</p>
      <h2>Sign in to AuthLab</h2></div><div className="panel-icon"><LockKeyhole size={18} /></div></div>
    <p className="panel-intro">Use a provisioned operator account. Access is limited to the selected tenant and application; your short-lived session stays in this page's memory.</p>
    <p className="panel-intro">Users and sessions require IDENTITY. Groups, roles, permissions and policies require ACCESS. Use the platform application ID for users and groups. Permission review requires REVIEW.</p>
    {import.meta.env.VITE_DEMO_TENANT && <p className="docs-note">Isolated demo. Open the temporary operator file named in the terminal. Sign out to change duties.</p>}
    {oidc && <button className="button secondary" disabled={busy} onClick={() => {
      setBusy(true);
      void beginOidc().catch(() => { setMessage("The configured OIDC provider is unavailable."); setBusy(false); });
    }}>Sign in with OpenID Connect</button>}
    <form className="sign-in-form" onSubmit={event => void submit(event)}>
      <label>Tenant ID<input required autoComplete="off" spellCheck={false} value={tenantId}
        onChange={event => setTenantId(event.target.value)} placeholder="UUID" /></label>
      <label>Application ID<input required autoComplete="off" spellCheck={false} value={applicationId}
        onChange={event => setApplicationId(event.target.value)} placeholder="UUID" /></label>
      <label>Email<input required type="email" autoComplete="username" value={email}
        onChange={event => setEmail(event.target.value)} /></label>
      <label>Password<input required type="password" autoComplete="current-password" value={password}
        onChange={event => setPassword(event.target.value)} /></label>
      {message && <p className="config-error" role="alert">{message}</p>}
      <button className="button primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
    </form>
    <p className="docs-note">No operator account is created here. Provision credentials offline and never use a normal end-user account for administration.</p>
  </section>;
}

const sectionPaths: Record<string, string[]> = {
  users: ["/users"],
  groups: ["/groups"],
  roles: ["/roles"],
  permissions: ["/permissions"],
  policies: ["/policies"],
  sessions: ["/users/:userId/sessions"],
};

function AdminWorkspace({ section, session, onSessionExpired }: {
  section: string; session: AdminSession; onSessionExpired: () => void;
}) {
  const [selectedKey, setSelectedKey] = useState("");
  const [pathValues, setPathValues] = useState<Record<string, string>>({});
  const [body, setBody] = useState("");
  const [result, setResult] = useState<unknown>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const available = adminOperations.filter(operation =>
    hasDuty(session, operation.duty) && (!operation.platform || session.scope.platform) &&
    (section === "playground" || (section === "policies" && operation.path === "/simulate") ||
      (sectionPaths[section] ?? []).some(path => operation.path.startsWith(path))),
  );
  const preferred = section === "playground"
    ? session.user.duty === "IDENTITY" ? "get /users"
      : session.user.duty === "ACCESS" ? session.scope.platform ? "get /groups" : "get /roles"
        : "post /simulate"
    : section === "policies" ? "get /policies"
      : section === "sessions" ? "get /users/:userId/sessions"
        : `get ${sectionPaths[section]?.[0] ?? ""}`;
  const selected = available.find(operation => `${operation.method} ${operation.path}` === selectedKey) ??
    available.find(operation => `${operation.method} ${operation.path}` === preferred);
  const fields = selected?.path.match(/:(\w+)/g)?.map(value => value.slice(1)) ?? [];

  useEffect(() => {
    if (!selected) {
      setSelectedKey("");
      return;
    }
    const key = `${selected.method} ${selected.path}`;
    setSelectedKey(key);
    setPathValues({});
    setBody(selected.body ?? "");
    setResult(undefined);
    setError("");
  }, [section, session.sessionId]);

  async function execute(operation: AdminOperation, values: Record<string, string>, inputBody: string) {
    setBusy(true);
    setError("");
    try {
      const response = await adminRequest(session, operation, values, inputBody);
      setResult(response);
    } catch (requestError) {
      setResult(undefined);
      if (requestError instanceof AdminApiError && requestError.status === 401) onSessionExpired();
      setError(requestError instanceof Error && !(requestError instanceof AdminApiError)
        ? requestError.message : apiErrorMessage(requestError));
    } finally { setBusy(false); }
  }

  useEffect(() => {
    if (selected && selected.method === "get" && fields.length === 0) {
      void execute(selected, {}, selected.body ?? "");
    }
  }, [selectedKey, session.sessionId]);

  function selectOperation(value: string) {
    const operation = available.find(item => `${item.method} ${item.path}` === value);
    setSelectedKey(value);
    setPathValues({});
    setBody(operation?.body ?? "");
    setResult(undefined);
    setError("");
  }

  if (available.length === 0) {
    return <section className="panel unavailable-panel">
      <h2>No operations for this operator</h2>
      <p>Your {session.user.duty} duty or selected application scope does not provide access to this section.</p>
    </section>;
  }

  return <section className="panel admin-workspace">
    <div className="panel-head"><div><p className="mini-label">{session.user.duty} · {session.scope.platform ? "PLATFORM" : "APPLICATION"}</p>
      <h2>{section === "playground" ? "Administrative API" : `${sections.find(item => item.id === section)?.label} data`}</h2></div>
      {selected?.method === "get" && <button className="button secondary" disabled={busy || fields.length > 0}
        onClick={() => selected && void execute(selected, {}, body)}><RefreshCw size={14} /> Refresh</button>}
    </div>
    <p className="panel-intro">Requests use this operator session's server-enforced tenant, application, and duty scope. The browser does not store the session after you leave or reload.</p>
    <div className="admin-controls">
      <label>Operation<select value={selected ? `${selected.method} ${selected.path}` : ""}
        onChange={event => selectOperation(event.target.value)}>
        {available.map(operation => <option key={`${operation.method} ${operation.path}`}
          value={`${operation.method} ${operation.path}`}>{operation.method.toUpperCase()} {operation.path}</option>)}
      </select></label>
      {fields.map(field => <label key={field}>{field}<input autoComplete="off" spellCheck={false}
        value={pathValues[field] ?? ""} onChange={event => setPathValues(current => ({ ...current, [field]: event.target.value }))} /></label>)}
      {selected?.body !== undefined && <label className="json-input">JSON request body
        <textarea spellCheck={false} value={body} onChange={event => setBody(event.target.value)} />
        <small>Request contents are held in page memory only. Avoid pasting secrets on a shared screen.</small>
      </label>}
      <button className="button primary" disabled={busy || !selected || fields.some(field => !pathValues[field])}
        onClick={() => selected && void execute(selected, pathValues, body)}>{busy ? "Working…" : "Run operation"}</button>
    </div>
    {error && <p className="config-error" role="alert">{error}</p>}
    <div className="response-panel" aria-live="polite">
      <div className="response-heading"><strong>Response</strong>{selected && <code>{selected.method.toUpperCase()} {selected.path}</code>}</div>
      {result === undefined ? <p className="health-empty">Run an operation to view scoped data.</p> : <DataView value={result} />}
    </div>
  </section>;
}

function DataView({ value }: { value: unknown }) {
  if (Array.isArray(value) && value.length === 0) return <p className="health-empty">No records found in this scope.</p>;
  if (Array.isArray(value) && value.every(isRecord)) {
    const columns = [...new Set(value.flatMap(item => Object.keys(item)))];
    return <div className="table-wrap"><table><thead><tr>{columns.map(key => <th key={key}>{key}</th>)}</tr></thead>
      <tbody>{value.map((item, index) => <tr key={index}>{columns.map(key => <td key={key}>
        {formatValue(item[key])}</td>)}</tr>)}</tbody></table></div>;
  }
  return <pre className="json-output">{JSON.stringify(value, null, 2)}</pre>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatValue(value: unknown) {
  if (value === null || value === undefined) return "—";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function SiteHealth({ health, ready, configError, issues, clearIssues }: {
  health: ProbeState; ready: ProbeState; configError: string;
  issues: BrowserIssue[]; clearIssues: () => void;
}) {
  const checks = [
    { name: "API service", state: probeLabel(health, "Operational"),
      detail: health === "checking" ? "Waiting for the liveness response."
        : health === "available" ? "The public liveness endpoint responded."
          : "Check the API service, network and configured API origin." },
    { name: "Database connection", state: probeLabel(ready, "Ready"),
      detail: ready === "checking" ? "Waiting for the readiness response."
        : ready === "available" ? "The API connected to PostgreSQL."
          : "Check the API database configuration and connection." },
    { name: "Frontend API configuration", state: configError ? "Invalid" : "Valid format",
      detail: configError || "The API origin format is valid. Connectivity is checked separately." },
    { name: "Database migrations", state: "Not checked",
      detail: "Readiness does not verify migrations. Run npm run db:status with a separate migration connection." },
    { name: "Console sign-in", state: "Available",
      detail: "Provisioned operators can sign in with their tenant and application scope." },
  ];
  return <div className="health-sections">
    <section className="panel" aria-labelledby="health-checks-heading">
      <div className="panel-head"><div><p className="mini-label">LIVE DIAGNOSTICS</p>
        <h2 id="health-checks-heading">System checks</h2></div></div>
      <p className="panel-intro">These checks are limited; a ready database does not guarantee that the application is fully configured.</p>
      <ul className="health-list" aria-live="polite">
        {checks.map(check => <li key={check.name}>
          <div><strong>{check.name}</strong><p>{check.detail}</p></div><span>{check.state}</span>
        </li>)}
      </ul>
    </section>
    <section className="panel" aria-labelledby="browser-issues-heading">
      <div className="panel-head"><div><p className="mini-label">THIS PAGE SESSION</p>
        <h2 id="browser-issues-heading">Browser errors</h2></div>
        {issues.length > 0 && <button className="button secondary" onClick={clearIssues}>Clear errors</button>}
      </div>
      <p className="panel-intro">Only error categories and times are kept in this page's memory, up to 20 entries. No messages, URLs, credentials or user details are collected.</p>
      {issues.length === 0 ? <p className="health-empty">No browser errors recorded since the page loaded or the list was cleared.</p>
        : <ul className="health-list" aria-live="polite">
          {issues.map((issue, index) => <li key={`${issue.time}-${index}`}>
            <strong>{issue.kind === "render" ? "Page rendering error"
              : issue.kind === "promise" ? "Unhandled browser request or task" : "Browser or resource error"}</strong>
            <time dateTime={issue.time}>{new Date(issue.time).toLocaleTimeString()}</time>
          </li>)}
        </ul>}
      <p className="docs-note">Errors before this page loaded and errors handled by the application may not appear. Persistent error history is not available.</p>
    </section>
  </div>;
}

function Overview({ health, ready, configError, navigate }: {
  health: ProbeState; ready: ProbeState; configError: string; navigate: (id: string) => void;
}) {
  return <>
    <section className="welcome-banner" aria-labelledby="welcome-heading">
      <div className="welcome-copy">
        <div className="banner-kicker"><span /> THE AUTHLAB CONSOLE</div>
        <h2 id="welcome-heading">A clearer view of<br />identity & access.</h2>
        <p>A workspace for understanding and managing your identity infrastructure. Built to keep your boundaries in focus.</p>
        <button className="banner-link" onClick={() => navigate("docs")}>Explore the API <ArrowRight size={16} /></button>
      </div>
      <div className="banner-art" aria-hidden="true">
        <div className="art-ring ring-one" /><div className="art-ring ring-two" /><div className="art-ring ring-three" />
        <div className="art-node node-a" /><div className="art-node node-b" /><div className="art-node node-c" />
        <div className="art-core"><Shield size={43} strokeWidth={1.3} /><span><Check size={14} /></span></div>
      </div>
      <div className="banner-caption">A MORE INTENTIONAL<br />APPROACH TO ACCESS <span>↗</span></div>
    </section>

    <div className="section-heading"><div><p className="mini-label">AT A GLANCE</p><h2>System status</h2></div><span className="live-label"><span /> LIVE PROBES</span></div>
    {configError && <p className="config-error" role="alert">{configError}</p>}
    <div className="status-grid" aria-live="polite">
      <StatusCard icon={Activity} title="API service" value={probeLabel(health, "Operational")} state={health} description="Public liveness endpoint" />
      <StatusCard icon={Database} title="Database" value={probeLabel(ready, "Ready")} state={ready} description="API readiness endpoint" />
      <StatusCard icon={LockKeyhole} title="Console sign-in" value="Operator access" state="available" description="Scoped, short-lived sessions" />
    </div>

    <div className="content-grid">
      <section className="panel access-panel">
        <div className="panel-head"><div><p className="mini-label">YOUR WORKSPACE</p><h2>Access overview</h2></div><div className="panel-icon"><ShieldCheck size={18} /></div></div>
        <div className="empty-visual"><div className="empty-ring"><LockKeyhole size={24} /></div><span className="empty-spark spark-one">✳</span><span className="empty-spark spark-two">✦</span></div>
        <h3>Sign in to manage identity</h3>
        <p>Protected user, group, role, and policy data is available to provisioned operators with the matching duty and application scope.</p>
        <span className="inline-tag"><span /> OPERATOR SESSION REQUIRED</span>
      </section>
      <section className="panel getting-started">
        <div className="panel-head"><div><p className="mini-label">GETTING STARTED</p><h2>Build with confidence</h2></div><div className="panel-icon"><BookOpen size={18} /></div></div>
        <p className="panel-intro">Explore what's available in this foundation release.</p>
        <button className="guide-item" onClick={() => navigate("docs")}><span className="guide-number">01</span><span><strong>Explore the admin API</strong><small>Review supported endpoints and duties</small></span><ChevronRight size={17} /></button>
        <button className="guide-item" onClick={() => navigate("tenants")}><span className="guide-number">02</span><span><strong>Understand tenant boundaries</strong><small>See how identity is organized</small></span><ChevronRight size={17} /></button>
        <button className="guide-item" onClick={() => navigate("oauth")}><span className="guide-number">03</span><span><strong>Review authentication status</strong><small>Learn what's still being built</small></span><ChevronRight size={17} /></button>
        <div className="warning-note"><ShieldAlert size={18} /><span><strong>Foundation only.</strong> Do not use this build to protect real services.</span></div>
      </section>
    </div>
  </>;
}

function StatusCard({ icon: Icon, title, value, state, description }: {
  icon: LucideIcon; title: string; value: string; state: ProbeState; description: string;
}) {
  return <div className="status-card">
    <div className="status-top"><span className="status-icon"><Icon size={19} /></span><StatusDot state={state} /></div>
    <p>{title}</p><strong>{value}</strong><small>{description}</small>
  </div>;
}

function Unavailable({ section, navigate }: { section: Section; navigate: (id: string) => void }) {
  const Icon = section.icon;
  return <section className="panel unavailable-panel">
    <div className="unavailable-icon"><Icon size={25} /></div>
    <p className="mini-label">FEATURE STATUS</p>
    <h2>Not available in the console yet</h2>
    <p>{section.availability}</p>
    <button className="button secondary" onClick={() => navigate("docs")}><BookOpen size={16} /> Explore API documentation <ArrowRight size={15} /></button>
  </section>;
}

function Documentation() {
  const [search, setSearch] = useState("");
  const [duty, setDuty] = useState("ALL");
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => adminOperations.filter(operation =>
    (duty === "ALL" || operation.duty === duty) &&
    `${operation.method} ${operation.path} ${operation.duty}`.toLowerCase().includes(search.toLowerCase()),
  ), [search, duty]);
  const pages = Math.max(1, Math.ceil(filtered.length / 10));
  const visible = filtered.slice(page * 10, page * 10 + 10);

  return <section className="panel documentation">
    <div className="panel-head"><div><p className="mini-label">REFERENCE</p><h2>Administrative API</h2></div><span className="inline-tag"><span /> {adminOperations.length} OPERATIONS</span></div>
    <p className="panel-intro">Existing administrative operations require an operator session and the indicated duty. Sign in to run them from the API playground.</p>
    <div className="base-path"><span>BASE PATH</span><code>/api/admin/tenants/{"{tenantId}"}/applications/{"{applicationId}"}</code></div>
    <div className="table-controls">
      <label className="search-field"><Search size={16} /><span className="sr-only">Search API operations</span><input value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} placeholder="Search operations..." /></label>
      <label className="filter-field"><span className="sr-only">Filter by duty</span><select value={duty} onChange={event => { setDuty(event.target.value); setPage(0); }}><option value="ALL">All duties</option><option>IDENTITY</option><option>ACCESS</option><option>REVIEW</option></select></label>
    </div>
    <div className="table-wrap"><table><thead><tr><th>METHOD</th><th>ENDPOINT</th><th>DUTY</th><th>DESCRIPTION</th></tr></thead><tbody>
      {visible.map(operation => <tr key={`${operation.method} ${operation.path}`}><td><span className={`method ${operation.method}`}>{operation.method.toUpperCase()}</span></td><td><code>{operation.path.replace(/:(\w+)/g, "{$1}")}</code></td><td>{operation.duty}</td><td>{operation.platform ? "Platform scope" : "Selected application scope"}</td></tr>)}
    </tbody></table>
    {visible.length === 0 && <p className="table-empty">No operations match your search.</p>}</div>
    <div className="pagination"><span>{filtered.length} {filtered.length === 1 ? "operation" : "operations"} · Page {page + 1} of {pages}</span><div><button className="icon-button" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button><button className="icon-button" aria-label="Next page" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button></div></div>
    <p className="docs-note">This lists implemented management APIs. Tenant provisioning, application registration, OAuth/OIDC client setup, SAML, MFA, audit-log browsing, and security-event browsing are not implemented.</p>
  </section>;
}

export { App };
