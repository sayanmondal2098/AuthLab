$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue) -or
    -not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw 'Node.js 24 and npm are required.'
}
$dependencyStatus = node -e "try { require.resolve('tsx'); require.resolve('prisma/build/index.js'); require.resolve('pg'); console.log('ready') } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; console.log('missing') }"
if ($LASTEXITCODE -ne 0 -or $dependencyStatus -notin @('ready', 'missing')) {
  throw 'Dependency check failed.'
}
if ($dependencyStatus -eq 'missing' -or -not (Test-Path 'backend/src/generated/client.ts')) {
  npm ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
}
node --import tsx database/remote-setup.ts
exit $LASTEXITCODE
