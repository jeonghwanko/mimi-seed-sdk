# @yoonion/mimi-seed-youtube

[한국어](README.ko.md)

```sh
npx @yoonion/mimi-seed-youtube
```

Standalone local YouTube app with Korean and English interfaces. Requires Node.js 22+ and a modern browser. From the repository root run `npm start --prefix packages/youtube`. To install from source run `npm install -g ./packages/youtube`, then `mimi-seed-youtube`. Use `--no-open` to print the URL only or `--port=47832` to change ports. Stop with Ctrl+C.

The app starts in Korean for Korean browser locales and English otherwise. Switch between **한국어** and **English** in the header without reloading or reconnecting. The browser saves only your language preference for this local origin when storage is available. This setting leaves draft text and video language metadata unchanged. Google sign-in and native browser controls may follow their own language settings.

## Connect for the first time

These steps cover a personal installation. The Cloud project administrator and YouTube channel owner can be different Google accounts.

1. **Identify the owner.** In the [YouTube account switcher](https://www.youtube.com/channel_switcher), find the Google account that owns your channel. For a brand channel, check the channel name and handle.
2. **Choose a project.** [Create a dedicated Google Cloud project](https://console.cloud.google.com/projectcreate) or select the existing project for this app. Verify the account and project on each page. Keep credentials separate from other apps.
3. **Enable APIs.** Turn on [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com). Enable [YouTube Analytics API](https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com) only for reports.
4. **Register the test user.** In [Google Auth Platform](https://console.cloud.google.com/auth/overview), select Get started and enter the app name, support email and contact information. For personal testing, select External and keep the app in Testing. In [Audience](https://console.cloud.google.com/auth/audience) → Test users → Add users, save the **channel owner's Google email** and confirm it appears in the list.
5. **Create a web client.** In the app, select **Connect channel → First connection? Set up Google Cloud → Copy origin** to copy the origin. In [Clients](https://console.cloud.google.com/auth/clients) → Create client → **Web application**, paste it into Authorized JavaScript origins. The default is `http://127.0.0.1:47831`. Register any custom port as its own origin. Leave redirect URIs empty.
6. **Connect.** Paste only the web client ID in the app. Read access is the default. Publishing and replying require management access, which also grants deletion privileges. Select **Connect with Google**, then choose the owner account and the intended brand channel. Review the app identity and requested permissions before consenting. Check the connected channel in the header.

Keep downloaded credentials outside your repository in a private folder. Never enter the JSON file or client secret in this app.

## Troubleshoot sign-in

| Symptom | What to check |
|---|---|
| `origin_mismatch` or invalid client | Check the Web application type and copy the exact origin again. `localhost` and `127.0.0.1` are different origins. |
| Access blocked or `access_denied` | Verify the selected email is a test user in the same project. Request declined permissions again only if needed. |
| Signed in but no channel | Check the owner email in YouTube’s account switcher and reconnect. Select the matching brand channel when prompted. |
| Disabled API or blocked popup | Enable the required API in the same project and allow time for propagation. Allow popups only for the local origin if blocked. |

## Visibility and verification

The [November 2, 2026 YouTube revision](https://developers.google.com/youtube/data/revision_history) removed the blanket private-only restriction for API uploads from unverified projects. This app still defaults to **private**. Anyone can watch a public video even with subscriber notifications off. After processing, verify the saved visibility in **My videos → Check status**.

[OAuth verification requirements](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) are separate. Personal use and development or testing may qualify for exceptions. Per-user client IDs do not automatically exempt a public distribution. Follow [YouTube developer policies](https://developers.google.com/youtube/terms/developer-policies) and never split projects to circumvent verification or quota limits.

## Videos and drafts

1. Select a video (MP4, MOV or WebM), optional JPEG/PNG thumbnail and optional metadata.json. Choose audience, synthetic content, visibility and notification settings. Review the channel, file, text and time before approving. Thumbnail changes, edits, schedules and replies each need separate approval. Check processing and visibility in **My videos** before retrying any uncertain result. Uploads use a single multipart request without automatic retries or resume.
2. Search, channel reports and comment threads stay in the browser. Use the library to edit videos or reply. A schedule uses YouTube’s own publishing service.

```json
{"schemaVersion":1,"title":"Example","description":"Draft","tags":["example"]}
```

An optional `suggestedPublishAt` ISO timestamp only suggests a time. Import resets visibility to private. File names never grant filesystem access. The loopback server serves static assets only. Google Identity Services loads in the browser. The app calls Google directly and keeps the token in memory without sharing SDK credentials. Disconnect or reload to end the local session. [Revoke access at Google](https://myaccount.google.com/connections). Downloaded drafts stay on your computer. No MCP, external publishing API or background worker is provided.

[YouTube Terms](https://www.youtube.com/t/terms) · [Google Privacy Policy](https://policies.google.com/privacy)
