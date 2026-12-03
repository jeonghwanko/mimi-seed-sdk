# Social Publishing

Mimi Seed can publish release announcements and media to Facebook Pages, Instagram professional/creator
accounts, Threads accounts, and TikTok Business Accounts. Their account and token requirements differ.

## Supported surface

| Platform | Supported | Limitation |
|---|---|---|
| Facebook | One Page photo, multi-photo with 2–10 images | Not personal-profile posting |
| Instagram | One image, carousel with 2–10 images | Business/creator account; no Reels, video, or Stories |
| Threads | Text, one image, one video, carousel with 2–20 images | 500-character text; separate token from Instagram |
| TikTok Business | Public video from a verified URL | Owned Business Account; not a direct local-file upload |

Every image or video post requires a **public HTTPS URL** that Meta can fetch. Local paths, intranet URLs, authenticated
URLs, and expired signed URLs do not work.

## 0. Register the social server

Posting tools are served by a **separate MCP server** in the same package, so app-operations agents don't carry
them. Register it once next to the main Mimi Seed server (it reads the same `~/.mimi-seed/` credentials):

```bash
claude mcp add mimi-seed-social -s user -- npx -y @yoonion/mimi-seed-mcp@latest mimi-seed-social-mcp
```

In other clients, use the command `npx` with the arguments `-y @yoonion/mimi-seed-mcp@latest mimi-seed-social-mcp`.
Its tools appear under that registration name (for example `mcp__mimi-seed-social__social_publish` in Claude Code).
Check its connections with `social_status`. YouTube login and video production stay on the main server; the
social server only uses the YouTube login for the `youtube` target of `social_publish`.

**Its settings are separate.** `env` belongs to each registration, so the social server does not inherit the main
server's. Set `MIMI_SEED_APPROVAL` (and its `MIMI_SEED_APPROVAL_TELEGRAM_*` variables) on the social server too —
otherwise it runs in the default `auto` mode and a bot's public posts go out on the agent's `confirm` alone.
`social_status` shows the mode it is in. With `telegram`, the social server can use the **same approval bot**
as the main server — every Mimi Seed server on one computer can share it.

## 1. Connect accounts

First time? Follow the one-page [social setup checklist](social-setup-checklist.md): what to prepare in each
platform's console, the one command that connects them, and how to verify.

```bash
npx mimi-seed auth meta
npx mimi-seed auth status --all
```

To also connect YouTube and TikTok in the same pass, run `npx mimi-seed auth social` instead. It skips
anything already connected and reconnects expiring tokens.

Or connect only what you use:

```bash
npx mimi-seed auth facebook
npx mimi-seed auth instagram
npx mimi-seed auth threads
npx mimi-seed auth tiktok
```

For multiple accounts, save named profiles and map them per project:

```bash
npx mimi-seed auth facebook --profile my-app
npx mimi-seed auth instagram --profile my-app
npx mimi-seed auth threads --profile my-app
```

```json
{ "socialProfiles": { "facebook": "my-app", "instagram": "my-app", "threads": "my-app" } }
```

Put the JSON in the project's `.mimi-seed.json`. The mapping is automatic; an explicit MCP `profile` argument
overrides it. With no mapping, the existing default account files continue to work.

See the [credential reference](../credentials.md#facebook) for token and account-type requirements.
TikTok requires a separate app review and callback; complete the
[TikTok Business setup guide](../tiktok-business-setup.md) first.

## 2. Verify the target before posting

Ask Claude/Codex:

```text
Read the connected Facebook Page, Instagram account, and Threads account. Show only username and ID. Do not post.
```

The agent should validate the live API connection with `facebook_get_page`, `instagram_get_account`, and
`threads_get_account`.

## 3. First posts

Threads text:

```text
Prepare this Threads post and show me the final preview first:
"Version 2.4 is live with a faster start screen and improved notification settings."
Do not publish until I confirm.
```

Threads video:

```text
Prepare a Threads video post from https://cdn.example.com/releases/2.4.0/demo.mp4. Check the account, caption,
video URL, and alt text, then show me the final preview. Publish only after I confirm.
```

Instagram image:

```text
I plan to post https://cdn.example.com/releases/2.4.0/launch.jpg to Instagram. Improve the caption, verify the
image URL and target account, and show only a preview.
```

Facebook multi-photo:

```text
Prepare a Facebook multi-photo release announcement from these three public URLs. Show the order and copy first,
and publish only after confirmation.
```

## 4. Verify a published post

Keep the returned media ID and permalink. Permalink lookup is best-effort and may be empty; inspect the latest
post in the platform when necessary. Images, videos, and carousels can take several seconds to process.

## 5. Post everywhere at once

To post the same announcement to several platforms, ask for all of them in one request:

```text
Post "Version 2.4 is live" with https://cdn.example.com/releases/2.4.0/hero.png to Facebook, Instagram, and Threads.
Show me the plan first.
```

The agent uses `social_publish`. First it shows a plan for each platform and anything that would block one (a
Threads post over 500 characters, Instagram without an image, a platform that is not connected). Nothing is posted
anywhere until every platform passes and you approve. After that you get a result per platform. If one failed, asking
again with the same post resends only that platform; platforms that already posted are skipped. The same post (same
platform, account, and content) is never posted twice unless you ask for a repost (below).

If a platform's result is unknown (for example, a timeout), it is not resent automatically, and that account is
blocked for every post, edited ones included, until you check it. Look at the platform, then tell the agent what you
found:

| You see | Tell the agent | What happens when you repeat the same post |
|---|---|---|
| The post is live | "It's posted" | It is recorded as posted (`markPosted`); nothing is sent |
| The post is not there | "It isn't there, send it again" | It is sent again (`resendUnknown`) |

This holds when you repeat the **same** post. Either answer lifts the block on the account, so if you edited the
text, images, or video in the meantime, the edited version is a different post and is sent. Saying "it's posted"
while asking for an edited post therefore leaves both on the platform. Saying "send it again" with an edited post
sends only the edited one, and the old one stays unchecked. To record the old one and send nothing, ask with the
original content. TikTok is the exception: a resend there is always a new plan of the same video (see below).

To post identical content again on purpose, say so ("post it again"); the agent passes `repost`. Without that, a
repeat request is skipped.

YouTube needs a local video file and the channel ID; it uploads as private unless you ask otherwise. TikTok needs a
plan made first with `tiktok_business_plan_video_post`; TikTok never publishes a plan twice, so posting again (or
resending after an unknown result) needs a new plan.

## Token expiry

- Facebook/Instagram: reconnect with the exact `mimi-seed auth <platform>` command in the error
- Threads before expiry: run `mimi-seed auth threads` or `threads_refresh_token`
- Expired/revoked Threads token: authorize a new token
- `mimi-seed setup` flags Meta credentials seven days before estimated expiry

Meta OAuth code 190 and 401 responses are translated into an exact recovery command instead of only raw text.

## Operations checklist

- Confirm target account and Page name
- Review text, mentions, hashtags, and links
- Open image and video URLs while logged out
- Check carousel order and platform item limits
- Align public post timing with actual store availability
- With the single-platform tools, record returned IDs to avoid duplicate posting (`social_publish` keeps that record for you)
- Verify rendering and links in the platform after publishing

## Failure recovery

- URL fetch failure: verify public HTTPS, Content-Type, and signed-URL lifetime
- Wrong account type: confirm Instagram professional/creator status and permissions
- Missing permission: check Meta app permissions and the user's role on the target Page/account
- Media timeout: check the platform before retrying, or you may create a duplicate post
- Text/item limit: reduce copy or images and produce a new preview
