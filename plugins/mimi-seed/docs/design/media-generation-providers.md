# Design: AI voice and video-clip generation in the video domain

> **Status: phase 1 implemented** (ElevenLabs narration, fal clips, narration mixing in the renderer —
> `video/narration.ts`, `video/clips.ts`, `video/render.ts`; tests in `video-media-gen.test.ts`).
> Phase 2 (Runway, Higgsfield adapters) is not started. §9 lists what is still open.
> This document describes structure only and contains no secret values or real identifiers.

## 1. Problem

The video domain plans a storyboard (`video_plan_from_story` / `video_save_plan`), gathers visuals (Pexels stock,
`video_generate_image`, `video_add_local_asset`), builds `timeline.json`, and renders locally with FFmpeg. Two
things a short-form video usually needs are missing:

- **A voice.** There is no narration. The only audio input is `timeline.audioAssetId`, a single track the user
  brings in through `video_add_local_asset`.
- **Moving generated footage.** Generated visuals are still images (OpenAI). Text/image-to-video models
  (Seedance, Kling, Veo, Runway Gen-4.x, …) are reachable only by leaving the pipeline.

A user who registers a vendor's own MCP server next to mimi-seed can generate files, but nothing records their
license/provenance in `assets.json`, sizes them to the scene, or gates the spend behind the preview → approval
flow the rest of the SDK uses.

## 2. Goals and non-goals

**Goals**

- `video_generate_narration`: storyboard narration → one audio asset aligned to scene boundaries.
- `video_generate_clip`: a scene's prompt (optionally its image asset) → a generated MP4 registered as a scene
  asset.
- Every paid call previews first and needs `confirm: true` (which also triggers the human-approval gate).
- Remote jobs survive an MCP restart and can never be charged twice by a retry.
- The renderer mixes narration over background music and plays it once (no looping).
- One adapter interface so a new video provider is one file, not a new tool.

**Non-goals**

- Voice cloning, music generation, lip-sync, upscaling — later, on the same adapters if wanted.
- A model catalog or price table inside the SDK. Models and prices change monthly; the SDK passes a validated
  model id through and reports what the provider says.
- Any background poller. The stdio server may die between calls; progress advances only when a tool is called.

## 3. Current shape (what this builds on)

| Piece | Today | Consequence for this design |
|---|---|---|
| Asset registry | `registerAsset()` in `video/project.ts`, `VideoAsset` with `sourceType: 'generated'`, `provider`, `prompt`, `sha256`, `license` | New outputs register exactly like `generateImage` does. No schema change for assets |
| Paid-call gate | `video_generate_image` is **write** (not destructive), has its own `confirm`, and is declared with `previewWhen(…, unconfirmed)` | Same pattern for both new tools. A `confirm: true` call goes through the registrar's human-approval step, whose channel is set by the approval mode (`auto` / `required` / `telegram` / `off`, `lib/human-approval.ts`) — no `destructive` classification needed |
| Audio in render | `render.ts` maps one `audioAssetId` with `-stream_loop -1` and `-shortest` | A narration shorter than the video would **loop**. Needs the change in §6 |
| Video scene input | Each scene input uses `-stream_loop -1 -t <durationSec>` | A generated clip shorter than its scene loops, longer is trimmed. Acceptable; the clip tool requests the scene duration up front |
| Clip audio | Scene inputs are mapped `v` only | Audio a video model generates is dropped. Fine for v1 (narration + BGM own the soundtrack); noted in §9 |
| Async jobs | `video_job_status` reads a local FFmpeg job by UUID | Remote jobs need their own record (§5) |
| HTTP | `fetchWithTimeout`, Pexels download guard (host allowlist, size cap, signature, redirect limit) | Reused for every provider call and output download |

## 4. Tools

All live in the `video` domain (`registers/video.ts`, logic in `video/`), classified **write**, never `local`.

### 4.1 `video_generate_narration` (ElevenLabs)

Input: `projectDir`, `voiceId`, optional `modelId` (validated string, default chosen in code), `confirm`. Every
scene with narration is voiced — there is no scene filter, because a track built from a subset would register
silence where the other lines belong; the cache already makes a partial retry cheap.

- **Preview** (`confirm` false): per scene, the text, its character count, and the total character count —
  ElevenLabs bills by characters, so this is the honest cost signal. No network call.
- **Run**: one TTS request per scene (the with-timestamps endpoint, so caption timing is available later),
  each cached as `assets/generated/narration-cache/<hash>.mp3` with its speech length (the last character's end
  time) in `<hash>.json`. Then FFmpeg (already required) builds **one** narration track (`narration-<id>.m4a`): each scene's audio followed by silence up to that scene's
  `durationSec`. Registered as `kind: 'audio'`, `sourceType: 'generated'`.
- **Duration rule — the storyboard drives.** If a scene's speech runs longer than its `durationSec`, the tool
  does not stretch or cut: it returns `overruns: [{ sceneId, speechSec, sceneSec }]` and does not register the
  combined track. The agent shortens the text or lengthens the scene (`video_save_plan`, which keeps the
  sum-equals-target rule) and calls again. Per-scene files already paid for are reused by a hash of
  `(voiceId, modelId, text)`, so the retry costs only the changed scenes.
- Also returns per-scene speech durations so the agent can tighten the plan before rendering.

`video_list_voices` (read): the account's voices (id, name, language labels) so the agent never invents a
`voiceId`.

### 4.2 `video_generate_clip` (aggregator / Runway)

Input: `projectDir`, `provider` (enum of adapters), `model` (validated string, e.g. an aggregator model path),
`scenes` — 1 to 5 entries of `{ sceneId, prompt?, imageAssetId?, durationSec? }` (prompt defaults to the scene's
`visualPrompt`, `imageAssetId` makes it image-to-video, duration defaults to the scene's and is clamped to what the
adapter declares) — optional `resubmit` (§5), `confirm`.

Batching follows `video_download_stock_assets` (five per call): one preview and one approval cover up to five
clips, so a 12-scene storyboard is three approvals, not twelve. Each scene still gets its own job record, so one
failed scene does not sink the others.

- **Preview**: provider, model, prompt, duration, aspect ratio, and — when `imageAssetId` is set — the local file
  path, its size, and a plain statement that **this file will be uploaded to <provider>**. Cost: the adapter's
  estimate if it can compute one, otherwise `"unknown — check the provider's pricing page"`. Never a made-up
  number.
- **Run**: per scene, writes the job record (§5) **before** submitting, submits, stores the provider request id.
  Returns `[{ sceneId, clipJobId, status }]`. Does not wait.

### 4.3 `video_clip_status`

Input: `projectDir`, `clipJobId`. Separate from `video_job_status` on purpose: that one is a local FFmpeg job and
its schema says so; merging would make every caller branch on job kind.

- Polls the provider once. On success: downloads the output through the download guard (§7), registers it as
  `kind: 'video'`, `sourceType: 'generated'`, and records `assetId` on the job. Calling it again after that
  returns the same asset — **idempotent**, no second download.
- On failure: returns the provider's reason verbatim (sanitized, truncated).

## 5. Job record and the no-double-charge rule

`<projectDir>/.jobs/clip-<uuid>.json` — the directory render jobs already use (`jobPath` in `render.ts`), with a
`clip-` prefix so the two record kinds never collide — written atomically (`writeJsonAtomic`):

```
{ id, provider, model, sceneId, promptHash, imageSha256?, status: pending|submitted|running|succeeded|failed,
  providerRequestId?, statusUrl?, responseUrl?, assetId?, error?, createdAt, updatedAt }
```

- Written as `pending` **before** the submit request leaves.
- **Submit timed out or the process died mid-submit** (`pending` with no `providerRequestId`): the tool refuses a
  new submit for the same `(sceneId, model, promptHash, imageSha256)` and tells the agent to check the provider's
  dashboard first, then pass `resubmit: true`. A blind retry is the one way to pay twice, so it must be a decision.
- Where an adapter supports an idempotency key, send the job id as that key and drop the refusal for that
  adapter.
- `submitted`/`running` jobs resume after a restart because everything needed to poll is on disk.

## 6. Renderer change

`timeline.json` gains an optional `narrationAssetId` next to `audioAssetId` (which stays, meaning music).

- Narration: no `-stream_loop`; padded with silence to `totalDurationSec` (`apad`) so `-shortest` never cuts the
  video.
- Both present: music looped and lowered under the voice (`sidechaincompress` ducking, or a fixed music gain as the
  simpler first cut — §9 Q4), then `amix`.
- Only music: today's behavior unchanged, so existing timelines render identically.
- `video_build_timeline` gets the matching optional parameter.

## 7. Security and the guards it must pass

| Concern | Rule | Guard |
|---|---|---|
| Timeouts | every call through `fetchWithTimeout`; downloads use the transfer timeout | `http-timeout.test.ts` |
| Ids in URL paths | voice id, request id, and each segment of a model path through `encodePathSegment`; model ids validated by regex (`^[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$`), not a zod enum, because providers retire and add versions monthly | `path-encoding.test.ts` |
| Output download | https only, per-adapter host allowlist (fal: `fal.media`, `*.fal.media`, `storage.googleapis.com/falserverless/…`; a result on any other host is kept as `outputUrl` and the job fails with a manual-download hint, since it is already paid for), ≤3 redirects, size cap, MP4 / MP3 signature check, temp file + rename — the Pexels pattern | new unit tests per adapter |
| API key leakage | the key goes only to the provider's API host, never to an output URL | adapter tests assert no auth header on the download request |
| Upload consent | image-to-video upload is named in the preview | `destructive-confirm`-style test that the preview mentions the upload |
| External text | provider error/status text sanitized like `sanitizeExternalText` | — |
| Public repo | no real model/voice ids in tests or docs; placeholders only | `public-repo-hygiene.test.ts` |

## 8. Credentials

Environment variables, like the existing `OPENAI_API_KEY` / `PEXELS_API_KEY` — no new file under `~/.mimi-seed/`,
so no new writer and no new `AuthErrorCode`. Each adapter reads its variable lazily and fails with the existing
`envRequired` message. Names follow each vendor's own SDK convention (to verify — §9 Q6).

## 9. Open questions

1. ~~Which aggregator in phase 1?~~ **Decided: fal.** Its queue API is documented consistently; Higgsfield's
   sources conflict on base domain, auth header, and billing, so it moves to phase 2. The fal adapter as
   documented:
   - auth: `Authorization: Key <FAL_KEY>` (env `FAL_KEY`), sent only to the queue host;
   - submit: `POST https://queue.fal.run/<model path>` → `request_id`, `status_url`, `response_url`, `cancel_url`;
   - poll: `GET status_url` → `IN_QUEUE` (HTTP 202) / `IN_PROGRESS` / `COMPLETED`; then `GET response_url`;
   - **use the returned URLs, don't build them** (fal's docs say status/result paths are not the submit path).
     So the job record stores `statusUrl` / `responseUrl`, and the adapter re-checks before every call that each
     is `https://queue.fal.run/…` — the API key must never follow a URL to another host;
   - `queue.falrun.com` is a documented backup host; v1 does not fail over to it (§9 Q7);
   - no idempotency key in what was checked, so the §5 refusal rule applies to fal.
2. **Runway direct or through the aggregator?** Direct gives Runway's newest models first; via the aggregator is
   no extra adapter.
3. **Keep the clip's own audio?** v1 drops it. A per-scene `keepClipAudio` would need a third mix input.
4. ~~Ducking vs fixed music gain~~ **Decided: fixed gain** (`MUSIC_UNDER_NARRATION` in `render.ts`); ducking can replace it later.
5. **Narration captions:** use the TTS character timestamps to time `onScreenText` per word? Big quality win for
   shorts, separate change to `captions.ts`.
6. **Unverified vendor facts** — confirm against official docs before coding each adapter:
   - env var names (`ELEVENLABS_API_KEY`, `RUNWAYML_API_SECRET`, Higgsfield's; `FAL_KEY` is confirmed);
   - fal's output-file hosts — the allowlist above comes from fal's docs and examples, not from a live response; widen it if a real result lands elsewhere (the job keeps the URL, so nothing is lost);
   - Runway's required version header and terminal task status names (seen only in third-party sources);
   - Higgsfield's REST base, auth header format, and whether API usage needs a subscription;
   - each provider's output-URL hosts (for the download allowlist) and whether they support idempotency keys.

7. **fal backup host:** fail over to `queue.falrun.com` when `queue.fal.run` is unreachable? It would mean
   rewriting the host in stored URLs and widening the key's allowed hosts to two.

## 10. Implementation checklist (when approved)

Per [`../domain/recipes.md`](../domain/recipes.md) §1:

- `video/providers/` (or `video/tts.ts`, `video/clips.ts`): adapter interface + ElevenLabs + chosen aggregator.
- `registers/video.ts`: the four tools, thin handlers, `previewWhen(…, unconfirmed)` on the two paid ones.
- `render.ts` + `types.ts` + `schemas.ts`: `narrationAssetId`, mixing (§6).
- `tool-manifest.json`: add all four to `video.tools`; `video_generate_narration`, `video_generate_clip` and
  `video_clip_status` (it downloads and registers an asset) to `video.write`; `video_list_voices` stays read.
- Docs: [`../credentials.md`](../credentials.md) + `.ko` (how to get each key),
  [`../domain/auth-credentials.md`](../domain/auth-credentials.md) (env list),
  [`../user-guide/video.md`](../user-guide/video.md) + `.ko`, `skills/video-create-publish/SKILL.md` (where
  narration and clips fit in the flow), then `npm run plugin:sync`.
- Tests: adapter request shape + download guard per provider, job-record resume/no-double-submit, renderer
  argument snapshots for narration-only / music-only / both, preview mentions upload.
- Outside this repo: the user's own `oddbout-video-make` skill, which drives the mimi-seed video tools.
