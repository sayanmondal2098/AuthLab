import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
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
  { id: "users", label: "Users", group: "DIRECTORY", icon: UsersRound, description: "Manage identities within a tenant.", availability: "The administrative API supports user provisioning and password resets. Console access requires secure sign-in, which is not yet available." },
  { id: "groups", label: "Groups", group: "DIRECTORY", icon: Users, description: "Organize identities and access together.", availability: "The administrative API supports groups and memberships. Console access requires secure sign-in, which is not yet available." },
  { id: "roles", label: "Roles", group: "ACCESS CONTROL", icon: ShieldCheck, description: "Define reusable sets of permissions.", availability: "The administrative API supports roles and grants. The role-permission matrix is not yet available in the console." },
  { id: "permissions", label: "Permissions", group: "ACCESS CONTROL", icon: KeyRound, description: "Define the actions applications can authorize.", availability: "The administrative API supports permissions. Console management requires secure sign-in, which is not yet available." },
  { id: "policies", label: "Policies", group: "ACCESS CONTROL", icon: GitBranch, description: "Refine access with authorization policies.", availability: "The administrative API supports policies and permission simulation. The console editor and simulator are not yet available." },
  { id: "applications", label: "Applications", group: "AUTHENTICATION", icon: AppWindow, description: "Register applications that use AuthLab.", availability: "Application registration is not yet available through the console or administrative API." },
  { id: "oauth", label: "OAuth & OIDC", group: "AUTHENTICATION", icon: ArrowDownUp, description: "Configure standards-based identity flows.", availability: "The OAuth and OpenID Connect issuer, discovery, and client configuration are not implemented." },
  { id: "saml", label: "SAML", group: "AUTHENTICATION", icon: Network, description: "Manage enterprise federation.", availability: "SAML identity-provider flows and configuration are not implemented." },
  { id: "sessions", label: "Sessions", group: "AUTHENTICATION", icon: Activity, description: "Review and revoke active sessions.", availability: "The administrative API can list and revoke sessions in an authorized application. Console access requires secure sign-in." },
  { id: "mfa", label: "Multi-factor auth", group: "AUTHENTICATION", icon: Fingerprint, description: "Add another layer of account protection.", availability: "MFA, recovery codes, and passkeys are not implemented." },
  { id: "health", label: "Site health", group: "MONITORING", icon: Activity, description: "Check service status and browser errors.", availability: "" },
  { id: "audit", label: "Audit logs", group: "MONITORING", icon: ClipboardList, description: "Review administrative activity.", availability: "Audit records are stored by the backend, but an audit log API and console are not yet available." },
  { id: "security", label: "Security events", group: "MONITORING", icon: ShieldAlert, description: "Investigate security-relevant activity.", availability: "Security event storage exists, but an event API and console are not yet available." },
  { id: "playground", label: "API playground", group: "DEVELOPER", icon: Braces, description: "Explore authenticated API requests.", availability: "The interactive API playground requires secure console authentication, which is not yet implemented." },
  { id: "settings", label: "Settings", group: "DEVELOPER", icon: Settings2, description: "Configure your AuthLab deployment.", availability: "System settings are configured by the operator. A settings API is not yet available." },
  { id: "docs", label: "Documentation", group: "DEVELOPER", icon: BookOpen, description: "Explore the administrative API.", availability: "" },
];

const operations = [
  { method: "GET", path: "/users", duty: "IDENTITY", detail: "List tenant users (platform application)" },
  { method: "POST", path: "/users", duty: "IDENTITY", detail: "Create a user (platform application)" },
  { method: "POST", path: "/users/{userId}/reset-password", duty: "IDENTITY", detail: "Replace a user's password" },
  { method: "GET", path: "/users/{userId}/sessions", duty: "IDENTITY", detail: "List active application sessions" },
  { method: "GET", path: "/groups", duty: "ACCESS", detail: "List tenant groups (platform application)" },
  { method: "GET", path: "/roles", duty: "ACCESS", detail: "List application roles" },
  { method: "GET", path: "/permissions", duty: "ACCESS", detail: "List application permissions" },
  { method: "GET", path: "/policies", duty: "ACCESS", detail: "List application policies" },
  { method: "POST", path: "/simulate", duty: "REVIEW", detail: "Simulate an authorization decision" },
];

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
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [menuOpen, setMenuOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [health, setHealth] = useState<ProbeState>("checking");
  const [ready, setReady] = useState<ProbeState>("checking");
  const [configError, setConfigError] = useState("");
  const [browserIssues, setBrowserIssues] = useState<BrowserIssue[]>([]);
  const current = sections.find(section => section.id === active) ?? sections[0];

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
            <div className="avatar" aria-label="Not signed in"><LockKeyhole size={15} /></div>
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
          <PageBoundary key={active} onError={() => recordBrowserIssue("render")}>
            {active === "overview"
              ? <Overview health={health} ready={ready} configError={configError} navigate={navigate} />
              : active === "health"
                ? <SiteHealth health={health} ready={ready} configError={configError}
                    issues={browserIssues} clearIssues={() => setBrowserIssues([])} />
                : active === "docs" ? <Documentation /> : <Unavailable section={current} navigate={navigate} />}
          </PageBoundary>
          <footer className="footer"><span><span className="footer-mark">◆</span> AUTHLAB <span className="footer-divider">/</span> IDENTITY, CLEARLY.</span><span>FOUNDATION RELEASE <span className="footer-divider">·</span> NO DEMO DATA</span></footer>
        </div>
      </main>
    </div>
  );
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
    { name: "Console sign-in", state: "Not available",
      detail: "Operator sign-in is not implemented. Protected dashboard features remain unavailable." },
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
      <p className="docs-note">Errors before this page loaded and errors handled by the application may not appear. Protected persistent user error history is not available until secure sign-in is implemented.</p>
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
      <StatusCard icon={LockKeyhole} title="Console sign-in" value="Not available" state="unavailable" description="OIDC authentication pending" />
    </div>

    <div className="content-grid">
      <section className="panel access-panel">
        <div className="panel-head"><div><p className="mini-label">YOUR WORKSPACE</p><h2>Access overview</h2></div><div className="panel-icon"><ShieldCheck size={18} /></div></div>
        <div className="empty-visual"><div className="empty-ring"><LockKeyhole size={24} /></div><span className="empty-spark spark-one">✳</span><span className="empty-spark spark-two">✦</span></div>
        <h3>Secure sign-in is coming</h3>
        <p>Interactive authentication is not implemented. User, role, and activity data cannot be displayed until a secure session is available.</p>
        <span className="inline-tag"><span /> AUTHENTICATION PENDING</span>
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
  const filtered = useMemo(() => operations.filter(operation =>
    (duty === "ALL" || operation.duty === duty) &&
    `${operation.method} ${operation.path} ${operation.detail}`.toLowerCase().includes(search.toLowerCase()),
  ), [search, duty]);
  const pages = Math.max(1, Math.ceil(filtered.length / 5));
  const visible = filtered.slice(page * 5, page * 5 + 5);

  return <section className="panel documentation">
    <div className="panel-head"><div><p className="mini-label">REFERENCE</p><h2>Administrative API</h2></div><span className="inline-tag"><span /> SELECTED OPERATIONS</span></div>
    <p className="panel-intro">These existing endpoints require an operator session and the indicated duty. The console cannot make authenticated requests yet.</p>
    <div className="base-path"><span>BASE PATH</span><code>/api/admin/tenants/{"{tenantId}"}/applications/{"{applicationId}"}</code></div>
    <div className="table-controls">
      <label className="search-field"><Search size={16} /><span className="sr-only">Search API operations</span><input value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} placeholder="Search operations..." /></label>
      <label className="filter-field"><span className="sr-only">Filter by duty</span><select value={duty} onChange={event => { setDuty(event.target.value); setPage(0); }}><option value="ALL">All duties</option><option>IDENTITY</option><option>ACCESS</option><option>REVIEW</option></select></label>
    </div>
    <div className="table-wrap"><table><thead><tr><th>METHOD</th><th>ENDPOINT</th><th>DUTY</th><th>DESCRIPTION</th></tr></thead><tbody>
      {visible.map(operation => <tr key={`${operation.method} ${operation.path}`}><td><span className={`method ${operation.method.toLowerCase()}`}>{operation.method}</span></td><td><code>{operation.path}</code></td><td>{operation.duty}</td><td>{operation.detail}</td></tr>)}
    </tbody></table>
    {visible.length === 0 && <p className="table-empty">No operations match your search.</p>}</div>
    <div className="pagination"><span>{filtered.length} {filtered.length === 1 ? "operation" : "operations"} · Page {page + 1} of {pages}</span><div><button className="icon-button" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button><button className="icon-button" aria-label="Next page" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button></div></div>
    <p className="docs-note">This is a selected reference, not a complete API contract. See the repository's OpenAPI specification for all operations.</p>
  </section>;
}

export { App };
