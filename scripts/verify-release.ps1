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

$allSuites = @("data_api", "auth_e2e", "bio_media_e2e", "media_concurrency", "batch02_product_e2e", "instadm_phase3_e2e", "instadm_phase4_e2e", "instadm_phase5_db", "instadm_phase5_e2e")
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
    $selectedSuites = @($expandedSuites | Where-Object { $suiteScriptMap.ContainsKey($_) } | Select-Object -Unique)
  }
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
    $staticLines += "audit exit=$($auditRes.ExitCode) duration=$($auditRes.DurationSec)s"
    $staticLines += ($auditRes.Lines -join "`n")
  }
} else {
  $staticLines += "Static checks skipped ($Mode mode)."
}

Add-Section "1. CODE QUALITY, TYPECHECK & UNIT TESTS" $staticLines

# 2. LOCAL SUPABASE ENVIRONMENT (REUSED IN FOCUSED MODE, CLEAN RESET + 4 SQL SUITES IN FULL MODE)
$dbLines = @()
$allSqlPassed = $true
$resetOk = $true
$dbContainer = $null
$localEnv = @{}
$localSupaUrl = "http://127.0.0.1:54321"
$localMailpit = "http://127.0.0.1:54324"

if ($needsDatabase) {
  Write-Host "[Database] Preparing isolated local Supabase instance..." -ForegroundColor Cyan
  $statusEnvRes = $preStatusEnvRes
  if ($statusEnvRes.ExitCode -ne 0) {
    $startRes = Invoke-Cmd "npx --yes supabase start"
    $dbLines += "supabase_start exit=$($startRes.ExitCode)"
    if ($startRes.ExitCode -ne 0) {
      $dbLines += ($startRes.Lines -join "`n")
      $null = Invoke-Cmd "npx --yes supabase stop"
      $startRes = Invoke-Cmd "npx --yes supabase start"
      $dbLines += "supabase_start_retry exit=$($startRes.ExitCode)"
    }
    $statusEnvRes = Invoke-Cmd "npx --yes supabase status -o env"
  }

  $dbContainer = ((Invoke-Cmd "docker ps --filter ""name=supabase_db_"" --format ""{{.Names}}""").Lines | Select-Object -First 1)
  $dbLines += "db_container=$dbContainer"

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
    $resetRes = Invoke-Cmd "npx --yes supabase db reset" -Stream
    $dbLines += "supabase_db_reset exit=$($resetRes.ExitCode)"
    if ($resetRes.ExitCode -ne 0) {
      Write-Host "    [Database] First supabase db reset exited $($resetRes.ExitCode); waiting 3s and retrying once..." -ForegroundColor Yellow
      $dbLines += ($resetRes.Lines -join "`n")
      Start-Sleep -Seconds 3
      $resetRes = Invoke-Cmd "npx --yes supabase db reset" -Stream
      $dbLines += "supabase_db_reset_retry exit=$($resetRes.ExitCode)"
    }
    $resetOk = ($resetRes.ExitCode -eq 0)
    if (-not $resetOk) {
      $dbLines += ($resetRes.Lines -join "`n")
    }

    $dbContainer = ((Invoke-Cmd "docker ps --filter ""name=supabase_db_"" --format ""{{.Names}}""").Lines | Select-Object -First 1)
    if ($dbContainer -and $resetOk) {
      $sqlFiles = @(
        "supabase/tests/phase01_reconcile_checks.sql",
        "supabase/tests/phase02_auth_lifecycle.sql",
        "supabase/tests/phase4_rls_isolation.sql",
        "supabase/tests/portfolio_publication.sql",
        "supabase/tests/instadm_phase2_rls_and_queues.sql"
      )
      $sqlPassCount = 0
      foreach ($sqlFile in $sqlFiles) {
        $rawSql = Get-Content -LiteralPath (Join-Path $webRoot $sqlFile) -Raw
        $res = $rawSql | & docker exec -i $dbContainer psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 2>&1
        $code = $LASTEXITCODE
        $dbLines += "SQL [$sqlFile] exit=$code"
        $dbLines += ($res | ForEach-Object { $_.ToString() }) -join "`n"
        if ($code -eq 0) { $sqlPassCount++ }
      }
      $allSqlPassed = ($sqlPassCount -eq $sqlFiles.Count)
    }
  } else {
    $migUpRes = Invoke-Cmd "npx --yes supabase migration up --local"
    $dbLines += "supabase_migration_up_local exit=$($migUpRes.ExitCode)"
    if ($migUpRes.ExitCode -ne 0) {
      $dbLines += ($migUpRes.Lines -join "`n")
      $resetOk = $false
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
  $mpContainers = (Invoke-Cmd "docker ps -a --filter ""name=supabase"" --format ""{{.Names}} | {{.Status}}""").Lines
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

$existingE2eAdmin = ""
if ($Mode -ne "full" -and $dbContainer) {
  $lookupSql = "SELECT lower(u.email) FROM auth.users u JOIN public.admin_user_roles r ON r.user_id = u.id WHERE r.is_active = true AND r.revoked_at IS NULL AND u.email LIKE 'e2e-admin-%@biolio.invalid' LIMIT 1;"
  $existingE2eAdmin = ($lookupSql | & docker exec -i $dbContainer psql -U postgres -d postgres -t -A 2>$null | Select-Object -First 1)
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
    if ($dbContainer -and $resetOk) {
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
          $prodClient = [System.Net.Http.HttpClient]::new()
          $allSmokeOk = $true
          foreach ($route in @("/", "/bio", "/templates", "/pricing", "/faq", "/privacy", "/terms", "/contact", "/signin", "/signup", "/admin/login", "/robots.txt", "/sitemap.xml", "/api/health", "/api/ready")) {
            $resp = $prodClient.GetAsync("http://127.0.0.1:$SmokePort$route").GetAwaiter().GetResult()
            $sc = [int]$resp.StatusCode
            $bodyStr = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            if ($sc -ge 400) { $allSmokeOk = $false }
            if ($route -eq "/api/ready" -and $bodyStr -notmatch '"isLocalTarget":true') { $allSmokeOk = $false }
            $smokeLines += "GET $route -> $sc"
            $resp.Dispose()
          }
          $prodClient.Dispose()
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

  # 5. SINGLE NEXT DEV SERVER & SEQUENTIAL E2E SUITES
  if (-not $StaticOnly -and $selectedSuites.Count -gt 0 -and $dbContainer -and $resetOk) {
    Write-Host "[Runtime] Starting single Next dev server on port $DevPort and running suites: $($selectedSuites -join ', ')..." -ForegroundColor Cyan
    $existingPort = Get-NetTCPConnection -LocalPort $DevPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($existingPort) {
      Stop-Process -Id $existingPort.OwningProcess -Force -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 1
    }

    $cachedMode = if (Test-Path $dotNextModeFile) { (Get-Content -LiteralPath $dotNextModeFile -Raw).Trim() } else { "" }
    $shouldCleanDotNext = $CleanNext -or ($Mode -eq "full") -or ((Test-Path $dotNextDir) -and $cachedMode -ne "development")
    if ($shouldCleanDotNext -and (Test-Path $dotNextDir)) {
      Remove-Item -Recurse -Force $dotNextDir -ErrorAction SilentlyContinue
    }
    [Environment]::SetEnvironmentVariable("NODE_ENV", "development", "Process")
    [Environment]::SetEnvironmentVariable("INSTAGRAM_SANDBOX", "true", "Process")
    [Environment]::SetEnvironmentVariable("INSTADM_MODE", "sandbox", "Process")
    $devOut = Join-Path $logDir "next-dev.out.log"
    $devErr = Join-Path $logDir "next-dev.err.log"
    $devProc = Start-Process -FilePath "node" `
      -ArgumentList @("node_modules\next\dist\bin\next", "dev", "-p", "$DevPort") `
      -WorkingDirectory $webRoot `
      -RedirectStandardOutput $devOut `
      -RedirectStandardError $devErr `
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
    $authHealthStatus = "unknown"
    try {
      $ahResp = Invoke-WebRequest -UseBasicParsing -Uri "$localSupaUrl/auth/v1/health" -TimeoutSec 5
      $authHealthStatus = "$($ahResp.StatusCode)"
    } catch {
      $authHealthStatus = "error:$($_.Exception.Message)"
    }
    $e2eLines += "local_next_dev_ready: $ready (next_cache_cleaned=$shouldCleanDotNext)"
    $e2eLines += "mailpit_url=$localMailpit auth_health=$authHealthStatus"

    if ($ready) {
      $warmPaths = [System.Collections.Generic.List[string]]::new()
      $warmPaths.Add("/api/ready")
      if ($selectedSuites -contains "auth_e2e") {
        foreach ($p in @(
          "/signin", "/signup", "/forgot-password", "/auth/reset-password",
          "/onboarding", "/dashboard", "/dashboard/settings",
          "/admin/login", "/admin", "/admin/moderation", "/admin/workspaces",
          "/admin/users", "/admin/flags", "/admin/settings", "/admin/health",
          "/admin/audit", "/admin/billing", "/admin/coupons"
        )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
      }
      if ($selectedSuites -contains "instadm_phase3_e2e") {
        foreach ($p in @(
          "/signin", "/signup", "/onboarding", "/dashboard", "/dashboard/bio",
          "/dashboard/settings", "/dashboard/automation", "/dashboard/automation/workspaces",
          "/dashboard/automation/team", "/auth/mfa", "/admin/login", "/admin/workspaces"
        )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
      }
      if ($selectedSuites -contains "instadm_phase5_e2e") {
        foreach ($p in @(
          "/signin", "/dashboard", "/dashboard/automation/accounts",
          "/admin/login", "/api/webhooks/instagram"
        )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
      }
      if ($selectedSuites -contains "bio_media_e2e") {
        foreach ($p in @("/signin", "/onboarding", "/dashboard/bio", "/dashboard/media")) {
          if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) }
        }
      }
      if ($selectedSuites -contains "batch02_product_e2e") {
        foreach ($p in @(
          "/signin", "/onboarding", "/dashboard/bio", "/dashboard/content",
          "/dashboard/media", "/dashboard/inquiries", "/dashboard/analytics",
          "/templates", "/templates/sunday-studio", "/privacy", "/terms", "/contact", "/bio", "/pricing",
          "/warm0route", "/warm0route/work/warm", "/warm0route/blog/warm"
        )) { if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) } }
      }
      if ($selectedSuites -contains "media_concurrency") {
        foreach ($p in @("/api/jobs/purge")) {
          if (-not $warmPaths.Contains($p)) { $warmPaths.Add($p) }
        }
      }

      $warmClient = [System.Net.Http.HttpClient]::new()
      $warmClient.Timeout = [TimeSpan]::FromSeconds(90)
      foreach ($warmPath in $warmPaths) {
        try {
          $wResp = $warmClient.GetAsync("$appOrigin$warmPath").GetAwaiter().GetResult()
          $wResp.Dispose()
        } catch {}
      }
      if (($selectedSuites -contains "auth_e2e") -or ($selectedSuites -contains "bio_media_e2e") -or ($selectedSuites -contains "batch02_product_e2e")) {
        try {
          $hcContent = [System.Net.Http.StringContent]::new('{"handle":"signin"}', [System.Text.Encoding]::UTF8, "application/json")
          $hcResp = $warmClient.PostAsync("$appOrigin/api/bio/handle/check", $hcContent).GetAwaiter().GetResult()
          $hcResp.Dispose()
          $hcContent.Dispose()
        } catch {}
      }
      $warmClient.Dispose()

      foreach ($suiteName in $selectedSuites) {
        $scriptPath = $suiteScriptMap[$suiteName]
        Write-Host "  -> Running $suiteName ($scriptPath)..." -ForegroundColor Cyan
        $res = Invoke-Cmd "node $scriptPath" -Stream
        $suiteResults[$suiteName] = ($res.ExitCode -eq 0)
        $e2eLines += "[$suiteName] exit=$($res.ExitCode) duration=$($res.DurationSec)s"
        $e2eLines += ($res.Lines -join "`n")
        if ($res.ExitCode -ne 0) {
          Write-Host "  !! Suite [$suiteName] FAILED (exit=$($res.ExitCode), $($res.DurationSec)s):" -ForegroundColor Red
          $res.Lines | Select-Object -Last 20 | ForEach-Object { Write-Host "     $_" -ForegroundColor Red }
          if (Test-Path $devErr) {
            $e2eLines += "[$suiteName] next_dev_stderr_tail:"
            $e2eLines += (Get-Content -LiteralPath $devErr -Tail 20 -ErrorAction SilentlyContinue)
          }
        }
      }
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
    @{ Name = "audit"; Ok = $auditOk; Ran = $true },
    @{ Name = "sql_suites"; Ok = ($resetOk -and $allSqlPassed); Ran = $true },
    @{ Name = "build"; Ok = $buildOk; Ran = $true },
    @{ Name = "prod_smoke"; Ok = $smokeOk; Ran = $true }
  )
}
foreach ($suiteName in $allSuites) {
  if ($null -ne $suiteResults[$suiteName]) {
    $gates += @{ Name = $suiteName; Ok = [bool]$suiteResults[$suiteName]; Ran = $true }
  }
}

$runWatch.Stop()
$totalRunSec = [Math]::Round($runWatch.Elapsed.TotalSeconds, 2)
$summaryLines = ($gates | Where-Object { $_.Ran } | ForEach-Object { "$($_.Name)=$($_.Ok)" })
$summaryLines += "duration_s=$totalRunSec"
Add-Section "6. VERIFICATION SUMMARY" $summaryLines

[void]$sb.AppendLine("RunFinished: $((Get-Date).ToString('o'))")
[void]$sb.AppendLine("RunDurationSeconds: $totalRunSec")
[System.IO.File]::WriteAllText($reportFile, $sb.ToString(), [System.Text.UTF8Encoding]::new($false))

Write-Output "WROTE $reportFile"
$summaryLines | ForEach-Object { Write-Output $_ }

$failedCount = ($gates | Where-Object { $_.Ran -and -not $_.Ok }).Count
if ($failedCount -gt 0) {
  exit 1
}
exit 0
