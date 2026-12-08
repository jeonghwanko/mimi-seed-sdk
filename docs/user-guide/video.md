# Video Production and YouTube Publishing

Use MCP to plan, render and validate the MP4. Keep reference material out of the render.

## Prerequisites

| Capability | Needs |
|---|---|
| Storyboard, research synthesis | `ANTHROPIC_API_KEY` ([reference](../credentials.md#anthropic-api-key)) |
| Licensed stock search and download | `PEXELS_API_KEY` |
| Generated scene images | `OPENAI_API_KEY` (paid — preview first) |
| Narration | `ELEVENLABS_API_KEY` + FFmpeg (paid — preview first) |
| Generated video clips | `FAL_KEY` (paid — preview first) |
| Rendering and validation | FFmpeg + ffprobe on `PATH`, or `MIMI_SEED_FFMPEG_PATH` / `MIMI_SEED_FFPROBE_PATH` |

## 1. Plan the video

```text
Turn this story into a vertical 30-second video project under ./marketing/launch-video.
Audience: existing users. One takeaway: the new offline mode. Show me the scene plan before anything else.
```

`video_plan_from_story` writes `project.json` plus the asset, research, and render folders. An existing
`project.json` is never overwritten without `overwrite=true`, so re-running is safe.

Decide up front — the agent should ask if you don't say: audience, the single takeaway, the first-second hook,
the call to action, aspect ratio, and maximum duration.

## 2. Research (optional, reference-only)

```text
Research how similar app-feature Shorts are structured, then synthesize a direction brief.
```

- `video_search_stock_assets` → `research/pexels.json` (search only; downloading is a separate, confirmed step).
- `video_synthesize_research` → `research/brief.json`, combining that metadata with any notes **you** made from
  actually watching something.

The synthesis tool works from titles, descriptions, and your notes. It does not watch frames or audio and must
not claim it did, so treat its output as a direction hypothesis — abstract patterns to try, plus what not to
copy — rather than proof of what works.

## 3. Source assets — provenance decides what can be rendered

| Source | Tool | Rule |
|---|---|---|
| Licensed stock | `video_download_stock_assets` | Preview first; call again with `confirm=true`. Official Pexels hosts only, 100 MB/file, 5 per call |
| Generated image | `video_generate_image` | `confirm=false` returns the plan; generation costs money, so confirm explicitly. Only the local path comes back — never image bytes |
| Generated video clip | `video_generate_clip` → `video_clip_status` | Up to 5 scenes per call, any video model hosted on fal. `confirm=false` shows prompts, durations, and any local image that would be **uploaded to fal**. Returns `clipJobId`s at once; `video_clip_status` downloads the MP4 when it is ready and registers it. The same scene + model + prompt is refused while a request exists, so a retry never pays twice — `resubmit=true` only after checking the fal dashboard |
| Your own footage | `video_add_local_asset` | Absolute path + the license/ownership basis, recorded in `assets.json` |

Only assets recorded in `assets.json` with `allowedForRendering=true` — and not reference-only — can enter a
timeline. A reference video becoming publicly viewable does not grant reuse rights.

> Generate artwork **without text** and let the render layer burn in the captions. Text drawn inside a
> generated image cannot be corrected, and Korean type in particular renders unreliably.

## 4. Build the timeline

```text
Build the timeline from the approved assets: scene order, per-scene duration, and the on-screen line for each.
```

`video_build_timeline` writes `timeline.json`. On-screen text becomes burned-in captions at render time, so
review the wording here rather than after rendering.

**Narration.** `video_list_voices` lists your ElevenLabs voices; with `engine: "windows"` it lists the voices
installed on this Windows computer instead, which need no key and cost nothing but sound robotic (Windows only;
without `voiceId` it picks one for the project language). `video_generate_narration` voices each scene's
`narration` from `project.json` and joins them into one track, padding every scene with silence to its length.
The storyboard sets the timing: if a line runs longer than its scene, nothing is cut — it reports `overruns`,
you shorten the line or lengthen the scene, and run it again (scenes already voiced are not billed again). Pass
the result as `narrationAssetId`, keeping the timeline's scene durations equal to the project's. It plays once;
music in `audioAssetId` loops underneath at a lower level.

Aim for a video, not a slideshow: vary the motion (subject-aware pan, text reveal, object animation, match cut,
UI capture), avoid the same center zoom on every scene, keep transitions short, and let narration set scene
length. Do not reuse one still across consecutive scenes.

## 5. Render

`video_render` previews the plan first; with `confirm=true` it starts a local FFmpeg job and returns a `jobId`
immediately. Poll `video_job_status` for progress and the output's absolute path — a failed job returns the tail
of the log.

A render that outlives the MCP client's timeout is **not** a failed render. Check the job status before
starting another one.

## 6. Validate before anyone sees it

```text
Validate the finished file, then give me a contact sheet: opening frame, every scene boundary, the densest
caption, and the CTA.
```

`video_validate` runs ffprobe on the final absolute path and flags anything that is not H.264 / yuv420p, plus
duration, resolution, and audio problems.

A codec pass is not a quality pass. Inspect every frame containing a person at full resolution and reject
headless bodies, clipped faces, unsafe headroom, illegible type, or captions that would sit under the
platform's own UI. Then watch the whole thing with sound.

## 7. Publish to YouTube

Run `npm start --prefix packages/youtube` at the repository root to use the [standalone YouTube app](../../packages/youtube/README.md). Select files and approve each action in your browser.

If a request times out, check your channel before retrying. Never retry automatically.

## Operations checklist

- Takeaway, hook, aspect ratio, and duration agreed before the storyboard
- Every asset has a recorded license or ownership basis
- No reference-only material anywhere in the timeline
- Captions proofread in `timeline.json`, not after the render
- Human frames reviewed at full resolution
- `video_validate` clean, and the whole video watched with sound
- Uploaded private first; visibility changed only on explicit request
- Final privacy state verified after processing

## Failure recovery

| Symptom | What to do |
|---|---|
| Render job never appears in `video_job_status` | Confirm FFmpeg/ffprobe are on `PATH` or set `MIMI_SEED_FFMPEG_PATH` / `MIMI_SEED_FFPROBE_PATH` |
| Render fails immediately | Read the returned log tail; most causes are a missing asset path or an unsupported source file |
| Timeline rejects an asset | Its `assets.json` entry lacks provenance or is reference-only — re-add it with `video_add_local_asset` and the license basis |
| Stock download refused | Only official Pexels media hosts are allowed, 100 MB per file and 5 files per call |

## Related

- [Social publishing](social.md) — announcing the release on Facebook, Instagram, and Threads
- [Store operations](stores.md) — the store-side release the video usually accompanies
- [Credential reference](../credentials.md) — where each API key comes from
- [Agent guide](../agent-guide.md) — the exact tool call order an agent should follow
