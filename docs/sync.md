# Manage mobile settings and store assets in Git

[한국어](sync.ko.md)

## Set up a project

Create `mimi-sync.json` in the game root. Keep only the targets you use. Replace example IDs with the exact app, locale, version and stream. Run from that directory. Use a private repository for project data. Keep credentials in [local credential storage](credentials.md).

```json
{
  "targets": [
    { "id": "play-ko", "service": "playstore", "packageName": "com.example.app", "locale": "ko-KR", "images": ["icon", "featureGraphic", "phoneScreenshots"] },
    { "id": "ios-ko", "service": "appstore", "appId": "123456789", "version": "1.0.0", "locale": "ko", "images": ["APP_IPHONE_67"] },
    { "id": "ads-android", "service": "admob", "accountId": "pub-123", "appId": "ca-app-pub-123~456" },
    { "id": "firebase-ios", "service": "firebase", "projectId": "my-app-prod", "appId": "1:123:ios:abc" },
    { "id": "analytics-ios", "service": "ga4", "propertyId": "123", "streamId": "456" }
  ]
}
```

Each lowercase ID owns one folder. Use a new ID for a new version or target. Each resource may appear once per configuration. Separate locales can use separate IDs. Omit `images` to manage text alone. AdMob, Firebase and GA4 targets accept an optional local Google `profile`. Play uses project account bindings or existing Play authentication. Apple uses App Store Connect credentials.

## Review a change

```sh
mimi-seed sync pull
# Edit fields in mimi-sync/play-ko/state.json, then review the changes.
mimi-seed sync diff
mimi-seed sync apply --approve <sha256> --yes
```

Use the digest from the latest preview. Run `mimi-seed sync --help` for target selection and overwrite options. Apply without approval previews only. Commit the config, current snapshots and images together after checking the result. Previous versions live in Git history. No command commits or pushes to Git.

## What can change

| Target | Editable content | Boundary |
|---|---|---|
| Play | Title, short and full descriptions, selected image groups | Appending keeps existing images. Changing an existing image replaces its group inside a Play edit. The number cannot shrink. Committing may send changes for review. Avoid concurrent Play edits, including reads. |
| App Store | Name, subtitle, description, keywords, promotional text, update text and added screenshots | Requires an editable iOS version for writes. App info is shared across versions. Existing screenshots cannot be reordered or replaced. Downloaded images are Apple renditions. |
| AdMob | Append a request to `createUnits` | Existing units, rewards and app names are observed. Creation needs beta API access. |
| Firebase | App display name | Existing active Android or iOS app only. The credential configuration is never exported. |
| GA4 | Stream display name | Single stream in the selected property. Other games in the same property stay outside the snapshot. |

For a rewarded unit, add this object to the array. A verified creation clears the request.

```json
{"displayName":"Energy","adFormat":"REWARDED","rewardSettings":{"unitType":"Energy","unitAmount":"5"}}
```

Keep `base`, `target` and `observed` intact. To add an image, add the next filename to the corresponding array in `images` and place it beside `state.json`, for example `phoneScreenshots-01.png`. Use sequential two-digit numbers and PNG or JPG. Keep unrelated files outside managed folders. The [target schema](../packages/mcp-server/src/sync/model.ts) defines supported groups.

## Recovery

Pull, approved apply and Play reads use a project lock. If you see `sync_in_progress`, wait for the other command to finish. After an interrupted process, confirm that no sync is running in this checkout before removing the empty `mimi-sync/.lock` directory. The lock does not cover other checkouts or machines.

Sync rejects incomplete Apple screenshot lists. After an upload or AdMob creation it checks the returned ID against a fresh read. If verification fails, check the console before retrying to avoid duplicate creations.

The commands emit JSON. A blocked preview exits with 2. Invalid input or a failed operation exits with 1. Save your edits separately before refreshing a stale snapshot. Pull protects local changes by default. Forced refresh discards managed edits. A changed target needs a fresh folder.

Apply verifies the plan against current local and remote content before writes and reads each target again afterward. Multiple services and Apple calls have no shared rollback. On failure check `completed`, the failed target and a fresh diff before retrying. Apple processing can delay verification. Confirm the new screenshot in App Store Connect before refreshing. Store release notes and build selection remain in the [deployment workflow](user-guide/deploy.md).
