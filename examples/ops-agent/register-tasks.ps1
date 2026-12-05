<#
.SYNOPSIS
  Registers one Windows scheduled task per routine, at the time in its "schedule:" line (HH:MM, daily).
  Rerun it after adding or changing a routine. Remove a task with: Unregister-ScheduledTask ops-agent-<routine>

.EXAMPLE
  .\register-tasks.ps1 -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param()

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$runScript = Join-Path $root 'run.ps1'

foreach ($file in Get-ChildItem -LiteralPath (Join-Path $root 'routines') -Filter '*.md') {
  $routine = [IO.Path]::GetFileNameWithoutExtension($file.Name)
  $text = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8
  $schedule = [regex]::Match($text, '(?m)^schedule:\s*(\d{1,2}:\d{2})\s*$')
  if (-not $schedule.Success) { Write-Warning "$($file.Name): no schedule: HH:MM line, skipped."; continue }

  $at = [datetime]::ParseExact($schedule.Groups[1].Value.PadLeft(5, '0'), 'HH:mm', $null)
  # -ExecutionPolicy Bypass applies to this one process only, so the task can run this unsigned local script.
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $root `
    -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$runScript`" -Routine $routine"
  $trigger = New-ScheduledTaskTrigger -Daily -At $at
  # Runs as you, only while you are signed in: your environment variables and ~/.mimi-seed credentials are yours.
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
  # Battery: by default Windows skips a task on battery and kills it when power is unplugged, which could stop a run
  # between posting a reply and recording it.
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
    -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

  $name = "ops-agent-$routine"
  if ($PSCmdlet.ShouldProcess($name, "register daily at $($schedule.Groups[1].Value)")) {
    Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal `
      -Settings $settings -Description "Mimi Seed ops agent: $routine" -Force | Out-Null
    Write-Output "Registered $name - daily at $($schedule.Groups[1].Value)"
  }
}
