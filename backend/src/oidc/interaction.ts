import { Router, urlencoded } from "express";
import type Provider from "oidc-provider";
import { verify } from "argon2";
import { z } from "zod";
import type { Store } from "../platform/database.js";
import { client, digest, type Issuer } from "./state.js";

const login = z.strictObject({
  decision: z.literal("login"), email: z.email().max(320).toLowerCase(), password: z.string().min(1).max(256),
});

let pending = 0;

async function authenticate(store: Store, tenantId: string, email: string, password: string) {
  if (pending >= 2) return;
  pending++;
  try {
    const credential = await store.scoped({ tenantId }, async tx => {
      const window = Math.floor(Date.now() / 300000);
      const key = { tenantId, model: "LoginLimit", handle: digest(window + ":" + email) };
      const counter = await tx.oidcState.upsert({
        where: { tenantId_model_handle: key },
        create: { ...key, payload: "", attempts: 1, expiresAt: new Date((window + 1) * 300000) },
        update: { attempts: { increment: 1 } },
      });
      if (counter.attempts > 8) return;
      return tx.credential.findFirst({
        where: { revokedAt: null, user: { email, disabledAt: null, operatorDuty: null,
          tenantMembership: { is: { suspendedAt: null } } } },
        select: { passwordHash: true, userId: true },
      });
    });
    if (!credential?.passwordHash.startsWith("$argon2id$") || !await verify(credential.passwordHash, password)) return;
    return credential.userId;
  } finally { pending--; }
}

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export function interactions(provider: Provider, store: Store, config: Issuer) {
  const router = Router();
  const origin = new URL(provider.issuer).origin;
  router.all("/interaction/:uid", urlencoded({ extended: false, limit: "4kb", parameterLimit: 5 }), async (req, res) => {
    res.set({
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    });
    if (req.method !== "GET" && req.method !== "POST") return res.sendStatus(405);
    if (req.method === "POST" && (req.get("origin") !== origin || !req.is("application/x-www-form-urlencoded"))) {
      return res.sendStatus(403);
    }
    const interaction = await provider.interactionDetails(req, res).catch(() => undefined);
    if (!interaction || req.params.uid !== interaction.uid) return res.sendStatus(400);
    const { prompt, params, session, grantId } = interaction;
    const clientId = String(params.client_id);
    if (!await client(store, config, clientId)) return res.sendStatus(400);
    if (req.method === "GET") {
      const fields = prompt.name === "login"
        ? '<label>Email <input type="email" autocomplete="username" name="email" required></label> ' +
          '<label>Password <input type="password" autocomplete="current-password" name="password" required></label> ' +
          '<button name="decision" value="login">Sign in</button>'
        : '<button name="decision" value="allow">Allow access</button>';
      return res.type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>AuthLab</title>
        <main><h1>${prompt.name === "login" ? "Sign in" : "Authorize access"}</h1>
        <p>Application: ${escape(clientId)}</p><p>Requested scopes: ${escape(String(params.scope ?? ""))}</p>
        <form method="post">${fields}</form><form method="post">
        <button name="decision" value="deny">Cancel</button></form></main></html>`);
    }
    if (req.body?.decision === "deny") {
      return provider.interactionFinished(req, res, { error: "access_denied" }, { mergeWithLastSubmission: false });
    }
    if (prompt.name === "login") {
      const form = login.safeParse(req.body);
      if (!form.success) return res.sendStatus(400);
      const accountId = await authenticate(store, config.tenantId, form.data.email, form.data.password);
      if (!accountId) return res.status(401).send("Sign-in failed");
      return provider.interactionFinished(req, res, { login: { accountId } }, { mergeWithLastSubmission: false });
    }
    if (prompt.name !== "consent" || !session?.accountId || req.body?.decision !== "allow") return res.sendStatus(400);
    const grant = grantId ? await provider.Grant.find(grantId)
      : new provider.Grant({ accountId: session.accountId, clientId });
    if (!grant || grant.clientId !== clientId || grant.accountId !== session.accountId) return res.sendStatus(403);
    const missing = z.object({
      missingOIDCScope: z.array(z.string()).optional(),
      missingOIDCClaims: z.array(z.string()).optional(),
      missingResourceScopes: z.record(z.string(), z.array(z.string())).optional(),
    }).parse(prompt.details);
    if (missing.missingOIDCScope) grant.addOIDCScope(missing.missingOIDCScope.join(" "));
    if (missing.missingOIDCClaims) grant.addOIDCClaims(missing.missingOIDCClaims);
    for (const [resource, scopes] of Object.entries(missing.missingResourceScopes ?? {})) {
      grant.addResourceScope(resource, scopes.join(" "));
    }
    return provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } },
      { mergeWithLastSubmission: true });
  });
  return router;
}
