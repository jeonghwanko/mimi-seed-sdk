# CLI & deploy pipeline

> The `mimi-seed` CLI (`packages/cli`): command topology, app detection, the init handshake, and the deploy
> flow. The CLI is the *onboarding + orchestration* layer; the heavy store work is the MCP server's job
> ([[architecture]], [[tool-catalog]]).
>
> SSOT: `packages/cli/src/index.ts` (router) and the per-command modules it imports.

## Commands

Routed by `main()` in `cli/src/index.ts`:

| Command | Module | What it does |
|---|---|---|
| `init` | `init.ts` | detect app → scaffold project context files; an explicitly configured console enables PAT login and registration. Only an explicit request installs the manual Godot mobile workflow from `packages/cli/templates/godot.yml` via `godot-actions.ts`. |
| `build` | `build.ts` | GitHub CLI checks the local workflow against the default branch and verifies declared repository secret names for the requested platforms. Doctor stops there. Dispatch sends one manual request with test uploads disabled by default. A dispatch receipt does not prove build or upload success. |
| `setup` | `setup.ts` | ★ guided wizard over **all** credentials — status table, then prompts only for what's missing (idempotent/resumable). `--only` / `--reconnect` / `--fail-on-missing`; **never spawns or prompts when non-interactive** (the setup bins block on stdin, so a CI run would hang forever) |
| `lang` | `lang.ts` | CLI output language (`ko` / `en`) → `~/.mimi-seed/settings.json`. `setup` asks on first run; `MIMI_SEED_LANG` overrides |
| `credentials` | `credentials-cmd.ts` | credential encryption at rest: `status`, `mode <file\|keychain\|auto>` (→ `settings.json` `credentialStore`; refuses while an MCP registration is pinned to a release from before encrypted-credential reading (`FIRST_ENVELOPE_READER`; a range pin is judged by the newest version it resolves to), `--force` to override; warns when `MIMI_SEED_CREDENTIAL_STORE` overrides it; `keychain` checks the key store first), `encrypt` / `decrypt` (rewrite every in-scope file through the core writer). Logic is in `core/src/credential-store.ts` ([`../design/credential-encryption.md`](../design/credential-encryption.md)) |
| `accounts` / `connect` | `accounts.ts` | list named Google logins and bind a local alias to Play Console or a verified YouTube channel in the nearest project manifest |
| `status` | `accounts.ts`, `index.ts` | check project profiles locally when configured (`--local`), otherwise show the remote connection and apps (`--remote`) |
| `auth` | `auth.ts` | per-credential auth: `login` / `appstore` / `playstore` / `bigquery` / `jenkins` / `ci` / `googleads` / `facebook` / `instagram` / `threads` / `tiktok`; `meta` opens the combined Meta setup — each shells out to the matching `mimi-seed-*-auth` bin (`mcp-bin.ts`) |
| `firebase` / `admob` / `ga4` | `cloud.ts` | create/list Firebase apps, AdMob, GA4 properties |
| `tools` | `index.ts` → MCP tools bin | Show the shared service menu and return the selected services and deduplicated tool names. The terminal accepts menu numbers or IDs. |
| `doctor` | `doctor.ts` | environment diagnostics (token · Node · Git · project · CI). Exits `0` by default even with ✗ rows — it is the final "verify" step of the install skill and getting-started guide, where a ✗ is often expected. `--strict` exits `1` on any ✗ (the CI gate); `--json` prints the report (with `ok`) instead. The cloud token is only a failure when remote use is configured (a usable console URL in `MIMI_SEED_WEB_BASE` or the project link) — local-stdio-only users get a ⚠. A platform credential (App Store Connect) fails only when that platform is detected in the project, the same rule as `setup` / `missingRequired()` |
| `check` | `check.ts` | pre-release readiness. With no connected remote account (or `--local`), runs the bundled no-login Release Doctor in-process; connected users retain the remote score. `--fail-on-blocker` is the CI gate. Local text output (not `--json`, not under `CI`) ends with the range `notes` would use — latest tag → HEAD as full SHAs and a commit count — and says when uncommitted changes mean the check and the notes see different candidates |
| `telemetry` | `telemetry.ts` | CLI and local MCP [usage consent](../growth/measurement.md). The CLI writes the shared decision and installation ID. Only check/setup include a salted project hash |
| `notes` | `notes.ts` | release notes: git log → AI → optional store apply. Prints the range as full SHAs, says when `--limit` cut the range short, and warns about uncommitted changes when the range ends at HEAD. `--apply` targets `--app`, else the project link, else the only registered app — it refuses when several apps are registered, never picking the first |
| `review` | `review.ts` | AI review-reply draft → optional Play post |
| `sync` | `index.ts` → MCP sync bin | [Project snapshots](../sync.md) for store listings and images, AdMob, Firebase and GA4. Uses the built sibling as a source fallback when the sync bin is absent from PATH. |
| `deploy` | `deploy.ts` | local CI, read-only monitoring of existing Jenkins runs, reviewed store assets, or optional console deployment |
| `mcp` | `mcp-config.ts` | print / write Claude Code & Codex MCP registration |
| `restart` | `mcp-restart.ts` | Stop matching local stdio servers and show [client recovery steps](#restarting-a-local-mcp-server). |
| `logout` | `index.ts` (`cmdLogout`) | delete local `config.json` |
| `--version` / `-v` / `version` | `index.ts` (`main`) | print the CLI's `package.json` version and exit 0 |

Per-command options are the SSOT in the `usage.<command>` entries of the `catalog(ko, en)` block in
`help.ts` — that string is exactly what `mimi-seed <cmd> --help` prints (`printCommandHelp`), and the one-line
summaries next to it in `help` are what a bare `mimi-seed` prints. `auth` is the exception: it owns its own
detailed help in `auth.ts`. Adding a command means touching three places: the `switch` case in `index.ts`, and the
`usage` entry and `help` line in `help.ts` — checklist in [[recipes]] §3.

### Restarting a local MCP server

1. `mcp-restart-config.ts` looks up the server name in the project’s `.mcp.json`, the current project in
   `~/.claude.json`, and the user-wide entries in that file, in that order. Only `mimi-seed` has a built-in
   package fallback for Codex plugin-only installs.
2. `mcp-restart-match.ts` identifies a specific script or package entry point. Generic names such as `node`,
   `dist`, or a bare `index.js` are insufficient. For the default name, every marker must identify the
   `@yoonion/mimi-seed-mcp` package, its bin, or its server entry script. The nearest `package.json`
   distinguishes the server from setup commands in the same package.
3. `mcp-restart-processes.ts` reads Windows and POSIX process lists. The matcher checks the script argument
   of Node, Bun, Deno, and Python runtimes, resolving relative paths against each process’s working directory
   when available. It excludes the current process, its parent, other users on POSIX, and shell wrappers.
   Docker and native binaries are outside the supported set. More than ten matches abort the whole operation.
4. `mcp-restart.ts` requests termination only for the selected processes and reports recovery steps without
   printing raw configuration or command arguments. Claude Code may reconnect on the next tool call.
   A closed Codex transport requires a new thread or client reload.

### Output language

`settings.ts` owns `~/.mimi-seed/settings.json` (`{ lang, credentialStore }`); `i18n.ts` holds the catalogs (`ko` is the source,
`en` must satisfy `typeof ko`, so a missing translation is a **compile error**). `t()` resolves the language at
call time, not module-load time — the wizard asks for a language on its very first prompt and everything after it
is already in that language.

**`runMcpBin` passes `MIMI_SEED_LANG` down to the spawned setup bins**, which resolve it with the very same
function (`resolveLang` from `#core/lang.js`, shared by both packages). Without that, the wizard would be in English while its child prompts came back in
Korean. The credential registry's human text (`label` / `note` / `obtain`) is `LocalizedText`, read through
`credLabel()` / `credNote()` / `credObtain()`.

Shared onboarding text lives in `i18n.ts`'s `t()`; per-command text lives in the command file itself via
`catalog(ko, en)` (same pattern the mcp-server setup bins use), so `i18n.ts` doesn't grow into a thousand-line
dumping ground. Two things enforce completeness: the **compiler** (`NoInfer` makes a missing English key a build
error) and **`i18n-coverage.test.ts`**, which fails if a user-facing Korean literal never went through a catalog
at all — something the compiler cannot see.

Deliberately **not** translated: MCP tool descriptions (the LLM's interface, not a human's — translating them
moves tool-selection quality for no user benefit), the `agentMd` context file written into the user's project,
and `review.ts`'s sentiment-matching keywords (translating those would break the matching).

### The credential registry — one list, three consumers

`cli/src/credentials.ts` assembles the **single credential registry** used by `doctor`, `auth status --all`,
and `setup`. It combines `credential-core.ts`, `credential-ci.ts`, and `credential-marketing.ts` in display
order. Each entry follows `CredSpec` in `credential-types.ts` and pairs a local check with its recovery
command, setup instructions, and link into [`../credentials.md`](../credentials.md).
`credential-plan.ts` evaluates fallback credentials, required services, and the setup wizard's order and
reconnection rules.

`cli/src/credential-detection.ts` implements the individual checks using local files and environment
variables. It also distinguishes missing, locked, and damaged files so the status table and recovery
messages agree. Detection works offline.

**Who writes a credential file is a hard rule: exactly one owner per credential.** The CLI does not write
`jenkins.json` / `google-ads.json` / `facebook.json` / `instagram.json` / `threads.json` / `tiktok-business.json` — it shells out to the mcp-server bins,
because the *validation* (probe the server, call the API, refuse to save a bad token) lives there. Duplicating a
writer across the two packages is what produced the Jenkins dual-config bug ([[pitfalls]]). The one exception is
`ci.json`, which the CLI both writes and reads at deploy time.

`runMcpBin` (`mcp-bin.ts`) prefers a bin already on `PATH` (a global install or an `npm link`ed checkout). Otherwise
it runs `npx -y @yoonion/mimi-seed-mcp@<the CLI's own version>` — pinned, with the version inlined from
`package.json` at build time. Both packages ship under one version, so the matching server is always that exact
version; an unpinned spec would pair an old or half-released CLI with whatever npm `latest` is.
`MIMI_SEED_FORCE_NPX` (developer switch) still forces `@latest`, and so does running from a source checkout
(no `node_modules` in the CLI's own path), with a one-line warning — a checkout's version is usually not on npm yet
and the pinned spec would fail with `ETARGET`. The MCP *registration* spec the CLI writes or prints stays `@latest` on purpose: it is a
long-lived client setting that should not go stale on every CLI upgrade. The plugin bundle's `.mcp.json` is
different — it ships *with* each plugin version, so it pins an exact published version ([[skills-plugins]]).

Facebook, Instagram, and Threads support named local profiles. `mimi-seed auth facebook|instagram|threads
--profile <id>` forwards the profile to the owning MCP setup binary. Without an explicit flag, the binary reads the current project's
`.mimi-seed.json.socialProfiles` mapping; without a mapping it preserves the legacy single-file behavior.

Social credential detection remains filesystem-only for fast offline startup, but it also classifies the saved
`expiresAt` as fresh, expiring (seven days or less), or expired. `setup` automatically includes expiring/expired
social tokens in its reconnect plan; the setup bin still performs the authoritative live validation before save.

## Environment variables

| Var | Effect |
|---|---|
| `MIMI_SEED_TOKEN` | PAT for headless/CI mode — `init` skips the browser handshake when set |
| `MIMI_SEED_WEB_BASE` | web/remote-MCP base (optional, no public default; `/api/mcp` is appended) |
| `MIMI_SEED_LANG` | forces CLI output language (`ko` / `en`) — wins over `~/.mimi-seed/settings.json`, and `runMcpBin` passes it down to the spawned setup bins |
| `MIMI_SEED_GOOGLE_CLIENT_ID` / `_SECRET` | use your own Google OAuth client; returning profiles can reuse their saved client; a configured team console can supply one |
| `ANTHROPIC_API_KEY` | enables AI note/reply generation |

(The MCP server has its own set — media/video API keys and `MIMI_SEED_FFMPEG_PATH` — in [[auth-credentials]].)

## `init` — detection → handshake → scaffold

1. **Detect** (`detect.ts`): `hasAnyProjectSignal()` then `detectHints()` reads Expo (`app.json` and statically
   resolvable JSON imports in `app.config.js`/`.ts`), Gradle, `Info.plist`/`pbxproj`, and Unity
   `ProjectSettings/ProjectSettings.asset` to infer `{ name, packageName, bundleId }`. Dynamic executable
   config is never evaluated; unresolved expressions remain absent instead of being guessed.
2. **With a configured console only** (`--local` skips this and remote registration). **Handshake** (`handshake.ts`): `awaitHandshake()` opens a localhost callback server, the CLI opens
   `<webBase>/cli/connect?...` in the browser, the user logs in, and a PAT is returned to localhost. (In CI,
   `MIMI_SEED_TOKEN` short-circuits this.)
3. **Persist** (`config.ts`): `writeConfig()` stores the PAT prefix + endpoint in `~/.mimi-seed/config.json`.
4. **Register apps**: `mcpCall()` (`mcp-client.ts`) calls `sync_apps` on the remote MCP with the detected hints.
   When exactly one app is detected, the CLI resolves its existing remote app ID through the web console and
   saves a token-free `.mimi-seed-link.json` in the user's project. The CLI adds that file to the project's
   `.gitignore`. Ambiguous or failed lookups leave the project unlinked; deployment can still use `--app`.
5. **Scaffold into the *user's* project** (not this SDK repo): `.claude/mimi-seed.md` (Claude Code context),
   `AGENTS.md` (Codex context), and `docs/releases.json` (release-notes SSOT, via
   `release-manifest.ts:ensureReleaseManifest`). Existing files are not overwritten.
6. `--local` additionally runs Google OAuth and prints how to register the **local** stdio MCP
   (`@yoonion/mimi-seed-mcp`), which is separate from the remote one.

## Two MCP endpoints from the CLI's view

- The CLI's `init`/`status` use the **remote HTTP MCP** (`<webBase>/api/mcp`, PAT bearer) for onboarding
  (`sync_apps`, `list_apps`) — a smaller read/diagnostic subset with App Store IAP review-note/review-screenshot writes.
- Real store/cloud work uses the **local stdio MCP** (this repo's 150+ tools, file credentials).
- ⚠️ Some CLI help strings quote an old remote-tool count; treat any hard-coded remote count as potentially
  stale — the authoritative count lives in the web-console repo, not here ([[pitfalls]]).

## `deploy` — the pipeline

Unlinked projects use local CI. An explicit local request bypasses project links and console authentication.
A project Jenkins job can be selected automatically. Global provider targets require explicit local and provider selection.
CI setup runs independently of console login. Local builds use the same version bump and provider logic without
a remote app ID or run record. Local CI success does not verify a store upload.

A release selection reads the exact version and platform from `docs/releases.json` through `core/src/release-assets.ts`.
Skipping the build delegates preview or separately approved application to the MCP package's
`mimi-seed-release-assets` bin. It checks the live internal track or editable iOS version and attached build,
validates images and binds approval to the plan digest. Offline dry-run never starts the bin.

A remote app, project link, explicit console request or run operation selects the following console pipeline:

```
CI build (ci-providers.ts)  →  check (readiness)  →  notes (git → AI)  →  apply to store
```

- `deploy-args.ts` parses options. `deploy-ci.ts` selects the provider and validates the build plan before
  creating a run. `deploy-version.ts` owns the git build-number bump (below). `deploy-jenkins.ts` manages the Jenkins queue and build. `deploy-git.ts` handles GitHub
  Actions and GitLab setup and builds through `ci-providers.ts`. `deploy.ts` owns run transitions and calls
  `deploy-submit.ts` to submit and display events parsed by `deploy-stream.ts`.
- Dry-run returns a **local execution plan before authentication, config migration, setup, CI, AI or remote
  deployment calls**. It does not exercise the remote pipeline. Real execution requires `--yes` and either
  `--app` or a matching project link before CI, since a CI job can itself upload to a store. The linked web
  base and detected app identities must still match the current project. See the CLI help for flags.
- A real run requires an explicit artifact `--version-code` before CI, unless the project manifest configures the
  bump for the platform (below). The CLI creates a web run record before
  triggering CI, advances it through building and ready, then submits with the same run ID. It prints the record
  link as soon as the run exists. `--prepare-only` stops at ready; `--resume <runId> --yes` reads that ready record
  and submits without building again. A failed or truncated server event stream does not report success.
- Confirmed CI failure marks the run failed, including a timeout reported by GitHub Actions. When the CLI
  stops waiting or cannot confirm the outcome of a trigger, queue lookup, or poll, the run stays building
  for manual reconciliation. The CLI does not retry a possibly accepted build.
- GitHub.com builds use the run ID from the [workflow dispatch response](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event).
  For an Enterprise host returning an empty response, the CLI checks recent dispatches and stops unless
  one candidate remains after filtering by event, timestamp and available branch information.
- Set `services.jenkins.deploymentReceipt: true` for jobs that archive `deployment-<platform>.json`.
  The JSON includes numeric `run`, `versionCode`, strings `platform`, `version`, `commit` (full SHA),
  `action` (publish, build, assign or verify) and, for iOS distribution, `internalBuildState: IN_BETA_TESTING`.
  Deploy requires publish for the requested commit and version code. Jobs must check `EXPECTED_GIT_SHA`
  when the CLI pushes a version commit. Missing or mismatched evidence fails closed.
  To pin the marketing version alongside a Git build number, set `release.appVersion.ios`
  (or `android`) to the key containing x.y.z in the same JSON file as `release.versionCode.file`.
  Use canonical decimal components without leading zeros. Optionally set `release.storeId.ios`
  to the App Store app ID as a string. Release assets must match the app version and configured store.
  Run `deploy --local --ci jenkins --platform ios --dry-run`, inspect the plan, then repeat
  with `--plan-id <planId> --yes` in place of `--dry-run`. The digest binds the repository,
  source commit, platform, ref, version, number, destination, job and reporting mode. A changed
  remote requires another preview. Declare DEPLOY_PLAN_ID and EXPECTED_APP_VERSION as Jenkins
  strings, plus EXPECTED_STORE_ID when configured. Copy the digest to planId in upload and
  deployment receipts. Watch and clear resolve the original reserved job on the same controller.
  All recovery selectors accept the original `--ref <branch>` (default `main`).
  Use `deploy --local --ci jenkins --platform ios --jenkins-reservation` on the release
  host to check the active approval. Match the request UUID, plan digest, controller job,
  run, version commit, app version, store and number before upload or changing a group.
  The command rejects an unbound request. Wait for the CLI to record the run before upload.
  For Jenkins iOS projects with a separate asset repository, pass the same full
  `--asset-commit <sha>` at preview and approval. The job must check out the
  exact `EXPECTED_ASSET_SHA` and include `assetCommit` in upload and completion evidence.
  Keep release tools on the trusted job revision across source checkouts.

  Use `deploy --local --ci jenkins --platform ios` in the original checkout for
  each of the following operations. Before queueing a group reassignment,
  use `--approve-recovery <original-number> --yes` and supply the returned ID
  as Jenkins `RECOVERY_ID`. The job must add `--recovery-id <id> --recovery-run <child-number>`
  to its reservation lookup before writing. This holds the release slot even
  before Jenkins assigns a number. A completed receipt alone only permits verification.
  Use `--watch-jenkins <child-number>` to validate success and close the lock,
  or `--cancel-recovery <id> --yes` for an unused or confirmed stopped execution.
  Reconcile any partial assignment first. Retain the approval, receipt and
  lock files together under `~/.mimi-seed/jenkins-runs/` on the same host.

  For recovery only, append `--upload-run <original-number>` to also allow a durable,
  previously verified receipt. Check its Apple build and group IDs before writing.
  Keep the approval and receipt files with the journal. Both outlive the execution lease.
  A verified receipt is written before unlocking and remains available after job retention.
  A queued or running iOS recovery for the same version and code blocks release or archival.
  The dry run shows appVersion and EXPECTED_APP_VERSION. Declare that string parameter in Jenkins,
  verify it against the checkout before upload, and use the same version in receipts. Commit the
  manifest and version file first. An app version can have multiple builds.
  The CLI reserves one pending request per controller/job across both platforms under `~/.mimi-seed/jenkins-runs`.
  Jobs that bump a Git version also share a reservation for the same origin and branch in that home.
  Reservation is independent of deploymentReceipt. A pending request keeps its original reporting
  mode even if the manifest changes. A status-only job cannot override a strict reservation.
  A short process lock protects journal reads, updates and removal. Automatic and explicit releases
  both check for queued or running copies, including Replay. Automatic release also requires evidence
  that stopped iOS copies never sent an upload. Investigate ambiguous copies before manual archival.
  A concurrent journal update invalidates older watchers. Reread pending state before retrying.
  Keep the repository index alongside its journal. Restore damaged records from verified backups
  after reconciling Jenkins history. Unrelated jobs can continue while a damaged record is preserved.
  If synchronization changes the job or version plan, review it again before deploying.
  Reconnect from the project with `deploy --local --ci jenkins --platform ios --watch-jenkins pending`
  (or supply the run number). This checks Jenkins only. Uncertain triggers block resubmission.
  If Jenkins never accepted the trigger, confirm that in its queue and run history before removing
  the pending record with `--local --ci jenkins --platform ios --clear-jenkins <request-uuid> --yes`.
  This archives a local record after checking the owner, queue and all matching runs including Replays. It never cancels work.
  Read the UUID with `--watch-jenkins pending`. Generic jobs without receipts only report Jenkins status.
- The CLI reserves the release before pushing a version. Define `DEPLOY_REQUEST_ID` as a Jenkins
  string parameter to recover lost queue responses. For iOS, archive `upload-ios.json` with action `prepared`
  before invoking the uploader and switch to `uploading` at the send boundary. Include run, platform, version, versionCode, buildCommit, appId and groupId.
  A failed run can already have emitted a receipt. Recovery checks it regardless of the final result.
  Only an explicit HTTP 404 can select the pruned-run fallback. Pre-request-ID evidence without
  acceptance is limited to read-only verification of an already identified legacy upload.
  Include the original DEPLOY_REQUEST_ID as requestId and set accepted to false until acceptance.
  Use not-started only for definitive failures before sending. Update to uploaded with accepted set
  to true after acceptance and append buildId when the store resolves it, even if assignment fails.
  Recovery cross-checks a successful original run's receipt. If the original run was pruned, keep
  an accepted binding with the original requestId, run, commit, version and Apple IDs to match
  the local reservation. Otherwise reconcile manually.
  Leave interrupted transfers `uncertain`. Never infer acceptance from a matching store version.
  If the original checkpoint predates acceptance, the binding needs explicit `accepted: true`
  from the successful uploader.
  A recovery job archives the resolved original checkpoint as `binding-ios.json` (description `binding-ios=`).
  Preserve compact JSON in build description lines named `upload-ios=` and `deployment-ios=`
  for recovery when artifacts expire. A definitive pre-upload failure may use `ios-upload=not-started`.
  After an upload failure with a checkpoint, use the job's `ios-assign` mode with the same version
  and code. Verify first. Enable UPLOAD only to assign. Watch the successful recovery run by number.
  The receipt must link uploadRun, buildCommit, verificationCommit, appId, buildId and groupId.
  Every strict iOS distribution watch requires all these fields and independent matching Apple IDs.
  The CLI compares artifacts with controller metadata, the original run, recovery binding and any
  local request. Legacy records with incomplete evidence cannot establish a verified deployment.
  A conflicting commit alias or ambiguous original leaves the reservation in place.
  Unknown legacy build SHAs remain unknown. A verification checkout never substitutes for a build SHA.
- Jenkins credentials stay in the local credential file. Project-specific job selection lives in
  `.mimi-seed.json` under `services.jenkins.jobAndroid` / `jobIos`. A project manifest blocks fallback to a
  global job; invalid/missing mappings fail closed. Its optional controller URL must match the authenticated
  local controller and cannot redirect credentials. Folder jobs are encoded segment by segment.
- `jenkins-project.ts` owns project selection and mobile build parameters. The CLI passes the source branch
  and selected platform explicitly, passes `VERSION_CODE` when the store version is known, disables uploads for the other platform and webfile destinations, and
  disables user-update announcements. Custom Jenkins pipelines must accept this parameter contract.
- CI execution IDs are **never** store artifact versions. The server's `buildNumber` is the actual Jenkins
  execution ID, while `versionCode` is the store artifact version — supplied with `--version-code` or chosen by
  the git bump. The CLI never reads a version back from CI output; verify the version uploaded to the store
  independently.
- **Build-number bump (`deploy-version.ts`).** `.mimi-seed.json` may declare
  `release.versionCode = { file, android?, ios? }`: `file` is a JSON path relative to the manifest's directory
  (absolute paths, `..` escapes and links leaving the directory are rejected), and each platform key names a
  top-level positive integer in it. A malformed section or manifest fails closed. For a new CI build of a
  configured platform (not `--skip-build`, not `--resume`) the order is: `--yes` → `prepareBuild` → bump → `start`
  record. The bump requires a git work tree on the `--ref` branch, no staged changes, and an unmodified version
  file; it fetches `origin <ref>`, fast-forwards when strictly behind, and refuses diverged history **and unpushed
  local commits** (pushing the bump would otherwise ship them too). It reads the value after the fast-forward,
  takes `--version-code` or current + 1 (must be larger), rewrites only that value (falling back to
  re-serializing with the file's indentation and trailing newline), commits only that file as
  `release(<platform>): <key> <N>` (the repository's commit hooks run), and pushes `HEAD:<ref>`. A failed commit
  or push resets HEAD to the pre-bump commit (mixed reset, so unrelated working-tree edits survive) and restores
  the file. `--dry-run` reads the file and prints the planned bump (`versionBump`) without git calls.
- The chosen number reaches CI as `VERSION_CODE`: a Jenkins parameter (`jenkinsBuildParameters`; Jenkins ignores
  parameters a job does not define) and a GitLab pipeline variable. GitHub `workflow_dispatch` rejects undeclared
  inputs with 422, so GitHub workflows read the committed file instead. The CI job builds that number and must not
  commit a version bump of its own.
- The `deploy` skill describes the full CI-to-store MCP tool sequence. The MCP `/mimi-seed:deploy` prompt covers
  readiness and release notes. See [[skills-plugins]] and [`../agent-guide.md`](../agent-guide.md) §4.

## Security note (public repo)

The CLI handles PATs and opens auth URLs. When editing it: never log full tokens (the code prints only the
`prefix…`), keep `config.toml`/`config.json` writes at user-readable perms, and keep the localhost callback
restricted to localhost. Use an explicitly configured team console. Never embed a token in committed code, tests, or docs.
