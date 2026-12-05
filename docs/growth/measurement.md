# SDK activity and return measurement

The interactive setup wizard offers a one-time choice on a terminal. Enter declines. MCP clients never
ask for input or grant consent. Run `npx mimi-seed telemetry --help` to review the settings, then choose
`telemetry on` to participate or `telemetry off` to stop and reset the local identifier.
Existing check/setup consent stays limited until the user opts in again. The local main and social MCP
servers recheck the same file for each operation. A change of collector requires separate consent.

The default destination is `https://mimi-seed.oddbout.com/api/sdk-usage`. Set `MIMI_SEED_WEB_BASE` before
opting in to use a team console. `MIMI_SEED_TELEMETRY=0` disables transmission. The legacy team override
does not authorize the extended scope or public collection. Update the collector before rolling out clients.
See [collector operations](../../website/README.md#sdk-usage-collector) and the
[privacy notice](https://mimi-seed.oddbout.com/privacy/sdk-usage/).

## What counts

- Active installations have at least one observed completed non-CI operation. CLI coverage includes local
  mobile checks (even with blockers), interactive setup completion, remote readiness checks, and normal
  successful returns from init, doctor, notes, review and deploy (excluding deploy dry runs). Command
  completion does not guarantee a release or successful store update.
- Each main or social MCP process reports its first successful activity per UTC day and installation.
  Concurrent calls share a delivery slot. Failed uploads may retry on another call after one minute.
  A restart can resend, and the daily aggregate still counts one installation. Discovery, auth-domain calls, auth status,
  registrar previews, declared previews, refusals, thrown errors and MCP error responses are excluded.
  The event omits tool names, arguments, outputs, paths and project identifiers. The CLI's original
  check/setup events retain a locally salted project hash. See `packages/core/src/usage.ts` and
  `packages/cli/src/telemetry.ts` for the payloads.
- A random installation ID is shared within a user profile and destination. The combined count
  deduplicates both channels. Multiple machines, shared profiles and consent resets affect counts.
  CI detection uses environment markers and cannot exclude every unattended agent. Set
  `MIMI_SEED_AUTOMATED=1` in scheduled jobs to classify them with CI or `MIMI_SEED_TELEMETRY=0` to skip them.
  The public endpoint validates shapes and rate-limits requests but cannot authenticate a unique person. Failed delivery,
  offline sessions and people who decline are unobserved. Never extrapolate from opt-ins to all people.

## Reading the daily report

`activity.active` shows unique installations over the last 1, 7 and 30 **complete UTC days**.
`repeatInstallations` counts use on two or more distinct days in the window. Each channel is measured
independently. In the combined row, starting with CLI and coming back via MCP counts as a return.

`activity.returnWithin` uses the first active UTC day visible in the retained 90-day history.
For each horizon (7 or 30 days), it selects the most recent 28 first-seen dates with a full follow-up.
The numerator counts installations active again on any of days 1 through the horizon inclusive.
Divide by eligible installations. A null rate means no eligible sample. The two cohorts have different
date ranges. A long absence can make a returning installation appear new after history expires.

The previous rolling check/project metrics remain separate. The operator report contains aggregate
counts only. Compare them to GitHub traffic and npm downloads separately.
