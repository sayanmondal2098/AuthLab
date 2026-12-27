# Developer notes

## Planned service secrets

The current scaffold does not use Google services or Neon PostgreSQL, requires no secrets, and does not load the root `.env` file.

Future Google service integration will require service-specific configuration and may require credentials or secrets. The exact values and variable names depend on the Google service selected; document them when the integration is implemented. For example, Google OAuth would need a client ID and client secret.

Future Neon PostgreSQL integration will require a database connection string containing credentials (for example, `DATABASE_URL`). This is planned and is not wired up yet.

## Handling and implementation

Keep real credentials server-side. Never put them in Git, documentation, `.env.example`, client-side code, logs, or `VITE_` variables.

Once environment loading is implemented, keep local values in the ignored `.env` file and use the deployment platform's secret environment settings for deployed environments. Add only empty placeholders to `.env.example` and document the actual variable names when implemented.

Use separate credentials for environments and least-privilege access. Do not connect real services, enable billing, or deploy without explicit approval; preserve the project's zero-spend constraint.

## Neon PostgreSQL

Checked in Neon on 2026-12-27 UTC. Project: `AuthLab` (`dry-grass-69027111`), Free plan, AWS Asia Pacific 1 (Singapore).

Default branch: `production`. Database: `neondb`; owner: `neondb_owner`. Neon showed one primary compute at 0.25–2 CU, suspended when checked. Project defaults show scale to zero after 5 minutes and a 6-hour history window.

When PostgreSQL integration is implemented, use Neon's Connect dialog to obtain the connection string. It contains a database password: keep it in the ignored local `.env` or a deployment secret store, never in committed files. The planned `DATABASE_URL` is not loaded or used by the current scaffold; a pooled production URL is stored in the ignored local `.env`, but no live connection is configured.