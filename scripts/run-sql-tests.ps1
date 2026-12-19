param(
  [switch]$SkipConcurrency
)

$ErrorActionPreference = "Stop"
$webRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $webRoot

# 1. Fail-closed verification that local Supabase CLI stack and DB container strictly match this repo (`biolio`)
$configTomlPath = Join-Path $webRoot "supabase\config.toml"
if (-not (Test-Path $configTomlPath)) {
  throw "SAFETY_ABORT: Missing supabase/config.toml at $configTomlPath."
}
$configRaw = Get-Content -LiteralPath $configTomlPath -Raw
$expectedProjectId = if ($configRaw -match '(?m)^\s*project_id\s*=\s*"([^"]+)"') { $Matches[1].Trim() } else { "" }
if ($expectedProjectId -ne "biolio") {
  throw "SAFETY_ABORT: Expected project_id = 'biolio' in supabase/config.toml, found '$expectedProjectId'."
}
$expectedDbContainer = "supabase_db_$expectedProjectId"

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

$matchingContainers = @(& docker ps --filter "label=com.supabase.cli.project=$expectedProjectId" --format "{{.Names}}" 2>$null | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($matchingContainers -notcontains $expectedDbContainer) {
  throw "SAFETY_ABORT: Expected local DB container '$expectedDbContainer' (project label '$expectedProjectId') is not running. Running labeled containers: $($matchingContainers -join ', ')"
}
$labelsRaw = (& docker inspect --format "{{json .Config.Labels}}" $expectedDbContainer 2>$null | Out-String).Trim()
if (-not $labelsRaw) {
  throw "SAFETY_ABORT: Could not inspect Docker labels for '$expectedDbContainer'."
}
$labelsObj = $labelsRaw | ConvertFrom-Json
$containerProjectLabel = $labelsObj."com.supabase.cli.project"
if ($containerProjectLabel -ne $expectedProjectId) {
  throw "SAFETY_ABORT: Container '$expectedDbContainer' project label mismatch ('$containerProjectLabel' != '$expectedProjectId')."
}

# 2. Discover all transactional SQL fixtures under supabase/tests/*.sql with mandatory floor check
$requiredSqlFiles = @(
  "supabase/tests/phase01_reconcile_checks.sql",
  "supabase/tests/phase02_auth_lifecycle.sql",
  "supabase/tests/phase4_rls_isolation.sql",
  "supabase/tests/portfolio_publication.sql",
  "supabase/tests/instadm_phase2_rls_and_queues.sql",
  "supabase/tests/instadm_phase3_workspaces_invites_mfa.sql",
  "supabase/tests/instadm_phase4_accounts.sql",
  "supabase/tests/instadm_phase5_webhooks_and_queues.sql",
  "supabase/tests/instadm_phase5_1_remediation.sql",
  "supabase/tests/instadm_phase6_automation_engine.sql",
  "supabase/tests/instadm_phase7_outbound_engine.sql",
  "supabase/tests/instadm_phase8_analytics.sql",
  "supabase/tests/instadm_phase9_operations.sql",
  "supabase/tests/instadm_phase10_manual_dm.sql",
  "supabase/tests/instadm_phase10_security_rls.sql",
  "supabase/tests/instadm_phase10_analytics_utc.sql",
  "supabase/tests/instadm_phase10_notification_retry.sql"
)
$discoveredSqlFiles = @(
  Get-ChildItem -LiteralPath (Join-Path $webRoot "supabase\tests") -Filter "*.sql" -File |
    ForEach-Object { "supabase/tests/$($_.Name)" } |
    Sort-Object {
      $name = Split-Path $_ -Leaf
      if ($name -match '^phase0?(\d+)') { "0_" + $Matches[1].PadLeft(4, '0') + "_" + $name }
      elseif ($name -match '^portfolio') { "1_0000_" + $name }
      elseif ($name -match '^instadm_phase(\d+(?:_\d+)?)') { "2_" + $Matches[1] + "_" + $name }
      else { "9_" + $name }
    }
)
if ($discoveredSqlFiles.Count -lt 17) {
  throw "SAFETY_ABORT: Expected at least 17 SQL fixtures in supabase/tests, found $($discoveredSqlFiles.Count)."
}
foreach ($reqSql in $requiredSqlFiles) {
  if ($discoveredSqlFiles -notcontains $reqSql) {
    throw "SAFETY_ABORT: Required SQL fixture '$reqSql' missing from supabase/tests."
  }
}

foreach ($sqlFile in $discoveredSqlFiles) {
  Write-Host "Running SQL fixture [$sqlFile] against $expectedDbContainer via psql -X -v ON_ERROR_STOP=1..." -ForegroundColor Cyan
  $rawSql = Get-Content -LiteralPath (Join-Path $webRoot $sqlFile) -Raw
  $rawSql | & docker exec -i $expectedDbContainer psql -X -U postgres -d postgres -v ON_ERROR_STOP=1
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
    foreach ($concScript in @("scripts/verify-instadm-phase2-db.mjs", "scripts/verify-instadm-phase5-db.mjs", "scripts/verify-instadm-phase10-db.mjs")) {
      Write-Host "Running independent-session DB concurrency verification [$concScript]..." -ForegroundColor Cyan
      & node $concScript
      if ($LASTEXITCODE -ne 0) {
        throw "Independent-session DB concurrency check failed: $concScript (exit=$LASTEXITCODE)"
      }
    }
  } finally {
    foreach ($k in $overrides.Keys) {
      [Environment]::SetEnvironmentVariable($k, $saved[$k], "Process")
    }
  }
}

Write-Host "ALL_SQL_FIXTURES_AND_DB_CONCURRENCY_PASSED" -ForegroundColor Green
