# Architecture — the codebase spine

> ★ Ontology core. How the two packages, the MCP server, and the tool-registration pattern fit together. For the
> full tool list see [[tool-catalog]]; for credentials see [[auth-credentials]]; for the CLI see [[cli-deploy]].
>
> SSOT: `packages/mcp-server/src/server.ts` (+ `src/index.ts`), `packages/mcp-server/src/registers/**/*.ts`,
> `packages/cli/src/index.ts`, the two published `package.json` files, `packages/core/src/`. Step-by-step
> checklists live in [[recipes]].

## Two packages, one monorepo

```
mimi-seed-sdk/
├─ packages/
│  ├─ cli/          → npm "mimi-seed"            (build: tsup,  node >=22)
│  ├─ mcp-server/   → npm "@yoonion/mimi-seed-mcp" (build: tsc, node >=22)
│  └─ core/         → never published — shared SOURCE compiled into both (see "Shared source" below)
├─ skills/          → Claude Code / Codex skills   ([[skills-plugins]])
├─ .claude-plugin/ .codex-plugin/ .mcp.json          (plugin + MCP registration SSOT)
├─ .agents/plugins/marketplace.json                  (Codex marketplace)
├─ plugins/mimi-seed/                                (generated Codex distribution)
└─ docs/           → agent-guide.md + domain/ (this ontology)
```

| | `packages/cli` | `packages/mcp-server` |
|---|---|---|
| npm name | `mimi-seed` | `@yoonion/mimi-seed-mcp` |
| version | both follow the **root** `package.json` (`npm run version:set`) — never written down here | ← same |
| build | **tsup** (esbuild bundle, **no type-check** — run `npm run typecheck`) | **tsc** (plain `dist/`) |
| node | `.nvmrc` is the floor for both (currently 22); `engines.node` mirrors it | ← same |
| role | local/CI orchestration + remote-MCP onboarding | the 150+-tool stdio MCP that hits Google/Apple APIs |
| key deps | `@anthropic-ai/sdk` (optional), `kleur`, `open` | `@modelcontextprotocol/sdk`, `@googleapis/*` (16 APIs), `jose`, `@onesub/providers`, `zod`, `@anthropic-ai/sdk` (optional) |

The two packages are independent: the CLI talks to the **remote HTTP MCP** (web console, PAT auth) for
onboarding; the MCP server is the **local stdio MCP** (file-based credentials) that does the heavy store work.
They are not in a parent/child relationship — see the transport split below and [[cli-deploy]]. They never import
each other; code both need lives in `packages/core` and is compiled into each one.

## The register pattern (the spine to learn first)

Every domain follows the same three-layer shape:

```
mcp-server/src/server.ts   buildServer(version, { env })   ← the single assembly point
  └─ createToolRegistrar(McpServer, manifest, toolsets)     ← lib/tool-registrar.ts
       └─ registerXxxTools(registrar)        ← registers/<domain>.ts
            server.tool(name, description, zodSchema, handler)   (same call shape, registrar underneath)
              └─ McpServer.registerTool(name, { title, description, inputSchema, annotations }, handler)
              └─ handler calls <domain>/tools.ts   ← implementation (API calls)
                   └─ googleapis / ASC REST client  ← external-apis.md
```

- **`server.ts`** — not `index.ts` — constructs the one `McpServer({ name: 'mimi-seed-local', version })`
  (version read at runtime from `package.json` so it never drifts), wraps it in the **tool registrar**, and
  calls every `registerXxxTools(registrar)`. Prompts and resources use `McpServer` directly and receive the
  active toolset selection. A **new register module must be added here**; `index.ts` only
  picks a run mode and hands `buildServer()` a transport. `tool-manifest.test.ts` boots this same function, so
  a module that never got wired shows up as missing tools rather than silence.
- **Two servers, one package.** Social posting (Facebook, Instagram, Threads, TikTok, cross-post, `social_status`)
  is assembled by **`social-server.ts`** (`buildSocialServer`, serverInfo `mimi-seed-social-local`), started by
  `social-index.ts` (bin `mimi-seed-social-mcp`, also the `mimi-seed-social-mcp` subcommand of `index.ts`). A
  domain's `"server": "social"` in `tool-manifest.json` decides where it lives; `manifestForServer(manifest, id)`
  (`lib/package-root.ts`) hands each server only its own domains, toolset groups, `alwaysOn` and aliases, so the
  registrar, toolset filter, catalog, menu and status need no server awareness. Social register modules are wired
  into `social-server.ts`, never `server.ts` — `social-boundary.test.ts` walks `server.ts`'s static imports and
  fails if any reaches social code. Why: app-operations agents should not carry posting tools or their code.

### Video rendering

`video/render.ts` starts the background process and exposes the render and validation functions to callers.
`render-plan.ts` checks eligible assets and builds captions and FFmpeg arguments. `render-jobs.ts` reads
job records through the shared schemas, checks job paths and manages output locks. `ffmpeg.ts` resolves
executables, runs short narration tasks and probes media. `render-messages.ts` owns both languages.

### Cross-posting

`registers/crosspost.ts` calls `crosspost/tools.ts` for both preview and execution. Within `crosspost/`,
`plan.ts` builds the offline preview. Both paths use `identity.ts` for post and account keys and
`decisions.ts` for duplicate checks and user approvals. Keep the decision table there in sync with
`crosspost.test.ts`.

`tools.ts` locks the accounts and completes all preflight checks before starting the first send.
`attempt.ts` rechecks the lock and decision for each send and records its outcome through `ledger.ts`.
`delivery.ts` calls the platform APIs and distinguishes a definite rejection from a lost response.
An unknown outcome blocks further sends to that account until a person checks the platform.
- Each `registers/<domain>.ts` (App Store / Google Play: `registers/<store>/<part>.ts`) declares tools with
  `server.tool(...)` — but `server` is a `ToolRegistrar`, not the SDK's deprecated `McpServer.tool`. Input
  validation is **zod** schemas; there is no separate schema file.

### The tool registrar (`lib/tool-registrar.ts`)

`tool-metadata.ts` derives the index, titles and annotations. `tool-preview.ts` formats previews and approval
prompts and shares its secret-key check with the audit wrapper. `tool-guard.ts` applies confirmation and human
approval rules. Each invocation returns its decision alongside the tool result to `tool-activity.ts`, which
records audit outcomes and successful activity before returning the result to the SDK.

Everything that is policy rather than behavior is attached at registration time from `tool-manifest.json`, so
register files stay thin and no tool can opt out by accident:

| Concern | Manifest input | What the registrar does |
|---|---|---|
| Annotations + title | per-domain `write` / `destructive` / `local` / `idempotent` | `readOnlyHint` (neither list), `destructiveHint` (**D**), `idempotentHint` (reads + listed writes), `openWorldHint` (not `local`); a readable `title` from the name |
| Confirm guard | `destructive`, `ownGate` | every **D** tool gets an injected `confirm` flag; calls without `confirm: true` return a `🛑 DRY-RUN` preview and never reach the handler — no exemptions by argument (draft included). A confirmed call reaches the handler **without** the injected `confirm` (it is the registrar's key, not the tool's — a handler that forwards its remaining arguments to an API body must not send it); the approval gate and the audit log still see it. A **D** tool listed in `ownGate` instead keeps its own `confirm` / `confirmPublish` / `confirmVisible` flag, which must cover every destructive path (richer previews, or gating only when an existing resource would be replaced). Boot **throws** if a **D** tool has a confirm-style param without `ownGate`, or `ownGate` without such a param — a partial own gate cannot slip through |
| Human approval | `approval` (+ any schema flag named `confirm` / `confirm<Xxx>`; `MIMI_SEED_APPROVAL`) | a call that arrives with such a flag `true` — or **any** call to a tool in `approval` (`*_save_config`, which can redirect where credentials go; `ci_trigger_build`; `drive_upload_file` / `drive_update_file_metadata`, which move data into any folder; `playstore_register_service_account`, which replaces a stored key) — is held, and the registrar asks the **user** through MCP form elicitation (`lib/human-approval.ts`). The dialog renders each argument as a JSON literal with invisible / bidi characters escaped (a value cannot forge lines) and long values as head + tail with a warning; secrets are redacted. Only `accept` **with** the `approve` checkbox ticked runs the handler. Decline, cancel, an unticked box, a timeout (10 min), or a client error returns a `⛔` `isError` result; a decline, cancel, or unticked box (the user's answer — not a timeout or an interrupted call) also refuses that exact call (tool + args) for 5 min without asking; only one dialog is open at a time. A client without form elicitation keeps the old behavior under `auto` (default) and is refused under `required` — the mode for any unknown value; `off` disables the dialog. `mimi_seed_status` prints the live mode on its third line. It wraps *after* the confirm guard, so a dry-run never opens a dialog ([[pitfalls]] §26) |
| Toolsets | top-level `toolsets`, `alwaysOn`, `alsoInToolsets` | a tool belongs to its domain plus any `alsoInToolsets` domains (e.g. `jenkins_upload_playstore_sa` → `jenkins`); it registers when any membership is included and none is excluded. `MIMI_SEED_TOOLSETS` / `MIMI_SEED_TOOLSETS_EXCLUDE` (resolved by `lib/toolsets.ts`) decide which domains register at all; default is every domain; `auth` + `checks` are always on; `mimi_seed_status` prints the active set |
| Description language | — (`resolveLang()`: `MIMI_SEED_LANG` > `settings.json` > locale) | the Korean source stays in the register files. In English mode `buildServer` passes a translator (`lib/tool-text.ts`): the registrar translates the tool description and its appended guard text **before** concatenating them, and `localizeToolList` rewrites the parameter descriptions in the `tools/list` response JSON. That covers nested ones, and zod schemas are never cloned or mutated, so validation is untouched. The table is `src/i18n/tools-en/<domain>.ts`, keyed by the Korean source text, so editing a source string makes `tool-text-en.test.ts` fail until the English is updated. The wrapper reaches the SDK's private `_requestHandlers`; if an SDK update moves it, the server logs a warning and serves Korean, and that test catches it. **Output text** follows the same language through `catalog(ko, en)` from `#core/lang.js` (shared with the CLI). It is read at call time. The cross-cutting paths are converted: the dry-run preview, the Google / Play / App Store error translation, auth hints, `mimi_seed_status` and the other `auth` tools, remote sync, toolset and package-name messages, MCP prompts, and resource text. The manifest's domain label, credential, and summary are translated by `i18n/manifest-en.ts`. All domain output is converted too. `output-i18n.test.ts` scans **every** `src/` file, so a new file is covered from its first line. Its only exceptions are explicit: `ALLOW` (exact literal + reason) for Korean that is not output, i.e. prompts sent to Claude whose result language a parameter picks, the menu's `lang`-selected labels, and description fragments under 12 chars; and `PENDING` (empty now) for files not yet converted. Never make logic branch on output text, which changes with the language. `social/setup-account.ts` checks the `needsPageChoice` flag to offer Facebook Page selection |
| Deprecated aliases | top-level `deprecated: { old: new }` | the old name is registered with the canonical schema and handler, description prefixed `[DEPRECATED — use <new>; removed in the next minor release]`; it stays in its domain's `tools` so counts stay coherent |
| Inventory | `domains.<d>.tools` | an unknown name **throws** — the manifest is the complete list |

In Telegram mode, `lib/human-approval.ts` dispatches to `lib/telegram-approval.ts`. Both channels share the
call key and decline cooldown in `lib/approval-call.ts`. The Telegram entry point checks cancellation,
expiry and the active configuration before consuming an approval. Under `lib/`, `telegram-config.ts` reads
settings, `telegram-messages.ts` formats localized prompts and `telegram-api.ts` calls the Bot API.
`telegram-state.ts` tracks requests per server and configuration. `telegram-poll.ts` validates button
presses and coordinates with other processes through `telegram-relay.ts`.

Why a registrar instead of editing 200+ call sites: the classification has one owner (the manifest, mirrored
by the catalog's **W**/**D** markers and test-enforced), and a new destructive tool is guarded the moment it is
classified — nobody has to remember to hand-write a preview branch.
- Business logic lives in sibling folders (`playstore/tools.ts`, `appstore/tools.ts`, …), not in the register
  file. The register file is the thin "surface"; `tools.ts` is the "engine". The two biggest domains split
  their engine into cohesive modules (`appstore/{client,apps,versions,review-submission,products}.ts`,
  `playstore/{edits,statistics,listing,releases,images,reviews,products,recovery,data-safety,service-account}.ts`)
  and keep `tools.ts` as a re-export barrel, because registers, `checks/*`, and tests import and `vi.mock` that
  path. The App Store **register** layer is split the same way: `registers/appstore.ts` stays the one entry
  `server.ts` calls, and only sequences the `registers/appstore/<part>.ts` modules (`apps`, `versions`,
  `metadata`, `media`, `testflight`, `customer-reviews`, `products`, `review-submission`, `declarations`,
  `reports`). Call order there is the `tools/list` order, so a module that owns non-adjacent tools exports more
  than one register function rather than reordering them. A new App Store tool goes into its part's function,
  not the entry file. The Google Play register layer follows the same rules: `registers/playstore.ts` sequences
  `registers/playstore/<part>.ts` (`listing`, `media`, `releases`, `reviews`, `products`, `service-accounts`,
  `recovery`, `financials`), and `registers/playstore/shared.ts` holds the friendly-error proxy and
  `truncatedList` they share. `appstore-register-order.test.ts` and `playstore-register-order.test.ts` pin each
  store's `tools/list` order. File IO (reading a CSV or a key
  file the caller named) belongs to the domain module too — e.g. `playstore/data-safety.ts`,
  `android/playstore-sa.ts`.
- Submission checks and release plans import `checks/risks.ts` for the store checks and report formatting.
  `playstore-risks.ts` checks one edit and can reuse the plan's track snapshot. `appstore-risks.ts` combines
  build checks with `appstore-localization-risks.ts` and `appstore-policy-risks.ts`. Both stores use
  `risk-lookup.ts` to report failed reads in check order. `release-readiness.ts` decides whether the
  verified target can proceed.
- Responses go through `lib/mcp-response.ts`: `jsonResult(value)` for structured output, `textResult(str | lines)`
  for prose, `errorResult(str | lines)` for a pre-call rejection (`isError: true`). Don't hand-write
  `{ content: [{ type: 'text', … }] }` — that wrapper was repeated 250 times and made it impossible to see at a
  glance whether a register file was actually thin. The helpers deliberately stop at joining: whether to keep
  blank lines or drop them with `.filter(Boolean)` is the call site's meaning, so that stays visible where it is
  written.
- Multi-line user-facing prose — troubleshooting trees, next-step checklists, dry-run previews — lives in the
  domain's `messages.ts` (`playstore/`, `appstore/`, `android/`, `jenkins/`) as functions returning lines or
  text, so a register handler reads as "call → format → return".
- Errors are translated to human-friendly messages before returning — see the friendly-error layer in
  [[external-apis]]. A register that wants every call of a domain module translated wraps the module once with
  `lib/wrap-domain.ts` (`wrapDomain(mod, translate)`) instead of a hand-copied `Proxy`.

To **add a tool**: implement it in `<domain>/tools.ts`, register it in `registers/<domain>.ts`, and keep the
manifest + docs in sync — the ordered checklist is [[recipes]] §1, the guards are [[testing]].

## MCP server bootstrap & subcommand dispatch

`mcp-server/src/index.ts` is the executable entry (`bin: mimi-seed-mcp`) and has two run modes off
`process.argv[2]`:

1. **No subcommand** → `buildServer(version)` + `StdioServerTransport`. This is what
   `npx -y @yoonion/mimi-seed-mcp` does when a client spawns it. The `mimi-seed-social-mcp` subcommand starts the
   **social** server instead (`social-index.ts` → `buildSocialServer`).
2. **A known subcommand** → delegate to a sub-CLI and exit. The `SUBCOMMANDS` map routes setup/admin flows that
   must not hang waiting on stdin:

   | subcommand | module | purpose |
   |---|---|---|
   | `mimi-seed-auth` | `auth/cli.ts` | Google OAuth login |
   | `mimi-seed-playstore-auth` | `auth/playstore-setup-cli.ts` | Play service account setup |
   | `mimi-seed-sync` | `sync/cli.ts` | pull mobile settings and assets, compare, and apply a reviewed plan |
   | `mimi-seed-release-assets` | `release-assets-cli.ts` | preview and apply versioned store notes and images |
   | `mimi-seed-appstore-auth` | `appstore/setup-cli.ts` | App Store Connect API key setup |
   | `mimi-seed-bigquery-auth` | `auth/bigquery-setup-cli.ts` | BigQuery auth |
   | `mimi-seed-jenkins-auth` | `jenkins/setup-cli.ts` | Jenkins — probes the server before saving |
   | `mimi-seed-googleads-auth` | `googleads/setup-cli.ts` | Google Ads — verifies via a live API call before saving |
   | `mimi-seed-social-auth` | `social/setup-cli.ts` | Facebook / Instagram / Threads (`… facebook` \| `… instagram` \| `… threads`) |
   | `mimi-seed-firebase` / `-admob` / `-ga4` | `firebase/cli.ts`, `admob/cli.ts`, `ga4/cli.ts` | admin sub-CLIs |

   These are also declared as `bin` entries in `mcp-server/package.json`, so each is runnable directly via
   `npx -y @yoonion/mimi-seed-mcp <subcommand>`.

   **The `bin` map is a cross-package contract**: the CLI's `mimi-seed setup` / `mimi-seed auth <cred>` shell
   out to these names (`cli/src/mcp-bin.ts`), and a CLI test asserts every bin the credential registry references
   actually exists here. The bins own **writing + validating** credentials so that a second, drifting writer never
   appears in the CLI ([[cli-deploy]], [[pitfalls]]). The social/Facebook/Instagram/Threads *validation* itself
   is shared with the MCP tools via each domain's `setup.ts` — one implementation, two entry points.

## Bootstrapping a clone

The repo is **not** an npm workspace — each package installs and builds independently (`packages/core` has
nothing to install; each package's build picks it up from the checkout). The root `package.json`
is private and holds only bootstrap scripts: `scripts/install.mjs` walks both packages (`npm install` → `npm run
build` → optional `npm link`) and can register the from-source server with `claude mcp add mimi-seed-dev`. The
`mimi-seed-install` skill is a thin wrapper so an agent can do it from a prompt. The same setup also syncs and
registers the Codex marketplace/plugin; MCP-only registration is not treated as a complete Codex install. See
[`../from-source.md`](../from-source.md).

## Transports — two MCPs, do not conflate

| | Local stdio MCP (**this repo**) | Remote HTTP MCP (web console, other repo) |
|---|---|---|
| transport | stdio (client spawns the process) | Streamable HTTP at `/api/mcp` |
| auth | `~/.mimi-seed/` credentials ([[auth-credentials]]) | PAT bearer token |
| tools | 150+ (full store/cloud surface — exact list: `tool-manifest.json`) | a smaller read/diagnostic subset plus App Store IAP review metadata writes |
| identifier | exposed as `mimi-seed` | also exposed as `mimi-seed` (← the confusion source) |

Both are conventionally *registered* under the key `mimi-seed` (existing installs; new local installs are
documented as `mimi-seed-local`), but since 2026-07 the handshake-level `serverInfo.name` disambiguates:
local stdio = `mimi-seed-local`, web remote = `mimi-seed-web` — and `mimi_seed_status`'s first line
self-identifies. Fallback heuristic: **tool-name prefix + auth method**. The 100+
`playstore_* / appstore_* / firebase_*` deferred tools are the local stdio MCP (this repo). Detail and the
two-repo boundary live in [[pitfalls]]. (The web console's internals are out of scope here — public boundary
only.)

## Resources & prompts (the agent-facing surface)

Registered in `mcp-server/src/resources.ts` and `prompts.ts`:

- **Resources** — `mimi-seed://auth/status` (Google OAuth freshness as JSON), `mimi-seed://agent/guide`
  (the full `docs/agent-guide.md`, served from the committed copy `packages/mcp-server/assets/agent-guide.md`
  — refreshed by `npm run plugin:sync`), and `mimi-seed://tools/catalog` (runtime capability index built
  from `tool-manifest.json` — per-domain `label`/`credential`/`summary`, the `write`/`destructive` lists, and
  deprecated aliases — filtered to the tools this server actually registered).
  `mimi-seed://tools/menu` and `mimi-seed://tools/menu/{areas}` share the CLI's catalog-derived choice
  list and resolve selected areas to exact tool names. Launchers can pass the names via `MIMI_SEED_TOOLS`.
- **Prompts → slash commands** — `select-tools`, `getting-started`, `deploy`, `health`, `review-inbox`, surfaced in MCP
  clients as `/mimi-seed:<name>`. More in [[skills-plugins]].

## Shared source: `packages/core`

`release-assets.ts` validates the selected platform and build in the project's versioned store assets. Both
the CLI planner and the store subcommand read the same selection.

The two published packages never import each other, and neither may depend on an unpublished package — each
must install from npm on its own. Code both of them need therefore lives in **`packages/core`**: private,
dependency-free TypeScript **source** that each package compiles into its own output. It is never published,
never `npm install`ed, and has no build of its own.

| `#core/…` module | What both packages share |
|---|---|
| `checks/{billing,release-doctor,release-doctor-render,lockfile,gradle-text}.ts` | Release Doctor — the MCP bin/tools and `mimi-seed check --local` run the same scanner in-process (`lockfile.ts`: npm/pnpm/Yarn lockfile and repository-root lookups; `gradle-text.ts`: string-aware Gradle comment removal) |
| `checks/billing.ts` | Coordinates the Billing scan. In `billing/`, `files.ts` tracks unread paths, `gradle.ts` reads direct dependencies and `react-native-iap.ts` resolves wrapper dependencies using `iap-android.ts`, `iap-versions.ts` and `openiap.ts`. Only `policy.ts` decides compliance. The CLI and MCP server share the report types in `types.ts`. |
| `checks/release-doctor.ts` | Coordinates the scan and assembles the report. Under `checks/release-doctor/`, `android-findings.ts`, `billing-finding.ts` and `ios-findings.ts` produce findings in report order. `target-sdk-inputs.ts` collects per-module Gradle scripts and the wider script inventory for the Android check. |
| `checks/release-doctor/project.ts` | Combines Android, iOS and Expo/Unity evidence from `project-android.ts`, `project-ios.ts` and `project-frameworks.ts`. The Android detector uses `gradle-plugins.ts`, `gradle-catalogs.ts` and `gradle-properties.ts` to identify app modules and resolve their settings. |
| `checks/release-doctor/target-sdk.ts` | Combines per-module evidence with the full Gradle token inventory. Its siblings `target-sdk-tokens.ts`, `target-sdk-scope.ts`, `target-sdk-resolver.ts` and `target-sdk-policy.ts` identify settings, determine which projects they affect, resolve values and apply the Target API policy respectively. |
| `project-manifest.ts` | the `.mimi-seed.json` schema + reader. `lookupProjectManifest` returns missing / ok / invalid(reason), so a corrupt file is never read as "no manifest"; the caller passes in the wording of validation errors |
| `lang.ts` | the `MIMI_SEED_LANG` > `settings.json` > system locale (`ko*` → `ko`, else `en`) rule, so the wizard and the setup bins it spawns agree, plus `catalog(ko, en)`, the per-file string catalog both packages use (the language is read at call time) |
| `credential-envelope.ts` · `credential-keystore.ts` · `credential-read.ts` | encrypted-credential **reading** (stage 1 of [`../design/credential-encryption.md`](../design/credential-encryption.md)). The envelope format is AES-256-GCM, with AAD set to the path under `.mimi-seed/`. The data key is looked up in the OS key store (macOS `security`, Windows DPAPI via PowerShell, Linux `secret-tool`) with piped stdio, and cached per process when the lookup succeeds. `readCredentialText` returns missing / ok / invalid / **locked** (an encrypted file whose key this machine can't supply). `readCredentialFileSync` / `readCredentialFile` are drop-in replacements for `readFileSync(file, 'utf-8')` that every credential loader uses (`credential-reader-guard.test.ts`). Plaintext is always accepted. Nothing writes envelopes yet |
| `credential-store.ts` | stage 2 **writing**: the store mode (`MIMI_SEED_CREDENTIAL_STORE` > `settings.json` `credentialStore` > `file`; `auto` acts as `keychain` once `.data-key.id` exists), the in-scope file list, and `sealForWrite`, which `writeCredentialJson` / `writeCredentialFile` call so writer modules don't change. Key creation (`obtainDataKey` / `osCreateDataKey` in `credential-keystore.ts`) is create-exclusive-then-re-read |
| `json-file.ts` | reads a JSON settings or credential file as missing / ok / invalid(reason) / locked(reason), decrypting an envelope through `credential-read.ts`. The reason carries only a location, never content, because V8's `JSON.parse` message quotes the input. The MCP server re-exports it (`lib/json-file.ts`), and the CLI uses it so `doctor` / `setup` / `deploy` show a corrupt file as damaged, not missing |
| `i18n-scan.ts`, `catch-scan.ts` | source scanners behind the guards: Korean literals outside `ko` catalogs (`i18n-coverage` / `output-i18n`), and fallback-only `catch` blocks without a stated reason (`silent-catch`) |
| `usage.ts` | Collector selection, consent checks, CI detection and minimal activity payload. The CLI owns consent writes. Each package supplies its HTTP client. |
| `atomic-write.ts` | temp + rename credential writes, incl. the Windows rename-retry schedule |
| `ai.ts` | the Claude model id and the AI generators' language-independent contract (classifier keywords, tone / sentiment keys, `max_tokens`) |
| `http-errors.ts` | the fetch wrappers' token-stripping endpoint label and timeout detection |
| `ci.ts`, `jenkins.ts` | the `ci.json` / `jenkins.json` shapes and the CI REST base-URL rules |

**How each build consumes it.** Both packages import it as `#core/<path>.js`:

- **cli** — `tsconfig.json` `paths` maps `#core/*` to `../core/src/*`. tsup (esbuild), tsx and `tsc` all read
  that mapping, so the bundle *contains* the core code and the published `dist/` has no `#core` specifier left.
- **mcp-server** — `npm run build` is `npm run clean && tsc -p tsconfig.core.json && tsc -p tsconfig.build.json`:
  it deletes `dist/` (so a module removed from core never lingers in `dist/core/` and ships), compiles core into
  **`dist/core/`** (emitted as ESM because `packages/core/package.json` says `"type": "module"`), then builds the
  server against the `.d.ts` files that produced — `tsconfig.build.json` empties `paths` so `#core/*` resolves
  through `imports`, since core's source sits outside its `rootDir: src`. At runtime Node resolves `#core/*` through the
  package's own `"imports": { "#core/*": "./dist/core/*" }`, which works identically from a checkout and from an
  installed tarball. Every `bin` path and every other `dist/` entry point is unchanged.
- **Tooling reads the source, not a build.** mcp-server's plain `tsconfig.json` is the editor / typecheck / tsx
  config: `noEmit`, tests included, and `paths` mapping `#core/*` to the core source — so `npx tsx src/…`,
  `tsc -p tsconfig.json`, and go-to-definition work before any build and never land on a stale `dist/core`
  `.d.ts` (`tsconfig.lint.json` just extends it, matching the CLI's lint entry point). Emit settings live only in
  `tsconfig.build.json` / `tsconfig.core.json`. Both `vitest.config.ts` files do the same mapping with a
  `resolve.alias`.
- **Checked where it is consumed.** Each package's typecheck covers the core files it imports; mcp-server's
  `npm test` additionally typechecks all of core (`tsc -p ../core`) and lints it. The server and core run ESLint
  in separate processes to free the server's TypeScript program before loading core's. Core's `eslint.config.js`
  borrows mcp-server's config and toolchain. Core has no tests or `node_modules` of its own. Tests for a core
  module stay in the consuming package and import `#core/…`.

**Why this shape and not another.** A published `@mimi-seed/core` package would add a third release to
coordinate for code nobody installs directly. An npm workspace would change how both packages install and lock.
Switching mcp-server to a bundler would rewrite `dist/` (a dozen `bin` entry points, the deep imports of
`scripts/googleads-report.mjs`, `package-bin-contract.test.ts`). tsc project references would need a separate
core `outDir` copied into mcp-server's `dist/`. The chosen shape adds one `imports` entry and splits mcp-server's tsconfig into editor (`tsconfig.json`) and emit
(`tsconfig.build.json`, `tsconfig.core.json`) configs, and
the only change to the published MCP tarball is the new `dist/core/` directory (the three Release Doctor files
and a few `lib/` modules moved there from their old paths).

**Rules** (enforced by `core-boundary.test.ts`, [[testing]]):

1. Core imports only `node:` builtins and its own files (`./x.js`). An npm import would compile but fail after
   install, because core has no `node_modules` of its own.
2. Core never calls `fetch` — timeout/retry policy differs by package and lives in each `lib/http.ts`.
3. The packages reach core only through `#core/<path>.js`, never a relative `../../core/src/…` path (that
   would point outside mcp-server's published `dist/`).
4. Core code must satisfy **both** compilers (mcp-server's NodeNext + the CLI's Bundler resolution, both
   strict): `.js` import specifiers, no package-specific helpers such as the CLI's `catalog()`.

**What stays duplicated on purpose.** Only code whose behavior differs by package: the two `fetch` wrappers
(mcp-server: 60 s + 429/5xx retry; CLI: 30 s, no retry, localized errors), the CI clients (request shapes,
polling, error text), and the AI generators' prompt text — the CLI runs it through `catalog(ko, en)` so an
English CLI user gets English tone guidance, and the two release-note generators return different JSON shapes
(`tones[]` vs flat keys). What must not diverge between those copies is already in core.

To **add to core**: move the file into `packages/core/src/` (keep its tests where they are and point them at
`#core/…`), switch every importer in both packages to `#core/<path>.js`, and run `npm run build && npm test` in
**both** packages — see [[recipes]].

## Build & module conventions

- **ESM everywhere** (`"type": "module"`); imports use `.js` specifiers even from `.ts` sources (NodeNext).
- Tool names: `snake_case` (`playstore_get_app`). Files: `kebab-case`. Domain folders: lowercase.
- MCP server builds with `tsc` to `dist/` (core first, into `dist/core/`); the CLI bundles with `tsup`
  (core included). The CLI publishes `dist` + `LICENSE`;
  the MCP server additionally ships `assets/` (the served agent guide) and `tool-manifest.json` (the catalog
  resource's data). Both test with `vitest`. Verify a change with `npm run build && npm test` **inside the
  changed package**.
