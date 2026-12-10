# Godot mobile builds and test uploads

[한국어](godot-mobile.ko.md) · [Build and CI](build-ci.md)

Create a signed Android App Bundle (AAB) on Linux or an iOS package (IPA) on macOS using GitHub-hosted runners. The default workflow runs on manual requests only. Uploads are off by default. Enabling them sends builds to Google Play internal testing or App Store Connect for TestFlight processing. Production release, App Review submission and TestFlight group assignment remain separate steps.

## 1. Generate the workflow once

Use Node.js 22+, a GitHub repository with Actions enabled, and a standard Godot 4.5+ project with `project.godot` at the repository root. C# projects are unsupported. Hosted minutes and artifact storage may incur charges. For CLI dispatch, install GitHub CLI, run `gh auth login` and check the target with `gh repo view`. The account needs permission to read repository secret names and run workflows.

Run from the repository root in a terminal, Codex or Claude Code. Replace the example with your exact stable editor version.

```sh
npx mimi-seed@latest init --local --godot-actions 4.6.2
```

This also performs normal local initialization. Omitting the Godot option leaves workflows alone. Review `.github/workflows/mimi-seed-godot.yml` and merge it into the default branch. Repeating setup preserves an identical file and stops on a different file. Review differences before updating an existing workflow. Protect the default branch and limit who can change code that runs with signing credentials.

## 2. Configure the selected platforms

In **Settings → Secrets and variables → Actions**, use **Variables** for identifiers and **Secrets** for credentials. Use repository-level secrets. Encode each binary file or Apple private key as single-line base64. Keep keys, passwords and config files out of Git and logs.

| Target | Variables | Build secrets | Additional upload secrets |
|---|---|---|---|
| Android | `ANDROID_PACKAGE_NAME`, optional `ANDROID_PRESET` | `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEY_ALIAS`, `ANDROID_KEYSTORE_PASSWORD` | `PLAY_SERVICE_ACCOUNT_JSON` containing the raw service account JSON |
| iOS | `IOS_BUNDLE_ID`, `IOS_TEAM_ID`, optional `IOS_PRESET` | `IOS_P12_BASE64`, `IOS_P12_PASSWORD`, `IOS_PROFILE_BASE64` | `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_BASE64` for an App Store Connect team API key |

- The runner uses identifiers from the selected export preset when variables are absent. Supply real identifiers if missing or using placeholders. Set the exact preset name when a platform has several presets. With no preset, the runner creates one for that build. Local presets stay intact.
- Android requires the app's upload keystore with matching key and store passwords. For uploads, use the registered package name and grant the service account testing release access in Play Console.
- iOS requires an Apple Distribution certificate with its private key in a password-protected P12 and the matching App Store provisioning profile. Use an App Store Connect app and API key with upload access.
- Before the first upload, set the repository variable `BUILD_NUMBER_BASE` to the highest existing build number across the selected apps, or zero for new apps. The template adds the workflow run number on uploads. Configure the user-visible version separately in Godot.

## 3. Check, build and optionally upload

Choose **Actions → Godot mobile → Run workflow** on the default branch. Select `android`, `ios` or `both` and leave **UPLOAD** unchecked for a build only. Alternatively, choose one CLI command at a time.

| Goal | Command |
|---|---|
| Check Android signing secret names | `npx mimi-seed@latest build doctor --platform android` |
| Check both platforms including upload secrets | `npx mimi-seed@latest build doctor --upload` |
| Build both without uploading | `npx mimi-seed@latest build --platform all` |
| Upload Android to internal testing | `npx mimi-seed@latest build --platform android --upload` |
| Send iOS to TestFlight | `npx mimi-seed@latest build --platform ios --upload` |

The doctor compares the local workflow with the default branch and checks secret names. Actual signing and store permissions are verified during execution. A dispatch uses the default branch, excluding uncommitted edits. Open the run link or the Actions tab to check each job. Download `godot-android` or `godot-ios` within three days. For uploads, verify the release in Play Console or wait for Apple processing and check TestFlight before inviting testers.

## 4. Recover or customize

If dispatch times out, check Actions for the same commit before sending another request. If only one platform failed, check store acceptance first and retry only that platform. A rerun keeps its run number. A fresh dispatch uses a new number. Cancelling a run cannot recall an accepted upload.

For native plugins, external assets or custom signing steps, adapt the generated workflow in your project. Keep the manual `PLATFORM` and boolean `UPLOAD` inputs, with uploads disabled by default. Keep the four `# mimi-seed:` header lines and update their space-separated repository secret names for each platform and operation. Use `npx mimi-seed@latest build --help` to select a custom workflow filename. Review its destinations before requesting an upload.
