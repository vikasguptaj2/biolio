param(
  [ValidateSet("preflight", "inspect")]
  [string]$Action = "inspect",

  [switch]$LinkIfAuthorized
)

$ErrorActionPreference = "Continue"

$AuthorizedProjectRef = "ainjrwbmsndsypbblqqo"
$AuthorizedProjectName = "linksy"
$AuthorizedOrgId = "tsvieefitcgnhwistbmq"
$ForbiddenProjectRefs = @("gwemtoyfzhzbkolfggpf", "uvqmqruezufgbinzpvgd")

$webRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $webRoot

$artifactsRoot = Join-Path $webRoot ".verify-artifacts"
New-Item -ItemType Directory -Force -Path $artifactsRoot | Out-Null
$reportFile = Join-Path $artifactsRoot "supabase-remote-inspect.txt"

$lines = [System.Collections.Generic.List[string]]::new()
function Log-Line([string]$msg, [string]$color = "Gray") {
  $lines.Add($msg)
  Write-Host $msg -ForegroundColor $color
}

function Fail-Closed([string]$reason, [int]$exitCode = 2) {
  Log-Line "FAIL_CLOSED: $reason" "Red"
  [System.IO.File]::WriteAllText($reportFile, ($lines -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))
  exit $exitCode
}

Log-Line "SupabaseRemoteCheckStarted: $((Get-Date).ToString('o'))" "Cyan"
Log-Line "AuthorizedProject: ref=$AuthorizedProjectRef name=$AuthorizedProjectName org=$AuthorizedOrgId" "Cyan"

# 1. Inspect Supabase CLI version (v3 expects --remote instead of deprecated --linked)
$cliVersion = (& npx --yes supabase --version 2>&1 | Out-String).Trim()
Log-Line "SupabaseCLI: $cliVersion"

# 2. Check environment-variable overrides (NEVER print token or password values)
foreach ($varName in @("SUPABASE_ACCESS_TOKEN", "SUPABASE_PROJECT_ID", "SUPABASE_PROJECT_REF", "SUPABASE_DB_URL")) {
  $scopesFound = @()
  foreach ($scope in @("Process", "User", "Machine")) {
    $val = [Environment]::GetEnvironmentVariable($varName, $scope)
    if (-not [string]::IsNullOrWhiteSpace($val)) {
      $scopesFound += $scope
      foreach ($badRef in $ForbiddenProjectRefs) {
        if ($val -match [regex]::Escape($badRef)) {
          Fail-Closed "$varName ($scope scope) references unauthorized Supabase project '$badRef'."
        }
      }
      if ($varName -in @("SUPABASE_PROJECT_ID", "SUPABASE_PROJECT_REF") -and $val.Trim() -ne $AuthorizedProjectRef) {
        Fail-Closed "$varName ($scope scope) is '$($val.Trim())', expected authorized project '$AuthorizedProjectRef'."
      }
      if ($varName -eq "SUPABASE_DB_URL" -and $val -notmatch [regex]::Escape($AuthorizedProjectRef) -and $val -notmatch "127\.0\.0\.1|localhost") {
        Fail-Closed "SUPABASE_DB_URL ($scope scope) does not match authorized hosted project '$AuthorizedProjectRef'."
      }
    }
  }
  $scopeText = if ($scopesFound.Count -gt 0) { "SET ($($scopesFound -join ','))" } else { "UNSET" }
  Log-Line "EnvOverride[$varName]: $scopeText"
}

# 3. Validate existing local .temp/project-ref state fail-closed
$tempRefPath = Join-Path $webRoot "supabase\.temp\project-ref"
$linkedRef = ""
if (Test-Path $tempRefPath) {
  $linkedRef = (Get-Content -LiteralPath $tempRefPath -Raw).Trim()
  Log-Line "LocalTempLinkedRef: $linkedRef"
  if ($linkedRef -ne $AuthorizedProjectRef) {
    Fail-Closed "supabase\.temp\project-ref points to '$linkedRef' instead of authorized '$AuthorizedProjectRef'. Remove supabase\.temp\project-ref and re-authenticate."
  }
} else {
  Log-Line "LocalTempLinkedRef: UNSET"
}

# 4. Inspect app env URL hosts safely without printing keys
foreach ($envFileName in @(".env", ".env.local")) {
  $envPath = Join-Path $webRoot $envFileName
  if (Test-Path $envPath) {
    $rawUrlLine = (Get-Content -LiteralPath $envPath | Where-Object { $_ -match '^\s*(?:export\s+)?NEXT_PUBLIC_SUPABASE_URL\s*=' } | Select-Object -First 1)
    if ($rawUrlLine) {
      $rawUrl = ($rawUrlLine -split "=", 2)[1].Trim().Trim('"').Trim("'")
      try {
        $uri = [System.Uri]$rawUrl
        Log-Line "AppEnvHost[$envFileName]: $($uri.Scheme)://$($uri.Authority)"
        foreach ($badRef in $ForbiddenProjectRefs) {
          if ($uri.Host -match [regex]::Escape($badRef)) {
            Fail-Closed "$envFileName NEXT_PUBLIC_SUPABASE_URL targets unauthorized project '$badRef'."
          }
        }
      } catch {
        Log-Line "AppEnvHost[$envFileName]: INVALID_URL" "Yellow"
      }
    }
  }
}

# 5. Query accessible projects via active CLI auth & validate exact project/org access
$projectsLines = (& npx --yes supabase projects list -o json 2>&1)
$projectsExit = $LASTEXITCODE
$projectsRaw = (($projectsLines | ForEach-Object { $_.ToString() }) -join "`n").Trim()
if ($projectsExit -ne 0) {
  Fail-Closed "Unable to list Supabase projects via active CLI session. Run 'npx supabase login' with the account owning org '$AuthorizedOrgId'. CLI output: $projectsRaw"
}

$projects = $null
try {
  $jsonStart = $projectsRaw.IndexOf("[")
  $jsonEnd = $projectsRaw.LastIndexOf("]")
  $jsonPayload = if ($jsonStart -ge 0 -and $jsonEnd -ge $jsonStart) {
    $projectsRaw.Substring($jsonStart, $jsonEnd - $jsonStart + 1)
  } else {
    $projectsRaw
  }
  $projects = $jsonPayload | ConvertFrom-Json
} catch {
  Fail-Closed "Could not parse 'supabase projects list -o json' output. Check CLI login state."
}

$projectItems = @($projects)
$summaryList = @()
foreach ($p in $projectItems) {
  $summaryList += "$($p.id) (name=$($p.name), org=$($p.organization_id))"
}
Log-Line "VisibleCLIProjects: $(if ($summaryList.Count) { $summaryList -join '; ' } else { '(none)' })"

$targetProject = $projectItems | Where-Object { $_.id -eq $AuthorizedProjectRef } | Select-Object -First 1
if (-not $targetProject) {
  $foreignHits = @($projectItems | Where-Object { $ForbiddenProjectRefs -contains $_.id } | ForEach-Object { $_.id })
  $extraHint = if ($foreignHits.Count -gt 0) {
    "Active CLI credentials see unrelated projects ($($foreignHits -join ', ')) instead of '$AuthorizedProjectRef'."
  } else {
    "Authorized project '$AuthorizedProjectRef' is not visible under active CLI credentials."
  }
  Fail-Closed "$extraHint Check for stale 'Env:SUPABASE_ACCESS_TOKEN' overrides, then run 'npx supabase logout' and 'npx supabase login' with the account owning organization '$AuthorizedOrgId' (project '$AuthorizedProjectName')."
}

if ($targetProject.organization_id -and $targetProject.organization_id -ne $AuthorizedOrgId) {
  Fail-Closed "Project '$AuthorizedProjectRef' reported organization '$($targetProject.organization_id)', expected '$AuthorizedOrgId'."
}

Log-Line "AuthorizedProjectVerified: id=$($targetProject.id) name=$($targetProject.name) org=$($targetProject.organization_id) region=$($targetProject.region)" "Green"

if ($Action -eq "inspect") {
  if ($linkedRef -ne $AuthorizedProjectRef) {
    if ($LinkIfAuthorized) {
      Log-Line "Linking verified project $AuthorizedProjectRef..." "Cyan"
      & npx --yes supabase link --project-ref $AuthorizedProjectRef
      if ($LASTEXITCODE -ne 0) {
        Fail-Closed "supabase link --project-ref $AuthorizedProjectRef failed (exit=$LASTEXITCODE)."
      }
    } else {
      Log-Line "Note: Workspace not yet linked locally. Re-run with -LinkIfAuthorized or run 'npx supabase link --project-ref $AuthorizedProjectRef' once authenticated." "Yellow"
    }
  }

  Log-Line "Running read-only CLI v3 inspection against $AuthorizedProjectRef..." "Cyan"
  $fnOut = (& npx --yes supabase functions list --project-ref $AuthorizedProjectRef 2>&1 | ForEach-Object { $_.ToString() }) -join "`n"
  $fnExit = $LASTEXITCODE
  if ($fnExit -ne 0 -and $fnOut -match "unknown flag: --project-ref") {
    $fnOut = (& npx --yes supabase functions list --remote=$AuthorizedProjectRef 2>&1 | ForEach-Object { $_.ToString() }) -join "`n"
    $fnExit = $LASTEXITCODE
  }
  Log-Line "FunctionsListExit=$fnExit"
  Log-Line $fnOut.Trim()

  if ((Test-Path $tempRefPath) -and ((Get-Content -LiteralPath $tempRefPath -Raw).Trim() -eq $AuthorizedProjectRef)) {
    $migOut = (& npx --yes supabase migration list --remote 2>&1 | ForEach-Object { $_.ToString() }) -join "`n"
    Log-Line "MigrationListRemoteExit=$LASTEXITCODE"
    Log-Line $migOut.Trim()
  } else {
    $migOut = (& npx --yes supabase migration list "--remote=$AuthorizedProjectRef" 2>&1 | ForEach-Object { $_.ToString() }) -join "`n"
    Log-Line "MigrationListRemoteExplicitExit=$LASTEXITCODE"
    Log-Line $migOut.Trim()
  }
}

[System.IO.File]::WriteAllText($reportFile, ($lines -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))
Write-Output "WROTE $reportFile"
exit 0
