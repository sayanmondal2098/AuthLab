import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AdminApiError, hasDuty, adminOperations, adminRequest, type AdminOperation, type AdminSession } from "./admin";

type Field = {
  key: string;
  label: string;
  type?: "email" | "password" | "number" | "select" | "json" | "datetime-local";
  optional?: boolean;
  options?: string[];
  placeholder?: string;
};
type Action = {
  label: string;
  method: AdminOperation["method"];
  path: string;
  fields?: Field[];
  body?: (values: Record<string, string>) => Record<string, unknown>;
};

function operation(method: AdminOperation["method"], path: string) {
  const found = adminOperations.find(item => item.method === method && item.path === path);
  if (!found) throw new Error(`Missing admin operation: ${method} ${path}`);
  return found;
}

const definitions: Record<string, { list?: string; actions: Action[] }> = {
  users: {
    list: "/users",
    actions: [
      { label: "Create user", method: "post", path: "/users", fields: [
        { key: "email", label: "Email", type: "email" },
        { key: "displayName", label: "Display name", optional: true },
      ], body: values => ({ email: values.email, ...(values.displayName ? { profile: { displayName: values.displayName } } : {}) }) },
      { label: "Update user status or email", method: "patch", path: "/users/:userId", fields: [
        { key: "userId", label: "User ID" }, { key: "email", label: "New email", type: "email", optional: true },
        { key: "active", label: "Account status", type: "select", options: ["unchanged", "active", "deactivated"] },
      ], body: values => ({ ...(values.email ? { email: values.email } : {}),
        ...(values.active !== "unchanged" ? { active: values.active === "active" } : {}) }) },
      { label: "Set profile", method: "put", path: "/users/:userId/profile", fields: [
        { key: "userId", label: "User ID" }, { key: "displayName", label: "Display name" },
        { key: "locale", label: "Locale", optional: true },
      ], body: values => ({ displayName: values.displayName, ...(values.locale ? { locale: values.locale } : {}) }) },
      { label: "Reset password", method: "post", path: "/users/:userId/reset-password", fields: [
        { key: "userId", label: "User ID" },
        { key: "password", label: "New password (15–256 characters)", type: "password" },
      ], body: values => ({ password: values.password }) },
      { label: "List user sessions", method: "get", path: "/users/:userId/sessions", fields: [
        { key: "userId", label: "User ID" },
      ] },
      { label: "Revoke all user sessions", method: "delete", path: "/users/:userId/sessions", fields: [
        { key: "userId", label: "User ID" },
      ] },
      { label: "Revoke one session", method: "delete", path: "/users/:userId/sessions/:sessionId", fields: [
        { key: "userId", label: "User ID" }, { key: "sessionId", label: "Session ID" },
      ] },
    ],
  },
  groups: {
    list: "/groups",
    actions: [
      { label: "Create group", method: "post", path: "/groups", fields: [{ key: "name", label: "Group name" }],
        body: values => ({ name: values.name }) },
      { label: "Assign role to group", method: "put", path: "/groups/:groupId/roles/:roleId", fields: [
        { key: "groupId", label: "Group" }, { key: "roleId", label: "Role" },
      ] },
      { label: "Remove role from group", method: "delete", path: "/groups/:groupId/roles/:roleId", fields: [
        { key: "groupId", label: "Group" }, { key: "roleId", label: "Role" },
      ] },
      { label: "Rename group", method: "patch", path: "/groups/:groupId", fields: [
        { key: "groupId", label: "Group ID" }, { key: "name", label: "New name" },
      ], body: values => ({ name: values.name }) },
      { label: "Delete group", method: "delete", path: "/groups/:groupId", fields: [{ key: "groupId", label: "Group ID" }] },
      { label: "Add group member", method: "put", path: "/groups/:groupId/members/:userId", fields: [
        { key: "groupId", label: "Group ID" }, { key: "userId", label: "User ID" },
      ] },
      { label: "Remove group member", method: "delete", path: "/groups/:groupId/members/:userId", fields: [
        { key: "groupId", label: "Group ID" }, { key: "userId", label: "User ID" },
      ] },
    ],
  },
  roles: {
    list: "/roles",
    actions: [
      { label: "Create role", method: "post", path: "/roles", fields: [
        { key: "name", label: "Role name" }, { key: "rank", label: "Rank (0–10000)", type: "number", optional: true },
        { key: "conflictSet", label: "Conflict set", optional: true },
      ], body: values => ({ name: values.name, ...(values.rank ? { rank: Number(values.rank) } : {}),
        ...(values.conflictSet ? { conflictSet: values.conflictSet } : {}) }) },
      { label: "Grant temporary role", method: "post", path: "/users/:userId/temporary-roles", fields: [
        { key: "roleId", label: "Role" }, { key: "userId", label: "User ID" },
        { key: "startsAt", label: "Starts at (local time)", type: "datetime-local", optional: true },
        { key: "expiresAt", label: "Expires at (local time)", type: "datetime-local" },
      ], body: v => ({ roleId: v.roleId, ...(v.startsAt ? { startsAt: new Date(v.startsAt).toISOString() } : {}),
        expiresAt: new Date(v.expiresAt).toISOString() }) },
      { label: "Revoke temporary role", method: "delete", path: "/users/:userId/temporary-roles/:assignmentId", fields: [
        { key: "userId", label: "User ID" }, { key: "assignmentId", label: "Temporary assignment" },
      ] },
      { label: "Update role", method: "patch", path: "/roles/:roleId", fields: [
        { key: "roleId", label: "Role ID" }, { key: "name", label: "New name", optional: true },
        { key: "rank", label: "New rank", type: "number", optional: true },
        { key: "conflictSet", label: "New conflict set", optional: true },
      ], body: v => {
        if (!v.name && !v.rank && !v.conflictSet) throw new Error("Enter a name, rank or conflict set.");
        return { ...(v.name ? { name: v.name } : {}), ...(v.rank ? { rank: Number(v.rank) } : {}),
          ...(v.conflictSet ? { conflictSet: v.conflictSet } : {}) };
      } },
      { label: "Delete role", method: "delete", path: "/roles/:roleId", fields: [{ key: "roleId", label: "Role ID" }] },
      { label: "Link permission to role", method: "put", path: "/roles/:roleId/permissions/:permissionId", fields: [
        { key: "roleId", label: "Role ID" }, { key: "permissionId", label: "Permission ID" },
      ] },
      { label: "Remove permission from role", method: "delete", path: "/roles/:roleId/permissions/:permissionId", fields: [
        { key: "roleId", label: "Role ID" }, { key: "permissionId", label: "Permission ID" },
      ] },
      { label: "Assign role to user", method: "put", path: "/users/:userId/roles/:roleId", fields: [
        { key: "userId", label: "User ID" }, { key: "roleId", label: "Role ID" },
      ] },
      { label: "Remove role from user", method: "delete", path: "/users/:userId/roles/:roleId", fields: [
        { key: "userId", label: "User ID" }, { key: "roleId", label: "Role ID" },
      ] },
      { label: "Assign role to group", method: "put", path: "/groups/:groupId/roles/:roleId", fields: [
        { key: "groupId", label: "Group ID" }, { key: "roleId", label: "Role ID" },
      ] },
      { label: "Remove role from group", method: "delete", path: "/groups/:groupId/roles/:roleId", fields: [
        { key: "groupId", label: "Group ID" }, { key: "roleId", label: "Role ID" },
      ] },
      { label: "Make this role inherit another", method: "put", path: "/roles/:roleId/children/:childId", fields: [
        { key: "roleId", label: "Parent role ID" }, { key: "childId", label: "Child role ID" },
      ] },
      { label: "Remove inherited role", method: "delete", path: "/roles/:roleId/children/:childId", fields: [
        { key: "roleId", label: "Parent role ID" }, { key: "childId", label: "Child role ID" },
      ] },
    ],
  },
  permissions: {
    list: "/permissions",
    actions: [
      { label: "Create permission", method: "post", path: "/permissions", fields: [
        { key: "resource", label: "Resource" }, { key: "action", label: "Action" },
      ], body: values => ({ resource: values.resource, action: values.action }) },
      { label: "Delete unused permission", method: "delete", path: "/permissions/:permissionId", fields: [
        { key: "permissionId", label: "Permission" },
      ] },
    ],
  },
  review: {
    actions: [
      { label: "Effective permissions", method: "get", path: "/users/:userId/effective-permissions",
        fields: [{ key: "userId", label: "User ID" }] },
      { label: "Simulate access", method: "post", path: "/simulate", fields: [
        { key: "userId", label: "User ID" }, { key: "resource", label: "Resource" },
        { key: "action", label: "Action" }, { key: "ownerId", label: "Owner ID", optional: true },
        { key: "resourceId", label: "Resource ID", optional: true },
        { key: "classification", label: "Classification", optional: true },
      ], body: ({ userId, resource, action, ...attributes }) => ({ userId, resource, action,
        attributes: Object.fromEntries(Object.entries(attributes).filter(([, value]) => value)) }) },
    ],
  },
  policies: {
    list: "/policies",
    actions: [
      { label: "Create policy", method: "post", path: "/policies", fields: [
        { key: "name", label: "Policy name" }, { key: "permissionId", label: "Permission ID" },
        { key: "effect", label: "Effect", type: "select", options: ["ALLOW", "DENY"] },
        { key: "conditions", label: "Conditions (JSON)", type: "json", optional: true, placeholder: "{}" },
      ], body: values => ({ name: values.name, permissionId: values.permissionId, effect: values.effect,
        conditions: values.conditions ? parseObject(values.conditions, "Conditions") : {} }) },
      { label: "Enable or disable policy", method: "patch", path: "/policies/:policyId", fields: [
        { key: "policyId", label: "Policy" }, { key: "enabled", label: "Status", type: "select", options: ["enabled", "disabled"] },
      ], body: v => ({ enabled: v.enabled === "enabled" }) },
      { label: "Delete policy", method: "delete", path: "/policies/:policyId", fields: [
        { key: "policyId", label: "Policy ID" },
      ] },
    ],
  },
  sessions: {
    actions: [
      { label: "List active sessions", method: "get", path: "/users/:userId/sessions", fields: [
        { key: "userId", label: "User ID" },
      ] },
      { label: "Revoke all user sessions", method: "delete", path: "/users/:userId/sessions", fields: [
        { key: "userId", label: "User ID" },
      ] },
      { label: "Revoke one session", method: "delete", path: "/users/:userId/sessions/:sessionId", fields: [
        { key: "userId", label: "User ID" }, { key: "sessionId", label: "Session ID" },
      ] },
    ],
  },
};

function errorMessage(error: unknown) {
  if (!(error instanceof AdminApiError)) return error instanceof Error ? error.message : "The request failed.";
  if (error.status === 401) return "Your operator session has expired. Sign in again.";
  if (error.status === 403) return "This operator duty or application scope cannot perform that operation.";
  if (error.status === 404) return "The requested record was not found in this scope.";
  if (error.code === "inactive_member") return "Activate the user before adding them to a group.";
  if (error.code === "invalid_window") return "Expiry must be later than the start time and in the future.";
  if (error.status === 409) return "Check for duplicate entries, conflicting roles or links that must be removed first.";
  if (error.status === 429) return "The API is busy or rate limited. Try again shortly.";
  return `The API request failed (${error.code}).`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function display(value: unknown) {
  return value === null || value === undefined ? "—"
    : typeof value === "object" ? JSON.stringify(value) : String(value);
}

function parseObject(value: string, label: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(value); }
  catch { throw new Error(`${label} must be valid JSON.`); }
  if (!isRecord(parsed)) throw new Error(`${label} must be a JSON object.`);
  return parsed;
}

function initialValues(action: Action | undefined, section: string, selectedRecord: string) {
  const initial = Object.fromEntries((action?.fields ?? []).map(field =>
    [field.key, field.key === "active" ? "unchanged" : field.key === "effect" ? "ALLOW"
      : field.key === "enabled" ? "enabled" : field.key === "conditions" ? "{}" : ""]));
  const primaryKey = section === "users" || section === "sessions" ? "userId"
    : section === "groups" ? "groupId" : section === "roles" ? "roleId" : section === "policies" ? "policyId" : section === "permissions" ? "permissionId" : "";
  if (primaryKey && selectedRecord && Object.hasOwn(initial, primaryKey)) initial[primaryKey] = selectedRecord;
  return initial;
}

type Choice = { id: string; label: string; active?: boolean };
function choices(rows: unknown[]): Choice[] {
  return rows.flatMap(row => isRecord(row) && typeof row.id === "string"
    ? [{ id: row.id, label: String(row.name ?? row.label ?? row.code ?? row.id), active: row.active !== false }] : []);
}

function relatedIds(value: unknown, kind: "member" | "role") {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!isRecord(item)) return [];
    const id = kind === "role" ? item.roleId : isRecord(item.membership) ? item.membership.userId : undefined;
    return typeof id === "string" ? [id] : [];
  });
}

export function GuidedAdminWorkspace({ section, session, onSessionExpired }: {
  section: string; session: AdminSession; onSessionExpired: () => void;
}) {
  const definition = definitions[section];
  const listOperation = definition?.list ? operation("get", definition.list) : undefined;
  const actions = useMemo(() => (definition?.actions ?? []).filter(action => {
    const candidate = operation(action.method, action.path);
    if (section === "groups" && !session.scope.platform) return false;
    return hasDuty(session, candidate.duty) && (!candidate.platform || session.scope.platform);
  }), [definition, section, session]);
  const [records, setRecords] = useState<unknown[]>([]);
  const [lookups, setLookups] = useState<Record<string, Choice[]>>({});
  const [selectedRecord, setSelectedRecord] = useState("");
  const [selectedAction, setSelectedAction] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<unknown>();

  const availableList = listOperation &&
    hasDuty(session, listOperation.duty) && (!listOperation.platform || session.scope.platform)
    ? listOperation : undefined;
  const currentAction = actions.find(action => `${action.method} ${action.path}` === selectedAction) ?? actions[0];
  const group = records.filter(isRecord).find(row => row.id === values.groupId);
  const memberIds = relatedIds(group?.groupMemberships, "member");
  const roleIds = relatedIds(group?.groupRoles, "role");
  const removing = currentAction?.method === "delete";
  function options(key: string): Choice[] | undefined {
    if (key === "assignmentId") {
      return records.filter(isRecord).flatMap(role => Array.isArray(role.temporaryRoleAssignments)
        ? role.temporaryRoleAssignments.filter(isRecord).flatMap(grant =>
          isRecord(grant.membership) && grant.membership.userId === values.userId && !grant.revokedAt
            ? [{ id: String(grant.id), label: String(role.name) + " until " + new Date(String(grant.expiresAt)).toLocaleString() }]
            : []) : []);
    }
    const items = lookups[key === "childId" ? "roleId" : key];
    if (!items) return;
    if (key === "childId") return items.filter(item => item.id !== values.roleId);
    if (section !== "groups" || (key !== "userId" && key !== "roleId")) return items;
    const linked = key === "userId" ? memberIds : roleIds;
    return items.filter(item => linked.includes(item.id) === removing && (removing || item.active));
  }
  function choose(key: string, value: string) {
    setConfirmed(false);
    setValues(current => ({ ...current, [key]: value,
      ...(section === "groups" && key === "groupId" ? { userId: "", roleId: "" } : {}),
      ...(key === "userId" && "assignmentId" in current ? { assignmentId: "" } : {}),
      ...(key === "roleId" && "childId" in current ? { childId: "" } : {}),
    }));
  }
  const columns = useMemo(() => [...new Set(records.flatMap(record => isRecord(record) ? Object.keys(record) : []))],
    [records]);

  async function refresh() {
    if (!availableList) return;
    setLoading(true);
    setError("");
    try {
      const response = await adminRequest(session, availableList, {}, "");
      if (!Array.isArray(response)) throw new Error("The API returned an unexpected record list.");
      const next: Record<string, Choice[]> = {};
      const sources: Record<string, string> = {
        roleId: "/roles", permissionId: "/permissions", policyId: "/policies", groupId: "/groups", userId: "/group-candidates",
      };
      for (const [key, path] of Object.entries(sources)) {
        if (key === "userId" && definition.list === "/users") continue;
        if (!actions.some(action => action.fields?.some(field => field.key === key))) continue;
        const source = operation("get", path);
        if (!hasDuty(session, source.duty) || (source.platform && !session.scope.platform)) continue;
        let rows: unknown;
        try { rows = path === definition.list ? response : await adminRequest(session, source, {}, ""); }
        catch (lookupError) {
          if (path === "/group-candidates" && lookupError instanceof AdminApiError && lookupError.status === 404) continue;
          throw lookupError;
        }
        if (!Array.isArray(rows)) throw new Error("Unable to load assignment choices.");
        next[key] = choices(rows);
      }
      setLookups(next);
      setRecords(response);
    } catch (requestError) {
      if (requestError instanceof AdminApiError && requestError.status === 401) onSessionExpired();
      setError(errorMessage(requestError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setRecords([]);
    setSelectedRecord("");
    const firstAction = actions[0];
    setSelectedAction(firstAction ? `${firstAction.method} ${firstAction.path}` : "");
    setValues(initialValues(firstAction, section, ""));
    setConfirmed(false);
    setResult(undefined);
    setError("");
    if (availableList) void refresh();
  }, [section, session.sessionId]);

  function selectAction(value: string) {
    setSelectedAction(value);
    const action = actions.find(item => `${item.method} ${item.path}` === value);
    setValues(initialValues(action, section, selectedRecord));
    setConfirmed(false);
    setResult(undefined);
    setError("");
    setNotice("");
  }

  function useRecord(id: string) {
    setConfirmed(false);
    setSelectedRecord(id);
    if (section === "groups" && currentAction?.path === "/groups") {
      const action = actions.find(item => item.path === "/groups/:groupId/members/:userId" && item.method === "put");
      if (action) {
        selectAction(action.method + " " + action.path);
        setValues(initialValues(action, section, id));
        return;
      }
    }
    if (!currentAction) return;
    const primaryKey = section === "users" || section === "sessions" ? "userId"
      : section === "groups" ? "groupId" : section === "roles" ? "roleId" : section === "policies" ? "policyId" : section === "permissions" ? "permissionId" : "";
    if (primaryKey && currentAction.fields?.some(field => field.key === primaryKey)) {
      choose(primaryKey, id);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!currentAction) return;
    const missing = (currentAction.fields ?? []).find(field => !field.optional && !values[field.key]?.trim());
    if (missing) {
      setError(`${missing.label} is required.`);
      return;
    }
    if (values.password && (values.password.length < 15 || values.password.length > 256)) {
      setError("Passwords must be 15 to 256 characters.");
      return;
    }
    if (currentAction.path === "/users/:userId" && !values.email &&
        (values.active === "unchanged" || !values.active)) {
      setError("Enter a new email or choose an account status.");
      return;
    }
    if (currentAction.method === "delete" && !confirmed) {
      setError("Confirm this removal before continuing.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const pathValues: Record<string, string> = {};
      for (const field of currentAction.fields ?? []) {
        if (currentAction.path.includes(`:${field.key}`)) pathValues[field.key] = values[field.key];
      }
      const input = currentAction.body ? JSON.stringify(currentAction.body(values)) : "";
      const response = await adminRequest(session, operation(currentAction.method, currentAction.path), pathValues, input);
      setResult(response);
      setNotice("Operation completed.");
      if (currentAction.method !== "get") {
        setConfirmed(false);
        const selected = currentAction.path === definition.list && isRecord(response) && typeof response.id === "string"
          ? response.id : removing && currentAction.path.split("/").length === 3 ? ""
            : section === "groups" ? values.groupId : selectedRecord;
        setSelectedRecord(selected);
        setValues(initialValues(currentAction, section, selected));
        await refresh();
      }
    } catch (requestError) {
      if (requestError instanceof AdminApiError && requestError.status === 401) onSessionExpired();
      setError(errorMessage(requestError));
    } finally {
      setBusy(false);
      if (currentAction.path.includes("reset-password")) {
        setValues(current => ({ ...current, password: "" }));
      }
    }
  }

  if (!definition) return <section className="panel"><h2>Management page unavailable</h2></section>;
  if (!availableList && actions.length === 0) return <section className="panel unavailable-panel">
    <h2>No operations for this operator</h2>
    <p>Your {session.user.duty} session does not provide access to this section. Sign out and use {section === "users" || section === "sessions"
      ? "an IDENTITY operator" : section === "review" ? "a REVIEW operator" : "an ACCESS operator"}{section === "users" || section === "groups" ? " in the platform application" : ""} to open this section.</p>
  </section>;

  return <section className="panel guided-workspace">
    <div className="panel-head">
      <div><p className="mini-label">{availableList?.duty ?? session.user.duty} · {session.scope.platform ? "PLATFORM" : "APPLICATION"}</p>
        <h2>Manage {section}</h2></div>
      {availableList && <button className="button secondary" disabled={loading || busy} onClick={() => void refresh()}>
        {loading ? "Loading…" : "Refresh list"}
      </button>}
    </div>
    <p className="panel-intro">Changes use the signed-in operator's server-enforced tenant, application, and duty scope. The browser keeps the session in memory only.</p>
    {section === "groups" && <p className="docs-note">Select a group, then choose a task. Membership is shared across the tenant. Role assignments apply only to this application.</p>}
    {availableList && <div className="resource-list">
      <h3>Records in this scope</h3>
      {loading && <p role="status">Loading records…</p>}
      {!loading && records.length === 0 && !error && <p className="health-empty">{section === "users"
        ? "No ordinary users in this tenant yet. Operator accounts are separate. Use Create user to add the first directory entry."
        : "No records found in this scope."}</p>}
      {records.length > 0 && <div className="table-wrap"><table><thead><tr>
        <th>Use</th>{section === "groups" ? <><th>Group</th><th>Members</th><th>Roles in this application</th></> : columns.map(column => <th key={column}>{column}</th>)}
      </tr></thead><tbody>{records.map((record, index) => {
        if (!isRecord(record)) return null;
        const recordId = typeof record.id === "string" ? record.id : "";
        return <tr key={recordId || index}>
          <td>{recordId && <button disabled={busy || loading} aria-pressed={selectedRecord === recordId} className="button secondary select-record"
            onClick={() => useRecord(recordId)}>Use record</button>}</td>
          {section === "groups" ? <>
            <td><strong>{display(record.name)}</strong><br /><small>{recordId}</small></td>
            <td>{relatedIds(record.groupMemberships, "member").map(id =>
              lookups.userId?.find(item => item.id === id)?.label ?? id).join(", ") || "No members"}</td>
            <td>{relatedIds(record.groupRoles, "role").map(id =>
              lookups.roleId?.find(item => item.id === id)?.label ?? id).join(", ") || "No roles"}</td>
          </> : columns.map(column => <td key={column}>{display(record[column])}</td>)}
        </tr>;
      })}</tbody></table></div>}
    </div>}
    {actions.length > 0 && <form onChange={event => { if (!(event.target instanceof HTMLInputElement && event.target.type === "checkbox")) setConfirmed(false); }} onSubmit={event => void submit(event)}>
      <fieldset className="guided-form" disabled={busy || loading}>
      <label>Task<select value={currentAction ? `${currentAction.method} ${currentAction.path}` : ""}
        onChange={event => selectAction(event.target.value)}>
        {actions.map(action => <option key={`${action.method} ${action.path}`} value={`${action.method} ${action.path}`}>{action.label}</option>)}
      </select></label>
      {currentAction?.fields?.map(field => {
        const items = options(field.key);
        return <label key={field.key}>{field.label}
        {items ? <select required value={values[field.key] ?? ""} onChange={event => choose(field.key, event.target.value)}>
          <option value="">{items.length ? "Choose a record" : "No matching records"}</option>
          {items.map(item => <option key={item.id} value={item.id}>
            {item.label}{item.label !== item.id ? " (" + item.id.slice(0, 8) + ")" : ""}{item.active === false ? " - inactive" : ""}
          </option>)}
        </select> : field.type === "select" ? <select value={values[field.key] ?? ""} onChange={event =>
          setValues(current => ({ ...current, [field.key]: event.target.value }))}>
          {field.options?.map(option => <option key={option} value={option}>{option}</option>)}
        </select> : field.type === "json" ? <textarea value={values[field.key] ?? field.placeholder ?? ""}
          spellCheck={false} onChange={event => setValues(current => ({ ...current, [field.key]: event.target.value }))} />
          : <input type={field.type ?? "text"} min={field.type === "number" ? 0 : undefined}
            max={field.type === "number" ? 10000 : undefined} minLength={field.type === "password" ? 15 : undefined}
            step={field.type === "number" ? 1 : undefined}
            maxLength={field.type === "password" ? 256 : undefined}
            autoComplete={field.type === "password" ? "new-password" : "off"} required={!field.optional}
            value={values[field.key] ?? ""} onChange={event => setValues(current => ({ ...current, [field.key]: event.target.value }))} />}
      </label>; })}
      {currentAction?.method === "delete" && <label className="delete-confirm">
        <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        Confirm that you want to perform this removal.
      </label>}
      {currentAction?.path.includes("reset-password") && <p className="docs-note">Password policy: 15–256 characters. Any characters are allowed; there is no composition rule.</p>}
      {error && <p className="config-error" role="alert">{error}</p>}
      {notice && <p className="success-note" role="status">{notice}</p>}
      <button className="button primary" disabled={busy || loading}>{busy ? "Working…" : "Run task"}</button>
      </fieldset>
    </form>}
    {result !== undefined && <div className="response-panel" aria-live="polite">
      <div className="response-heading"><strong>Result</strong></div>
      {Array.isArray(result) && result.length === 0 ? <p className="health-empty">No records found.</p>
        : <pre className="json-output">{JSON.stringify(result, null, 2)}</pre>}
    </div>}
    {error && !actions.length && <p className="config-error" role="alert">{error}</p>}
  </section>;
}
