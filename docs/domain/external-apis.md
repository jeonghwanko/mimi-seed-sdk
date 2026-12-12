# External APIs & error translation

> What each domain actually talks to, and how raw provider errors become human-friendly messages. For the auth
> material behind these calls see [[auth-credentials]]; for the register→tools→client layering see
> [[architecture]].
>
> SSOT: `packages/mcp-server/package.json` (deps), `<domain>/tools.ts`, `src/lib/google-errors.ts`,
> `src/playstore/errors.ts`, `src/appstore/errors.ts`, `src/helpers.ts`.

## API clients by domain

| Domain | Talks to | Client |
|---|---|---|
| Firebase | Firebase Management API | `@googleapis/firebase` (via `googleapis-lite`) |
| AdMob | AdMob API | `@googleapis/admob` (via `googleapis-lite`) |
| Google Play | Android Publisher API (releases, listings, images, products) | `@googleapis/androidpublisher` (via `googleapis-lite`) + `@onesub/providers` for IAP/subscriptions |
| IAM | Cloud IAM (service accounts, keys, policy bindings) | `@googleapis/iam` (via `googleapis-lite`) |
| BigQuery | BigQuery API | `@googleapis/bigquery` (via `googleapis-lite`) |
| GA4 | GA4 Admin v1beta (속성/스트림), Admin v1alpha (BigQueryLink) + Data v1beta APIs | `@googleapis/analyticsadmin` + `@googleapis/analyticsdata` (via `googleapis-lite`) |
| Search Console | Search Console API | `@googleapis/searchconsole` (via `googleapis-lite`) |
| Naver Search Advisor | `naver/crawl.ts` fetches the page and `robots.txt` as Yeti. `naver/index-now.ts` verifies the site's key file before submitting URLs to `searchadvisor.naver.com/indexnow`. Sitemap/RSS submission and reports stay console-only. | Both use `fetchWithTimeout` and bounded reads in `naver/http-utils.ts`. Neither uses a `~/.mimi-seed/` credential. |
| App Store public data (`market_*`) | Public iTunes endpoints only: Search (`itunes.apple.com/search`), Lookup (`/lookup`), and the customer-reviews feed (`/<country>/rss/customerreviews/page=<n>/id=<appId>/sortby=mostrecent/json`, 50 per page, at most 10 pages). No App Store Connect call — other developers' apps are out of its reach. A one-entry feed comes back as an object, not an array. Google Play has no public equivalent, so it is not covered | `fetchWithTimeout`; no credential |
| Google Ads | Google Ads reporting | `googleapis` / REST per `googleads_save_config` |
| App Store Connect | ASC REST API | `fetch` + **`jose`** JWT (ES256, minted per request) |
| Facebook / Instagram / Threads | Meta Graph APIs | `fetch`; shared expiry/error recovery in `lib/meta-auth.ts` |
| TikTok Business | API for Business v1.3 Organic API (`/tt_user/*`, `/business/*`) | `fetchWithTimeout`; short-term token refresh + POST unknown-outcome audit |
| AI tools | Anthropic Messages API | `@anthropic-ai/sdk` (needs `ANTHROPIC_API_KEY`) |
| Video production | Anthropic storyboard + Pexels API + OpenAI Image API + ElevenLabs TTS (`video/narration.ts`) or the Windows built-in voice through Windows PowerShell's System.Speech (`video/windows-voice.ts`, no network) + fal queue API (`video/clips.ts`) + local FFmpeg/ffprobe | `@anthropic-ai/sdk` + `fetch` + `child_process` |

Dependency ranges live in `mcp-server/package.json` (the SSOT — read it rather than trusting a number here):
today the Google clients are individual `@googleapis/*` packages (see that file; `googleapis-common` ^9, Node 22+), `@modelcontextprotocol/sdk ^1.30`, `jose ^6`, `@onesub/providers ^0.5`,
`zod ^4`, `@anthropic-ai/sdk ^1`. With zod 4 the MCP SDK renders `inputSchema` through zod's
own JSON Schema output (input mode), so object schemas carry no `additionalProperties: false` — unknown
arguments are still stripped at parse time, as before — and repeated sub-schemas are inlined rather than `$ref`'d.
A zod major bump therefore changes `tools/list` for every client: diff its output before and after.

## YouTube upload settings

Only the standalone browser app calls YouTube for publishing. See `packages/youtube/public/youtube.js`.
[Studio upload defaults](https://support.google.com/youtube/answer/2660027) do not apply to API uploads.
The [video resource](https://developers.google.com/youtube/v3/docs/videos) distinguishes title/description
language from audio language, but does not expose per-video comment moderation preferences. Upload/status
results therefore require Studio verification of that preference; they never claim the filter is applied.
Missing audio language does not prove a no-speech selection. Users should verify language and moderation in YouTube Studio before publication.

## Auth gate before a call — `src/helpers.ts`

Tools resolve credentials through shared gates, not ad hoc file reads:

- `requireAuth(requiredScope?, profile?)` — ensures a fresh Google OAuth token (delegates to
  `ensureFreshAccessToken` in `auth/google-refresh.ts`, exported through `auth/google-auth.ts`).
- `requirePlayStoreAuth(packageName?)` / `requireServiceAccountJson(packageName?)` — resolve the **per-package**
  Play service account (falls back to the default). See [[auth-credentials]].
- `requireAppStoreCreds()` — loads ASC key material for the JWT minter.
- `PLAY_AUTH_HINT` / `APPSTORE_AUTH_HINT` — the exact "run this to fix it" text returned when auth is missing.

✅ New tools should call the matching `require*` gate first. ❌ Don't re-read `~/.mimi-seed/*.json` directly.

## Friendly-error translation (the layer that makes 403s readable)

Raw `googleapis` / ASC errors are opaque. Three translators turn them into actionable `Error`s — always wrap
outbound calls in them so the user sees *why*, not a stack trace:

| Function (file) | Use for |
|---|---|
| `friendlyGoogleError(e, caller?)` — `lib/google-errors.ts` | any `googleapis` call (Firebase, AdMob, IAM, BigQuery, GA4, GSC, Ads) |
| `friendlyPlayError(e, packageName?, caller?)` — `playstore/errors.ts` | Play Developer API calls — adds Play-specific reasons (app state, policy, draft-app track) on top of the Google one |
| `friendlyAppStoreError(status, body)` — `appstore/errors.ts` | ASC REST responses |
| `metaApiError(platform, status, message, code?)` — `lib/meta-auth.ts` | Meta token expiry/revocation and safe recovery commands |

Supporting helpers in `lib/google-errors.ts`: `extractHttpStatus(e)`, `rawMessage(e)`, `googleErrorDetail(e)`
(pulls the nested Google reason), `authReauthMessage(text)` (detects expired-token text → re-auth hint),
`callerLine(caller)`, `apiDisabledMessage(text)`, and `withCause(err, cause)`.

### Every 403 names who made the call

A `403` that doesn't say *which* principal was denied can't be diagnosed. The `wrapDomain` translators for Play,
Firebase, and GA4 read the caller from the auth object the call actually used (`args[0]`) — never by re-running
credential resolution, so the two can't drift: `describeAuthCaller(auth)` (`lib/auth-caller.ts`) gives the
service-account email or the OAuth sign-in, and `describePlayCaller(auth, packageName)` (`playstore/caller.ts`)
adds which SA file it came from. The case this exists for: a newly added app has no
`play-service-accounts/<packageName>.json`, so `requirePlayStoreAuth` silently falls back to the **default** SA
— registered for some other app and not invited to this one. The message now says so and names the email.
A disabled API (`SERVICE_DISABLED` / `accessNotConfigured`) also arrives as `403`; both translators check it
first (Play with a narrower pattern — a bare "is disabled" is app/product state there).

### Why `friendlyPlayError` carries the raw reason — the `403` trap

Every `playstore_*` write resolves the **same** credential (`requirePlayStoreAuth`). So if
`playstore_upload_image` succeeds but `playstore_update_listing` returns `403`, the account permissions are
fine — the cause is app state / policy / an operation-specific restriction. `friendlyPlayError` surfaces that
**raw Google reason** instead of implying a missing grant. Do not "fix" it by changing permissions. Full
write-up in [[pitfalls]] and [`../agent-guide.md`](../agent-guide.md) §6.

## Every outbound call goes through `lib/http.ts`

Node's `fetch` has **no default response timeout**. Over stdio that is not a slow call, it is a dead session:
the tool never returns and the MCP client has no way to cancel it. So there is exactly one entry point —
`fetchWithTimeout(input, init?, timeoutMs?)` — and `http-timeout.test.ts` rejects a raw `fetch(` anywhere in
`src/` outside that file. The CLI has its own smaller copy (`cli/src/lib/http.ts`: timeout only, no retry — a
human is watching, and the CI pollers already count consecutive errors) with its own guard of the same name.

- `HTTP_TIMEOUT_MS` (60s) — the default; JSON/metadata calls.
- `HTTP_TRANSFER_TIMEOUT_MS` (10m) — byte transfers. The signal stays armed while the body streams, so a 60s
  cap would sever a large screenshot/preview upload or stock-asset download mid-flight. Pass it explicitly.

A caller-supplied `init.signal` wins (the wrapper never overrides someone else's cancellation, and disables
retry). Timeouts are re-thrown as an actionable message carrying `host + pathname` only — **never the query
string**, because Meta Graph calls put `access_token=` there and an error string ends up in agent transcripts.

### Retry policy — the idempotency split is the whole point

Play, ASC, and Meta all return 429 and transient 5xx during normal operation. Retrying blindly is worse than
not retrying, so the rule splits on what a repeat request can do:

| Failure | GET/HEAD/PUT/DELETE | POST |
|---|---|---|
| **429** | retry | **retry** — the rate limiter rejects *before* handling, so no duplicate is created |
| 5xx · 408 · 425 | retry | **no** — the server may have already applied it; a repeat creates a second version / product / review submission |
| fast network error (ECONNRESET, DNS) | retry | **no** — you cannot know whether the request arrived |
| **timeout** | **no** | **no** — see the budget below |
| any other 4xx | no | no |

`Retry-After` (seconds or HTTP-date) wins over the exponential backoff, clamped to 20s at the top and **250ms
at the bottom**. The floor matters: `Retry-After: 0` is legal, and obeying it literally means firing the next
request with no delay at a server that just said it is rate-limiting you — and a zero wait advances no wall
clock, so the total budget below stops holding. Bodies that cannot be replayed (streams) disable
retry, because re-sending a consumed stream silently posts an empty request. Chunked uploads are `PUT`, so they
get the retry that matters most: a transient blip mid-upload no longer strands a half-uploaded asset.

**Total time budget = `timeoutMs + 30s`, and a timeout is never retried.** This is not a detail — v0.15.0
shipped without it and turned the transfer ceiling from 10 minutes into 30 (600s × 3 attempts), which is exactly
the hang this module exists to prevent. Retrying is cheap when the failure comes back fast (429/5xx) and
ruinous when the failure *is* "we already waited the whole budget". The last attempt's timeout is shrunk to
whatever budget remains, so the ceiling holds even against a server that answers slowly every time.

When testing a failure path, use `withoutBackoff()` from `__tests__/helpers.ts` and give the mock a **factory**
(`mockImplementation(() => res)`, not `mockResolvedValue(res)`) — retries receive a fresh response each attempt,
and a shared `Response` has its body consumed by the first attempt.

`googleapis`-based domains don't use this — they go through the Google client, which carries its own timeouts.

TikTok Organic publishing follows the POST side of this table. `/business/video/publish/` receives a verified
HTTPS `video_url`; a network failure or timeout may occur after TikTok accepted it. `tiktok-business/api.ts`
marks that outcome unknown, as it does for a server error or unreadable publish response.
`post-validation.ts` inspects the local file and `post-plan.ts` checks the saved request, hash and expiry.
`posting.ts` uses `posting-store.ts` to atomically reserve the account + content hash and write an audit
record before the POST. The reservation remains in place for pending, published, or unknown outcomes.
`publish-status.ts` matches the connected account and publish ID. An unrecognized status leaves the audit
state unchanged, and a published record stays published. Reconcile through
`tiktok_business_get_publish_status` or the owned account before retrying.

For fal clip generation, `video/clip-plan.ts` checks previous jobs and duplicates within a batch.
`video/clips.ts` writes the job through `clip-jobs.ts` before sending the POST once. A timeout, 5xx or lost
response leaves the job `pending`. A definite rejection marks it failed. Both ElevenLabs and fal calls use
`redirect: 'error'` so a key never follows a redirect, and fal status/result calls go only to the
`https://queue.fal.run` URLs fal returned. fal reports a failed or cancelled request as `COMPLETED` plus `error`,
and keeps results only minutes to an hour. `clip-status.ts` saves generation completion before retrieving
the result and saves the output URL before `clip-download.ts` downloads it without the API key. A delivery
failure after successful generation still blocks duplicate submission unless the user requests a resubmission.

## App Store public data

`market/tools.ts` coordinates the watch operation. `market/apps.ts` matches the requested app or bundle ID
in the lookup response. `market/reviews.ts` reads and deduplicates review pages. Both use `market/client.ts`.
`market/baseline.ts` validates the stored country and app ID and compares snapshots. An unreadable review
page prevents saving a new baseline so the next check can still report missed reviews.

## Google Ads reporting compatibility

`googleads/tools.ts` owns both MCP reports and the read-only `report:googleads` package script.
Run the script with two ISO dates after building the MCP package; it reuses `requireAuth` and
`requireConfig`, never a copied token or a second REST implementation. Output is JSON; failures exit nonzero.
An already-running MCP process must be restarted to load rebuilt code. Updating source or disk files
alone does not prove that an existing client is fixed; smoke-test the actual calling path.

- Search requests send `query` and optional `pageToken`, **not `pageSize`**. Google controls page size.
- Follow every `nextPageToken`. Cost reports have no GAQL `LIMIT` and include removed campaigns;
  the active campaign inventory is a separate, intentionally filtered view.
- Repeated cursors and malformed success payloads fail rather than returning partial totals. Invalid
  numeric metrics fail rather than turning into JSON null or zero. Actual cost micros must be safe integers;
  average cost metrics may contain fractional micros. Omitted zero-valued protobuf scalars remain valid.
- Campaign inventory queries use `start_date_time` / `end_date_time`, retaining date-only output aliases.
- `googleads/errors.ts` preserves nested provider codes, field violations and request IDs, redacts current
  credentials, and never echoes non-JSON proxy bodies. A successful accessible-customers call does not
  validate report queries. Do not recommend reauthentication merely because Search returns HTTP 400.
- `cost_micros` is divided by one million into the account currency; campaign reports include currency and
  account time zone. Historical `cpi` / UAC `installs` output names represent conversions unless conversion
  action settings independently establish that they are installs. They are not cohort D7 ROAS.
- Both MCP report responses and the script include the shared `REPORT_METRIC_NOTE`; prefer the additive
  `conversions` and `costPerConversion` fields to historical install/CPI aliases.
- Guard: `src/__tests__/googleads.test.ts` covers request bodies, pagination, long-range totals, removed
  campaigns, dates, supported campaign fields, partial failure, provider diagnostics and secret redaction;
  `googleads-reports.test.ts` pins report parsing, micros conversion (fractional cost micros rejected, fractional
  CPC / CPA micros allowed), malformed-response rejection and the accessible-customers shape, and
  `googleads-mcp.test.ts` runs config + tools end to end against a temp home.

Provider references: [pagination](https://developers.google.com/google-ads/api/docs/reporting/paging),
[release notes](https://developers.google.com/google-ads/api/docs/release-notes).

## Store product creation outcomes

Store catalog writes are owned by `@onesub/providers`. The register handlers use
`src/lib/store-create-result.ts` to distinguish durable product creation from completed price or
activation setup. Apple `priceError` is shown verbatim with the created IDs; a missing price marks
the MCP result `isError` and tells the caller to repair the existing product, not repeat creation.
The same rule applies to subscription and one-time product creation. Undefined nearest-price
results must never replace the actual API failure reason.

Google subscription results may include `active` and `activationError`. Only `active: true`
confirms activation; older provider versions without this field require a status lookup. Failed
activation preserves the product ID and is reported as an incomplete operation. Provider API fixes
must be released upstream and installed before rebuilding/restarting the MCP process; changing
Mimi Seed's output formatting alone does not change an installed provider's request payloads.

Regression coverage: `src/__tests__/store-create-result.test.ts` exercises partial results through
both the formatter and actual in-memory MCP tool calls without real store writes.

## Store review retries

Play `withEdit` serializes operations for the same package in one MCP process, from edit creation through
commit or edit cleanup. A lookup can invalidate another edit because it opens an edit of its own. Operations
from another process or Play Console can still invalidate an active edit.
[Google Play concurrency considerations](https://developers.google.com/android-publisher/concurrency-considerations)

Play `submitRelease` and `promoteRelease` replace the target track's release list with the selected
release on `completed`, including when that version already exists as a draft. Keeping the previous
completed release alongside it makes Google reject the edit. Non-completed updates preserve other
releases. Both paths return `changesNotSentForReview`; a committed edit with this flag still needs
review submission in Play Console and must not be reported as queued for review.

App Store version submission and cancellation run through `appstore/review-submission.ts`. Keep
`review-preview.ts` read-only. Before a change, `review-discovery.ts` checks version relationships
and rejects incomplete lists. Cancellation requires one waiting submission linked to the requested
version. During recovery, read all unresolved items before detaching any. `review-items.ts` owns item
reads and writes. Reuse an existing version attachment on retry. Product submissions use their
own endpoints in `review-product-submission.ts`.

App Store release status and review previews request related data with the version. Match included
resources to that version's linkage before using them. Read the same version's relationship endpoints
when the included response omits a resource or a localization page. Follow localization pages on the
same endpoint and verify the linked localization IDs before rendering a review preview.
After a phased-release change, verify the linked resource and its reported state before reporting success.
[Read App Store version information](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_)

## Security note (public repo)

Error messages may include provider reasons — make sure they never echo **credential values, tokens, `.p8`
contents, or SA JSON**. Translate the *reason*, not the secret. Tests use placeholder fixtures
(`appstore/errors.ts` exposes a `__testing` hook for exactly this) — never paste real API responses that embed
identifiers.
