# Game infrastructure runbook

## Connect and switch accounts

Use a separate schema, role and credentials per game. See [Game API v1](API.md).
After a linked user signs in through the host Supabase client, pass the auth
object to the SDK. The SDK obtains a session before each request and checks
the account again before returning a response. Only the server verifies JWTs.

```ts
import { connectGame } from './dist/client.js';
const account = await connectGame(gameOrigin, supabase.auth);
const snapshot = await account.game.load();
// Use account.storageKey for this account's local cache.
account.close();
```

Keep guests local. Before sign-out, account replacement or removing a profile,
close the handle, clear timers and old UI state, and discard queued writes.
Connect again after login. When the host provides onAuthStateChange, sign-out and account switches also close the handle immediately. The SDK rejects anonymous sessions, closes on 401
or a changed user ID, and follows same-account access token rotation.
A cancelled HTTP request can already have committed. Reload before retrying a
save and reuse purchase references and operation IDs. Never copy a local save
between accounts implicitly. Compare revisions and obtain explicit consent
for importing a guest save into an empty profile. Mobile login and secure token
storage belong to the host.

## Verify a checkout

Use Node 24. Run npm ci in this directory. Build the matching OneSub checkout
and set ONESUB_ROOT to its absolute path if it is not a sibling repository.
Run npm run verify. It builds the SDK, requires OneSub for mock receipt and refund
tests, exercises PostgreSQL roles using PGlite, then runs npm run load.
The benchmark signs local ES256 sessions and uses a loopback server and a new
in-memory database. It measures mixed save, load and wallet traffic with
1, 4 and 8 clients. Results exclude session setup and include HTTP, JWT and
database work. No external API, player data or store credential is required.
Do not extrapolate these results to the hosted pooler.

## Private operations

Keep the public router closed to administrative requests. Use a separate
one-shot process with GAME_SCOPE=operator and credentials games and
operator-<id> supplied by the service manager. Set the working directory
containing supabase.crt. Use the separate schema_operator login, not the
player role. Scope its configuration to authorized games. See
[operator permissions](operator.sql). Run operator.mjs over SSH with JSON
on stdin. Never pass credentials on a command line.

```json
{"game":"my_game","action":"check"}
```

For player, grant and mail supply body.uid in the form
supabase:<project>.supabase.co:<user UUID>. Use player for inspection.
For grant add body.id and body.rewards. For mail also add body.title and
body.expires in Unix seconds. Choose unique operation IDs (8 to 80 letters,
digits, underscores or hyphens). Inspect the preview, then resubmit the
identical document with the returned digest in the top-level confirm field.
The digest prevents accidental changes and does not authorize users. Enforce
operator access through the OS. Reuse IDs for retries. Never issue paid diamonds.
Do not send these commands to a public game endpoint.

## Billing activation

Keep billing omitted while staging. The private checkBilling helper uses a
dedicated tenant DB login and a read-only transaction. This only verifies
connectivity and schema access. It does not validate provider credentials.
Before enabling billing, configure authenticated store notifications and a
dedicated OneSub tenant with the correct store package. In the trusted
OneSub host, register bindTenant(app, game, pool) with the matching game
PostgreSQL pool and tenant key. Use the same pool instance that created the PostgreSQL adapter for game.DB. Use a durable private relay if the services
are separated. Verify full reversals before enabling any catalog.

Only after an actual sandbox purchase, restore and refund succeed, supply a
billing object in the games credential with enabled and reversalsReady true,
origin equal to https://<gateway>/api/<id>, and products mapping consumable
IDs to rewards. Supply tenant-<id> as a separate server credential. These
flags are operator attestations. Keep the existing status-only gateway closed.
Removing the billing entry and restarting disables purchases. Keep refund
processing running for all outstanding orders. Subscriptions and partial
refunds require separate handling.
