# Developer notes

## Environment

Development reads process variables and the optional ignored
`backend/.env.local`. Existing process values take precedence. The compiled
server reads process variables only. Keep the root `.env` private and
separate from all development and test commands. Never source production
settings to run a test.

| Setting | Accepted values and behavior |
| --- | --- |
| NODE_ENV | development (default), test, production |
| HOST | 127.0.0.1 by default, 0.0.0.0 in production or Compose |
| PORT | Integer 1 through 65535, default 3001, API image default 8080 |
| LOG_LEVEL | debug, info (default), warn, error |
| DATABASE_URL | PostgreSQL URL with host and database name, required in production |
| LOCAL_DB_PASSWORD | Compose only, mutually exclusive with DATABASE_URL |

The development proxy expects port 3001. Use the default for integration
tests or use TEST_WEB_PORT and TEST_API_PORT with a matching proxy.
The Compose wrapper supplies its own environment file. Avoid printing
resolved Compose configuration because it includes the generated password.
The development database user is for isolated local work only. For a future
Neon deployment use verified TLS, a least-privilege runtime role and separate
migration credentials. Do not use production credentials for development.

## Verification and limitations

- CI installs the lockfile, runs tests and builds, then starts Compose to
  exercise the page and both probes. It removes only the runner's test volume.
- The [database guide](DATABASE.md) covers migrations and restricted roles.
  [Neon setup](NEON.md) uses AUTHLAB_MIGRATION_URL only in an operator shell.
  Connectivity is checked on
  demand. The connection and query timeouts are four seconds each. A slow
  database wake-up can yield a temporary 503. Retry after the database wakes.
- Logs include generated request IDs, route templates, response status and
  duration. Avoid logging raw paths, bodies, headers, config or driver errors.
  Operational logs do not constitute an audit trail.
- The root npm overrides keep Prisma tooling on patched effect and mysql2
  versions. Revisit them when updating Prisma and rerun npm audit.
- Hosting, backups, restore tests, TLS termination, identity protocols and
  independent security review are outstanding. Verify current provider costs
  and limits before proposing a deployment. Obtain approval before connecting
  external services, changing billing or deploying.
