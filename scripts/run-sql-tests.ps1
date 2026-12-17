param(
  [switch]$SkipConcurrency
)

$ErrorActionPreference = "Stop"
$webRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $webRoot

# 1. Fail-closed verification that local Supabase CLI stack is strictly loopback
$statusLines = & cmd /c "npx --yes supabase status -o env 2>&1"
if ($LASTEXITCODE -ne 0) {
  throw "Local Supabase stack is not running. Start it with 'npx supabase start' first."
}

$localEnv = @{}
foreach ($line in $statusLines) {
  if ($line -match '^\s*([A-Za-z0-9_]+)=(.+)$') {
    $localEnv[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
  }
}

$localSupaUrl = if ($localEnv["API_URL"]) { $localEnv["API_URL"] } else { "http://127.0.0.1:54321" }
foreach ($urlKey in @("API_URL", "DB_URL", "REST_URL")) {
  $val = $localEnv[$urlKey]
  if (-not $val) { continue }
  if ($val -match 'supabase\.co|ainjrwbmsndsypbblqqo|gwemtoyfzhzbkolfggpf|uvqmqruezufgbinzpvgd') {
    throw "SAFETY_ABORT: 'supabase status' key '$urlKey' points to a hosted project."
  }
}
if ($localSupaUrl -notmatch '^http://(?:127\.0\.0\.1|localhost)(?::\d+)?$') {
  throw "SAFETY_ABORT: Local Supabase API_URL '$localSupaUrl' is not loopback."
}

$dbContainer = (& docker ps --filter "name=supabase_db_" --format "{{.Names}}" | Select-Object -First 1)
if (-not $dbContainer) {
  throw "No running local supabase_db_* container found."
}

$sqlFiles = @(
  "supabase/tests/phase01_reconcile_checks.sql",
  "supabase/tests/phase02_auth_lifecycle.sql",
  "supabase/tests/phase4_rls_isolation.sql",
  "supabase/tests/portfolio_publication.sql",
  "supabase/tests/instadm_phase2_rls_and_queues.sql",
  "supabase/tests/instadm_phase3_workspaces_invites_mfa.sql",
  "supabase/tests/instadm_phase4_accounts.sql",
  "supabase/tests/instadm_phase5_webhooks_and_queues.sql",
  "supabase/tests/instadm_phase5_1_remediation.sql"
)

foreach ($sqlFile in $sqlFiles) {
  Write-Host "Running SQL fixture [$sqlFile] via psql -X -v ON_ERROR_STOP=1..." -ForegroundColor Cyan
  $rawSql = Get-Content -LiteralPath (Join-Path $webRoot $sqlFile) -Raw
  $rawSql | & docker exec -i $dbContainer psql -X -U postgres -d postgres -v ON_ERROR_STOP=1
  if ($LASTEXITCODE -ne 0) {
    throw "SQL fixture failed: $sqlFile (exit=$LASTEXITCODE)"
  }
}

if (-not $SkipConcurrency) {
  $localAnon = if ($localEnv["ANON_KEY"]) { $localEnv["ANON_KEY"] } elseif ($localEnv["PUBLISHABLE_KEY"]) { $localEnv["PUBLISHABLE_KEY"] } else { "" }
  $localService = if ($localEnv["SERVICE_ROLE_KEY"]) { $localEnv["SERVICE_ROLE_KEY"] } elseif ($localEnv["SECRET_KEY"]) { $localEnv["SECRET_KEY"] } else { "" }
  $overrides = @{
    NEXT_PUBLIC_SUPABASE_URL = $localSupaUrl
    NEXT_PUBLIC_SUPABASE_ANON_KEY = $localAnon
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $localAnon
    SUPABASE_SERVICE_ROLE_KEY = $localService
    SUPABASE_DB_URL = ""
    DATABASE_URL = ""
    SUPABASE_PROJECT_ID = ""
    SUPABASE_PROJECT_REF = ""
    SUPABASE_ACCESS_TOKEN = ""
  }
  $saved = @{}
  foreach ($k in $overrides.Keys) {
    $saved[$k] = [Environment]::GetEnvironmentVariable($k, "Process")
    [Environment]::SetEnvironmentVariable($k, $overrides[$k], "Process")
  }
  try {
    Write-Host "Running independent-session Phase 2 DB concurrency verification..." -ForegroundColor Cyan
    & node "scripts/verify-instadm-phase2-db.mjs"
    if ($LASTEXITCODE -ne 0) {
      throw "Independent-session Phase 2 DB concurrency check failed (exit=$LASTEXITCODE)"
    }
  } finally {
    foreach ($k in $overrides.Keys) {
      [Environment]::SetEnvironmentVariable($k, $saved[$k], "Process")
    }
  }
}

Write-Host "ALL_SQL_FIXTURES_AND_DB_CONCURRENCY_PASSED" -ForegroundColor Green
