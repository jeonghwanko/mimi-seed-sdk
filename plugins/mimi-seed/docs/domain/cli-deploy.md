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
| `deploy` | `deploy.ts` | full pipeline: CI build → check → notes → apply |
| `mcp` | `mcp-config.ts` | print / write Claude Code & Codex MCP registration |
| `restart` | `mcp-restart.ts` | terminate a registered local stdio process, then print client-specific recovery. It falls back to the package marker for Codex plugin-only installs. The config may come from a repo's `.mcp.json`, so: a marker must be specific (no runner names, `dist`, or bare `index.js`); only the user's own runtime processes (node/bun/deno/python) are candidates and only their **script** argument is compared (relative scripts resolved against that process's cwd via `/proc` or `lsof`), never a command-line substring — shells and `npm exec`/`npx`/`cmd` wrappers exit with their child; the default name `mimi-seed` requires every marker to be the `@yoonion/mimi-seed-mcp` package/bin or that package's server entry script (`dist/index.js` / `src/index.ts`, found through its nearest `package.json`); a package match must be that bin's entry file (not the package's other CLIs); and more than 10 matching server processes kill nothing. Docker and native-binary servers are out of scope. Claude Code may reconnect on the next call; a closed Codex transport requires a new thread/client reload because the CLI cannot reattach the current thread |
| `logout` | `index.ts` (`cmdLogout`) | delete local `config.json` |
| `--version` / `-v` / `version` | `index.ts` (`main`) | print the CLI's `package.json` version and exit 0 |

Per-command options are the SSOT in the `usage.<command>` entries of the `catalog(ko, en)` block in
`help.ts` — that string is exactly what `mimi-seed <cmd> --help` prints (`printCommandHelp`), and the one-line
summaries next to it in `help` are what a bare `mimi-seed` prints. `auth` is the exception: it owns its own
detailed help in `auth.ts`. Adding a command means touching three places: the `switch` case in `index.ts`, and the
`usage` entry and `help` line in `help.ts` — checklist in [[recipes]] §3.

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

`cli/src/credentials.ts` is the **SSOT for what credentials exist**. `doctor`, `auth status --all`, and `setup`
all iterate it; previously `doctor` and `auth` each hand-maintained a 4-row list and neither could see Jenkins,
CI, Google Ads, Facebook, Instagram, Threads, or TikTok Business at all. Each `CredSpec` carries its `detect()` (pure fs/env, no network),
`fix` command, `obtain` steps (the out-of-band vendor-console knowledge), and a `docsAnchor` into
[`../credentials.md`](../credentials.md).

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

`deploy.ts` orchestrates, for `--platform android|ios`:

```
CI build (ci-providers.ts)  →  check (readiness)  →  notes (git → AI)  →  apply to store
```

- CI providers (`ci-providers.ts`) detect/trigger **GitHub Actions or GitLab**; `--ci jenkins|github|gitlab`
  forces one, and `setup-jenkins|setup-github|setup-gitlab` run interactive config. Git range for notes comes
  from `git.ts`.
- Dry-run returns a **local execution plan before authentication, config migration, setup, CI, AI or remote
  deployment calls**. It does not exercise the remote pipeline. Real execution requires `--yes` and either
  `--app` or a matching project link before CI, since a CI job can itself upload to a store. The linked web
  base and detected app identities must still match the current project. See the CLI help for flags.
- A real run requires an explicit artifact `--version-code` before CI. The CLI creates a web run record before
  triggering CI, advances it through building and ready, then submits with the same run ID. It prints the record
  link as soon as the run exists. `--prepare-only` stops at ready; `--resume <runId> --yes` reads that ready record
  and submits without building again. A failed or truncated server event stream does not report success.
- Confirmed CI failure marks the run failed. When a trigger, queue lookup, or poll has an uncertain outcome,
  the run stays building for manual reconciliation; the CLI does not retry a possibly accepted build.
- Jenkins credentials stay in the local credential file. Project-specific job selection lives in
  `.mimi-seed.json` under `services.jenkins.jobAndroid` / `jobIos`. A project manifest blocks fallback to a
  global job; invalid/missing mappings fail closed. Its optional controller URL must match the authenticated
  local controller and cannot redirect credentials. Folder jobs are encoded segment by segment.
- `jenkins-project.ts` owns project selection and mobile build parameters. The CLI passes the source branch
  and selected platform explicitly, disables uploads for the other platform and webfile destinations, and
  disables user-update announcements. Custom Jenkins pipelines must accept this parameter contract.
- CI execution IDs are **never** store artifact versions. The server's `buildNumber` is the actual Jenkins
  execution ID, while `versionCode` is an explicitly supplied store artifact version. Automatic artifact-version
  discovery is not implemented; verify the version uploaded to the store independently.
- The `deploy` skill describes the full CI-to-store MCP tool sequence. The MCP `/mimi-seed:deploy` prompt covers
  readiness and release notes. See [[skills-plugins]] and [`../agent-guide.md`](../agent-guide.md) §4.

## Security note (public repo)

The CLI handles PATs and opens auth URLs. When editing it: never log full tokens (the code prints only the
`prefix…`), keep `config.toml`/`config.json` writes at user-readable perms, and keep the localhost callback
restricted to localhost. Use an explicitly configured team console. Never embed a token in committed code, tests, or docs.
