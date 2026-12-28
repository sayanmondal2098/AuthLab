$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue) -or
    -not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw 'Node.js 24 and npm are required.'
}
node -e "require.resolve('tsx'); require.resolve('prisma'); require.resolve('pg')" 2>$null
$missingDependencies = $LASTEXITCODE -ne 0
if ($missingDependencies -or -not (Test-Path 'backend/src/generated/client.ts')) {
  npm ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
}
node --import tsx database/remote-setup.ts
exit $LASTEXITCODE
