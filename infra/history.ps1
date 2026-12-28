# Run under the Windows account that provisioned the migration reader.
[CmdletBinding()]
param([switch]$Publish)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $path = 'backend/.authlab-remote/history.dpapi'
    $blob = [Convert]::FromBase64String([IO.File]::ReadAllText((Resolve-Path -LiteralPath $path).Path))
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect(
        $blob, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    try {
        $check = @'
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { verifyHistoryReader } from './infra/release.mjs';
let db;
try {
  const url = new URL(readFileSync(0, 'utf8').trim());
  if (url.protocol !== 'postgresql:' || url.username !== 'authlab_history' ||
      !url.hostname.endsWith('.neon.tech') || url.hostname.includes('-pooler.') ||
      url.searchParams.get('sslmode') !== 'verify-full') throw Error();
  db = new pg.Client({ host: url.hostname, database: url.pathname.slice(1), user: url.username,
    password: decodeURIComponent(url.password), ssl: { rejectUnauthorized: true },
    enableChannelBinding: true, connectionTimeoutMillis: 12000, query_timeout: 10000 });
  await db.connect();
  if ((await db.query('SHOW transaction_read_only')).rows[0].transaction_read_only !== 'on') throw Error();
  await db.query('BEGIN READ ONLY');
  await verifyHistoryReader(db);
  await db.query('ROLLBACK');
  console.log('Neon history login, grants and migration checksums verified.');
} catch {
  console.error('History check failed. No credential published.');
  process.exitCode = 1;
} finally { await db?.end().catch(() => {}); }
'@
        [Text.Encoding]::UTF8.GetString($bytes) | node --input-type=module -e $check
        if ($LASTEXITCODE -ne 0) { throw 'Reader validation failed.' }
        if ($Publish) {
            $repo = 'sayanmondal2098/AuthLab'
            gh api "repos/$repo/environments/production" --silent --hostname github.com
            if ($LASTEXITCODE -ne 0) { throw 'Existing production environment required.' }
            [Text.Encoding]::UTF8.GetString($bytes) | gh secret set NEON_HISTORY_URL --env production --repo "github.com/$repo"
            if ($LASTEXITCODE -ne 0) { throw 'Could not set the production environment secret.' }
        }
    } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
} finally { Pop-Location }
