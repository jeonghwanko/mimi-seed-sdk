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

# --- Split the routine file: front matter (schedule, tools) and the prompt ---------------------------------------
$text = Get-Content -LiteralPath $routineFile -Raw -Encoding UTF8
$match = [regex]::Match($text, '(?s)\A---\r?\n(.*?)\r?\n---\r?\n(.*)\z')
if (-not $match.Success) { throw "$routineFile must start with a --- front matter block." }
$toolsLine = [regex]::Match($match.Groups[1].Value, '(?m)^tools:\s*(.+)$')
if (-not $toolsLine.Success) { throw "$routineFile has no tools: line." }
$tools = $toolsLine.Groups[1].Value.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }

# Social tools live on the separate social server; MIMI_SEED_TOOLS naming one on the main server fails at startup.
$socialPattern = '^(social_|facebook_|instagram_|threads_|tiktok_)'
$socialTools = @($tools | Where-Object { $_ -match $socialPattern })
$mainTools = @($tools | Where-Object { $_ -notmatch $socialPattern })

# --- MCP config for this run: only the routine's tools, Telegram approval on both servers -------------------------
# Secrets stay in your environment: ${VAR} is expanded by Claude Code when it starts the server.
function New-ServerEntry([string[]]$names, [string[]]$extraArgs) {
  return [ordered]@{
    command = 'npx'
    args    = @('-y', '@yoonion/mimi-seed-mcp@latest') + $extraArgs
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

$stateDir = Join-Path $PSScriptRoot 'state'
New-Item -ItemType Directory -Force -Path (Join-Path $stateDir 'runs') | Out-Null
$mcpConfig = Join-Path $stateDir "mcp-$Routine.json"
# UTF-8 without BOM, which every JSON reader accepts (PowerShell 5.1's -Encoding UTF8 writes a BOM).
[IO.File]::WriteAllText($mcpConfig, (@{ mcpServers = $servers } | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding $false))

# Files: reads inside the working folder need no rule; writes are allowed only under state/. No bare `Read` rule:
# it would pre-approve reads anywhere, ~/.mimi-seed credentials included.
$allowed.Add('Edit(./state/**)')

# --- Run ------------------------------------------------------------------------------------------------------------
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
# 'Continue' while claude runs: under 'Stop', Windows PowerShell turns any stderr line into a terminating error.
$ErrorActionPreference = 'Continue'
# stdout is the report; stderr (warnings, errors) goes to a log so it never lands in the Telegram message.
$errLog = Join-Path $stateDir "stderr-$Routine.txt"
$output = & claude @claudeArgs 2> $errLog | Out-String
$exit = $LASTEXITCODE
if ($null -eq $exit) { $exit = 0 }
$ErrorActionPreference = 'Stop'
$output = $output.Trim()
if ($exit -ne 0) {
  $tail = (Get-Content -LiteralPath $errLog -Tail 5 -ErrorAction SilentlyContinue) -join "`n"
  $output = "[$Routine] failed (exit $exit)`n$output`n$tail".Trim()
}
if (-not $output) { $output = "[$Routine] finished with no output." }

[IO.File]::WriteAllText((Join-Path $stateDir "last-$Routine.txt"), $output, (New-Object Text.UTF8Encoding $false))
Write-Output $output

# --- Notify ---------------------------------------------------------------------------------------------------------
if (-not $NoNotify) {
  $token = $env:OPS_AGENT_TELEGRAM_TOKEN
  $chat = $env:OPS_AGENT_TELEGRAM_CHAT_ID
  if (-not $token -or -not $chat) {
    Write-Warning 'OPS_AGENT_TELEGRAM_TOKEN / OPS_AGENT_TELEGRAM_CHAT_ID not set: report not sent.'
  } else {
    $message = $output
    if ($message.Length -gt 3900) { $message = $message.Substring(0, 3900) + "`n... (full report: state/last-$Routine.txt)" }
    $body = @{ chat_id = $chat; text = $message; disable_web_page_preview = $true } | ConvertTo-Json -Compress
    Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/sendMessage" `
      -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) | Out-Null
  }
}

$minutes = [math]::Round(((Get-Date) - $started).TotalMinutes, 1)
Write-Verbose "$Routine took $minutes min"
exit $exit
