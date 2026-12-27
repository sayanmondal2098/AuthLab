# Working on AuthLab

- Preserve Git history, existing tests and unrelated local changes. Keep
  increments reviewable and update the relevant documentation.
- Keep a single modular Express backend and strict TypeScript. Place shared
  API contracts in packages and update contract tests with endpoint changes.
- Use npm ci, npm test and npm run build from the root. For integration
  changes run npm run compose -- up --build --wait, npm run test:integration
  and npm run compose -- down. For schema changes also run npm run db:validate
  and npm run test:db while Compose is running. Preserve local volumes unless removal is approved.
- Use isolated local or ephemeral data. Never read production secrets into
  tests or commit credentials, connection strings, signing material, generated
  clients or environment files containing real values. Keep secrets out of
  logs and browser code.
- Enforce future tenant and permission checks server-side. Test denied
  operations and cross-tenant boundaries. Use maintained protocol libraries.
- Keep the API stateless across instances. Run migrations separately from
  startup. Keep spending at zero and get approval before provisioning,
  deploying or changing service permissions or billing.
