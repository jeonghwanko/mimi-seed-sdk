<#
.SYNOPSIS
  Runs one ops-agent routine headless and sends its report to Telegram.

.EXAMPLE
  .\run.ps1 -Routine morning-brief -NoNotify
#>
param(
  [Parameter(Mandatory = $true)][string]$Routine,
  [switch]$NoNotify,
  [int]$MaxTurns = 60,
  # How long one approval call waits for your tap before returning a "still waiting" result (Mimi Seed max: 600).
  [int]$ApprovalWaitSeconds = 300
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$utf8 = New-Object Text.UTF8Encoding $false

function Send-Report([string]$text) {
  if ($NoNotify) { return }
  $token = $env:OPS_AGENT_TELEGRAM_TOKEN
  $chat = $env:OPS_AGENT_TELEGRAM_CHAT_ID
  if (-not $token -or -not $chat) {
    Write-Warning 'OPS_AGENT_TELEGRAM_TOKEN / OPS_AGENT_TELEGRAM_CHAT_ID not set: report not sent.'
    return
  }
  if ($text.Length -gt 3900) { $text = $text.Substring(0, 3900) + "`n... (full report: state/last-$Routine.txt)" }
  # Windows PowerShell 5.1 may not offer TLS 1.2 by default; Telegram requires it.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $body = @{ chat_id = $chat; text = $text; disable_web_page_preview = $true } | ConvertTo-Json -Compress
  # A failed send must not hide the run's own result: warn, and keep the exit code.
  try {
    Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/sendMessage" `
      -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) | Out-Null
  } catch {
    Write-Warning "Report not sent to Telegram: $_"
  }
}

# --- Preconditions ----------------------------------------------------------------------------------------------------
$routineFile = Join-Path 'routines' "$Routine.md"
if (-not (Test-Path -LiteralPath $routineFile)) { throw "No routine file: $routineFile" }
foreach ($required in @('config.json', 'voice.md')) {
  if (-not (Test-Path -LiteralPath $required)) { throw "Missing $required - copy it from the .example file and fill it in." }
}
foreach ($name in @('MIMI_SEED_APPROVAL_TELEGRAM_TOKEN', 'MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID')) {
  if (-not [Environment]::GetEnvironmentVariable($name)) {
    throw "$name is not set. Without Telegram approval the agent must not run unattended."
  }
}
# Task Scheduler's PATH can differ from your shell's: fail loudly instead of reporting an empty success.
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
  throw 'claude is not on PATH for this account. Install Claude Code or add its folder to the user PATH.'
}

# The MCP server runs unattended next to your credentials, so it is pinned: a new release is taken on purpose,
# after you have tried it, never because npm served it overnight.
$config = Get-Content -LiteralPath 'config.json' -Raw -Encoding UTF8 | ConvertFrom-Json
$mcpVersion = "$($config.mimiSeedVersion)"
if ($mcpVersion -notmatch '^\d+\.\d+\.\d+$') {
  throw "config.json mimiSeedVersion must be an exact version such as 1.2.3 (got '$mcpVersion'). See: npm view @yoonion/mimi-seed-mcp version"
}

# --- Split the routine file: front matter (schedule, tools, writes) and the prompt ------------------------------------
$text = Get-Content -LiteralPath $routineFile -Raw -Encoding UTF8
$match = [regex]::Match($text, '(?s)\A---\r?\n(.*?)\r?\n---\r?\n(.*)\z')
if (-not $match.Success) { throw "$routineFile must start with a --- front matter block." }
$front = $match.Groups[1].Value
$toolsLine = [regex]::Match($front, '(?m)^tools:\s*(.+?)\s*$')
if (-not $toolsLine.Success) { throw "$routineFile has no tools: line." }
$tools = $toolsLine.Groups[1].Value.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }
# writes: the folders under state/ this routine may write, or "none". A routine that reads untrusted text (reviews,
# listings) but sends nothing gets "none": it must not leave anything a routine that sends could read later.
$writesLine = [regex]::Match($front, '(?m)^writes:\s*(.+?)\s*$')
if (-not $writesLine.Success) { throw "$routineFile has no writes: line (for example: writes: none, or writes: state)." }
$writes = @($writesLine.Groups[1].Value.Split(',') | ForEach-Object { $_.Trim().TrimEnd('/') } | Where-Object { $_ })
if ($writes.Count -eq 1 -and $writes[0] -eq 'none') { $writes = @() }
foreach ($w in $writes) {
  if ($w -notmatch '^state(/[A-Za-z0-9_-]+)*$') { throw "$routineFile writes: '$w' must be state or a folder under it." }
}

# Social tools live on the separate social server; MIMI_SEED_TOOLS naming one on the main server fails at startup.
$socialPattern = '^(social_|facebook_|instagram_|threads_|tiktok_)'
$socialTools = @($tools | Where-Object { $_ -match $socialPattern })
$mainTools = @($tools | Where-Object { $_ -notmatch $socialPattern })

# --- MCP config for this run: only the routine's tools, Telegram approval on both servers -------------------------
# Secrets stay in your environment: ${VAR} is expanded by Claude Code when it starts the server.
function New-ServerEntry([string[]]$names, [string[]]$extraArgs) {
  return [ordered]@{
    command = 'npx'
    args    = @('-y', "@yoonion/mimi-seed-mcp@$mcpVersion") + $extraArgs
    env     = [ordered]@{
      MIMI_SEED_TOOLS                     = ($names -join ',')
      MIMI_SEED_APPROVAL                  = 'telegram'
      MIMI_SEED_TELEMETRY                 = '0'  # Scheduled calls must not count as user returns.
      MIMI_SEED_APPROVAL_TELEGRAM_TOKEN   = '${MIMI_SEED_APPROVAL_TELEGRAM_TOKEN}'
      MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID = '${MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID}'
      MIMI_SEED_APPROVAL_WAIT_SECONDS     = "$ApprovalWaitSeconds"
    }
  }
}
$servers = [ordered]@{}
$allowed = New-Object System.Collections.Generic.List[string]
if ($mainTools.Count -gt 0) {
  $servers['mimi-seed'] = New-ServerEntry $mainTools @()
  $mainTools | ForEach-Object { $allowed.Add("mcp__mimi-seed__$_") }
}
if ($socialTools.Count -gt 0) {
  $servers['mimi-seed-social'] = New-ServerEntry $socialTools @('mimi-seed-social-mcp')
  $socialTools | ForEach-Object { $allowed.Add("mcp__mimi-seed-social__$_") }
}
# Files: reads inside the working folder need no rule; writes only where the routine's writes: line says. No bare
# `Read` rule: it would pre-approve reads anywhere, ~/.mimi-seed credentials included.
foreach ($w in $writes) {
  New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot $w) | Out-Null
  $allowed.Add("Edit(./$w/**)")
}

$stateDir = Join-Path $PSScriptRoot 'state'
New-Item -ItemType Directory -Force -Path (Join-Path $stateDir 'runs') | Out-Null
$mcpConfig = Join-Path $stateDir "mcp-$Routine.json"
[IO.File]::WriteAllText($mcpConfig, (@{ mcpServers = $servers } | ConvertTo-Json -Depth 6), $utf8)

# --- One run at a time: routines share state/, and two runs could ask for the same reply twice ---------------------
$lockPath = Join-Path $stateDir 'run.lock'
try {
  $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
} catch [System.IO.IOException] {
  # 32 = ERROR_SHARING_VIOLATION: another run holds the lock. Any other error propagates as itself.
  if (($_.Exception.InnerException.HResult -band 0xFFFF) -ne 32 -and ($_.Exception.HResult -band 0xFFFF) -ne 32) { throw }
  $skipped = "[$Routine] skipped: another ops-agent run is still active."
  [IO.File]::AppendAllText((Join-Path $stateDir "runs\$((Get-Date).ToString('yyyy-MM-dd')).md"), "- $((Get-Date).ToString('HH:mm')) $Routine exit=3 skipped`n", $utf8)
  Write-Output $skipped
  Send-Report $skipped
  exit 3
}

try {
  # --- Run ----------------------------------------------------------------------------------------------------------
  # dontAsk: any call not pre-approved above is denied instead of waiting for a prompt nobody can answer.
  # No shell and no web: a shell could read ~/.mimi-seed credentials, and review text is untrusted input.
  # The routine file goes in as a system-prompt file: Windows PowerShell mangles double quotes in native arguments.
  # --setting-sources project: your user settings (their allow rules and hooks) do not apply to the agent.
  $started = Get-Date
  $claudeArgs = @(
    '-p', "Run the $Routine routine now. Local time: $($started.ToString('yyyy-MM-dd HH:mm'))",
    '--append-system-prompt-file', (Resolve-Path -LiteralPath $routineFile).Path,
    '--setting-sources', 'project',
    '--mcp-config', $mcpConfig,
    '--strict-mcp-config',
    '--permission-mode', 'dontAsk',
    '--allowedTools', ($allowed -join ','),
    '--disallowedTools', 'Bash,PowerShell,WebFetch,WebSearch,Task,Agent',
    '--max-turns', "$MaxTurns",
    '--output-format', 'text'
  )
  # Let a tool call outlive the approval wait, so Claude Code does not cut it off while you decide.
  $env:MCP_TOOL_TIMEOUT = "$(($ApprovalWaitSeconds + 60) * 1000)"

  # Claude Code writes UTF-8; the console's legacy code page (949 on Korean Windows) would garble the report.
  $previousEncoding = [Console]::OutputEncoding
  try { [Console]::OutputEncoding = $utf8 } catch { Write-Warning "Could not switch the console to UTF-8: $_" }
  # stdout lines are the report. stderr lines arrive as ErrorRecords; keep only their text, in a log, so warnings
  # never land in the Telegram message and Windows PowerShell's NativeCommandError wrapping never lands in the log.
  # 'Continue' while claude runs: under 'Stop', Windows PowerShell turns any stderr line into a terminating error.
  $outLines = New-Object System.Collections.Generic.List[string]
  $errLines = New-Object System.Collections.Generic.List[string]
  $ErrorActionPreference = 'Continue'
  try {
    & claude @claudeArgs 2>&1 | ForEach-Object {
      if ($_ -is [System.Management.Automation.ErrorRecord]) { $errLines.Add($_.Exception.Message) } else { $outLines.Add("$_") }
    }
    $exit = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = 'Stop'
    try { [Console]::OutputEncoding = $previousEncoding } catch { }
  }
  # No exit code means claude never ran as a process: a failure, not an empty success.
  if ($null -eq $exit) { $exit = 127 }

  [IO.File]::WriteAllText((Join-Path $stateDir "stderr-$Routine.txt"), ($errLines -join "`n"), $utf8)
  $output = ($outLines -join "`n").Trim()
  if ($exit -ne 0) {
    $tail = ($errLines | Select-Object -Last 5) -join "`n"
    $output = "[$Routine] failed (exit $exit)`n$output`n$tail".Trim()
  }
  if (-not $output) { $output = "[$Routine] finished with no output." }

  [IO.File]::WriteAllText((Join-Path $stateDir "last-$Routine.txt"), $output, $utf8)
  # The run log is written here, not by the model, so no routine needs write access to a file another routine reads.
  $firstLine = ($output -split "`n")[0]
  $logLine = "- $($started.ToString('HH:mm')) $Routine exit=$exit $firstLine`n"
  [IO.File]::AppendAllText((Join-Path $stateDir "runs\$($started.ToString('yyyy-MM-dd')).md"), $logLine, $utf8)
  Write-Output $output
  Send-Report $output
} finally {
  $lock.Dispose()
}
exit $exit
