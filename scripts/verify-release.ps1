param(
  [ValidateSet("focused", "browser", "full")]
  [string]$Mode = "focused",

  [string[]]$Suites = @(),

  [string[]]$LintPaths = @(),

  [string[]]$UnitTests = @(),

  [switch]$ChangedOnly,

  [switch]$SkipStatic,

  [switch]$StaticOnly,

  [switch]$CleanNext,

  [switch]$CleanInstallReset,

  [string]$AuthorizeDisposableLocalDb = "",

  [int]$DevPort = 3000,

  [int]$SmokePort = 3100
)

$ErrorActionPreference = "Continue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Net.Http

$webRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $webRoot

$artifactsRoot = Join-Path $webRoot ".verify-artifacts"
$logDir = Join-Path $artifactsRoot "logs"
$screenshotDir = Join-Path $artifactsRoot "screenshots"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
New-Item -ItemType Directory -Force -Path $screenshotDir | Out-Null

$runWatch = [System.Diagnostics.Stopwatch]::StartNew()
$reportName = switch ($Mode) {
  "full" { "verify-full.txt" }
  "browser" { "verify-browser.txt" }
  default { "verify-focused.txt" }
}
$reportFile = Join-Path $artifactsRoot $reportName
$sb = [System.Text.StringBuilder]::new()
[void]$sb.AppendLine("VerificationMode: $Mode")
[void]$sb.AppendLine("RunStarted: $((Get-Date).ToString('o'))")
[void]$sb.AppendLine("GitHead: $((& git rev-parse --short HEAD 2>$null | Select-Object -First 1))")

function Add-Section($title, [object[]]$lines) {
  [void]$sb.AppendLine("============================================================")
  [void]$sb.AppendLine("### $title")
  [void]$sb.AppendLine("============================================================")
  foreach ($l in $lines) {
    if ($null -ne $l) { [void]$sb.AppendLine($l.ToString()) }
  }
  [void]$sb.AppendLine("")
}

function Invoke-Cmd([string]$script, [switch]$Stream) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $lines = [System.Collections.Generic.List[string]]::new()
  if ($Stream) {
    & cmd /c "$script 2>&1" | ForEach-Object {
      $line = $_.ToString()
      $lines.Add($line)
      Write-Host "    $line"
    }
    $code = $LASTEXITCODE
  } else {
    $output = & cmd /c "$script 2>&1"
    $code = $LASTEXITCODE
    foreach ($item in $output) { $lines.Add($item.ToString()) }
  }
  $sw.Stop()
  return @{ ExitCode = $code; Lines = $lines.ToArray(); DurationSec = [Math]::Round($sw.Elapsed.TotalSeconds, 2) }
}

function Parse-EnvFile([string]$path) {
  $map = @{}
  if (Test-Path $path) {
    foreach ($line in Get-Content $path) {
      $trim = $line.Trim()
      if (-not $trim -or $trim.StartsWith("#")) { continue }
      $idx = $trim.IndexOf("=")
      if ($idx -gt 0) {
        $k = $trim.Substring(0, $idx).Trim()
        $v = $trim.Substring($idx + 1).Trim().Trim('"').Trim("'")
        $map[$k] = $v
      }
    }
  }
  return $map
}

function New-AdminPasswordHash([string]$password) {
  $hashScript = @'
const crypto = require("node:crypto");
const password = process.argv[2] || "";
if (!password) process.exit(1);
const salt = crypto.randomBytes(16);
const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
process.stdout.write(`scrypt$16384$8$1$${salt.toString("hex")}$${derived.toString("hex")}`);
'@
  $tempHashFile = Join-Path $artifactsRoot "gen-admin-hash.cjs"
  try {
    [System.IO.File]::WriteAllText($tempHashFile, $hashScript, [System.Text.UTF8Encoding]::new($false))
    $raw = (& node $tempHashFile $password | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $raw.StartsWith("scrypt$")) {
      throw "Failed to generate ephemeral super-admin password hash."
    }
    return $raw
  } finally {
    Remove-Item -LiteralPath $tempHashFile -Force -ErrorAction SilentlyContinue
  }
}

function Get-ChangedRepoFiles() {
  $tracked = @(& git diff --name-only HEAD 2>$null)
  $untracked = @(& git ls-files --others --exclude-standard 2>$null)
  return @($tracked + $untracked | Where-Object { $_ -and (Test-Path (Join-Path $webRoot $_)) } | Select-Object -Unique)
}

function Test-MailpitReady([string]$preferredUrl) {
  foreach ($mpUrl in @($preferredUrl, "http://localhost:54324", "http://127.0.0.1:54324")) {
    if (-not $mpUrl) { continue }
    try {
      $mpResp = Invoke-WebRequest -UseBasicParsing -Uri "$mpUrl/api/v1/messages" -TimeoutSec 3
      if ([int]$mpResp.StatusCode -eq 200) { return $mpUrl }
    } catch {}
  }
  return $null
}

function Assert-ExternalHostsReachable([string[]]$hosts, [string]$reason) {
  $unreachable = @()
  foreach ($h in $hosts) {
    $ok = $false
    $tcp = [System.Net.Sockets.TcpClient]::new()
    try {
      $addrs = [System.Net.Dns]::GetHostAddresses($h)
      if ($addrs -and $addrs.Count -gt 0) {
        $ok = $tcp.ConnectAsync($h, 443).Wait(3000) -and $tcp.Connected
      }
    } catch {
      $ok = $false
    } finally {
      $tcp.Dispose()
    }
    if (-not $ok) { $unreachable += $h }
  }
  if ($unreachable.Count -gt 0) {
    throw "OFFLINE_PREFLIGHT: Cannot reach $($unreachable -join ', ') on port 443 ($reason). Restore internet/DNS before running, or run offline local suites via -Mode focused -Suites data_api,auth_e2e,instadm_phase3_e2e,instadm_phase4_e2e,instadm_phase5_db,instadm_phase5_e2e."
  }
}

$allSuites = @("data_api", "auth_e2e", "bio_media_e2e", "media_concurrency", "batch02_product_e2e", "instadm_phase3_e2e", "instadm_phase4_e2e", "instadm_phase5_db", "instadm_phase5_e2e", "instadm_phase6_db", "instadm_phase6_e2e", "instadm_phase7_db", "instadm_phase7_e2e", "instadm_phase8_e2e", "instadm_phase9_e2e", "instadm_phase10_db")
$suiteScriptMap = @{
  data_api = "scripts\verify-data-api.mjs"
  auth_e2e = "scripts\verify-auth-e2e.mjs"
  bio_media_e2e = "scripts\verify-bio-media-e2e.mjs"
  media_concurrency = "scripts\verify-media-concurrency.mjs"
  batch02_product_e2e = "scripts\verify-batch02-product-e2e.mjs"
  instadm_phase3_e2e = "scripts\verify-instadm-phase3-e2e.mjs"
  instadm_phase4_e2e = "scripts\verify-instadm-phase4-e2e.mjs"
  instadm_phase5_db = "scripts\verify-instadm-phase5-db.mjs"
  instadm_phase5_e2e = "scripts\verify-instadm-phase5-e2e.mjs"
  instadm_phase6_db = "scripts\verify-instadm-phase6-db.mjs"
  instadm_phase6_e2e = "scripts\verify-instadm-phase6-e2e.mjs"
  instadm_phase7_db = "scripts\verify-instadm-phase7-db.mjs"
  instadm_phase7_e2e = "scripts\verify-instadm-phase7-e2e.mjs"
  instadm_phase8_e2e = "scripts\verify-instadm-phase8-e2e.mjs"
  instadm_phase9_e2e = "scripts\verify-instadm-phase9-e2e.mjs"
  instadm_phase10_db = "scripts\verify-instadm-phase10-db.mjs"
}

if ($StaticOnly) {
  $selectedSuites = @()
} elseif ($Mode -eq "full") {
  $selectedSuites = $allSuites
} elseif ($Suites.Count -eq 0) {
  $selectedSuites = if ($Mode -eq "browser") {
    @("auth_e2e", "bio_media_e2e", "batch02_product_e2e")
  } else {
    @("media_concurrency", "batch02_product_e2e", "auth_e2e")
  }
} else {
  $expandedSuites = @($Suites | ForEach-Object { $_ -split "," } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  if ($expandedSuites -contains "none") {
    $selectedSuites = @()
  } elseif ($expandedSuites -contains "all") {
    $selectedSuites = $allSuites
  } else {
    $invalidSuites = @($expandedSuites | Where-Object { -not $suiteScriptMap.ContainsKey($_) })
    if ($invalidSuites.Count -gt 0) {
      throw "INVALID_SUITES: Unknown suite(s): $($invalidSuites -join ', '). Valid suites: $($allSuites -join ', ')"
    }
    $selectedSuites = @($expandedSuites | Select-Object -Unique)
  }
}

if ($Mode -eq "full" -and ($SkipStatic -or $StaticOnly -or $ChangedOnly)) {
  throw "INVALID_FLAGS: -Mode full must execute all mandatory checks; -SkipStatic, -StaticOnly, and -ChangedOnly are forbidden."
}
if ($CleanInstallReset -and $AuthorizeDisposableLocalDb -ne "biolio-disposable-local") {
  throw "SAFETY_ABORT: -CleanInstallReset requires explicit -AuthorizeDisposableLocalDb 'biolio-disposable-local'."
}

$needsDatabase = (-not $StaticOnly) -and (($Mode -eq "full") -or ($selectedSuites.Count -gt 0))
$preStatusEnvRes = $null
if ($needsDatabase) {
  $dockerCheck = Invoke-Cmd "docker info"
  if ($dockerCheck.ExitCode -ne 0) {
    throw "Docker daemon is required for $Mode verification ($($selectedSuites -join ', '))."
  }
  $preStatusEnvRes = Invoke-Cmd "npx --yes supabase status -o env"
  if ($preStatusEnvRes.ExitCode -ne 0 -and $Mode -ne "full") {
    throw "Local Supabase must be running for $Mode verification. Run 'npx supabase start' first (or pass -StaticOnly)."
  }
}

$cloudinarySuites = @("bio_media_e2e", "media_concurrency", "batch02_product_e2e")
$needsCloudinary = (-not $StaticOnly) -and (@($selectedSuites | Where-Object { $_ -in $cloudinarySuites }).Count -gt 0)
if ($Mode -eq "full") {
  Assert-ExternalHostsReachable @("registry.npmjs.org", "fonts.googleapis.com", "api.cloudinary.com") "required for pnpm audit, next/font/google production build, and Cloudinary E2E suites"
} elseif ($needsCloudinary) {
  Assert-ExternalHostsReachable @("api.cloudinary.com") "required for selected Cloudinary media suite(s): $($selectedSuites -join ', ')"
}

$changedFiles = @()
if ($ChangedOnly -and ($Mode -eq "focused" -or $StaticOnly)) {
  $changedFiles = Get-ChangedRepoFiles
}

# 1. CODE QUALITY, TYPECHECK, UNIT TESTS (& AUDIT IN FULL / STATIC-FULL MODE)
$staticLines = @()
$lintOk = $true
$typeOk = $true
$testOk = $true
$auditOk = $true

$runStatic = $StaticOnly -or ($Mode -eq "full") -or (($Mode -eq "focused") -and (-not $SkipStatic))
if ($runStatic) {
  Write-Host "[Static] Running ESLint, TypeScript check, and unit tests ($Mode mode$(if ($StaticOnly) { ', StaticOnly' }))..." -ForegroundColor Cyan

  if ($Mode -eq "focused" -and ($LintPaths.Count -gt 0 -or ($ChangedOnly -and $changedFiles.Count -gt 0))) {
    $targets = if ($LintPaths.Count -gt 0) {
      $LintPaths
    } else {
      @($changedFiles | Where-Object { $_ -match '\.(?:ts|tsx|js|mjs|cjs)$' })
    }
    if ($targets.Count -gt 0) {
      $joinedTargets = ($targets | ForEach-Object { '"' + $_ + '"' }) -join " "
      $lintRes = Invoke-Cmd "npx eslint $joinedTargets" -Stream
    } else {
      $lintRes = @{ ExitCode = 0; Lines = @("No JS/TS changes to lint."); DurationSec = 0 }
    }
  } else {
    $lintRes = Invoke-Cmd "pnpm lint" -Stream
  }
  $lintOk = ($lintRes.ExitCode -eq 0)
  $staticLines += "lint exit=$($lintRes.ExitCode) duration=$($lintRes.DurationSec)s"
  $staticLines += ($lintRes.Lines -join "`n")

  $typeRes = Invoke-Cmd "pnpm typecheck" -Stream
  $typeOk = ($typeRes.ExitCode -eq 0)
  $staticLines += "typecheck exit=$($typeRes.ExitCode) duration=$($typeRes.DurationSec)s"
  $staticLines += ($typeRes.Lines -join "`n")

  if ($Mode -eq "focused" -and ($UnitTests.Count -gt 0 -or ($ChangedOnly -and $changedFiles.Count -gt 0))) {
    $testTargets = if ($UnitTests.Count -gt 0) {
      $UnitTests
    } else {
      $direct = @($changedFiles | Where-Object { $_ -match '^tests/.*\.test\.mjs$' })
      if ($direct.Count -gt 0 -and ($changedFiles | Where-Object { $_ -notmatch '^tests/' }).Count -eq 0) {
        $direct
      } else {
        @()
      }
    }
    if ($testTargets.Count -gt 0) {
      $joinedTests = ($testTargets | ForEach-Object { '"' + $_ + '"' }) -join " "
      $testRes = Invoke-Cmd "node --test $joinedTests" -Stream
    } else {
      $testRes = Invoke-Cmd "pnpm test" -Stream
    }
  } else {
    $testRes = Invoke-Cmd "pnpm test" -Stream
  }
  $testOk = ($testRes.ExitCode -eq 0)
  $staticLines += "unit_tests exit=$($testRes.ExitCode) duration=$($testRes.DurationSec)s"
  $staticLines += ($testRes.Lines -join "`n")

  if ($Mode -eq "full") {
    $auditRes = Invoke-Cmd "pnpm audit --prod --audit-level high" -Stream
    $auditOk = ($auditRes.ExitCode -eq 0)
    $staticLines += "audit_high exit=$($auditRes.ExitCode) duration=$($auditRes.DurationSec)s"
    $staticLines += ($auditRes.Lines -join "`n")

    $auditModRes = Invoke-Cmd "pnpm audit --prod --json"
    $staticLines += "audit_prod_json_exit=$($auditModRes.ExitCode)"
    $staticLines += ($auditModRes.Lines -join "`n")
  }
} else {
  $staticLines += "Static checks skipped ($Mode mode)."
}

Add-Section "1. CODE QUALITY, TYPECHECK & UNIT TESTS" $staticLines

# 2. LOCAL SUPABASE ENVIRONMENT (NON-DESTRUCTIVE BY DEFAULT; RESET ONLY ON EXPLICIT AUTHORIZED CLEAN INSTALL)
$dbLines = @()
$allSqlPassed = $true
$dbPrepOk = $true
$dbContainer = $null
$localEnv = @{}
$localSupaUrl = "http://127.0.0.1:54321"
$localMailpit = "http://127.0.0.1:54324"

if ($needsDatabase) {
  Write-Host "[Database] Preparing isolated local Supabase instance..." -ForegroundColor Cyan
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

  $statusEnvRes = $preStatusEnvRes
  if ($statusEnvRes.ExitCode -ne 0) {
    $startRes = Invoke-Cmd "npx --yes supabase start"
    $dbLines += "supabase_start exit=$($startRes.ExitCode)"
    if ($startRes.ExitCode -ne 0) {
      $dbLines += ($startRes.Lines -join "`n")
      $null = Invoke-Cmd "npx --yes supabase stop --project-id $expectedProjectId"
      $startRes = Invoke-Cmd "npx --yes supabase start"
      $dbLines += "supabase_start_retry exit=$($startRes.ExitCode)"
    }
    $statusEnvRes = Invoke-Cmd "npx --yes supabase status -o env"
  }

  $matchingContainers = @(& docker ps --filter "label=com.supabase.cli.project=$expectedProjectId" --format "{{.Names}}" 2>$null | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  if ($matchingContainers -notcontains $expectedDbContainer) {
    throw "SAFETY_ABORT: Exact local Supabase DB container '$expectedDbContainer' (project label '$expectedProjectId') is not running."
  }
  $dbContainer = $expectedDbContainer
  $labelsRaw = (& docker inspect --format "{{json .Config.Labels}}" $dbContainer 2>$null | Out-String).Trim()
  if (-not $labelsRaw) {
    throw "SAFETY_ABORT: Could not inspect Docker labels for '$dbContainer'."
  }
  $labelsObj = $labelsRaw | ConvertFrom-Json
  $containerLabel = $labelsObj."com.supabase.cli.project"
  if ($containerLabel -ne $expectedProjectId) {
    throw "SAFETY_ABORT: Container '$dbContainer' label '$containerLabel' does not match project_id '$expectedProjectId'."
  }
  $dbLines += "db_container=$dbContainer (project_label=$containerLabel)"

  # Fail-closed guard: parse `supabase status -o env` and ensure every URL/DB target is strictly local loopback.
  $tempLinkedRefPath = Join-Path $webRoot "supabase\.temp\project-ref"
  if (Test-Path $tempLinkedRefPath) {
    $tempLinkedRef = (Get-Content -LiteralPath $tempLinkedRefPath -Raw).Trim()
    if ($tempLinkedRef -and $tempLinkedRef -ne "ainjrwbmsndsypbblqqo") {
      throw "SAFETY_ABORT: supabase\.temp\project-ref points to unauthorized project '$tempLinkedRef'. Aborting local run."
    }
  }

  foreach ($line in $statusEnvRes.Lines) {
    if ($line -match '^\s*([A-Za-z0-9_]+)=(.+)$') {
      $localEnv[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
    }
  }
  $localSupaUrl = if ($localEnv["API_URL"]) { $localEnv["API_URL"] } else { "http://127.0.0.1:54321" }
  foreach ($urlKey in @("API_URL", "DB_URL", "GRAPHQL_URL", "REST_URL", "STUDIO_URL", "MAILPIT_URL", "INBUCKET_URL", "FUNCTIONS_URL")) {
    $candidateUrl = $localEnv[$urlKey]
    if (-not $candidateUrl) { continue }
    if ($candidateUrl -match 'supabase\.co|ainjrwbmsndsypbblqqo|gwemtoyfzhzbkolfggpf|uvqmqruezufgbinzpvgd') {
      throw "SAFETY_ABORT: 'supabase status' key '$urlKey' targets a hosted Supabase project instead of local Docker."
    }
    try {
      $parsedHost = ([System.Uri]$candidateUrl).Host
      if ($parsedHost -and $parsedHost -notin @("127.0.0.1", "localhost")) {
        throw "SAFETY_ABORT: 'supabase status' key '$urlKey' resolved to non-local host '$parsedHost'."
      }
    } catch {
      if ($_.Exception.Message -like "SAFETY_ABORT:*") { throw }
      throw "SAFETY_ABORT: Could not validate local host for '$urlKey'."
    }
  }
  if ($localSupaUrl -notmatch '^http://(?:127\.0\.0\.1|localhost)(?::\d+)?$') {
    throw "SAFETY_ABORT: Local Supabase API_URL '$localSupaUrl' is not loopback."
  }

  if ($Mode -eq "full") {
    $allSqlPassed = $false
    if ($CleanInstallReset -and $AuthorizeDisposableLocalDb -eq "biolio-disposable-local") {
      Write-Host "    [Database] Authorized clean-install local reset running (biolio-disposable-local)..." -ForegroundColor Yellow
      $resetRes = Invoke-Cmd "npx --yes supabase db reset" -Stream
      $dbLines += "supabase_db_reset exit=$($resetRes.ExitCode)"
      $dbPrepOk = ($resetRes.ExitCode -eq 0)
      if (-not $dbPrepOk) {
        $dbLines += ($resetRes.Lines -join "`n")
      }
    } else {
      Write-Host "    [Database] Applying forward-only local migrations (no destructive reset)..." -ForegroundColor Cyan
      $migUpRes = Invoke-Cmd "npx --yes supabase migration up --local" -Stream
      $dbLines += "supabase_migration_up_local exit=$($migUpRes.ExitCode)"
      $dbPrepOk = ($migUpRes.ExitCode -eq 0)
      if (-not $dbPrepOk) {
        $dbLines += ($migUpRes.Lines -join "`n")
      }
    }

    if ($dbContainer -and $dbPrepOk) {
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
        "supabase/tests/instadm_phase8_analytics.sql"
      )
      $sqlFiles = @(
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
      $missingRequired = @($requiredSqlFiles | Where-Object { $sqlFiles -notcontains $_ })
      if ($sqlFiles.Count -lt 12 -or $missingRequired.Count -gt 0) {
        $dbLines += "SQL discovery safety failure: count=$($sqlFiles.Count), missing=$($missingRequired -join ', ')"
        $allSqlPassed = $false
      } else {
        $sqlPassCount = 0
        foreach ($sqlFile in $sqlFiles) {
          $rawSql = Get-Content -LiteralPath (Join-Path $webRoot $sqlFile) -Raw
          $res = $rawSql | & docker exec -i $dbContainer psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 2>&1
          $code = $LASTEXITCODE
          $dbLines += "SQL [$sqlFile] exit=$code"
          $dbLines += ($res | ForEach-Object { $_.ToString() }) -join "`n"
          if ($code -eq 0) { $sqlPassCount++ }
        }
        $p2Anon = if ($localEnv["ANON_KEY"]) { $localEnv["ANON_KEY"] } elseif ($localEnv["PUBLISHABLE_KEY"]) { $localEnv["PUBLISHABLE_KEY"] } else { "" }
        $p2Service = if ($localEnv["SERVICE_ROLE_KEY"]) { $localEnv["SERVICE_ROLE_KEY"] } elseif ($localEnv["SECRET_KEY"]) { $localEnv["SECRET_KEY"] } else { "" }
        $p2Overrides = @{
          NEXT_PUBLIC_SUPABASE_URL = $localSupaUrl
          NEXT_PUBLIC_SUPABASE_ANON_KEY = $p2Anon
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $p2Anon
          SUPABASE_SERVICE_ROLE_KEY = $p2Service
          SUPABASE_DB_URL = ""
          DATABASE_URL = ""
          SUPABASE_PROJECT_ID = ""
          SUPABASE_PROJECT_REF = ""
          SUPABASE_ACCESS_TOKEN = ""
        }
        $p2Saved = @{}
        foreach ($pk in $p2Overrides.Keys) {
          $p2Saved[$pk] = [Environment]::GetEnvironmentVariable($pk, "Process")
          [Environment]::SetEnvironmentVariable($pk, $p2Overrides[$pk], "Process")
        }
        try {
          $p2DbRes = Invoke-Cmd "node scripts/verify-instadm-phase2-db.mjs" -Stream
        } finally {
          foreach ($pk in $p2Overrides.Keys) {
            [Environment]::SetEnvironmentVariable($pk, $p2Saved[$pk], "Process")
          }
        }
        $dbLines += "DB_CONCURRENCY [verify-instadm-phase2-db.mjs] exit=$($p2DbRes.ExitCode)"
        $dbLines += ($p2DbRes.Lines -join "`n")
        $allSqlPassed = ($sqlPassCount -eq $sqlFiles.Count) -and ($p2DbRes.ExitCode -eq 0)
      }
    }
  } else {
    $migUpRes = Invoke-Cmd "npx --yes supabase migration up --local"
    $dbLines += "supabase_migration_up_local exit=$($migUpRes.ExitCode)"
    if ($migUpRes.ExitCode -ne 0) {
      $dbLines += ($migUpRes.Lines -join "`n")
      $dbPrepOk = $false
    }
    $dbLines += "Reusing existing local Supabase database (no reset in $Mode mode)."
  }
} else {
  $dbLines += "Database & Docker skipped (-StaticOnly / zero runtime suites)."
}

Add-Section "2. LOCAL SUPABASE & SQL SUITES" $dbLines

# 3. ISOLATED TEST ENV PREPARATION
$savedNodeEnv = [Environment]::GetEnvironmentVariable("NODE_ENV", "Process")
$savedEnv = @{}
$overrides = @{}
if ($needsDatabase) {
$localAnon = if ($localEnv["ANON_KEY"]) { $localEnv["ANON_KEY"] } elseif ($localEnv["PUBLISHABLE_KEY"]) { $localEnv["PUBLISHABLE_KEY"] } else { "" }
$localService = if ($localEnv["SERVICE_ROLE_KEY"]) { $localEnv["SERVICE_ROLE_KEY"] } elseif ($localEnv["SECRET_KEY"]) { $localEnv["SECRET_KEY"] } else { "" }
$localMailpit = if ($localEnv["MAILPIT_URL"]) { $localEnv["MAILPIT_URL"] } elseif ($localEnv["INBUCKET_URL"]) { $localEnv["INBUCKET_URL"] } else { "http://127.0.0.1:54324" }

$foundMp = Test-MailpitReady $localMailpit
if (-not $foundMp) {
  $mpContainers = (Invoke-Cmd "docker ps -a --filter ""name=biolio"" --format ""{{.Names}} | {{.Status}}""").Lines
  foreach ($cLine in $mpContainers) {
    if ($cLine -match '^([^\s|]*(?:mailpit|inbucket|smtp)[^\s|]*)') {
      $null = Invoke-Cmd "docker restart $($Matches[1])"
    }
  }
  for ($mpTry = 0; $mpTry -lt 10; $mpTry++) {
    $foundMp = Test-MailpitReady $localMailpit
    if ($foundMp) { break }
    Start-Sleep -Seconds 1
  }
}
if ($foundMp) { $localMailpit = $foundMp }

# Reuse cached Playwright package outside web root without downloading browsers again.
$pwRunnerDir = Join-Path $env:TEMP "biolio-pw"
$hasLocalPw = Test-Path (Join-Path $webRoot "node_modules\playwright\index.js")
$hasTempPw = (Test-Path (Join-Path $pwRunnerDir "node_modules\playwright\index.js")) -and (Test-Path (Join-Path $pwRunnerDir "node_modules\playwright-core\package.json"))
if (-not $hasLocalPw -and -not $hasTempPw) {
  if (Test-Path $pwRunnerDir) {
    Remove-Item -Recurse -Force $pwRunnerDir -ErrorAction SilentlyContinue
  }
  New-Item -ItemType Directory -Force -Path $pwRunnerDir | Out-Null
  $oldSkip = $env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD
  $env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"
  $pwInstall = Invoke-Cmd "npm install --prefix ""$pwRunnerDir"" --no-save --no-package-lock playwright" -Stream
  $env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = $oldSkip
  if ($pwInstall.ExitCode -ne 0) {
    throw "Failed to install cached Playwright runner in $pwRunnerDir (exit=$($pwInstall.ExitCode))."
  }
}

$isFreshDbReset = ($Mode -eq "full") -and $CleanInstallReset -and ($AuthorizeDisposableLocalDb -eq "biolio-disposable-local")
$existingE2eAdmin = ""
if (-not $isFreshDbReset -and $dbContainer) {
  $lookupSql = "SELECT lower(u.email) FROM auth.users u JOIN public.admin_user_roles r ON r.user_id = u.id WHERE r.is_active = true AND r.revoked_at IS NULL AND u.email LIKE 'e2e-admin-%@biolio.invalid' LIMIT 1;"
  $existingE2eAdmin = ($lookupSql | & docker exec -i $dbContainer psql -X -U postgres -d postgres -t -A 2>$null | Select-Object -First 1)
  if ($existingE2eAdmin) { $existingE2eAdmin = $existingE2eAdmin.Trim() }
}

$e2eAdminEmail = if ($existingE2eAdmin) { $existingE2eAdmin } else { "e2e-admin-$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())@biolio.invalid" }
$e2eAdminPass = "BiolioAdminRC1!2026#" + [Guid]::NewGuid().ToString("N").Substring(0, 8)
$e2eAdminHash = New-AdminPasswordHash $e2eAdminPass

$hasDotenvAdminHash = $false
foreach ($envName in @(".env.development.local", ".env.local", ".env.development", ".env")) {
  $envPath = Join-Path $webRoot $envName
  if ((Test-Path $envPath) -and ((Get-Content $envPath -Raw) -match '(?m)^\s*(?:export\s+)?ADMIN_PASSWORD_HASH\s*=')) {
    $hasDotenvAdminHash = $true
  }
}
$nextChildAdminHash = if ($hasDotenvAdminHash) { $e2eAdminHash.Replace('$', '\$') } else { $e2eAdminHash }

$envMap = Parse-EnvFile (Join-Path $webRoot ".env.local")
$savedNodeEnv = [Environment]::GetEnvironmentVariable("NODE_ENV", "Process")
$savedEnv = @{}
$appOrigin = "http://localhost:$DevPort"
$overrides = @{
  NEXT_PUBLIC_SITE_URL = $appOrigin
  NEXT_PUBLIC_APP_URL = $appOrigin
  CREATOR_AUTH_ORIGINS = "http://localhost:$DevPort,http://127.0.0.1:$DevPort"
  NEXT_PUBLIC_SUPABASE_URL = $localSupaUrl
  NEXT_PUBLIC_SUPABASE_ANON_KEY = $localAnon
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $localAnon
  SUPABASE_SERVICE_ROLE_KEY = $localService
  ADMIN_SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef"
  ADMIN_SESSION_EPOCH = "1"
  ADMIN_IP_ALLOWLIST = " "
  ADMIN_EMAIL = $e2eAdminEmail
  ADMIN_PASSWORD_HASH = $nextChildAdminHash
  CRON_SECRET = "local-e2e-cron-secret-with-at-least-32-chars"
  E2E_CRON_SECRET = "local-e2e-cron-secret-with-at-least-32-chars"
  INSTAGRAM_SANDBOX = "true"
  INSTADM_MODE = "sandbox"
  CLOUDINARY_FOLDER_PREFIX = "biolio-e2e-test/workspaces"
  BATCH02_SCREENSHOT_DIR = $screenshotDir
  E2E_ADMIN_EMAIL = $e2eAdminEmail
  E2E_ADMIN_PASSWORD = $e2eAdminPass
  E2E_APP_URL = $appOrigin
  E2E_MAILPIT_URL = $localMailpit
  SUPABASE_DB_URL = ""
  DATABASE_URL = ""
  SUPABASE_PROJECT_ID = ""
  SUPABASE_PROJECT_REF = ""
  SUPABASE_ACCESS_TOKEN = ""
}
foreach ($safeKey in @(
  "CLOUDINARY_CLOUD_NAME",
  "NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
  "VISITOR_HASH_SALT",
  "TOKEN_ENCRYPTION_SECRET",
  "OAUTH_STATE_SECRET",
  "CREATOR_MFA_RECOVERY_SECRET",
  "CREATOR_MFA_RECOVERY_KEYS_PREVIOUS",
  "COUPON_HASH_PEPPER",
  "INSTAGRAM_TOKEN_ENCRYPTION_KEY",
  "INSTAGRAM_OAUTH_STATE_SECRET",
  "INSTAGRAM_WEBHOOK_VERIFY_TOKEN",
  "INSTAGRAM_APP_SECRET",
  "META_APP_SECRET"
)) {
  if ($envMap.ContainsKey($safeKey) -and $envMap[$safeKey]) {
    $overrides[$safeKey] = $envMap[$safeKey]
  }
}
if (-not $overrides.ContainsKey("INSTAGRAM_TOKEN_ENCRYPTION_KEY")) {
  $overrides["INSTAGRAM_TOKEN_ENCRYPTION_KEY"] = if ($overrides.ContainsKey("TOKEN_ENCRYPTION_SECRET")) {
    $overrides["TOKEN_ENCRYPTION_SECRET"]
  } else {
    "e2e-local-instagram-token-encryption-key-min32"
  }
}
if (-not $overrides.ContainsKey("INSTAGRAM_OAUTH_STATE_SECRET")) {
  $overrides["INSTAGRAM_OAUTH_STATE_SECRET"] = if ($overrides.ContainsKey("OAUTH_STATE_SECRET")) {
    $overrides["OAUTH_STATE_SECRET"]
  } else {
    "e2e-local-instagram-oauth-state-secret-min32"
  }
}
if (-not $overrides.ContainsKey("CREATOR_MFA_RECOVERY_SECRET")) {
  $overrides["CREATOR_MFA_RECOVERY_SECRET"] = "e2e-local-creator-mfa-recovery-secret-min32"
}
if (-not $overrides.ContainsKey("INSTAGRAM_WEBHOOK_VERIFY_TOKEN")) {
  $overrides["INSTAGRAM_WEBHOOK_VERIFY_TOKEN"] = "e2e-local-ig-webhook-verify-token-32"
}
if (-not $overrides.ContainsKey("INSTAGRAM_APP_SECRET")) {
  $overrides["INSTAGRAM_APP_SECRET"] = if ($overrides.ContainsKey("META_APP_SECRET")) {
    $overrides["META_APP_SECRET"]
  } else {
    "e2e-local-ig-app-secret-for-signed-request"
  }
}
$overrides["E2E_INSTAGRAM_WEBHOOK_VERIFY_TOKEN"] = $overrides["INSTAGRAM_WEBHOOK_VERIFY_TOKEN"]
$overrides["E2E_INSTAGRAM_APP_SECRET"] = $overrides["INSTAGRAM_APP_SECRET"]
foreach ($k in $overrides.Keys) {
  $savedEnv[$k] = [Environment]::GetEnvironmentVariable($k, "Process")
  [Environment]::SetEnvironmentVariable($k, $overrides[$k], "Process")
}
}

$buildOk = $true
$smokeOk = $true
$smokeLines = @()
$e2eLines = @()
$suiteResults = @{}
foreach ($s in $allSuites) {
  $suiteResults[$s] = if ($selectedSuites -contains $s) { $false } else { $null }
}

$devProc = $null
$prodProc = $null
$dotNextDir = Join-Path $webRoot ".next"
$dotNextModeFile = Join-Path $dotNextDir ".biolio-mode"
try {
  # 4. PRODUCTION BUILD & SMOKE CHECKS (FULL MODE ONLY)
  if ($Mode -eq "full") {
    $buildOk = $false
    $smokeOk = $false
    if ($dbContainer -and $dbPrepOk) {
      Write-Host "[Build & Smoke] Running clean production build and port $SmokePort smoke checks..." -ForegroundColor Cyan
      if (Test-Path $dotNextDir) {
        Remove-Item -Recurse -Force $dotNextDir -ErrorAction SilentlyContinue
      }
      [Environment]::SetEnvironmentVariable("NODE_ENV", "production", "Process")
      [Environment]::SetEnvironmentVariable("INSTAGRAM_SANDBOX", "false", "Process")
      [Environment]::SetEnvironmentVariable("INSTADM_MODE", "disabled", "Process")
      $buildRes = Invoke-Cmd "pnpm build"
      $buildOk = ($buildRes.ExitCode -eq 0)
      if ($buildOk -and (Test-Path $dotNextDir)) {
        [System.IO.File]::WriteAllText($dotNextModeFile, "production", [System.Text.UTF8Encoding]::new($false))
      }
      Add-Section "3. PRODUCTION BUILD" (@("pnpm build exit=$($buildRes.ExitCode) duration=$($buildRes.DurationSec)s") + ($buildRes.Lines | Select-Object -Last 30))

      if ($buildOk) {
        $existingSmokePort = Get-NetTCPConnection -LocalPort $SmokePort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($existingSmokePort) {
          Stop-Process -Id $existingSmokePort.OwningProcess -Force -ErrorAction SilentlyContinue
          Start-Sleep -Seconds 1
        }
        $prodOut = Join-Path $logDir "next-start.out.log"
        $prodErr = Join-Path $logDir "next-start.err.log"
        $prodProc = Start-Process -FilePath "node" `
          -ArgumentList @("node_modules\next\dist\bin\next", "start", "-p", "$SmokePort") `
          -WorkingDirectory $webRoot `
          -RedirectStandardOutput $prodOut `
          -RedirectStandardError $prodErr `
          -PassThru -WindowStyle Hidden

        $prodReady = $false
        for ($i = 0; $i -lt 30; $i++) {
          if ($prodProc.HasExited) { break }
          try {
            $p = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$SmokePort/api/health" -TimeoutSec 2
            if ([int]$p.StatusCode -eq 200) { $prodReady = $true; break }
          } catch {}
          Start-Sleep -Seconds 1
        }
        $smokeLines += "prod_server_ready: $prodReady"
        if ($prodReady) {
          $smokeHandler = [System.Net.Http.HttpClientHandler]::new()
          $smokeHandler.UseProxy = $false
          $prodClient = [System.Net.Http.HttpClient]::new($smokeHandler)
          $prodClient.Timeout = [TimeSpan]::FromSeconds(30)
          $allSmokeOk = $true
          try {
            foreach ($route in @("/", "/bio", "/templates", "/pricing", "/faq", "/privacy", "/terms", "/contact", "/signin", "/signup", "/admin/login", "/robots.txt", "/sitemap.xml", "/api/health", "/api/ready")) {
              $routeSw = [System.Diagnostics.Stopwatch]::StartNew()
              try {
                $resp = $prodClient.GetAsync("http://127.0.0.1:$SmokePort$route").GetAwaiter().GetResult()
                try {
                  $sc = [int]$resp.StatusCode
                  $bodyStr = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
                  if ($sc -ge 400) { $allSmokeOk = $false }
                  if ($route -eq "/api/ready" -and $bodyStr -notmatch '"isLocalTarget":true') { $allSmokeOk = $false }
                  $smokeLines += "GET $route -> $sc ($([Math]::Round($routeSw.Elapsed.TotalSeconds, 2))s)"
                } finally {
                  $resp.Dispose()
                }
              } catch {
                $allSmokeOk = $false
                $errDetail = if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message }
                $smokeLines += "GET $route -> ERROR after $([Math]::Round($routeSw.Elapsed.TotalSeconds, 2))s: $errDetail"
              } finally {
                $routeSw.Stop()
              }
            }
          } finally {
            $prodClient.Dispose()
            $smokeHandler.Dispose()
          }
          $smokeOk = $allSmokeOk
          if (-not $smokeOk -and (Test-Path $prodErr)) {
            $smokeLines += "prod_stderr_tail:"
            $smokeLines += (Get-Content -LiteralPath $prodErr -Tail 25 -ErrorAction SilentlyContinue)
          }
        }
        if ($prodProc -and -not $prodProc.HasExited) {
          & cmd /c "taskkill /PID $($prodProc.Id) /T /F >nul 2>&1"
          $prodProc = $null
        }
      }
    }
    Add-Section "4. PRODUCTION SMOKE CHECKS" $smokeLines
  }

  # 5. ISOLATED PER-SUITE NEXT DEV SERVER & SEQUENTIAL E2E SUITES
  if (-not $StaticOnly -and $selectedSuites.Count -gt 0 -and $dbContainer -and $dbPrepOk) {
    Write-Host "[Runtime] Running suites on port $DevPort with clean per-suite Next dev servers: $($selectedSuites -join ', ')..." -ForegroundColor Cyan

    $shouldCleanDotNext = $true

    $devOut = Join-Path $logDir "next-dev.out.log"
    $devErr = Join-Path $logDir "next-dev.err.log"
    [System.IO.File]::WriteAllText($devOut, "", [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText($devErr, "", [System.Text.UTF8Encoding]::new($false))

    $savedNodeOptions = [Environment]::GetEnvironmentVariable("NODE_OPTIONS", "Process")
    $savedNextTelemetry = [Environment]::GetEnvironmentVariable("NEXT_TELEMETRY_DISABLED", "Process")
    $savedTurbopackFsCache = [Environment]::GetEnvironmentVariable("NEXT_TURBOPACK_DEV_FS_CACHE", "Process")
    try {
      [Environment]::SetEnvironmentVariable("NODE_ENV", "development", "Process")
      [Environment]::SetEnvironmentVariable("INSTAGRAM_SANDBOX", "true", "Process")
      [Environment]::SetEnvironmentVariable("INSTADM_MODE", "sandbox", "Process")
      [Environment]::SetEnvironmentVariable("NEXT_TELEMETRY_DISABLED", "1", "Process")
      [Environment]::SetEnvironmentVariable("NEXT_TURBOPACK_DEV_FS_CACHE", "false", "Process")
      if ([string]::IsNullOrWhiteSpace($savedNodeOptions)) {
        [Environment]::SetEnvironmentVariable("NODE_OPTIONS", "--max-old-space-size=3072", "Process")
      } elseif ($savedNodeOptions -notmatch '--max-old-space-size=') {
        [Environment]::SetEnvironmentVariable("NODE_OPTIONS", "$savedNodeOptions --max-old-space-size=3072", "Process")
      }

      $authHealthStatus = "unknown"
      try {
        $ahResp = Invoke-WebRequest -UseBasicParsing -Uri "$localSupaUrl/auth/v1/health" -TimeoutSec 5
        $authHealthStatus = "$($ahResp.StatusCode)"
      } catch {
        $authHealthStatus = "error:$($_.Exception.Message)"
      }
      $e2eLines += "local_next_dev_mode: per_suite_clean (next_cache_cleaned=$shouldCleanDotNext)"
      $e2eLines += "mailpit_url=$localMailpit auth_health=$authHealthStatus"

      foreach ($suiteName in $selectedSuites) {
        $existingPort = Get-NetTCPConnection -LocalPort $DevPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($existingPort) {
          Stop-Process -Id $existingPort.OwningProcess -Force -ErrorAction SilentlyContinue
          Start-Sleep -Seconds 1
        }
        if (Test-Path $dotNextDir) {
          Remove-Item -Recurse -Force $dotNextDir -ErrorAction SilentlyContinue
        }

        $suiteDevOut = Join-Path $logDir "next-dev-$suiteName.out.log"
        $suiteDevErr = Join-Path $logDir "next-dev-$suiteName.err.log"
        $devProc = Start-Process -FilePath "node" `
          -ArgumentList @("node_modules\next\dist\bin\next", "dev", "-p", "$DevPort") `
          -WorkingDirectory $webRoot `
          -RedirectStandardOutput $suiteDevOut `
          -RedirectStandardError $suiteDevErr `
          -PassThru -WindowStyle Hidden

        $ready = $false
        for ($i = 0; $i -lt 45; $i++) {
          Start-Sleep -Seconds 1
          if ($devProc.HasExited) { break }
          try {
            $probe = Invoke-WebRequest -UseBasicParsing -Uri "$appOrigin/api/ready" -TimeoutSec 5
            if ([int]$probe.StatusCode -eq 200) { $ready = $true; break }
          } catch {}
        }
        if ($ready -and (Test-Path $dotNextDir)) {
          [System.IO.File]::WriteAllText($dotNextModeFile, "development", [System.Text.UTF8Encoding]::new($false))
        }
        $e2eLines += "[$suiteName] local_next_dev_ready: $ready"

        if ($ready) {
          $warmPaths = [System.Collections.Generic.List[string]]::new()
          $warmPaths.Add("/api/ready")
          switch ($suiteName) {
            "auth_e2e" {
              foreach ($p in @(
                "/signin", "/signup", "/forgot-password", "/auth/reset-password", "/auth/continue",
                "/onboarding", "/dashboard", "/dashboard/settings",
                "/admin/login", "/admin", "/admin/moderation", "/admin/workspaces",
                "/admin/users", "/admin/flags", "/admin/settings", "/admin/health",
                "/admin/audit", "/admin/billing", "/admin/coupons"
              )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
            }
            "instadm_phase3_e2e" {
              foreach ($p in @(
                "/signin", "/signup", "/auth/continue", "/onboarding", "/dashboard", "/dashboard/bio",
                "/dashboard/settings", "/dashboard/automation", "/dashboard/automation/workspaces",
                "/dashboard/automation/team", "/auth/mfa", "/admin/login", "/admin/workspaces"
              )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
            }
            "instadm_phase4_e2e" {
              foreach ($p in @(
                "/signin", "/auth/continue", "/dashboard", "/dashboard/automation", "/dashboard/automation/accounts",
                "/dashboard/automation/workspaces", "/privacy/data-deletion", "/api/webhooks/instagram"
              )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
            }
            "instadm_phase5_e2e" {
              foreach ($p in @(
                "/signin", "/auth/continue", "/dashboard", "/dashboard/automation/accounts",
                "/admin/login", "/api/webhooks/instagram"
              )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
            }
            "instadm_phase6_e2e" {
              foreach ($p in @(
                "/signin", "/auth/continue", "/dashboard", "/dashboard/bio",
                "/dashboard/automation", "/dashboard/automation/accounts",
                "/dashboard/automation/automations", "/dashboard/automation/automations/new",
                "/dashboard/automation/contacts", "/dashboard/automation/activity",
                "/dashboard/automation/integrations", "/l/warmtest"
              )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
            }
            "instadm_phase7_e2e" {
              foreach ($p in @(
                "/signin", "/admin/login", "/dashboard/automation",
                "/dashboard/automation/accounts", "/dashboard/automation/automations/new",
                "/dashboard/automation/activity", "/l/warmtest"
              )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
            }
            "instadm_phase8_e2e" {
              foreach ($p in @(
                "/signin", "/auth/continue", "/dashboard", "/dashboard/bio",
                "/dashboard/automation", "/dashboard/automation/accounts",
                "/dashboard/automation/automations", "/dashboard/automation/automations/new",
                "/dashboard/automation/inbox", "/dashboard/automation/content",
                "/dashboard/automation/contacts", "/dashboard/automation/activity",
                "/dashboard/automation/analytics", "/dashboard/automation/settings",
                "/dashboard/automation/integrations", "/dashboard/automation/team",
                "/dashboard/automation/workspaces",
                "/api/instadm/queue/status",
                "/api/instagram/accounts/00000000-0000-4000-8000-000000000000/webhook-status",
                "/api/instagram/accounts/00000000-0000-4000-8000-000000000000/diagnostics",
                "/l/warmtest"
              )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
            }
            "instadm_phase9_e2e" {
              foreach ($p in @(
                "/signin", "/auth/continue", "/dashboard", "/dashboard/bio",
                "/dashboard/automation", "/dashboard/automation/settings",
                "/admin/login", "/admin/instadm", "/admin/settings",
                "/privacy", "/privacy/data-deletion",
                "/api/instadm/settings/notifications", "/api/admin/instadm/overview",
                "/api/admin/settings/diagnostics"
              )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
            }
            "bio_media_e2e" {
              foreach ($p in @("/signin", "/auth/continue", "/onboarding", "/dashboard/bio", "/dashboard/media")) {
                if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) }
              }
            }
            "batch02_product_e2e" {
              foreach ($p in @(
                "/signin", "/auth/continue", "/onboarding", "/dashboard/bio", "/dashboard/content",
                "/dashboard/media", "/dashboard/inquiries", "/dashboard/analytics",
                "/templates", "/templates/sunday-studio", "/privacy", "/terms", "/contact", "/bio", "/pricing",
                "/warm0route", "/warm0route/work/warm", "/warm0route/blog/warm"
              )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
            }
            "media_concurrency" {
              foreach ($p in @("/api/jobs/purge")) {
                if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) }
              }
            }
          }

          $warmHandler = [System.Net.Http.HttpClientHandler]::new()
          $warmHandler.UseProxy = $false
          $warmClient = [System.Net.Http.HttpClient]::new($warmHandler)
          $warmClient.Timeout = [TimeSpan]::FromSeconds(90)
          foreach ($warmPath in $warmPaths) {
            try {
              $wResp = $warmClient.GetAsync("$appOrigin$warmPath").GetAwaiter().GetResult()
              $wResp.Dispose()
            } catch {}
          }
          if ($suiteName -in @("auth_e2e", "bio_media_e2e", "batch02_product_e2e")) {
            try {
              $hcContent = [System.Net.Http.StringContent]::new('{"handle":"signin"}', [System.Text.Encoding]::UTF8, "application/json")
              $hcResp = $warmClient.PostAsync("$appOrigin/api/bio/handle/check", $hcContent).GetAwaiter().GetResult()
              $hcResp.Dispose()
              $hcContent.Dispose()
            } catch {}
          }
          $warmClient.Dispose()
          $warmHandler.Dispose()

          if ($suiteName -in $cloudinarySuites) {
            Assert-ExternalHostsReachable @("api.cloudinary.com") "required immediately before running $suiteName"
          }

          $scriptPath = $suiteScriptMap[$suiteName]
          Write-Host "  -> Running $suiteName ($scriptPath)..." -ForegroundColor Cyan
          $res = Invoke-Cmd "node $scriptPath" -Stream
          $suiteResults[$suiteName] = ($res.ExitCode -eq 0)
          $e2eLines += "[$suiteName] exit=$($res.ExitCode) duration=$($res.DurationSec)s"
          $e2eLines += ($res.Lines -join "`n")
          if ($res.ExitCode -ne 0) {
            Write-Host "  !! Suite [$suiteName] FAILED (exit=$($res.ExitCode), $($res.DurationSec)s):" -ForegroundColor Red
            $res.Lines | Select-Object -Last 20 | ForEach-Object { Write-Host "     $_" -ForegroundColor Red }
            if (Test-Path $suiteDevErr) {
              $e2eLines += "[$suiteName] next_dev_stderr_tail:"
              $e2eLines += (Get-Content -LiteralPath $suiteDevErr -Tail 20 -ErrorAction SilentlyContinue)
            }
          }
        } else {
          $suiteResults[$suiteName] = $false
          $e2eLines += "[$suiteName] exit=1 duration=0s (Next dev server failed to become ready)"
          if (Test-Path $suiteDevErr) {
            $e2eLines += "[$suiteName] next_dev_stderr_tail:"
            $e2eLines += (Get-Content -LiteralPath $suiteDevErr -Tail 20 -ErrorAction SilentlyContinue)
          }
        }

        if ($devProc -and -not $devProc.HasExited) {
          & cmd /c "taskkill /PID $($devProc.Id) /T /F >nul 2>&1"
        }
        $devProc = $null
        if (Test-Path $suiteDevOut) {
          $outChunk = Get-Content -LiteralPath $suiteDevOut -Raw -ErrorAction SilentlyContinue
          [System.IO.File]::AppendAllText($devOut, "`r`n=== [$suiteName] ===`r`n$outChunk", [System.Text.UTF8Encoding]::new($false))
        }
        if (Test-Path $suiteDevErr) {
          $errChunk = Get-Content -LiteralPath $suiteDevErr -Raw -ErrorAction SilentlyContinue
          [System.IO.File]::AppendAllText($devErr, "`r`n=== [$suiteName] ===`r`n$errChunk", [System.Text.UTF8Encoding]::new($false))
        }
      }
    } finally {
      [Environment]::SetEnvironmentVariable("NODE_OPTIONS", $savedNodeOptions, "Process")
      [Environment]::SetEnvironmentVariable("NEXT_TELEMETRY_DISABLED", $savedNextTelemetry, "Process")
      [Environment]::SetEnvironmentVariable("NEXT_TURBOPACK_DEV_FS_CACHE", $savedTurbopackFsCache, "Process")
    }
  }
} finally {
  if ($devProc -and -not $devProc.HasExited) {
    & cmd /c "taskkill /PID $($devProc.Id) /T /F >nul 2>&1"
  }
  if ($prodProc -and -not $prodProc.HasExited) {
    & cmd /c "taskkill /PID $($prodProc.Id) /T /F >nul 2>&1"
  }
  [Environment]::SetEnvironmentVariable("NODE_ENV", $savedNodeEnv, "Process")
  if ($needsDatabase) {
    foreach ($k in $overrides.Keys) {
      [Environment]::SetEnvironmentVariable($k, $savedEnv[$k], "Process")
    }
  }
}

Add-Section "5. RUNTIME, DATA API & PLAYWRIGHT E2E SUITES" $e2eLines

$gates = @(
  @{ Name = "lint"; Ok = $lintOk; Ran = $runStatic },
  @{ Name = "typecheck"; Ok = $typeOk; Ran = $runStatic },
  @{ Name = "unit_tests"; Ok = $testOk; Ran = $runStatic }
)
if ($Mode -eq "full") {
  $gates += @(
    @{ Name = "audit"; Ok = $auditOk; Ran = $runStatic },
    @{ Name = "sql_suites"; Ok = ($dbPrepOk -and $allSqlPassed); Ran = $needsDatabase },
    @{ Name = "build"; Ok = $buildOk; Ran = $needsDatabase },
    @{ Name = "prod_smoke"; Ok = $smokeOk; Ran = $needsDatabase }
  )
}
foreach ($suiteName in $allSuites) {
  if ($null -ne $suiteResults[$suiteName]) {
    $gates += @{ Name = $suiteName; Ok = [bool]$suiteResults[$suiteName]; Ran = $true }
  } else {
    $gates += @{ Name = $suiteName; Ok = $false; Ran = $false }
  }
}

$runWatch.Stop()
$totalRunSec = [Math]::Round($runWatch.Elapsed.TotalSeconds, 2)
$summaryLines = @(
  $gates | ForEach-Object {
    if ($_.Ran) { "$($_.Name)=$($_.Ok)" } else { "$($_.Name)=SKIPPED" }
  }
)
$summaryLines += "duration_s=$totalRunSec"
Add-Section "6. VERIFICATION SUMMARY" $summaryLines

[void]$sb.AppendLine("RunFinished: $((Get-Date).ToString('o'))")
[void]$sb.AppendLine("RunDurationSeconds: $totalRunSec")
[System.IO.File]::WriteAllText($reportFile, $sb.ToString(), [System.Text.UTF8Encoding]::new($false))

Write-Output "WROTE $reportFile"
$summaryLines | ForEach-Object { Write-Output $_ }

$failedCount = ($gates | Where-Object { $_.Ran -and -not $_.Ok }).Count
$unmetFullCount = if ($Mode -eq "full") { ($gates | Where-Object { -not $_.Ran }).Count } else { 0 }
if ($failedCount -gt 0 -or $unmetFullCount -gt 0) {
  exit 1
}
exit 0
