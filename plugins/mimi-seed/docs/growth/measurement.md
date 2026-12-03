# SDK activation measurement

The CLI's `telemetry.ts` defines the payload. `mimi-seed telemetry on` opts in to the collector at `https://mimi-seed.oddbout.com/api/sdk-usage`, or to the team console selected with `MIMI_SEED_WEB_BASE`. Consent is tied to the destination. `MIMI_SEED_TELEMETRY=0` always disables sending, and the public collector requires saved opt-in even if `MIMI_SEED_TELEMETRY=1` is present.
`mimi-seed telemetry --help` describes the commands and override. The local scanner stays offline;
with consent, a separate best-effort report is sent after the command returns its result.

The public Worker accepts a bounded payload, deduplicates run IDs and stores only the fields used for
aggregation or deletion requests. Its daily job separates CI from interactive usage, publishes the
latest aggregate to the operator's D1 database and deletes events older than 90 days. No raw paths,
app IDs, credentials, free-text errors or source are included. Installation IDs and salted project
hashes are pseudonymous. See [collector operations](../../website/README.md#sdk-usage-collector).

Read success as completed scans, including those that found blockers. Distinguish runtime failures from
useful blocker findings. Setup completion means the requested credentials are satisfied, not a store release.
Only finishing processes report, so crashes, cancellation and failed network delivery are unobserved.
Do not label this sample as a complete installation funnel or extrapolate it to all npm downloads.

Review weekly: completed non-CI projects, observed setup completions, result-code distribution, and return
among projects with a full seven-day observation window. A seven-day return requires a later check on days
one through seven; repeated checks within a day do not count. Separate npm downloads and GitHub traffic.

Next validation milestone: five independently operated pilot projects, one useful finding confirmed by each
participant, and return checks after a week. These are goals, not claimed customer results.
