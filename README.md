<p align="center">
  <img src="hero.svg" width="900" alt="Mimi Seed — Your app launch & ops, handled." />
</p>

<p align="center">
  <a href="https://mimi-seed.oddbout.com/en/"><strong>🌐 Project overview</strong></a> &nbsp;·&nbsp;
  <a href="#try-release-doctor-first--no-account-or-store-key">🌱 Try Release Doctor</a> &nbsp;·&nbsp;
  <a href="https://www.npmjs.com/package/@yoonion/mimi-seed-mcp">📦 npm</a> &nbsp;·&nbsp;
  <a href="README.ko.md">🇰🇷 한국어</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/mimi-seed"><img src="https://img.shields.io/npm/v/mimi-seed?label=mimi-seed&color=F59E0B" /></a>
  <a href="https://www.npmjs.com/package/@yoonion/mimi-seed-mcp"><img src="https://img.shields.io/npm/v/%40yoonion%2Fmimi-seed-mcp?label=%40yoonion%2Fmimi-seed-mcp&color=F59E0B" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm--NC--1.0.0-blue" /></a>
</p>

---

<p align="center">
  <a href="https://youtu.be/Q0pFAnTo3Yg"><img src="https://i.ytimg.com/vi/Q0pFAnTo3Yg/maxresdefault.jpg" width="480" alt="Mimi Seed introduction video thumbnail" /></a>
  <br />
  <a href="https://youtu.be/Q0pFAnTo3Yg">▶ Watch the 1-minute intro on YouTube</a>
</p>

## From a code change to a customer reply

Mimi Seed uses **what actually shipped in a version** to guide release, marketing and support work. For example, trace a sign-in fix from its commit to the build that contains it. That version gives the team a common reference for the update announcement, store listing and reply to the customer who reported the issue.

1. **Build.** Trigger an existing Jenkins, GitHub Actions or GitLab CI job and check its result.
2. **Match the release.** Match the Git tag and commits to a build number, then distribute that build through a Google Play track or iOS TestFlight.
3. **Update the stores.** Use that version’s commits and release record to draft update news, refresh store images and prepare the review submission.
4. **Create the campaign.** Turn the user-visible changes into promotional copy and video material.
5. **Publish and support.** Post the announcement to Facebook, Instagram, Threads and TikTok in one approved call, which never posts the same thing twice unless you ask for a repost. When drafting a store review reply, check the reported issue against the version containing the fix.

Run `npm start --prefix packages/youtube` at the repository root to use the [standalone YouTube app](packages/youtube/README.md). Select files and approve each action in your browser.

```
"Is my app ready to ship?"
→ Readiness Score 87/100 · 2 blockers: missing 6.9" screenshots, What's New empty

"Write release notes from commits since the last tag, Korean and English, and push to Play Store"
→ 3 tones (concise / detailed / marketing) × 2 locales generated · Apply now?

"Reply to this 1-star review with an empathetic tone"
→ Draft ready · Review before posting?

"Add an Android app to Firebase and download google-services.json"
→ App created · Add SHA-1 fingerprint?
```

---

## Try Release Doctor first — no account or store key

[Target API](docs/guides/google-play-target-api-checker.md) · [Billing](docs/guides/google-play-billing-checker.md) · [Expo](docs/guides/expo-release-readiness.md) · [Unity](docs/guides/unity-google-play-compliance.md) · [Screenshots](docs/guides/app-store-screenshot-checker.md) · [React Native](docs/guides/react-native-pre-release-checklist.md)

After the first report, [add CI checks and a status badge](docs/user-guide/release-doctor-ci.md).
Optional CLI and local MCP usage measurement is off by default. See `mimi-seed telemetry --help` and the
[measurement guide](docs/growth/measurement.md).

Run this inside an Expo, React Native, Android, iOS, or Unity repository:

```bash
npx mimi-seed check --local
```

Release Doctor inspects deterministic repository evidence before asking you to connect anything. The first
release checks cover app identifiers, Android Target API requirements, Google Play Billing support dates, the App Store
Connect Xcode / SDK upload minimum (from Xcode versions pinned in CI, fastlane, Codemagic, or `eas.json`), and legacy
Firebase Cloud Messaging API usage (`fcm/send`, Instance ID, pre-14.5 `firebase-admin` topic calls).
The checker is bundled in the CLI, so it does not install the full MCP package or call the network during the
repository-only scan. Every policy finding includes its evidence file, a suggested action, and the official source. Use
`--fail-on-blocker` in CI, `--json` for machine-readable output, or `--path apps/mobile` in a monorepo.

If no Mimi Seed account is connected, a plain `npx mimi-seed check` automatically takes this local path. After
you connect stores, the same command adds remote listing, screenshot, uploaded-build, and submission-state
checks. A local pass is intentionally not presented as a guarantee of store approval.

Testing an app for a noncommercial purpose? Join the
[10-minute Release Doctor pilot](docs/user-guide/release-doctor-pilot.md). Share redacted finding codes and
timing only—never credentials, private source, absolute paths, or raw JSON.

---

## 30-Second Setup

Three steps: **1 Install → 2 Connect → 3 Verify**. This page is the short version — for the complete
**account setup → CI build → release check → store deploy → social announcement** journey, follow the
[Mimi Seed User Guide](docs/user-guide/README.md).

> **Three things that trip every first install:**
> 1. The local MCP server requires **Node 22+**.
> 2. Open a **new session** after installing an MCP server or plugin (and after package updates) — tools only appear in fresh sessions.
> 3. In Claude Code the 150+ tool schemas load lazily; if a first call fails with `InputValidationError`, tell Claude: *"load the mimi-seed tools with ToolSearch first"* ([agent guide](docs/agent-guide.md)).
>
> More → [troubleshooting](docs/troubleshooting.md).

### 1 · Install — pick where Mimi Seed runs

Pick by what you want to do (they can also be installed side by side):

| You want to… | Install |
|---|---|
| **Write to stores** — apply release notes, upload screenshots, submit for review, manage Firebase / AdMob / IAM (everything in the demo above) | **Local MCP** ↓ (recommended) |
| **Hack on it** — run unpublished code from a git checkout | `git clone … && npm run setup` → [Run from source](docs/from-source.md) |

**Local MCP — recommended** (store-write automation · Google OAuth · runs on your machine, Node 22+)

Claude Code — **plugin install (recommended)**: bundles the MCP server **plus the skills** that auto-handle deferred tool loading (trap #3) and auth recovery. One fresh session after install is still needed (trap #2):

```text
/plugin marketplace add jeonghwanko/mimi-seed-sdk
/plugin install mimi-seed@yoonion
```

Codex — **plugin install (recommended)**: installs the Codex marketplace plus the same skill bundle.

```bash
codex plugin marketplace add jeonghwanko/mimi-seed-sdk
codex plugin add mimi-seed@yoonion
```

Or register the bare MCP server without skills:

```bash
# Claude Code
claude mcp add mimi-seed-local -- npx -y @yoonion/mimi-seed-mcp@latest
```

Codex (`~/.codex/config.toml`; plugin install registers this automatically):

```toml
[mcp_servers.mimi-seed-local]
command = "npx"
args = ["-y", "@yoonion/mimi-seed-mcp@latest"]
enabled = true
```

**Social posting** (Facebook · Instagram · Threads · TikTok · cross-post) is a separate server in the same package —
register it only if you post ([social guide](docs/user-guide/social.md#0-register-the-social-server)):

```bash
claude mcp add mimi-seed-social -s user -- npx -y @yoonion/mimi-seed-mcp@latest mimi-seed-social-mcp
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "mimi-seed-local": {
      "command": "npx",
      "args": ["-y", "@yoonion/mimi-seed-mcp@latest"]
    }
  }
}
```

The public web console has closed. For a new Google sign-in, [configure your own OAuth client](docs/troubleshooting.md#config-fetch-failed).

### 2 · Connect your project and accounts

To scaffold project files without console sign-in, [install from source](docs/from-source.md) and run `mimi-seed init --local` in the app directory.

```bash
cd <your-app>
npx mimi-seed setup   # accounts: one guided wizard for stores · CI · social
```

You don't need every account on day one — most people need **two or three**. One Google sign-in covers Firebase, AdMob, Play, Google Ads, Search Console, GA4, IAM, and BigQuery; the same wizard also connects App Store Connect, a Play service account, Jenkins, GitHub/GitLab CI, and Facebook / Instagram / Threads whenever you need them → [What do you actually need?](docs/credentials.md#what-you-need)

On first run `setup` asks for your language (Enter keeps your system locale: Korean for a Korean locale, otherwise English), then shows what's connected, asks only about what isn't, and skips anything you've already done (so you can quit and resume). At each step press `?` to see exactly where to get that token — the full reference is [docs/credentials.md](docs/credentials.md). Connect every posting channel (Facebook, Instagram, Threads, TikTok) in one pass with `npx mimi-seed auth social`, or just the three Meta platforms with `npx mimi-seed auth meta`; switch language with `mimi-seed lang en` / `mimi-seed lang ko` (or `MIMI_SEED_LANG=en` for one command).

#### App Store Connect: connect once, update safely

```bash
npx mimi-seed auth appstore
# Without the CLI:
npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth
```

The wizard asks for the Issuer ID, Key ID, `.p8` path, and an optional Vendor Number. It calls Apple before
saving a new API key; a rejected key leaves the previous working configuration untouched. On an existing
connection, the first prompt has three deliberate paths:

- `N` or Enter: exit without changing anything.
- `y`: replace the primary API key. The saved Vendor Number and a separate reports key are preserved.
- `v`: update only the Vendor Number without re-entering the API key.

Use **App Manager** for metadata and release work, **Admin** when creating Analytics report requests, and
**Admin / Finance / Sales and Reports** for sales reports. Find the digits-only Vendor Number under the Legal
Entity Name at the upper left of App Store Connect **Reports**. See the
[credential reference](docs/credentials.md#app-store-connect) for the complete permission matrix.

Using the bare MCP server without the CLI? The Google sign-in alone is:

```bash
# First-time auth (opens browser)
npx -y @yoonion/mimi-seed-mcp mimi-seed-auth
```

> ⚠️ **Google says "access_denied" / "unverified app"?** The OAuth app is in testing mode — only registered test users can sign in, and retrying will never work until you're added. Full recovery → [troubleshooting](docs/troubleshooting.md#user-denied).

### 3 · Verify, then ask your agent

```bash
npx mimi-seed doctor   # every credential + the exact fix command for anything missing
```

Open a **new** Claude Code / Codex session (trap #2 above) and ask:

> *"Is my app ready to ship?"* — plugin installs can also run `/mimi-seed:getting-started` for a guided first tour. (The slash prefix follows your server name — a bare registration exposes it as `/mimi-seed-local:getting-started`; the Remote MCP has no prompts.)

### Optional Godot mobile builds

[Follow the setup guide](docs/user-guide/godot-mobile.md) for signing credentials, version numbers and safe retries.

For a standard Godot 4.5+ project at the repository root, run `mimi-seed init --local --godot-actions 4.6.2` with your exact stable editor version. C# projects are unsupported. Review the [manual workflow](packages/cli/templates/godot.yml), configure the signing secrets and app identifiers in its header, and commit it to the default branch. Only trusted maintainers should be able to change the workflow or code that runs with signing keys.

Choose **Actions → Godot mobile → Run workflow** or use an authenticated GitHub CLI (`gh`) from the project root. Both Codex and Claude Code can run these commands.

```sh
mimi-seed build doctor --upload
mimi-seed build --platform all
mimi-seed build --platform android --upload
mimi-seed build --platform ios --upload
```

The doctor checks workflow contents and repository secret names. Build requests return a run link when available. Verify completion in Actions and download signed AAB/IPA artifacts within three days. Uploads require explicit selection and target Play internal testing or TestFlight processing. Set `BUILD_NUMBER_BASE` to the highest existing build number before the first upload. Check store status before retrying a failed upload. A new dispatch increments the run number. For a custom workflow, keep the template's dispatch inputs and declare the required secret names in its four `# mimi-seed:` header lines. See `mimi-seed build --help`.

### CLI quick reference

| Command | What it does |
|---------|--------------|
| `mimi-seed init` | Connect project (issue PAT + auto-register apps) |
| `mimi-seed build` | Check or dispatch a manual mobile build with optional test uploads |
| `mimi-seed setup` | **Connect every account, guided** — shows what's missing, tells you where each token comes from |
| `mimi-seed lang` | CLI output language (`ko` / `en`) |
| `mimi-seed status` | Connection status + app list |
| `mimi-seed auth` | Individual credentials — `login` / `appstore` / `playstore` / `jenkins` / `ci` / … |
| `mimi-seed firebase` | Firebase apps — create, download config, link GA4 |
| `mimi-seed admob` | AdMob accounts, apps, ad units — list and create |
| `mimi-seed ga4` | GA4 properties and data streams — list and create |
| `mimi-seed doctor` | Diagnose environment (token · Git · apps · CI) |
| `mimi-seed check` | Pre-release readiness check (score + blockers) |
| `mimi-seed notes` | AI release notes (git log → 3 tones → multi-locale → apply) |
| `mimi-seed review` | AI review-reply draft + post to Play Store |
| `mimi-seed sync` | [Manage store listings, images and mobile settings in Git](docs/sync.md) |
| `mimi-seed deploy` | Full deploy pipeline (CI build → release notes → store) |
| `mimi-seed mcp` | Claude Code / Codex MCP registration — print or write the config |
| `mimi-seed restart` | Restart a registered MCP server process |
| `mimi-seed logout` | Remove local config |

---

## What Can It Do?

### Launch Readiness Check

Automatically scans your Play Store and App Store listings before release.

```
"What's missing before I can ship?"
```

- Listing completeness (title, description, keywords)
- Screenshot device coverage
- Build availability (internal track / TestFlight)
- Privacy policy, What's New

---

### AI Release Notes

git commits → user-friendly release notes → push to stores.

```
"Write release notes from commits since v2.1.0 in Korean and English, then apply to Play Store"
```

- 3 tones: concise / detailed / marketing
- Multiple locales in one shot (ko · en-US · ja · zh-TW …)
- Generate → review → apply in one flow

---

### AI Review Replies

```
"Reply to this 2-star review with a professional tone"
```

Tones: `friendly` · `professional` · `empathetic` · `brief`  
Post with `playstore_reply_review` after review — the first call (without `confirm`) returns a dry-run preview; the reply is published only when you call again with `confirm: true`.

> AI-generated replies are drafts. Always review before posting.

---

### Screenshot Spec Validation

Validate local files against store requirements before uploading.

```
"Do these screenshots meet the iPhone 6.9-inch spec?"
```

iOS: `APP_IPHONE_69` · `APP_IPHONE_67` · `APP_IPAD_PRO_3GEN_129`  
Android: `phoneScreenshots` · `sevenInchScreenshots` · `featureGraphic`

---

### Firebase & AdMob Automation

```
"Add Android and iOS apps to my-app project and download both config files"
"Create a banner ad unit"
"What's today's AdMob revenue?"
```

---

### Service Account End-to-End

Need a service account JSON for Play Store receipt verification on your server?

```
"Create a play-verifier service account in my-project and issue a JSON key"
```

Creates IAM account → issues key → walks you through Play Console permissions.

---

### Deploy

[Use existing CI and store credentials](docs/user-guide/deploy.md) to manage notes and images by version. The team console is optional.

```bash
npx mimi-seed deploy --local --ci jenkins --version-code 142 --dry-run
npx mimi-seed deploy --platform ios --release 1.2.0 --skip-build  # preview store assets
```

Supply a build number directly or via versioned assets. Setting `release.versionCode` in `.mimi-seed.json` lets deploy bump the number in git,
push it, and pass it to CI as `VERSION_CODE` ([Build and CI](docs/user-guide/build-ci.md#let-deploy-own-the-build-number)).

Works with **Jenkins · GitHub Actions · GitLab CI** (auto-detected, or force with `--ci`).

---

### Team-Shared BigQuery (Remote MCP)

This workflow requires a team-operated console. Set `MIMI_SEED_WEB_BASE` to its HTTPS origin in the shell before running the registration command below.

Give a whole team read-only BigQuery access (GA4 export analysis, etc.) with **one shared
service account** — no per-machine key files, and immune to the Google Workspace OAuth
reauth policy (`invalid_rapt`) that breaks personal tokens.

A workspace **owner/admin** registers the service account once (encrypted, workspace-scoped):

```
"Register a BigQuery service account for the workspace"
→ register_integration(provider="bigquery", key="serviceAccountJson", value=<SA key JSON>)
→ register_integration(provider="bigquery", key="projectId",          value="my-gcp-project")
```

Then every workspace member (invite them at `/workspace/members`, they issue a PAT at
`/workspace/api-tokens`) connects the **Remote MCP** and queries with no local key:

```bash
claude mcp add --transport http mimi-seed "${MIMI_SEED_WEB_BASE}/api/mcp" \
  --header "Authorization: Bearer <PAT>"
```

```
"List BigQuery datasets"                       # bigquery_list_datasets
"Run: SELECT COUNT(*) FROM `proj.ga4.events_*` WHERE ..."   # bigquery_run_query (SELECT/WITH only)
```

Members can **use** the SA for read-only queries but **cannot read the key back** (no tool
returns stored secret values), and write statements are blocked. Recommended IAM on the SA:
`roles/bigquery.jobUser` + `roles/bigquery.dataViewer`.

> The Local MCP also has `bigquery_*` tools, but those authenticate with **your own**
> `~/.mimi-seed` key/OAuth — the *shared* SA lives on the **Remote** endpoint.

---

### Project Manifest — per-teammate setup guidance

Drop a **`.mimi-seed.json`** at your repo root declaring the services the project needs.
`mimi_seed_status` (MCP) and `mimi-seed doctor` (CLI) read it and tell each teammate exactly
**what they're missing + the precise setup command** — instead of a generic scan.

```json
{
  "project": "my-app",
  "socialProfiles": {
    "instagram": "my-app",
    "threads": "my-app"
  },
  "services": {
    "oauth":     { "required": true },
    "bigquery":  { "required": true, "projectId": "my-gcp-project", "dataset": "analytics_123",
                   "workspaceProvider": "bigquery" },
    "playstore": { "required": true, "packageName": "com.example.app" },
    "appstore":  { "required": true, "keyId": "ABC123", "issuerId": "..." },
    "jenkins":   { "required": false, "url": "https://jenkins.example.io" }
  }
}
```

`socialProfiles` selects named local credentials from
`~/.mimi-seed/social-profiles/<profile>.json`. A profile file may hold both `instagram` and `threads`
credentials, and different projects can map either platform to a different profile. When no mapping is present,
the legacy `~/.mimi-seed/instagram.json` and `threads.json` files remain the defaults. Create or refresh a named
profile with `mimi-seed auth instagram --profile my-app` and `mimi-seed auth threads --profile my-app`.

A teammate who clones the repo just runs `mimi-seed doctor` (or asks the agent "what am I
missing?") and follows the ❌ items. `bigquery` reports honestly whether a service account
**or** OAuth fallback is present.

---

## Slash Commands (MCP Prompts)

Available in any MCP client (Claude Code, Codex, etc.) as native slash commands:

| Command | What it does |
|---------|--------------|
| `/mimi-seed:getting-started` | First-run onboarding — connection scan → capability tour → first read-only action |
| `/mimi-seed:deploy` | Check blockers → generate release notes → apply to stores |
| `/mimi-seed:health` | Auth status + launch readiness summary |
| `/mimi-seed:review-inbox` | Fetch unanswered reviews → draft AI replies |

Plus MCP resources: `mimi-seed://auth/status` (token state) · `mimi-seed://agent/guide` (the full [agent guide](docs/agent-guide.md), served over MCP) · `mimi-seed://tools/catalog` (every tool by domain, with the credential each domain needs).

---

## Skills & Agent Guide

Bundled skills (auto-loaded by the Claude Code / Codex plugin from [`skills/`](skills/)):

| Skill | Use it for |
|-------|-----------|
| `mimi-seed` | General entry — status → readiness → release notes → store apply |
| `mimi-seed-onboarding` | First run — install check → what can it do → minimal credentials → first safe action |
| `playstore-publish` | Play Store listing, images, release notes, track promote |
| `onestore-console` | APK upload, listing edits, pre-registration and review submission through a signed-in ONEconsole browser |
| `appstore-publish` | App Store Connect What's New + screenshots |
| `deploy` | End-to-end: CI build → blocker check → notes → apply |
| `video-create-publish` | Story/Shorts production → typography and crop review → render validation → manual YouTube handoff |
| [`game-intro-short`](skills/game-intro-short/SKILL.md) | Game Shorts from real gameplay, with verified results and language-matched footage, captions, and narration |
| `mimi-seed-install` | Install & register from a git checkout — contributors / unpublished code |
| `mimi-seed-update` | Update to the latest server / skills / CLI — and verify the *running* version |

Building an agent on top of Mimi Seed? Read **[`docs/agent-guide.md`](docs/agent-guide.md)** —
how tools load (the deferred-tool / `ToolSearch select:` pattern), the right call order,
auth model, and which actions are irreversible.

Contributing to the SDK? The **domain ontology** in [`docs/domain/`](docs/domain/) maps the architecture, the
full tool catalog, the auth/credential model, and known pitfalls — start at
[`docs/domain/_index.md`](docs/domain/_index.md).

---

<!-- generated:readme-tools-heading:start — from tool-manifest.json + scripts/docs-spec.mjs; edit those, then npm run plugin:sync -->
## Local MCP Tool List (150+ tools · 28 domains)
<!-- generated:readme-tools-heading:end -->

> These run via the **Local MCP** — Google OAuth on your machine. The Remote MCP exposes a smaller read/diagnostic subset plus App Store IAP review-note/review-screenshot writes. Always-current catalog: [`docs/domain/tool-catalog.md`](docs/domain/tool-catalog.md). Every tool carries MCP annotations (read-only / destructive / open-world), and destructive tools (submit, delete, public posts, …) return a dry-run preview unless called with `confirm: true`.

<!-- generated:readme-tools-table:start — from tool-manifest.json + scripts/docs-spec.mjs; edit those, then npm run plugin:sync -->
| Domain | Count | Key Tools |
|--------|-------|-----------|
| **App Store Connect** | 64 | `appstore_submit_for_review` · `appstore_get_weekly_insight` · `appstore_update_product_review_note` · `appstore_upload_product_review_screenshot` |
| **Google Play** | 41 | `playstore_submit_release` · `playstore_promote_release` · `playstore_replace_images` · `playstore_reply_review` · `playstore_verify_service_account` |
| **ONE store** | 14 | `onestore_verify_credentials` · `onestore_get_purchase` · `onestore_acknowledge_purchase` · `onestore_list_voided_purchases` |
| **Firebase** | 21 | `firebase_create_project` · `firebase_get_remote_config_overview` · `firebase_get_android_config` · `firebase_create_ios_app` |
| **AdMob** | 7 | `admob_list_apps` · `admob_create_ad_unit` · `admob_get_today_earnings` · `admob_get_report` |
| **CI (GitHub Actions / GitLab)** | 6 | `ci_trigger_build` · `ci_get_build_status` · `ci_list_workflows` · `ci_cancel_build` |
| **Jenkins (credentials + jobs + builds)** | 13 | `jenkins_create_credential` · `jenkins_upload_keystore` · `jenkins_create_job` · `jenkins_update_job` · `jenkins_trigger_build` |
| **GA4** | 8 | `ga4_create_property` · `ga4_create_data_stream` · `ga4_plan_bigquery_link` · `ga4_create_bigquery_link` · `ga4_run_report` |
| **Search Console** | 6 | `gsc_inspect_url` · `gsc_search_analytics` · `gsc_submit_sitemap` |
| **Naver Search Advisor** | 2 | `naver_check_page` · `naver_indexnow_submit` |
| **App Store public data (competitors)** | 5 | `market_search_apps` · `market_lookup_app` · `market_list_reviews` · `market_watch_app` · `market_save_baseline` |
| **Google Ads** | 6 | `googleads_list_campaigns` · `googleads_get_uac_report` · `googleads_get_campaign_report` |
| **Facebook** | 6 | `facebook_post_photo` · `facebook_post_multi_photo` · `facebook_list_pages` |
| **Google Cloud IAM** | 5 | `iam_create_service_account` · `iam_create_key` · `iam_add_iam_policy_binding` |
| **BigQuery** | 5 | `bigquery_run_query` · `bigquery_list_datasets` · `bigquery_get_table_schema` |
| **Mimi Game** | 3 | `game_get_player` · `game_send_mail` · `game_grant_reward` |
| **Google Drive** | 8 | `drive_upload_file` · `drive_update_file_content` · `drive_create_folder` · `drive_list_files` |
| **GCP Billing** | 4 | `gcp_get_billing_info` · `gcp_list_billing_projects` · `gcp_list_budgets` · `gcp_create_budget` |
| **Threads** | 7 | `threads_post` · `threads_post_video` · `threads_post_carousel` · `threads_refresh_token` |
| **TikTok Business** | 7 | `tiktok_business_plan_video_post` · `tiktok_business_publish_video` · `tiktok_business_get_publish_status` |
| **Cross-post** | 1 | `social_publish` |
| **Social status** | 1 | `social_status` |
| **Checks / Risk** | 5 | `playstore_check_submission_risks` · `appstore_check_submission_risks` · `android_check_billing_compliance` · `screenshot_validate` · `release_status` |
| **Instagram** | 5 | `instagram_post_image` · `instagram_post_carousel` · `instagram_save_config` |
| **Android signing** | 3 | `android_signing_setup` · `android_generate_keystore` · `jenkins_upload_playstore_sa` |
| **Auth** | 5 | `mimi_seed_status` · `mimi_seed_auth_start` · `mimi_seed_auth_status` · `mimi_seed_remote_sync_credentials` |
| **AI** | 2 | `generate_release_notes_from_commits` · `generate_review_reply` |
| **Video production** | 15 | `video_plan_from_story` · `video_render` |
<!-- generated:readme-tools-table:end -->

Full catalog → [`docs/domain/tool-catalog.md`](docs/domain/tool-catalog.md) · source → [packages/mcp-server](packages/mcp-server)

---

## CI/CD Integration

Auto-generate and apply release notes on tag push:

```yaml
- name: Generate and apply release notes
  env:
    MIMI_SEED_WEB_BASE: ${{ vars.MIMI_SEED_WEB_BASE }}
    MIMI_SEED_TOKEN: ${{ secrets.MIMI_SEED_TOKEN }}
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
  run: |
    npx mimi-seed notes --apply --no-interactive --locale ko,en-US
    npx mimi-seed check --fail-on-blocker
```

Issue the PAT from your team-operated console and set the `MIMI_SEED_WEB_BASE` repository variable to its HTTPS origin.

---

## Packages

| Package | Description |
|---------|-------------|
| [`mimi-seed`](packages/cli) | CLI — `npx mimi-seed init` to connect your project |
| [`@yoonion/mimi-seed-mcp`](packages/mcp-server) | Local MCP — 150+ tools via Google OAuth |

The MCP package depends on the 16 `@googleapis/*` clients it actually calls, loaded on first use — not the `googleapis` meta-package. `@anthropic-ai/sdk` is an optional dependency of both packages and is loaded only for AI release notes, review replies, and video storyboards. A default `npm install` still includes the SDK.

For a slimmer non-AI install (`mimi-seed check`, `--version`, and MCP tools that do not call Anthropic):

```bash
npm install mimi-seed --omit=optional
npm install @yoonion/mimi-seed-mcp --omit=optional
```

Measured production install sizes (`npm install --omit=dev` of the packed tarball): CLI about 33 MB default, about 0.9 MB with `--omit=optional`; MCP about 99 MB default, about 68 MB with `--omit=optional` (the Google clients remain).

To enable AI after a slim install, run `npm install --include=optional` in the same project and set `ANTHROPIC_API_KEY`.

---

## Environment Variables

| Variable | Description |
|----------|-------------|
| `MIMI_SEED_TOKEN` | PAT for CLI / CI headless mode |
| `MIMI_SEED_WEB_BASE` | HTTPS origin of your team-operated console for remote workflows |
| `ANTHROPIC_API_KEY` | Enable AI release notes and review replies (optional) |
| `PEXELS_API_KEY` | Licensed stock-video search for `video_search_stock_assets` (optional) |
| `OPENAI_API_KEY` | Generated scene images for `video_generate_image` (optional) |
| `ELEVENLABS_API_KEY` | Narration for `video_generate_narration` (optional) |
| `FAL_KEY` | Generated video clips for `video_generate_clip` (optional) |
| `MIMI_SEED_FFMPEG_PATH`<br>`MIMI_SEED_FFPROBE_PATH` | Optional absolute executable paths when FFmpeg/ffprobe are not on `PATH` |
| `MIMI_SEED_LANG` | Force CLI output language (`ko` / `en`) — wins over `~/.mimi-seed/settings.json`; with neither set, a Korean system locale gets Korean and any other locale English |
| `MIMI_SEED_TOOLSETS`<br>`MIMI_SEED_TOOLSETS_EXCLUDE` | Local MCP only: expose just these tool domains (comma-separated domain keys such as `playstore,appstore`, or groups `store` · `google` · `search` · `media` · `build` · `all`). Unset = every domain. Each server filters its own domains (the social server: `facebook` · `instagram` · `threads` · `tiktok` · `crosspost`). `auth` and `checks` are always on; unknown keys are ignored with a warning. Keeps tool lists small in clients without lazy tool loading ([agent guide](docs/agent-guide.md#server-configuration--limiting-the-tool-surface-mimi_seed_toolsets)) |
| `MIMI_SEED_APPROVAL` | Local MCP only: how a confirmed write is approved. `auto` (default) opens an approval dialog in clients that support MCP elicitation and otherwise runs on the agent's `confirm`; `required` refuses in clients without the dialog (any unrecognized value counts as `required`); `telegram` asks the user on Telegram instead of a dialog, for bots and headless agents (`MIMI_SEED_APPROVAL_TELEGRAM_*`); `off` never asks (unattended runs only) ([team security](docs/user-guide/team-security.md#approving-agent-actions)) |
| `MIMI_SEED_GOOGLE_CLIENT_ID`<br>`MIMI_SEED_GOOGLE_CLIENT_SECRET` | Desktop app OAuth client for first sign-in. Subsequent logins can reuse the saved client. ([troubleshooting](docs/troubleshooting.md#config-fetch-failed)) |

---

## Legacy Compatibility

Data from the Preseed era (`~/.preseed/`) is picked up automatically — no re-auth needed.

- Reads `~/.preseed/tokens.json` and `~/.preseed/appstore.json` if present
- Still honors `PRESEED_GOOGLE_CLIENT_ID` / `PRESEED_GOOGLE_CLIENT_SECRET`

New data is written to `~/.mimi-seed/`.

---

## License

[PolyForm Noncommercial License 1.0.0](LICENSE) — noncommercial use only.

Commercial licensing: [turbo08@gmail.com](mailto:turbo08@gmail.com)

[Required Notice](LICENSE)
