# Ops agent example

[한국어](README.ko.md)

A scheduled agent that runs app operations on its own and asks you on Telegram before anything leaves your
computer. It is a starting point to copy, not a package: Mimi Seed stays the tool layer, and your copy holds your
apps, your voice and your state.

Each run is one **routine**: a prompt plus the exact tools it may call. Windows Task Scheduler starts
`run.ps1`, which launches `claude -p` with only those tools, then sends the result to you on Telegram.

| Routine | When | What leaves your computer |
|---|---|---|
| `morning-brief` | daily 08:30 | nothing: it reads stores, vitals, reviews, earnings and competitors, and reports |
| `review-replies` | daily 09:00 | store review replies, each one approved by you on Telegram |

## How it stays safe

- **Approval on Telegram.** Both routines run the Mimi Seed server with `MIMI_SEED_APPROVAL=telegram`. Every
  destructive call, and every call that sends a confirm flag, waits for your Approve button
  ([team security](../../docs/user-guide/team-security.md#telegram-approval)). `review-replies` stops if the
  server reports another approval mode.
- **Only the routine's tools.** `run.ps1` passes the routine's `tools:` list to the server as `MIMI_SEED_TOOLS`, so
  no other tool is registered. Claude runs with `--permission-mode dontAsk`: it may call those MCP tools, read the
  working folder and write only where the routine's `writes:` line says, and every other call is denied instead of
  waiting for an answer. `morning-brief` reads text strangers wrote, so it may write no file at all (`writes: none`),
  and cannot leave anything for `review-replies` to read. `run.ps1`, not the model, writes the run log. Shell
  and web tools are removed, and `--setting-sources project` keeps your own user settings (allow rules, hooks) out
  of the run. With a shell, the agent could read the `~/.mimi-seed/` credentials directly, and a
  prompt hidden in a review could ask it to.
- **A pinned server.** The MCP server version comes from `mimiSeedVersion` in `config.json`, an exact version. A new
  release reaches the unattended agent only when you change that line, never because npm served it overnight.
- **Approve while the run waits.** An approval counts only while the run is waiting for it (up to
  `-ApprovalWaitSeconds`, 300 by default): it lives in the server process, which ends with the run. A tap after that
  does nothing, and the next run asks again. Because each reply is written to `state/replies/pending.jsonl` before it is
  sent, the next run asks with the **same text** instead of drafting a new one. A run stops calling after the first
  request you leave unanswered, and never holds more than `maxRepliesPerRun` replies waiting. A request you ignore
  instead of declining holds its place until you answer it or it expires after 7 days. Old approval messages keep
  their buttons after the run ends; tapping one then does nothing.
- **Nothing is posted twice or over another reply.** Before sending a stored reply, the routine checks that the
  review still has no developer reply (a store reply replaces the existing one) and skips a review whose reply state
  the store cannot confirm. `run.ps1` lets only one run at a time touch `state/`.
- **What is code and what is instruction.** The approval, the tool list, the file limits and the one-run lock are
  enforced by the server, Claude Code and `run.ps1`. The routine's rules (stop after an unanswered request, check
  for an existing reply) are instructions to the model. If one is missed, the worst case is an extra approval
  request on your phone, never an unapproved post.
- **Tools left out on purpose.** `playstore_update_listing` and `playstore_update_details` commit changes to your
  live Play listing, and `appstore_update_localization` changes App Store text (promotional text even on the live version).
  They now take `confirm` and ask for approval like replies do, but a `mimiSeedVersion` from before that change
  runs them with no approval. No routine lists them: store text should not change from an unattended run.

## Set up

Requirements: Windows, Node 22+, [Claude Code](https://docs.claude.com/en/docs/claude-code) signed in, and Mimi Seed
credentials for your stores (`mimi-seed setup`).

1. Copy this folder somewhere private, outside any public repository, for example `~/ops-agent`. Your copy will
   hold real app ids.
2. `config.example.json` → `config.json`, `voice.example.md` → `voice.md`, and fill them in. Set
   `mimiSeedVersion` to the Mimi Seed version you use (`npm view @yoonion/mimi-seed-mcp version`).
3. Create **two** Telegram bots with @BotFather:
   - an **approval bot**, used only by Mimi Seed;
   - a **notify bot**, which `run.ps1` uses to send you each report.

   Mimi Seed reads the approval bot's updates, so nothing else may use it. **Send each bot a message** (for example
   `/start`): a bot cannot message you first, and approval requests would fail.
4. Set user environment variables (no secrets go in any file):

   | Variable | Value |
   |---|---|
   | `MIMI_SEED_APPROVAL_TELEGRAM_TOKEN` | approval bot token |
   | `MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID` | your numeric Telegram user id |
   | `OPS_AGENT_TELEGRAM_TOKEN` | notify bot token |
   | `OPS_AGENT_TELEGRAM_CHAT_ID` | your numeric Telegram user id |

5. Give scheduled runs their own Claude sign-in: run `claude setup-token` and set the token it prints as a user
   environment variable, as it tells you. An interactive sign-in can expire between runs; Claude Code warns about
   this on stderr (`state/stderr-<routine>.txt`).
6. Try a routine by hand, and read its output:

   ```powershell
   .\run.ps1 -Routine morning-brief -NoNotify
   ```

7. Register the schedule (the times come from each routine's `schedule:` line):

   ```powershell
   .\register-tasks.ps1
   ```

`market_watch_app` compares a competitor against a baseline you save yourself: call `market_save_baseline` once
per competitor from an interactive session before the first run, and again whenever you have read a change.

Tasks run only while you are signed in to Windows and the computer is awake (on battery too). A task that was due
while the computer slept runs when it wakes. The Claude desktop app's own
scheduled tasks can run the same prompts, but only while the app is open.

## Files

```
run.ps1               runs one routine: builds the MCP config, launches claude -p, sends the report
register-tasks.ps1    registers one Windows scheduled task per routine
routines/*.md         the routines: schedule, allowed tools, writes, prompt
config.json           your apps (from config.example.json)
voice.md              how replies sound (from voice.example.md)
state/                created on the first run: replies/ (pending.jsonl, done.jsonl), runs/, last-<routine>.txt,
                      stderr-<routine>.txt, run.lock, mcp-<routine>.json (the generated MCP config; no secrets)
```

## If something is off

- **The report says approval is not `telegram`, or names a problem.** The MCP config passes the approval bot
  variables as `${MIMI_SEED_APPROVAL_TELEGRAM_TOKEN}` and `${MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID}`, and Claude Code
  fills them in from your environment. Check that both are set as **user** variables, then sign out and back in so
  the scheduled task sees them. With a broken setting Mimi Seed refuses every confirmed action; it never posts
  without asking.
- **The report says a request could not get approval** (not that you declined it). The approval channel failed,
  for example because you never messaged the approval bot. The reply stays waiting; fix the channel and the next
  run asks again.
- **The report says "skipped: another ops-agent run is still active".** Two runs overlapped, for example both
  routines starting together after the computer woke. The skipped routine runs at its next time, or run it by hand.
- **Nothing arrives on Telegram.** Read `state/last-<routine>.txt` and `state/runs/`, and run the routine by hand
  with `-NoNotify`.
- **A reply keeps asking for approval.** You tapped after the run stopped waiting. The next run asks again with the
  same text; approve it then, or decline it if you no longer want it posted. Unanswered replies are dropped after
  7 days.

## Add a routine

Add `routines/<name>.md` with a `schedule:` line (HH:MM, daily), a `tools:` line (comma-separated Mimi Seed tool
names) and a `writes:` line (comma-separated folders under `state/` it may write, or `none`), then the prompt.
Give a routine that reads untrusted text but sends nothing `writes: none`. Social tools (`social_publish`, `facebook_*`, `instagram_*`, `threads_*`, `tiktok_*`) are
served by the social server; `run.ps1` registers it only when the routine lists one. Rerun `register-tasks.ps1`.

Before you list a tool, check its class in
[`tool-manifest.json`](../../packages/mcp-server/tool-manifest.json): a `write` tool with no confirm parameter runs
without asking you.
