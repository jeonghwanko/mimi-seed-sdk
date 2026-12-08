# @yoonion/mimi-seed-youtube

[한국어](README.ko.md)

```sh
npx @yoonion/mimi-seed-youtube
```

Standalone local YouTube app with a Korean interface. Requires Node.js 22+ and a modern browser. From the repository root run `npm start --prefix packages/youtube`. To install from source run `npm install -g ./packages/youtube`, then `mimi-seed-youtube`. Use `--no-open` to print the URL only or `--port=47832` to change ports. Stop with Ctrl+C.

1. Use a separate Google Cloud project. Enable YouTube Data API v3 and optionally YouTube Analytics API. Configure the OAuth consent screen and add your account as a test user when in testing mode.
2. Create a **Web application** OAuth client with the exact authorized JavaScript origin `http://127.0.0.1:47831` (adjust for a custom port). Under **채널 연결** enter only the client ID. Never enter a secret. Select read access, management for publishing and replies, or optional analytics. Verify the selected channel.
3. Select a video (MP4, MOV or WebM), optional JPEG/PNG thumbnail and optional metadata.json. Choose audience, synthetic content, visibility and notification settings. Review the channel, file, text and time before approving. Thumbnail changes, edits, schedules and replies each need separate approval. Check processing and visibility in **내 동영상** before retrying any uncertain result. Uploads use a single multipart request without automatic retries or resume. [Unaudited projects may be restricted to private uploads](https://developers.google.com/youtube/v3/docs/videos/insert).
4. Search, channel reports and comment threads stay in the browser. Use the library to edit videos or reply. A schedule uses YouTube’s own publishing service.

```json
{"schemaVersion":1,"title":"Example","description":"Draft","tags":["example"]}
```

An optional `suggestedPublishAt` ISO timestamp only suggests a time. Import resets visibility to private. File names never grant filesystem access. The loopback server serves static assets only. Google Identity Services loads in the browser. The app calls Google directly and keeps the token in memory without sharing SDK credentials. Disconnect or reload to end the local session. [Revoke access at Google](https://myaccount.google.com/connections). Downloaded drafts stay on your computer. No MCP, external publishing API or background worker is provided.

[YouTube Terms](https://www.youtube.com/t/terms) · [Google Privacy Policy](https://policies.google.com/privacy)
