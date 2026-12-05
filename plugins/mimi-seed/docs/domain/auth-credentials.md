# Auth & credentials — the `~/.mimi-seed/` map

> ⚠️ **Highest-risk doc, and a public repo.** This is a *map of file locations and their roles only* — it
> contains **no secret values** and must never gain any. The files it points to hold real tokens and private
> keys: **never commit them, never paste their contents into chat, code, logs, or issues.** They live in the
> user's home dir, outside the repo, and stay there.
>
> SSOT: `packages/mcp-server/src/auth/*`, `packages/mcp-server/src/appstore/auth.ts`, the
> `*/setup-cli.ts` flows. Runtime call order for fixing missing auth is in
> [`../agent-guide.md`](../agent-guide.md) §1–§2.

> This is the **file map** — where each credential lives and which code reads it. How a *user* **obtains** one
> (which vendor console, which role, what to download) is [`../credentials.md`](../credentials.md), and
> `mimi-seed setup` walks them through it.

## Credential files (locations & roles)

All under `~/.mimi-seed/` (legacy `~/.preseed/` is still read as a fallback):

| File (location) | Role | Written by |
|---|---|---|
| `tokens.json` | Google OAuth token — covers Firebase, AdMob, Play Developer API, IAM, BigQuery, GA4, Search Console, Google Ads | `mimi-seed-auth` (`auth/cli.ts`) |
| `appstore.json` | Primary App Store Connect API key, optional `vendorNumber`, and optional role-specific `reportsKey`; API keys are signed into short-lived JWTs at call time | `mimi-seed-appstore-auth` (`appstore/setup-cli.ts`) and the App Store credential helpers |
| `play-service-accounts/<packageName>.json` | **Per-package** Play service account — wins over the default | `mimi-seed-playstore-auth` / `playstore_register_service_account` |
| `play-service-account.json` | Default / legacy Play service account — fallback when no per-package match | same |
| `onestore.json` | Default ONE store IAP OAuth client (`clientId`, `clientSecret`, `environment`, `marketCode`, optional `packageName` / `legacyHost`). Access tokens are **never** stored | `mimi-seed-onestore-auth` / `mimi-seed auth onestore` |
| `onestore-apps/<clientId>.json` | **Per-app** ONE store IAP credentials — used when `clientId` is passed and this file exists; a broken per-app file does not fall back to `onestore.json` | same |
| `bigquery-service-account.json` | BigQuery SA — exempt from Workspace reauth (`invalid_rapt`); OAuth is the fallback | `mimi-seed-bigquery-auth` |
| `drive-service-account.json` | Drive SA — works in existing folders / shared drives shared with it (full `drive` scope, bounded by sharing). `MIMI_SEED_DRIVE_SA_JSON` (key JSON body) wins over the file; OAuth `drive.file` is the fallback and only sees files mimi-seed created | `mimi-seed-drive-auth` (`auth/drive-setup-cli.ts`) |
| `jenkins.json`, `ci.json` | Jenkins / GitHub-GitLab CI connection config | `jenkins_save_config` / `ci_save_config` |
| `social-publish/targets/<sha256>.json`, `social-publish/accounts/<sha256>.json` (+ `.lock/`) | **Not a credential** — `social_publish`'s at-most-once records. `targets/` holds one record per **post**: a platform + the account its profile resolves to + exactly what that platform receives (`targetKey`), states `sending` → `posted` / `failed` / `unknown`. `accounts/` holds a *pending* marker per **account** (platform + resolved account) from just before a publishing call until its outcome is known; an `unknown` outcome keeps it. One rule (`decide()`, a table in `crosspost/tools.ts`) decides: `posted` → skip (first: a skip needs no account, marker, or lock) unless `repost` names that record's `at`; a pending account blocks every other post to it, even edited content, until `resendUnknown` names that pending `at` (naming a repost's own marker resends that repost); otherwise none/`failed` → send. Approvals name one record by its `at` and stay valid until their action succeeds or ends unknown (the record then changes, so the same arguments no longer match); `markPosted` records a send a person found live as `posted` (with an `at` just past the marked one, so no approval in the same call still matches it) and clears its marker without sending; the marker half needs only the account, so a blocked plan still records it. An `at` must parse as a date or the record is unreadable. A repost never downgrades the `posted` record (the attempt lives on the account marker only), and a marker whose own send finished as `posted` or cleanly `failed` is ignored: matched by a random per-send `attempt` the settling record stores as `settledAttempt` (a marker from an earlier build, without one, falls back to a strictly newer record). Every `at` a send writes is later than the record and marker it replaces. A send replaces or clears only its own marker (compare-and-set on postKey + `at`). Known limit: if a call's lock goes stale mid-send (no heartbeat for 30 min, e.g. a long suspend) and another call takes it, the first call's outcome is not written over the second's marker; it is reported in the result for a person to check. Each publishing call reports when its publishing request starts: a failure before it is `failed`; after it, only a definite rejection (Meta or Google 4xx, a known TikTok failure) is `failed`, anything else `unknown`. The account `.lock/` (owner = pid plus a random per-acquisition token; refreshed every minute; re-confirmed before each publishing call) is taken only for accounts a call will send to; an overlapping call is refused as in progress. It is stale when its owner is gone, when it names this process's pid but this process does not hold it, or when unrefreshed for 30 min; it is replaced only under a `.break` directory after a re-check (a breaker is removed only by its creator; one left by a dead run is reported for a person to delete), and released only while it still names this process. An unreadable record blocks the call rather than reading as "never posted" | `crosspost/ledger.ts` |
| `jenkins-build-requests/<sha256>/receipt.json` | **Not a credential** — `jenkins_trigger_build`'s at-most-once dispatch record: the directory (0700) is the atomic `request_id` reservation, keyed by a hash of Jenkins URL + user + `request_id`; the receipt (`0600`) holds only an HMAC fingerprint of the payload, state, reservation time, queue id, and HTTP status — never parameters or the token. Never deleted automatically once a POST may have been sent ([[pitfalls]] §5). `jenkins-build-requests/.key` (`0600`) is the random per-install HMAC key, created on first use | `jenkins/builds.ts` |
| `market-watch/<country>-<appId>.json` | **Not a credential** — the `market_watch_app` / `market_save_baseline` baseline of a competitor app's public listing (description stored only as a hash and length) plus the newest review id seen. Written only by `market_save_baseline`; `market_watch_app` only compares and never moves it. A corrupt file fails the call instead of being overwritten | `market/tools.ts` |
| `telegram-approval/<botId>/` | **Not a credential** — shared state that lets every process on this computer use one Telegram approval bot: `owners/<id>.json` (which process asked; `done` once finished), `inbox/<id>.<update_id>.json` (one relayed button press per file, so a later press never overwrites an earlier one; HMAC-signed with a key derived from the bot token, so a file another program writes is ignored), `offset.json` (the shared `getUpdates` offset with the time it was saved; ignored after 72 h), `poller.json` (who is polling now). Atomic writes, `0600` / dir `0700` on POSIX; old entries are pruned. Processes share a bot only when they resolve the same folder (same OS user, same `MIMI_SEED_APPROVAL_STATE_DIR`). `MIMI_SEED_APPROVAL_STATE_DIR` moves it | `lib/telegram-relay.ts` (via `lib/telegram-approval.ts`) |
| `audit/tools-YYYY-MM.jsonl` | **Not a credential** — the tool execution log: one JSON line per write / destructive tool call on either server (time, server, tool, arguments with secret-looking keys masked by the registrar's approval-preview rule and long strings cut, outcome). Result bodies are never written. **Append-only** (`appendFileSync`, `0600`, dir `0700`) — never the atomic writer, because both servers and every session append to the same month file and a replace would drop each other's lines. `MIMI_SEED_AUDIT_DIR` moves it, `MIMI_SEED_AUDIT=off` turns it off; a failed write warns once on stderr and never fails the tool. Read by `mimi_seed_audit_log` | `lib/audit-log.ts` (via `lib/tool-registrar.ts`) |
| `facebook.json`, `instagram.json`, `threads.json` | Default/legacy Page or account access tokens for social post tools (written `0600`) | each domain's `*_save_config` |
| `social-profiles/<profile>.json` | Named Facebook/Instagram/Threads credentials. One file can hold all three; `.mimi-seed.json.socialProfiles` selects each platform independently | `facebook_save_config` / `instagram_save_config` / `threads_save_config`, or `mimi-seed auth <platform> --profile <id>` |
| `meta-apps.json` | The user's **own** Meta app for broker-free Facebook / Instagram / Threads browser login: per platform `{ appId, appSecret, redirectUri }` (written `0600`, only after a verified login). The `facebook` entry is also the app `debug_token` asks with (`facebook/token-inspect.ts`). Not per social profile: one app signs in several accounts | `social/meta-app-config.ts` (via `mimi-seed auth facebook` / `instagram` / `threads`) |
| `tiktok-business.json` | TikTok API for Business app secret + one-day access token + one-year refresh token (written `0600`) | `mimi-seed-tiktok-business-auth` / `mimi-seed auth tiktok` |
| `google-ads.json` | Google Ads developer token + customer id (note: **not** `googleads.json`) | `googleads_save_config` |
| `keys/<sa-localpart>-<keyId>.json` | Service-account keys minted by `iam_create_key` (`0600`). The tool returns the **path only**; `playstore_register_service_account` / `playstore_verify_service_account` (`serviceAccountJsonPath`) and `jenkins_upload_playstore_sa` (`service_account_json_path`) read files **inside this directory only** (realpath containment, `lib/path-containment.ts`), through the core reader — encrypted when encryption is on | `iam/key-files.ts` |
| `keystores/<app>-<timestamp>/upload.jks` + `signing.json` | Upload keystore and its alias / store / key passwords from `android_generate_keystore` (`0600`). The tool returns paths only; `jenkins_upload_keystore` (`keystore_path`) and `jenkins_create_credential` (`secret_file` + `secret_field`) read files inside `keystores/` only. `signing.json` is read through the core reader and encrypted when encryption is on; `upload.jks` always stays plaintext (Gradle reads it) | `android/keystore-store.ts` |
| `config.json` | CLI ↔ remote-MCP config (PAT prefix + endpoint) | `mimi-seed init` (`cli/src/config.ts`) |
| `credentials.json` | The Google **OAuth client** (`clientId` / `clientSecret`) that mints `tokens.json` — a bring-your-own client via `MIMI_SEED_GOOGLE_CLIENT_ID`/`_SECRET`, otherwise reused from disk or fetched from an explicitly configured console. Written `0600` | `auth/google-auth.ts:saveCredentials` |
| `settings.json` | **Not a credential** — user preference (`{ lang }`), deliberately separate so logout/re-auth never resets it. Read by both packages through the one rule in `core/src/lang.ts`; written only by the CLI (`cli/src/settings.ts`) | `mimi-seed lang` / the setup wizard's first prompt |

> Treat every file above as a secret. They are plaintext `0600` by default. Encryption at rest with an OS-held key
> is opt-in: `mimi-seed credentials mode keychain` ([`../credentials.md`](../credentials.md#encrypt-stored-credentials)); every reader understands both — see [`../design/credential-encryption.md`](../design/credential-encryption.md). A repo `.gitignore` should keep them out even if a user runs the CLI
> inside a project; the SDK itself never writes them into the repo tree.

## The four auth models

| Provider | Mechanism | Where in code |
|---|---|---|
| **Google** (Firebase / AdMob / Play / IAM / BigQuery / GA4 / GSC / Ads) | Default OAuth token in `tokens.json`, or isolated named grants in `google-profiles/<profile>.json`; `ensureFreshAccessToken()` refreshes the selected grant | `auth/google-auth.ts` |
| **Apple** (App Store Connect) | API key (`issuer-id`, `key-id`, `.p8` private key) → ES256 **JWT** minted per request with `jose`, short TTL | `appstore/auth.ts` |
| **Google Play releases** (write) | A **service-account JSON** (not the user OAuth token); per-package resolution below | `auth/playstore-auth.ts` |
| **Meta social posting** | Facebook: the user's own Meta app (Facebook Login → long-lived User token → the chosen Page's token, which has no expiry date); `connectFacebook` turns any User token into the Page token and saves only what `debug_token` reports (`expiresAt: null` = no expiry, absent = not checked). Instagram and Threads: browser OAuth, preferring an operator-managed HTTPS broker when `MIMI_SEED_WEB_BASE` is set, then the user's own Meta app, then manual token entry; both refresh in place (`instagram_refresh_token` for `IGAA…` tokens at least 24 h old, `threads_refresh_token`). Graph version: `lib/meta-graph.ts` ([[pitfalls]] §28) | `facebook/`, `instagram/`, `threads/`, `social/meta-direct-login.ts` |
| **TikTok Business Organic API** | Short-term access token renewed from a refresh token five minutes before expiry | `tiktok-business/auth.ts` |

- **Per-package Play SA wins over the default.** Different apps can use SAs from different GCP projects;
  `playstore_list_service_accounts` shows the mapping. Resolution: look up
  `play-service-accounts/<packageName>.json` first, else fall back to `play-service-account.json`.
  `<packageName>` is validated twice — by the zod schema on every tool (`lib/package-name.ts`) and again at the
  file boundary (`serviceAccountPathForPackage` asserts the resolved path stays inside `play-service-accounts/`),
  because `../tokens` once resolved to `tokens.json` ([[pitfalls]] §20).
- **Remote sync allowlist.** `mimi_seed_remote_sync_credentials` sends only packages that
  `listRegisteredServiceAccounts()` returns, refuses the whole batch on an unknown name, and requires an https
  endpoint (http only for loopback).
- **Project social-profile mapping wins over the legacy default.** If `.mimi-seed.json` declares
  `socialProfiles.facebook`, `.instagram`, or `.threads`, tools resolve only that profile and do not silently fall back to a
  different default account. An explicit MCP `profile` argument wins over the project mapping.
- **Instagram / Threads browser OAuth has two modes.** *Own app* (`social/meta-direct-login.ts`, the default without a
  broker): the secret lives in `meta-apps.json` and the CLI exchanges the code itself. The code arrives either on a
  loopback server (`http://localhost:<port>` redirect) or as a redirected URL the user pastes. Meta's dashboards
  reject or inconsistently accept plain-HTTP loopback redirects, so the HTTPS paste path is the default. Both paths check
  `state`, and the single-use code POST is never retried. *Broker*: with a configured broker, the `mimi-seed auth threads` flow sends the user through
  an HTTPS web broker that performs the authorize callback exchange. The operator owns its deployment, Threads App
  ID/secret, and registered HTTPS callback URL; the SDK does not claim to deploy that broker. `--manual-token` is the
  advanced fallback. OAuth validates the account and persists the actual returned expiry locally, including for a
  named `--profile`.
- The Play SA's **GCP project must have the Android Publisher API enabled**, or every `playstore_*` call returns
  `403` (this is *not* a permissions gap — see [[external-apis]] and [[pitfalls]]).
- **AI tools** (`generate_release_notes_from_commits`, `generate_review_reply`) and video storyboard generation
  read `ANTHROPIC_API_KEY` from the **environment**, not from `~/.mimi-seed/`.
- Video production uses optional environment credentials per capability: `YOUTUBE_API_KEY` for reference
  metadata research, `PEXELS_API_KEY` for stock search, `OPENAI_API_KEY` for generated images,
  `ELEVENLABS_API_KEY` for narration, and `FAL_KEY` for generated video clips (`video/narration.ts`,
  `video/clips.ts` — each key is sent only to its own API host). Rendering
  itself is local and needs FFmpeg on `PATH` or `MIMI_SEED_FFMPEG_PATH`.

## Domain-selective (incremental) Google OAuth

The Google OAuth login no longer forces the full scope list. The SSOT for the **auth-domain → scope**
mapping is `mcp-server/src/auth/scopes.ts` (`AUTH_DOMAINS`: `firebase`, `gcp`, `admob`, `playstore`,
`googleads`, `gsc`, `gsc_readonly`, `ga4`, `youtube`, `youtube_readonly`, `youtube_analytics`, `drive`) — least-privilege consent for the OAuth verification "minimum scopes" requirement:

- `mimi-seed-auth --domains ga4,googleads` (CLI) and `mimi_seed_auth_start(domains=[…])` (MCP) request only
  the selected domains' scopes; omitting the option requests everything (old behavior).
- Search Console reads accept either `gsc_readonly` or the existing `gsc` grant. Sitemap submission requires
  `gsc`. A request that includes both domains uses the broader Search Console scope once.
- The `youtube` domain unlocks video upload, processing/status reads, privacy changes, video management writes, and comment replies without introducing
  a second credential store.
- The `youtube_readonly` domain requests `youtube.readonly` for channel, video-list and comment reads.
- The `youtube_analytics` domain adds `youtube.readonly` and `yt-analytics.readonly` for Analytics
  reports. Channel and video-list reads also accept the existing publishing `youtube` grant; the
  analytics report requires `youtube_analytics`.
- Requests are sent with `include_granted_scopes=true`, so a re-login **adds** the new scopes on top of the
  existing grant instead of replacing it. `tokens.json` stores the cumulative granted `scope` string.
  That holds only for the **same** Google account: choosing a different account in the chooser replaces the
  grant, and its scopes are never unioned with the previous account's.
- Every login also requests the non-sensitive identity scopes (`IDENTITY_SCOPES` in `auth/scopes.ts`:
  `openid` + `userinfo.email`). They are not a domain and gate no tool — they exist so the grant records
  **which account** it belongs to (`accountEmail`, read from the `id_token`). Grants saved before this field
  existed are resolved once via tokeninfo by `resolveAccountEmail()` and then persisted. Status surfaces
  (`mimi_seed_status`, `mimi_seed_auth_status`, `mimi-seed-auth status`, the profile list) show it, because a
  grant from the wrong account otherwise looks exactly like a healthy one.
- `requireAuth(<scope>)` in `helpers.ts` pre-flights a tool's required scope against the stored grant and, on
  a miss, tells the user exactly which `--domains <id>` to add. Legacy tokens with no `scope` field are
  assumed to hold every pre-tracking scope so existing users
  are not forced into a pointless re-login.
- `cloud-platform` is isolated in the `gcp` domain because the IAM API offers no narrower scope; the
  `firebase` domain alone cannot create projects (Cloud Resource Manager) or enable services (Service
  Usage) — those tools pre-flight `cloud-platform` and point at `gcp`.
- The login binds the authorization code with **PKCE (S256)** on top of `state` (`createPkcePair()` in
  `auth/google-auth.ts`). An installed app's client secret is effectively public (anyone can fetch it at login),
  so without PKCE a code intercepted on the loopback callback (another local process grabbing the port first, a
  browser extension or history reading the redirect URL) could be exchanged for a refresh token. The verifier
  lives only in the logging-in process's memory. `oauth-pkce.test.ts` pins it — don't drop it when touching
  `startAuth`.

## Setup sub-CLIs

Each setup flow is both a `bin` in `mcp-server/package.json` and an entry in the `SUBCOMMANDS` map
([[architecture]]). Run them directly when a credential is missing:

```
npx -y @yoonion/mimi-seed-mcp mimi-seed-auth            # Google OAuth → tokens.json
npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth   # ASC API key → appstore.json
npx -y @yoonion/mimi-seed-mcp mimi-seed-playstore-auth  # Play service account
npx -y @yoonion/mimi-seed-mcp mimi-seed-bigquery-auth   # BigQuery auth
npx -y @yoonion/mimi-seed-mcp mimi-seed-drive-auth      # Google Drive service account
npx -y @yoonion/mimi-seed-mcp mimi-seed-social-auth     # Facebook / Instagram / Threads
npx -y @yoonion/mimi-seed-mcp mimi-seed-tiktok-business-auth # TikTok Business Organic API
```

The CLI also wraps Google login as `mimi-seed auth login` (`cli/src/auth.ts`). The MCP resource
`mimi-seed://auth/status` reports Google OAuth freshness as JSON; `mimi_seed_status` scans all services.

## Local to remote credential sync

`mimi_seed_remote_sync_credentials` bridges reusable local Store credentials into the remote HTTP MCP:

- Its default call is a preview and performs no network write.
- `confirm=true` uploads the App Store Connect key and per-package Play service-account JSON over the
  configured HTTPS MCP endpoint. The remote validates each credential against the provider before encrypted
  storage and never returns the secret material.
- `tokens.json` is deliberately excluded. A Google refresh token is bound to the local OAuth client and is not
  a portable remote credential. Remote Firebase, AdMob, and Android vitals therefore still require one Google
  platform-consent flow in the web console.
- The remote PAT and endpoint come from `config.json` or `MIMI_SEED_TOKEN` / `MIMI_SEED_WEB_BASE`.

Agents must preview first, explain the external secret storage, and obtain explicit user approval before a
second call with `confirm=true`.

## When writing auth code (do / don't)

- ✅ Resolve credentials through the existing helpers (`ensureFreshAccessToken`, the Play SA resolver, the ASC
  JWT minter). Don't re-read `~/.mimi-seed/*.json` ad hoc in a new tool.
- ✅ Treat App Store re-authentication as a merge: replacing the primary key must preserve an existing
  `vendorNumber` and role-specific `reportsKey`. Validate the candidate against Apple before saving it.
- ✅ **Write** through `#core/atomic-write.js` (`packages/core/src/atomic-write.ts`; `writeCredentialJson` for objects, `writeCredentialFile` for an
  already-serialized key). It writes a temp file, chmods it `0600`, then `rename(2)`s — so a reader sees the old
  content or the new one, never a half-written file, and the file is never briefly world-readable. `writeFileSync`
  truncates first: interrupt it (or let two processes overlap) and you get truncated JSON, which every reader in
  this codebase swallows as `null` — the user just sees an unexplained "not authenticated". That matters most for
  `tokens.json`, rewritten on every refresh (5-minute margin) by however many server instances and CLIs are
  running. `atomic-write.test.ts` enforces this and keeps the writer list complete. The CLI's own files
  (`config.json`, `ci.json`, `telemetry.json`) go through the same shared module, guarded by the CLI's own
  `atomic-write.test.ts`.
- ✅ **Read** failures stay `null` to the loaders (their contract is unchanged), but the places that tell the
  user something is wrong distinguish *missing* from *unreadable* through `lib/json-file.ts`: a `require…()`
  helper calls `assertCredentialFileReadable(path, fixHint)` before its "not configured" error — and so must any
  other entry point that turns a `null` into that error (the App Store header helpers `getAuthHeaders` /
  `getReportsAuthHeaders`, which most ASC calls go through, not `requireAppStoreCreds`; Drive's OAuth path;
  `jenkins_status`; `appstore_verify_credentials`). The Google token
  path reports `UNAUTHENTICATED` with the file and reason, and `mimi_seed_status` lists every unreadable
  `~/.mimi-seed/**/*.json` (top level + one folder down). The reason carries only a **location** — V8's
  `JSON.parse` message quotes the input, which in a credential file is a token or key fragment.
- ✅ Surface the **raw provider reason** on `401`/`403` via the friendly-error layer ([[external-apis]]).
- ❌ Never log, echo, return, or embed a token / key / `.p8` / SA JSON — not in tool output, not in error
  messages, not in tests. Tests use placeholder fixtures only.
- ❌ Never add real issuer/key IDs, SA emails (`*@*.iam.gserviceaccount.com`), or project IDs to docs or
  fixtures. Use placeholders: `<packageName>`, `com.example.app`, `<service-account>@<project>.iam.gserviceaccount.com`.

## Named Google / YouTube channels

`mimi_seed_auth_start({profile:"travel", domains:["youtube"], expectedChannelId:"UCxxxxxxxxxxxxxxxxxxxxxx"})`
starts an isolated login. Select the intended Google account **and personal/Brand channel** in Google's
consent flow. A channel ID alone cannot route `videos.insert`: normal uploads belong to the OAuth channel.
We verify `channels.list(mine=true)` before saving and again before uploading. Zero, multiple, or mismatched
channels fail closed. Do not silently switch to the default account.

Named grants live in `google-profiles/<profile>.json` (lowercase letters/digits/underscore/hyphen, 1–64 chars).
`auth/google-auth.ts` is the sole writer: OAuth client credentials, tokens, and verified channel metadata
commit together with `writeCredentialJson`. A denied/mismatched login leaves the old grant intact. Default
`tokens.json` / `credentials.json` and their legacy fallback remain for callers that omit `profile`; named
profiles never use that fallback. Fresh login scopes come from Google's response, never another account's
stored scope. Refresh preserves channel metadata and refuses a stale grant after profile replacement.
The one thing a profile *borrows* is the OAuth **client** at login start: `loginOAuthClient(profile)` uses the
profile's own saved client, else the default login's `credentials.json` client (same desktop app, another
account), else the environment variables. The client the login used is then saved into the profile. Tokens are never borrowed.

YouTube is connected through a named profile on purpose. `--domains youtube` on the *default* login replaces
`tokens.json` with whichever account signs in, so a channel owned by another Google account would silently
disconnect Play and Firebase. `mimi-seed auth social` and `mimi-seed setup` therefore use the `youtube` profile
(`mimi-seed auth login --profile youtube --domains youtube`). The CLI's YouTube detector and
`mimi_seed_status` (`youtubeUploadProfiles()`) count an upload grant on the default login or on any profile.

`mimi_seed_auth_status({profile:"travel"})` returns live channel verification, safe saved-profile metadata,
and the current server's latest login attempt status. A failed attempt can coexist with an older valid grant;
do not mistake that grant for a successful new login. No token/client secret appears in the profile list.

CLI equivalents (the main CLI forwards these arguments):

```sh
mimi-seed auth login --profile travel --domains youtube --channel UCxxxxxxxxxxxxxxxxxxxxxx
mimi-seed auth status --profile travel
mimi-seed auth logout --profile travel
```

For channel and video-list reads, select `youtube_readonly`. For Analytics reports, request `domains:["youtube_analytics"]` (or
`--domains youtube_analytics`). The optional `profile` and `expectedChannelId` select and verify the
channel without adding publishing scopes.

`youtube_upload_video` now **requires** `expectedChannelId` for both default and named logins; pass `profile`
to select the grant. Status and privacy tools accept the same profile. This intentional input-contract
change prevents accidental uploads to a previously authenticated account. Upload/status results include
channel identity. The channel check is not an upload and does not consume upload quota.

- Instagram browser login through a broker follows the same broker security boundary in `instagram/browser-login.ts`, using Instagram-specific routes and app credentials. The validated provider expiry is persisted by `instagram/setup.ts`; failure preserves the existing account.
