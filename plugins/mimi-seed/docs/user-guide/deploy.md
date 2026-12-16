# End-to-End Deploy

## Use existing CI and store credentials without a team console

Run from the app root. In local mode this machine calls existing CI. The Jenkins job handles Godot export, signing and upload to internal testing or TestFlight. Verify it uses `VERSION_CODE` and targets test distribution. Keep existing Jenkins settings.

1. Connect store keys with `mimi-seed setup --only playstore,appstore`. Generate a draft from commits with `mimi-seed notes --no-interactive`.
2. Add a version under the existing `versions` in `docs/releases.json`. Include notes, images or both per store. Prepare PNG/JPEG files inside the project. Use the numeric App Store Connect app ID for iOS. Process one locale per platform at a time.

```json
{
  "versions": {
    "1.2.0": {
      "android": "Improved loading times.",
      "ios": "Improved loading times.",
      "stores": {
        "android": {
          "packageName": "com.example.game", "locale": "en-US", "versionCode": 142,
          "images": [{ "type": "phoneScreenshots", "file": "art/play.png" }]
        },
        "ios": {
          "appId": "123456789", "locale": "en-US", "versionCode": 143,
          "images": [{ "type": "APP_IPHONE_69", "file": "art/ios.png" }]
        }
      }
    }
  }
}
```

3. Check the job, branch and build number in these plans. Replace `--dry-run` with `--yes` **only when approving that build and test upload**. A configured [Git version bump](build-ci.md) commits and pushes the requested build number. Skip this step for builds already uploaded by Jenkins.

```bash
mimi-seed deploy --local --ci jenkins --platform android --release 1.2.0 --dry-run
mimi-seed deploy --local --ci jenkins --platform ios --release 1.2.0 --dry-run
```

4. Verify the build on Play internal testing. For iOS attach the processed build to an editable App Store version. These commands query the stores and preview notes and images without starting CI.

```bash
mimi-seed deploy --platform android --release 1.2.0 --skip-build
mimi-seed deploy --platform ios --release 1.2.0 --skip-build
```

5. Check the app, locale, text and files. Run the printed command **only for the approved platform**. Preview again after changes. Existing screenshots are preserved. **Play images affect the shared listing beyond internal testing**. iOS updates App Store What's New. TestFlight tester notes are separate. An iOS failure can leave partial updates. Check the store and remove successful files before retrying. Production promotion and App Review submission are separate.

## Optional team console deployment

An existing project link or remote app ID selects the console flow below. Use `--local` to ignore links. See `mimi-seed deploy --help` for options.

```text
CI build → resolve build number → readiness → release notes → store apply/promote
```

## Before you start

- Register the app with `mimi-seed init`
- Connect credentials for the target store
- If using CI, complete [Build and CI](build-ci.md)
- Run `mimi-seed check` and provider-specific risk checks
- Know the Android versionCode or iOS build number, or let deploy bump it in git through `release.versionCode`
  in `.mimi-seed.json` ([Build and CI](build-ci.md#let-deploy-own-the-build-number))
- Resolve unpublished Console edits

## 1. Always start with dry-run

Android with a build:

```bash
npx mimi-seed deploy \
  --platform android \
  --ci github \
  --workflow deploy.yml \
  --ref main \
  --version-code 142 \
  --dry-run
```

If the build already exists:

```bash
npx mimi-seed deploy \
  --platform android \
  --skip-build \
  --version-code 142 \
  --dry-run
```

Run iOS separately with `--platform ios`.

## 2. Commit range and language

Specify the release-note range to avoid unrelated commits.

```bash
npx mimi-seed deploy \
  --platform android \
  --skip-build \
  --version-code 142 \
  --from v2.3.0 \
  --to HEAD \
  --language ko-KR \
  --dry-run
```

AI release notes require `ANTHROPIC_API_KEY`. You can generate and inspect only the notes with `mimi-seed notes`.

## 3. Run for real

After reviewing the dry-run, target app, versionCode/build, track or review target, and release notes, remove
`--dry-run`.

```bash
npx mimi-seed deploy \
  --platform android \
  --skip-build \
  --version-code 142 \
  --from v2.3.0 \
  --to HEAD \
  --language ko-KR
```

An interactive terminal asks before production/review work. `--yes` skips that confirmation and belongs only in
automation with a prior human review. Non-interactive jobs must enforce dry-run and gates earlier instead of
expecting a prompt.

## 4. Full CLI deploy versus detailed MCP tools

- CLI `deploy`: run the opinionated end-to-end pipeline
- Play/App Store skills: control a specific promotion, screenshot replacement, or TestFlight build attachment
- `mimi-seed notes`: generate notes only, optionally applying with `--apply`
- `mimi-seed check`: run Remote readiness independently

If the full pipeline is not the right shape, use the stepwise tools in [Store operations](stores.md).

## 5. Verify completion

- Confirm the successful build and artifact in CI
- Inspect the Play edit/track/release state
- Inspect the App Store version, attached build, and review state
- Verify applied release notes for every locale
- Check whether review started and whether staged rollout matches the intended percentage
- Monitor until the version is actually available to users

A successful deploy log does not mean store approval or full public availability.

## Resume after failure

- Build failed: fix and rerun CI; continue with `--skip-build` once a good build exists
- Unknown versionCode: read it from CI/store and pass it explicitly
- Readiness blocker: fix and rerun `mimi-seed check`
- Store API rejection: rerun provider risk checks and use [Troubleshooting](../troubleshooting.md)
- Partial success: read current store state first and do not repeat already-applied steps
