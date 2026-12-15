# Mobile platform services for Godot 4

Copy mimi_games.gd into the game and use the matching native source for each platform. Keep the three files at the same revision. Game identity, purchases and save ownership remain with the host.

- Android requires Google Play Games v2 (tested against 22.1.0). Register io.mimiseed.games.MimiGames under org.godotengine.plugin.v2.MimiGames and set com.google.android.gms.games.APP_ID to a string resource for the target game. Set com.google.android.gms.games.SUPPRESS_GAME_PROFILE_CREATION to true to avoid prompting on first launch. Use a registered package and signing fingerprint.
- iOS requires a Game Center enabled provisioning profile and signed entitlement. Start MimiGames.shared.start(base,window:window) once on the main actor using a private per-process URL. Set MIMI_GAME_CENTER=1 in the process only after initialization. Call poll() on the main actor while foregrounded. Pass the same absolute base path to Godot. No credentials pass through these files.
- Instantiate the script and call start(path) once, then poll() once per second. Only display alias while available. Use show("login") for explicit interaction. Use show("achievements") and show("boards") to open native screens.
- Call sync(metrics, rows) with a dictionary of nonnegative counters and an array of {stat,n,apple,play} thresholds with provider IDs. Only cosmetic, standard achievements are supported. Failed deliveries can retry after a minute. Never grant paid items or currency for these results. A new platform account can earn achievements from the current local progress.
- Upgrade the iOS bridge and Godot script together. The private files now use a per-login UUID to reject stale reports even for identical display names. Initial sync, batches and retries are silent. Set `banner_interval_ms` before the first poll to change the default 180000 ms Game Center cooldown or use zero to silence all completion banners. Play Games controls its own notifications.
- No score upload API is exposed. Leaderboards are read-only until the game has a trusted score source. No platform identity is used for cross-device recovery.

Test sign-out, offline launch, opt-out, current account replacement and build signing on physical devices before release.

## Optional PostgreSQL ranking projection

Apply rankings.sql after postgres.sql in a private per-game schema with a fixed search path. Run node --test platform/rankings.test.mjs in packages/game. Only the backend that verifies recipes and orders may record a completed action with a stable server UUID, uid, kind and server-derived fame delta. Insert in the action transaction with ON CONFLICT (action_id) DO NOTHING. The trigger projects each accepted event once. Rollback cancels both changes. The schema owner can test this in isolation. No runtime role receives grants from this migration.

A save snapshot cannot establish gameplay authenticity. The current mobile game runs its simulation locally. Leave publishing off until a trusted simulator produces these events and the server verifies the account-to-platform binding. Do not expose an endpoint that takes player-supplied action counts.
