# Tests & guards — what fails, and why

> The repo defends its own invariants with tests. This is the map: **which guard owns which fact**, what its
> failure means, and how to run just that one. Read it before you "fix" a red test — most of these failures are
> telling you a *document* or a *manifest* is out of date, not that the code is wrong.
>
> The task checklists that keep these green are [[recipes]]; the drift table they enforce is in [[_index]].

## Running them

```bash
# The full gate (what CI and a PR need to pass)
npm test                                   # root: plugin:check → scripts/*.test.mjs (npm run test:scripts) → mcp-server suite → cli suite

# While working — inside the package you changed
npm run build && npm test                  # packages/mcp-server (tsc) or packages/cli (tsup)
npm run typecheck                          # both packages, tests included — each `npm test` runs this first
npm run lint                               # eslint, correctness rules only — both packages' `npm test` run this

# One file / one case (vitest, run from the package directory)
npx vitest run src/__tests__/docs-drift.test.ts
npx vitest run -t "카탈로그"                # filter by test name
npm run test:watch                         # watch mode

# Doc, manifest, plugin, and version drift only (fast)
npm run plugin:check
```

`npm run plugin:check` = `gen-docs --check` + `sync-agent-guide --check` + `sync-codex-plugin --check` +
`version --check` + `release-marketplace --check`. Every one of them has a `--check`-less twin (`npm run plugin:sync`, `npm run version:set`,
`npm run release:marketplace`) that *fixes* the drift instead
of reporting it. **Test names and failure messages are Korean and usually name the fix** — read the message
before changing any assertion.

## Structural guards (these fail when a doc or manifest drifts)

| Guard | Owns the fact | Fails when you… | Fix |
|---|---|---|---|
| `mcp-server/…/tool-manifest.test.ts` | registered tools ↔ `tool-manifest.json`: boots **both** servers (`buildServer`, `buildSocialServer`), each must equal its `manifestForServer` view, and together they must equal the whole manifest; a domain's `server` is known and a toolset group or `alsoInToolsets` entry never spans servers | add / rename / delete a tool, forget to wire a new register module, or wire it into the wrong server | update `tool-manifest.json` (incl. `"server"`); check `server.ts` / `social-server.ts` |
| `mcp-server/…/social-boundary.test.ts` | `server.ts` reaches no social code through static imports (`social/`, `facebook/`, `instagram/`, `threads/`, `tiktok-business/`, `crosspost/`, `lib/meta-auth.ts`, the social registers, `social-server.ts`) | import a social module from the main server or from a module it loads (e.g. a status line in `registers/auth.ts`) | put it in `social-server.ts` or `registers/social-status.ts` |
| `scripts/gen-docs.mjs --check` (first step of `plugin:check`; `mcp-server/…/docs-drift.test.ts` runs it too) | the `<!-- generated:… -->` blocks — [[tool-catalog]] listing, **W** / **D** markers, deprecated-alias notes, counts and total; the tool tables of `README.md`, `README.ko.md`, and the published `packages/mcp-server/README.md`; agent-guide §0 `select:` batches and the `MIMI_SEED_TOOLSETS` group list — equal what `tool-manifest.json` + `scripts/docs-spec.mjs` generate. Also: every block's marker pair exists, the spec names only real, non-deprecated tools of the right domain, and every domain has a catalog place, a README label + highlights, and a batch that owns it; and each README's `MIMI_SEED_TOOLSETS` table row names every toolset group key (a table row can't hold a generated block) | change the manifest without re-syncing, hand-edit a generated block, delete a marker, or rename / remove a tool the spec still names | `npm run plugin:sync` (for a spec error, fix `scripts/docs-spec.mjs` first — the message names the entry) |
| `scripts/gen-docs.test.mjs` (node:test, CI `repo-guards`) | the generator's own rules on a synthetic manifest — `fallbackFor` placement, deprecated aliases never batched, marker parsing and errors | change `gen-docs.mjs` behavior | fix the generator, or the test if the rule changed on purpose |
| `mcp-server/…/docs-drift.test.ts` (batches) | every registered tool (except `deprecated` aliases) appears in ≥1 `select:` batch in [`../agent-guide.md`](../agent-guide.md) §0, no batch names a tool that doesn't exist, and no batch names a deprecated alias | break the generator's `fallbackFor` placement, or hand-edit a batch | `npm run plugin:sync`; move a tool to a better row in `scripts/docs-spec.mjs` `batches` |
| `mcp-server/…/docs-drift.test.ts` (old names) | no `src/**/*.ts` (tests excluded), `docs/`, `skills/`, README, or `CLAUDE.md` / `AGENTS.md` / `CONTRIBUTING.md` line names a `deprecated` alias (lines that say "deprecated" are allowed) or a tool in the test's `REMOVED_TOOLS` list (no exemption — and it must be gone from the manifest). `CHANGELOG.md` is not scanned | point guidance at an alias or bring back a removed tool name | use the replacement name the failure message gives |
| `mcp-server/…/tool-manifest.test.ts` (classification) | `write` / `destructive` / `local` / `idempotent` name real tools of the same domain, `write` ∩ `destructive` = ∅, aliases match their canonical tool, toolset groups name real domains, and the **live** `annotations` + `title` equal what the registrar derives | add a list entry for a tool in another domain, or bypass the registrar | fix the manifest; register through `server.tool` on the registrar |
| `mcp-server/…/telegram-approval.test.ts` | `MIMI_SEED_APPROVAL=telegram`: a bad or missing setting refuses without calling Telegram; the request is a plain-text message with redacted arguments; only a button from an allowed user in the configured chat counts; no answer → `⏳` and the identical re-call collects it; the approval is bound to tool + arguments and used once; a decline starts the cooldown; at most a few open requests; cancelled calls and expired requests cannot run, and changing approvers invalidates earlier approvals; a 409 names the token-sharing cause; the bot token never appears in a result | make approval reusable or argument-independent, trust any chat or user, or leak the token from the URL | keep the dispatch in `requestHumanApproval` and the final checks in `lib/telegram-approval.ts` |
| `mcp-server/…/human-approval.test.ts` | a call with a `confirm` / `confirm<Xxx>` flag `true`, and any call to a manifest `approval` tool, runs only after the user accepts **and** ticks `approve` in an elicitation dialog; the dialog shows redacted arguments as JSON literals (no forged lines, invisible characters escaped, long values head + tail with a warning); decline / cancel / unticked / client error change nothing; decline and unticked refuse the same call for the cooldown, while a `cancel` (or contentless `accept`) first says the dialog may not have been shown and only a second one starts the cooldown; an answer that arrives after the call was aborted is refused and recorded nowhere; the client's answer goes to stderr, never stdout or argument values, and client-supplied text (a non-boolean `approve`, an error message) is never written raw — no line breaks, control, or format characters; one dialog at a time; flagless calls to other tools never ask; `MIMI_SEED_APPROVAL` `auto` / `required` / `off` (and unknown → `required`), read from `buildServer({ env })` | make the gate depend on exact flag names, treat a failed dialog as consent, print raw values, or open a dialog on a dry-run | keep the wrap in `createToolRegistrar` keyed on `isConfirmKey` + `approval` ([[pitfalls]] §26) |
| `mcp-server/…/destructive-confirm.test.ts` | calling **every** `destructive` tool without `confirm` changes nothing: HOME is an empty temp dir, the network boundary (`lib/http.ts`, `googleapis-lite`, `@onesub/providers`, `fetch`) records calls, and no mutating call may appear; registrar-guarded tools must return `🛑 DRY-RUN`, self-guarded ones their own dry-run text | mark a tool **D** whose handler writes before checking its own flag, or break the injected guard | guard the write path, or list it in manifest `ownGate` **and** give it a `SELF_GUARDED` expectation (the two lists must be equal) |
| `mcp-server/…/toolsets.test.ts` + `tool-registrar.test.ts` | `MIMI_SEED_TOOLSETS` default = everything, groups/exclude/always-on/unknown-key rules, and the registrar's guard / alias / filter / unknown-name behavior | change the default or the registrar contract | keep the default "all" — changing it removes tools from existing installs |
| `mcp-server/…/docs-onboarding.test.ts` | EN/KO onboarding parity · `docs/credentials.md` anchors (the wizard deep-links them) · every `AuthErrorCode` has a recovery entry · the Node floor matches `.nvmrc` · relative links resolve (user docs **and** `CLAUDE.md` / `AGENTS.md` / `docs/domain/*`) · every `[[wikilink]]` resolves | add an auth error code, a credential, a `.ko` mirror gap, a broken link, or a stale "Node NN+" | write the missing doc section / fix the link |
| `mcp-server/…/prompts-resources.test.ts` | prompts + resources smoke, and `assets/agent-guide.md` is **byte-identical** to `docs/agent-guide.md` | edit the agent guide without syncing | `npm run plugin:sync` |
| `mcp-server/…/version-sync.test.ts` | root `package.json` version == both packages, both plugin manifests, the generated Codex manifest; `version --check` (in `plugin:check`) adds the three lockfiles (root + both packages) | hand-edit a version | `npm run version:set <version>` |
| `scripts/release-marketplace.mjs --check` (in `plugin:check`; `scripts/release-marketplace.test.mjs` in `repo-guards`) | `.mcp.json` is exactly `npx -y @yoonion/mimi-seed-mcp@<v>` (no extra args / env), `<v>` stable and equal to the root version (below it for a prerelease root); the Claude marketplace `source` is `github` and the Codex one `git-subdir` of this repo, both at the **same** stable `v…` tag, never ahead of the root | hand-edit the pin, write `@latest` / a range, move one marketplace ref by hand, or point Codex back at a local path | `npm run version:set` for the pin; after the publish job, `npm run release:marketplace` for both refs |
| `scripts/shrinkwrap.test.mjs` (in `repo-guards`) + `publish-if-new.sh` after publish | the shrinkwrap built at `prepack` keeps every production entry of `packages/mcp-server/package-lock.json` and drops the `dev` ones; every production entry has `resolved` + `integrity`; the published package installs **with** `npm-shrinkwrap.json` and **without** devDependencies | change the script, or let npm write a lock entry without a hash | `node scripts/shrinkwrap.mjs fill packages/mcp-server` |
| `scripts/lockfile-root.test.mjs` (in `repo-guards`) | in **both** `packages/cli` and `packages/mcp-server`, the lockfile root (`packages['']`) declares exactly the `dependencies`, `devDependencies`, `optionalDependencies` and `peerDependencies` of `package.json` — for mcp-server that is also what publish installs | change a range without `npm install`, or merge a lockfile-only bot update that moved a dependency between fields (Dependabot has moved an optional dependency into `dependencies`) | `npm install` in the package the message names, and commit the lockfile |
| `scripts/sync-codex-plugin.mjs --check` | `plugins/mimi-seed/` == root `.codex-plugin` · `.mcp.json` · `skills` · `docs` · `LICENSE` · `SECURITY.md` · `.codexignore` (+ the root `README.md` built from `.codex-plugin/README.md`), plus the Codex marketplace contract | edit a distribution source, or hand-edit the generated copy | `npm run plugin:sync` |
| `cli/…/i18n-coverage.test.ts` | no user-facing Hangul literal outside a `ko` catalog | hardcode a Korean string the compiler can't see | move it into `catalog(ko, en)` |
| `cli/…/credentials.test.ts` | the credential registry's `detect`/`plan` logic, **and** every `mcp-bin` it names exists in the mcp-server `bin` map | reference a bin you didn't publish | add the `bin` + `SUBCOMMANDS` entry |
| `mcp-server/…/package-bin-contract.test.ts` | every published `package.json` bin target maps from `dist/**/*.js` to an existing `src/**/*.ts` entrypoint, and `dist` is included in the npm package | rename or add a bin without its source file, or stop shipping the compiled directory | add/fix the source entrypoint and keep `files: ["dist", …]` |
| `mcp-server/…/release-doctor.test.ts` + `…/billing-compliance.test.ts` + `cli/…/check.test.ts` | the no-login entry path, local mobile-project detection, Target API policy, Billing policy aggregation (incl. the verified react-native-iap → Billing table), the iOS Xcode / SDK minimum (incl. policy-table expiry), FCM legacy API detection, and the pre-pilot rehearsal regressions (describes tagged `리허설`: synthetic fixtures of real repositories' shapes — Wear OS modules, example apps, `$(VAR)` bundle IDs, the incomplete-summary wording), and two Target API guards asserted on every scan of `release-doctor.test.ts`: the invariant (any unresolved app module ⇒ never `TARGET_SDK_OK`) and the fail-closed net (on every OK scan, each `targetSdk` token the test finds on disk is in the report's `targetSdkTokens`, and every in-scope one is recognised with any assigned value at or above the minimum). `release-doctor.test.ts` must stay **one file** with its meta test **last**: that test checks, from file-wide counters, that the scans took the OK, unresolved, and blocker paths, and vitest loads each test file as its own module, so the counters cannot add up across files. Its describes are named by topic, with the review round kept as a tag | make `check` require an account again, report a supported Android build as blocked, bring back a rehearsal false positive, let another module's value turn an unresolved module into OK, or let a `targetSdk` setting the scanner does not model reach OK | preserve the local fallback and update dated policy fixtures with their sources; extend the react-native-iap table only from verified package releases |
| `cli/…/setup.test.ts` | the wizard never spawns a stdin-blocking setup bin in a non-interactive environment | make setup prompt or spawn unconditionally | gate on TTY / `--non-interactive` |
| `cli/…/telemetry.test.ts` | measurement stays opt-in, pseudonymous and best-effort | send credentials, paths, or events without consent | use the explicit payload projection and consent gate |
| `scripts/release-channel.test.mjs` | prereleases cannot update npm latest | publish beta/next without a matching dist-tag | use release-channel.mjs |
| `cli/…/deploy-safety.test.ts` + `jenkins-project.test.ts` + `deploy-version.test.ts` | dry-run has no external effects; explicit execution consent; project/job isolation; CI IDs stay separate from store versions; the git build-number bump checks branch/clean/sync before writing and undoes a failed push | trigger CI during preview, inherit another project's job, or guess an artifact version | preserve the pre-side-effect gate and fail-closed mapping |
| `mcp-server/…/http-timeout.test.ts` | every outbound HTTP call goes through `lib/http.ts` — **no raw `fetch(` anywhere in `src/`** except that file | add a provider client with a bare `fetch` (a hung socket then blocks a stdio tool call forever, uncancellable) | call `fetchWithTimeout` ([[external-apis]]) |
| `cli/…/http-timeout.test.ts` | the same rule for the CLI: every outbound call goes through `cli/src/lib/http.ts` (timeout, readable error, no query string in the message) and Jenkins URLs share one trailing-slash rule | add a CLI caller with a bare `fetch` (a hung CI poll freezes `deploy` with no message) | call `fetchWithTimeout`; pass `HTTP_STREAM_TIMEOUT_MS` for a streamed body |
| `mcp-server/…/security-package-param.test.ts` | every registered tool whose param is named like `packageName` / `package_name(s)` / `bundleId` carries a pattern and rejects `../tokens` at the schema (boots the real server with a tmp HOME) | give a new tool a package id as `z.string()` | use `androidPackageName` / `iosBundleId` from `lib/package-name.ts` ([[pitfalls]] §20) |
| `mcp-server/…/path-encoding.test.ts` | no unencoded `/${…}` path segment in the raw-REST provider clients (`appstore`, `facebook`, `instagram`, `threads`, `googleads`, `ci`, `jenkins`, …) | interpolate a caller id into a REST path | wrap it in `encodePathSegment()` (`lib/url-path.ts`), or add a reasoned allowlist entry |
| `mcp-server/…/google-resource-id.test.ts` + `path-encoding.test.ts` (Google section) | caller ids in googleapis resource names are single validated segments — `{+name}` expansion does not encode `/` | build `projects/${id}` without `resourceSegment()` or an `accounts/`-style prefix check with `startsWith` | use `resourceSegment` / `resourceName` from `lib/resource-id.ts` ([[pitfalls]] §20) |
| `mcp-server/…/googleapis-timeout.test.ts` | googleapis calls carry the default timeout + bounded retry from `lib/google-timeouts.ts` all the way into the request options | rename `google._options` or build an API client outside the lite `google` object | keep constructing clients as `google.<api>(…)` ([[pitfalls]] §22) |
| `mcp-server/…/audit-preview.test.ts` | every write / destructive tool that handles its own confirm flag (outside the registrar's confirm guard) declares when a call is a dry-run with `previewWhen` (`lib/audit-log.ts`), or sits in `PREVIEW_NOT_DECLARED` with a reason | add a self-confirming tool without declaring its dry-run — its plans would be logged `ok` ("ran") | add `previewWhen('<tool>', …)` next to `server.tool(…)`; the predicate must be true **only** when the call changes nothing |
| `mcp-server/…/atomic-write.test.ts` | credential writers use `#core/atomic-write.js`, never raw `writeFileSync`, and the module list stays complete | write a credential file directly (a torn write leaves truncated JSON that readers swallow as "logged out") | call `writeCredentialJson` / `writeCredentialFile` ([[auth-credentials]]) |
| `mcp-server/…/credential-files.test.ts` | a missing credential file and an unreadable one (empty, torn JSON, `EISDIR`/`EACCES`) are reported differently — in the `require…()` errors, the Google token status, and `mimi_seed_status` — and the reason never contains file content | echo `JSON.parse`'s message (V8 quotes the input — a token or key fragment), or fold "unreadable" back into "not configured" | report through `lib/json-file.ts` (`readJsonFile` / `assertCredentialFileReadable` / `findInvalidJsonFiles`) |
| `mcp-server/…/credential-dpapi.test.ts` | A PowerShell process timeout is distinguishable from a missing command, failed exit or invalid key. Production performs one attempt per operation | retry all key failures or infer a timeout from translated text | keep the production deadline and error mapping independent of the integration test allowance |
| `mcp-server/…/credential-reader-guard.test.ts` | credential files are read only through core (`readCredentialFileSync` / `readCredentialFile` / `readJsonFile`) across mcp-server, cli, and core: no credential writer, and no module naming an in-scope credential file (`docs/design/credential-encryption.md` §6), calls raw `readFile(Sync)`. Exceptions sit in `ALLOWED` with a reason, and a stale exception fails | read a credential with `JSON.parse(readFileSync(…))` — once files are encrypted, that hands the loader the envelope's fields instead of the credential, with no visible cause | use `readCredentialFileSync` (drop-in for `readFileSync(file, 'utf-8')`, same throw-on-missing contract); a file that stays plaintext by design goes in `ALLOWED` with why |
| `cli/…/atomic-write.test.ts` | the same rule for the CLI's own files (`ci.json`, `config.json`, `telemetry.json`, the legacy Jenkins migration), plus: no CLI writer names a credential file the mcp-server owns | write `~/.mimi-seed/*` with `writeFileSync`, or start writing an MCP-owned file from the CLI | `#core/atomic-write.js`; for an MCP-owned file shell out via `mcp-bin.ts` |
| `mcp-server/…/silent-catch.test.ts` (scanner `#core/catch-scan.js`) | in `mcp-server/src`, `cli/src`, and `core/src`, a `catch` whose body only returns or assigns a default (`null` / `false` / `[]` / `undefined` / … or `continue`) must state **why** in a comment: inside the catch, at the end of the `catch` line, or right above `try`. Comments and strings are masked first, so example code in a doc comment is not a finding | add a fallback that makes "failed" look like "absent" without saying why it's safe (e.g. a corrupt credential file shown as "not configured", a corrupt `.mimi-seed.json` read as "no manifest") | if the fallback is right, add one specific reason; if you can't, return a distinguishable result or throw. A known limitation you can't fix yet goes in a `TODO-risk:` comment |
| `mcp-server/…/output-i18n.test.ts` (+ the `*-output-en` / `*-en` suites and the English cases in `credential-files` / `remote-sync`) | in **every** `src/` file (tests and `i18n/` excluded), Korean string literals appear only inside a `catalog(ko, en)` / `const ko = {…}` block. Exempt: tool and parameter description sources (an exact phase-1 key, or a 12+ char piece of one), and the explicit `ALLOW` list (exact literal + reason, e.g. Claude prompts). `ALLOW` entries and `PENDING` files must still exist, so stale exceptions fail. The manifest's domain label, credential, and summary have English in `i18n/manifest-en.ts`, with no stale keys. The English suites run real paths with `MIMI_SEED_LANG=en` and assert no Hangul. `vitest.config.ts` pins `MIMI_SEED_LANG=ko`, so other suites are locale-independent | hard-code Korean output, read a catalog at module load (the language freezes), branch on output text, or change a manifest summary without its English | move the text into the file's `catalog(ko, en)`; if it is truly not output, add it to `ALLOW` with a reason. Scanner: `#core/i18n-scan.js`, shared with the CLI's `i18n-coverage.test.ts` |
| `mcp-server/…/tool-text-en.test.ts` | English mode: no Hangul in any `tools/list` description (nested params included); translation changes **only** `description` fields (names, types, `required`, enums, patterns, annotations equal Korean mode); Korean mode is untranslated; no stale or conflicting keys in `i18n/tools-en/*`; every snake_case name, `` `code` ``, and URL in a source survives in its English; schema validation still rejects bad input in English mode. `__tests__/helpers.ts` `withClient` pins `lang: 'ko'` so other suites don't depend on the runner's locale | add or edit a Korean description without English, leave an old key behind, or drop an identifier in translation | add / fix the entry in `src/i18n/tools-en/<domain>.ts` — the failure lists the tool and JSON path |
| `mcp-server/…/appstore-register-order.test.ts` + `playstore-register-order.test.ts` | each store's `tools/list` order — the entry files `registers/{appstore,playstore}.ts` only sequence their `<part>.ts` register functions, and the manifest records no order | put a new tool in the wrong part function (the list silently reorders) | add it to the part that owns its neighbours, and insert it in the test's list |
| `mcp-server/…/public-repo-hygiene.test.ts` | no private project / Jenkins job / GA4 property / service-account identifier in `packages/*/src`, `docs/`, `skills/`, `website/`, `examples/` | put a real name in a `describe()` string, a default value, or an example — tool descriptions ship to every MCP client | use the placeholder vocabulary (`com.example.app`, `my-app`, `analytics_123456789`) |
| `mcp-server/…/ai-model.test.ts` | the Claude model id appears as a literal only in `core/src/ai.ts` (`AI_MODEL`) — both packages import it | hard-code a model id in either package | use `AI_MODEL` from `#core/ai.js` (or mcp-server's `ai/client.ts` re-export) |
| `mcp-server/…/core-boundary.test.ts` | `packages/core` stays compilable into both published packages: it imports only `node:` builtins and its own files, never calls `fetch`, is reached only as `#core/<path>.js` (and each such file exists), mcp-server's `imports` map + `build` script still compile it into `dist/core`, and no `package.json` depends on the unpublished core | add an npm import or `fetch` to core, import it by relative path, or drop the mcp-server wiring — a checkout still works (core sits next door), the **installed** package breaks | keep core dependency-free; import `#core/…` ([[architecture]] "Shared source") |
| `mcp-server/…/jenkins-credentials.test.ts` | credential upsert refuses to overwrite an id that exists with a **different kind** | add a credential tool that upserts by id without checking `_class` — a Secret text holding an app key is silently replaced by a file ([[pitfalls]]) | read the existing kind first, or pick an id that says what it holds |
| `npm run typecheck` (both packages, first step of each `npm test`) | the source **and the tests** type-check — CLI via `tsc --noEmit`, mcp-server via `tsc --noEmit -p tsconfig.lint.json` (its build config excludes `src/__tests__`) plus `tsc -p ../core` (all of `packages/core`, not just the files a package imports). Both resolve `#core/*` to the core **source**, so no build is needed first | write a test whose mock types don't line up (`mock.calls[0][0]` on a parameterless `vi.fn`, a `callTool` result read as if it always had `content`) — vitest runs it anyway | type the mock (`vi.fn<typeof fetch>(…)`) or narrow the value |

The compiler is a guard too: `catalog<T>(ko, en: NoInfer<T>)` makes a **missing English key a build error**, and
ESM/NodeNext makes a missing `.js` import specifier fail the published build ([[pitfalls]] §11). For the CLI the
compiler only counts if you *run* it — `tsup` strips types without checking them, so `packages/cli`'s `npm test`
runs `npm run typecheck` (`tsc --noEmit`) first. The mcp-server build (`tsconfig.build.json`) excludes `src/__tests__`, and vitest
does not type-check, so its `npm test` also runs `npm run typecheck` (`tsc --noEmit -p tsconfig.lint.json`, which
includes the tests) — before that step existed, test files had type errors nobody saw.

ESLint is the third static gate, wired into both packages' `npm test` (mcp-server's run also lints
`packages/core`, whose `eslint.config.js` reuses mcp-server's config and toolchain). It carries **no formatting rules on
purpose**: reformatting 27k lines would rewrite every file in one commit and destroy `git blame`, and in this
repo the comments carry the "why" and the incident dates, so blame is a real asset. The type-aware rules
(`no-floating-promises`, `await-thenable`, `no-misused-promises`) are the point — this codebase is almost all
async, and a missing `await` looks like success. They lint through `tsconfig.lint.json`, not the build config:
the latter excludes `src/__tests__`, which had left the test files with **no type checking at all**.
In both packages, explicit `any` is an error (`no-explicit-any`). Declare the fields you read
(e.g. `appstore/types.ts` for ASC JSON:API shapes) or take `unknown` and narrow. The App Store review-submission
and store-risk check modules also enable `no-unsafe-*` to enforce typed API calls. App Store risk checks validate
provider JSON before using it and flag incomplete evidence. Other modules allow implicit `any` from legacy
API clients and JSON parsing.

### Windows integration tests

The `windows-native` Vitest project runs PowerShell tests serially before the main suite.
`credential-dpapi-windows.test.ts` uses a temporary home and module cache. Only this file allows
a longer cold start for the real PowerShell processes. Every failure is final. The separate
`credential-dpapi.test.ts` verifies the production timeout and failure handling on every OS.

In `release-doctor.test.ts`, four boundary tests use smaller file and directory limits on Windows.
They still scan real files and cross the relevant limit. Other tests and the Linux and macOS runs use
the defaults in `core/src/checks/release-doctor/walk-limits.ts`.

### Optional FFmpeg integration test

From `packages/mcp-server`, set `MIMI_SEED_TEST_FFMPEG=1` and run
`npx vitest run src/__tests__/video-render-integration.test.ts`. Use FFmpeg with libass and libx264,
an installed font, and ffprobe. Put both executables on PATH or set `MIMI_SEED_FFMPEG_PATH` and
`MIMI_SEED_FFPROBE_PATH`. The test generates its own inputs in a temporary project, checks overwrite
handling, probes the MP4 and decodes both scenes to check captions, audio and trailing silence.
The default suite uses test doubles for encoding and needs no FFmpeg installation.

### Where each guard actually runs in CI

`.github/workflows/ci.yml` runs these jobs:

| Job | Runs | Why separate |
|---|---|---|
| `repo-guards` | root `npm run plugin:check` (generated docs, plugin copy, versions) plus every `scripts/*.test.mjs` Node test (`npm run test:scripts`, a glob — a new file there runs without editing `ci.yml`), the npm publish script regression test, ShellCheck for shell scripts, and actionlint for workflows, once outside the OS matrix | the package jobs set `working-directory: packages/<pkg>` and therefore **never execute a root script**. No package suite covers `plugins/mimi-seed/` drift, so without this job the `plugin:sync` rule is enforced by nothing. |
| `build-test` (matrix: `cli`/`mcp-server` × node 22/24 on Linux, plus node 24 on Windows and on macOS) | `npm run build && npm test` — **tests only, never publishes** | node **22** is the declared floor (`.nvmrc`, both `engines`); testing only 24 means nobody ever ran the floor. The Windows leg covers the `.cmd`-shim / `PATH` / path-separator code that a Linux runner never executes. The macOS leg covers what most App Store users run and a Linux runner never does: the darwin branch of `cli/src/mcp-restart-processes.ts` (process working directory via `lsof`), the `/var` → `/private/var` tmpdir symlink that breaks naive path comparisons against `realpath`, and the case-insensitive APFS filesystem. |
| `required-ci` | Reports as `Required CI` and fails unless both `repo-guards` and every `build-test` leg succeed | `main` requires this stable check name across matrix updates. |
| `publish` (`v*` tag push only) | `needs: required-ci`; publishes and verifies installation of **mcp-server first, then cli**, skipping the publish call for versions already on npm (`.github/scripts/publish-if-new.sh`) | one sequential job means a failed MCP publish or install check stops the CLI step — a cli whose pinned MCP bins don't exist on npm is broken on install. Every test leg must be green first. |

`build-test` has `needs: repo-guards` on purpose: a drifted commit is stopped before the tests, not by
mcp-server's `prepublishOnly` in the middle of a release. The publish **trigger** lives only in the `publish`
job's `if:` (plus `on:`); the script itself does not know why it was called.

`.github/workflows/changelog.yml` runs on pull requests only (including title edits and label changes) and fails
when shipped source (`packages/{cli,mcp-server,core}/src` outside tests), `skills/`, or
`packages/mcp-server/tool-manifest.json` changes without `CHANGELOG.md`. The rule lives in
`scripts/changelog-check.mjs` (unit-tested in `repo-guards`). Exempt: a behaviour-neutral conventional PR title
(`test` / `refactor` / `chore` / `docs` / `ci` / `build` / `style`, without `!`), Dependabot, or the `skip-changelog`
label. It checks that the file changed, not that the entry is under `[Unreleased]` or worded well.

`.github/workflows/plugin-scanner.yml` runs the HOL `plugin-scanner` (the gate the awesome-ai-plugins listing
applies) on every PR and `main` push: score ≥ 80 and no **high**/**critical** finding. It scans the whole checkout,
tests included, so it is what fails when a fixture looks like a real secret (see the conventions below), a
workflow `uses:` an action by tag instead of a full commit SHA, or `SECURITY.md` / a lockfile goes missing.
Reproduce it on a clean export (`git archive HEAD`), not the working tree — `node_modules` and local worktrees
inflate the findings: `uvx plugin-scanner lint . --format text`. Every action is SHA-pinned with a `# vX.Y.Z`
comment; `.github/dependabot.yml` keeps those pins and both packages' npm dependencies current.

## Behavior tests (the rest)

`playstore-release.test.ts` checks full rollout replacement even when a target draft already exists,
preservation for draft updates, missing targets, commit failures, and manual-review commit fallback.
`appstore-submit-for-review.test.ts` covers item reuse, incomplete responses, recovery after an attachment
conflict and cancellation of the unique waiting submission linked to the requested version.
`social-setup-cli.test.ts` checks argument validation, profile selection, token refresh, browser and manual
login with mocked providers, piped answers, and hidden input using in-memory streams.
`tiktok-posting.test.ts` uses temporary files and mocked network and video inspection calls to check
plan integrity, cross-post preflight, duplicate reservations, ambiguous POSTs, and account-scoped status updates.
`gsc-mcp.test.ts` checks Search Console request filters, paging, aggregate versus page metrics, profile-scoped
OAuth, and sitemap responses through the live tool schemas with a mocked Google API.

Everything else is ordinary unit coverage, named after what it protects — `appstore-*`, `playstore-*`,
`firebase-tools`, `ga4-*`, `googleads`, `gsc-tools`, `admob-tools`, `jenkins-jobs`, `ci-github` / `ci-gitlab`,
`instagram-api` / `threads-api` / `meta-auth`, `tiktok-business`, `video-tools`, `youtube-publish`, `remote-sync`,
`auth-*`, `helpers-auth`, `google-errors`, `text-validators` on the server side; `deploy-args`, `ci-providers`,
`mcp-config`, `jenkins-config`, `release-manifest`, `auth`, `ask`, `i18n` on the CLI side.

Conventions worth copying when you add one:

- **No network.** Mock the client (`auth.request`, `fetch`, the provider module) and assert on the *request*
  you build, not on a live response. `src/__tests__/helpers.ts` has `withClient` for booting an in-memory MCP
  server and calling a tool end to end.
- **Fixtures are placeholders.** Never a real token, key, issuer id, SA email, or project id — this is a public
  repo ([[auth-credentials]]). Shape secret-like values so the plugin scanner (CI section above) reads them as
  placeholders: `example-…` / `…-example` / `IGAA_EXAMPLE`, a `<bracketed>` placeholder, or a PEM body of
  `secret-key-material` / one containing `redacted`. Any other quoted value of 8+ characters right after a key
  named like token / secret / password / api key (`test-token`, `DO-NOT-LEAK`, a `(redacted)` marker) is a
  **high** finding, even in a test file — put a marker you assert on in a constant instead.
- **Test the trap, not the happy path.** Most of these files exist because a specific bug shipped once; their
  header comments say which. Keep that comment when you extend the file.

## Coverage — a map, not a gate

```bash
npm run coverage          # both packages; text summary + html in ./coverage
```

Deliberately **no threshold**. A number to hit produces tests written to hit the number, which is the opposite
of this repo's convention ("test the trap, not the happy path"). The report exists to answer one question:
*which module has never been executed at all?* That is how the `iam`, `bigquery`, `android/keystore`,
`ai/*`, `facebook/api`, `appstore/screenshots`, and `checks/screenshots` gaps were found and closed.

## What is *not* enforced (still on you)

- The credential file map in [[auth-credentials]] and the command table in [[cli-deploy]] — hand-synced.
- The skill list and count in [[skills-plugins]].
- ~~Prose tool counts~~ — now enforced: `docs-drift.test.ts` rejects a hard-coded `<n> domains` / `<n> tools` /
  `<n>개 영역` in `CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md`, the agent guide, `docs/domain/*`, and every
  `SKILL.md`. Write **"150+"** or name the domains; exact counts belong only to `tool-manifest.json`
  and the blocks `gen-docs` generates from it ([[tool-catalog]], the README tool tables).
- Vendor click-paths in `docs/credentials.md` — Apple, Google, and Meta reorganize their consoles on their own
  schedule.
