# Mimi Seed Game

See [Godot platform services](platform/README.md) for optional Play Games and Game Center support. Run `godot --headless --path platform/tests -s res://platform_test.gd` to check the local rules.

See the [infrastructure runbook](OPERATIONS.md) for account switching, private operations, billing activation and verification.

Independent game package for Node + PostgreSQL or Workers + D1. See [Game API v1](API.md). Run `npm ci && npm test` here on Node 24.
Tests use SQLite, a local signing key and simulated OneSub replies. The root release
and test scripts do not install this package.

## Node API on Oracle with Supabase PostgreSQL

Run npm ci, npm test and npm start with Node 22 or 24. The Node service
listens on 127.0.0.1:14200. Forward only /api/ from a trusted HTTPS tunnel,
never expose the socket directly. No Firebase project or D1 is required.
Keep guest progress local. Do not silently transfer Firebase saves.

GET /api/ and /api/health check the process. GET /api/ready checks all pools
with a 15-second success cache. For a game use the following base URL:

```ts
const game = createGame('https://example.invalid/api/my_game', getSupabaseAccessToken);
const { customer } = await game.session();
const { revision, state } = await game.load();
```

The [player contract](API.md) covers sessions, saves, rewards, economy and purchases. Supply Authorization Bearer with
the access token, plus application/json on writes. This launch configuration
has no sales catalog and deliberately returns 503 sales_disabled on purchase.
A database-only integration test is insufficient to enable real sales.

Use a service manager with CREDENTIALS_DIRECTORY. The games credential is
a JSON array of objects with id, project, role, schema and host. For example,
id my_game, project the Supabase project ref, schema game_example, role
game_example_api and host the session pooler hostname. A second credential
named after each id holds that game's database password. Place the pooler CA
certificate in supabase.crt in the working directory. Use separate projects
when games need separate authentication populations. Sharing one issuer
permits the same authenticated account to start separate game profiles.

- Use a dedicated private game_ schema for each game and environment. Keep it
  outside Supabase Data API schemas. Set search_path to this schema only for
  the owner and dedicated runtime role. Apply postgres.sql once with the owner
  role on an empty schema. Apply [runtime permissions](permissions.sql)
  with the same search path after creating the matching login role. Deny anon
  and authenticated access. For existing pre-mail databases, add only the
  reward_mail table and reward_inbox index from postgres.sql, enable RLS on
  reward_mail and grant the game role SELECT with a SELECT-only policy.
  Do not reuse OneSub tables, credentials or the project admin role.
- Supply DB = postgres(pool) from dist/postgres.js with a TLS-verified pg.Pool
  (start with max 2, bounded connection and statement timeouts). Use the
  session pooler for IPv4. The Node entry derives SUPABASE_URL from project. For other hosts set it to the HTTPS project origin without
  a trailing slash. Omit FIREBASE_PROJECT. Require ES256 signed access tokens,
  authenticated audience and role, a session and a non-anonymous user.
  A game that sells to players before they link an account sets GUESTS (the
  Node entry reads `"guests": true` from its game config): anonymous sessions
  may then call POST /v1/session, GET /v1/economy and POST /v1/purchase, and
  every other route answers 403 until an identity is linked. Linking keeps the
  Supabase user ID, so the customer and its purchases continue.
- For purchase activation in a custom host, set APP_ID to the tenant slug, ONESUB_ORIGIN to the exact HTTPS base including
  the tenant slug, and ONESUB_TENANT_KEY to the server-only tenant key. Omit
  ONESUB_GATEWAY_TOKEN. Set PRODUCTS and OFFERS on the server. Do not expose
  either database credentials or the tenant key to the game.
- In a trusted Node host with the matching OneSub server version, bind
  TenantApp.onPurchaseReversal to reversalHandler(pool) for this game only.
  For separate processes use an authenticated private relay with durable retries.
  Never expose this handler as a player endpoint. Each transaction stores the
  original grant. Full refunds reclaim remaining assets and offset any shortfall
  against future grants of the same asset. Approve this policy before production.
  No automated partial refunds or legacy order imports. Reconcile before cutover.
- Run npm test. Set ONESUB_ROOT to a built OneSub checkout with the tenant
  reversal callback to also run the optional cross-repository test. The
  default tests use local PostgreSQL WebAssembly and simulated stores. Test against staging with independent connections before
  live traffic. Monitor event storage as each event includes a full snapshot.

## Workers sandbox

- Use a separate Worker, D1 database, Firebase project and OneSub purchase store per game
  and environment. Apply schema.sql to D1. Use wrangler.example.jsonc as an external
  config template. Keep credentials, app IDs and actual catalog outside this repository.
- Mount the Worker on the game's own origin under /v1/* (no cross-origin access).
  Use Firebase Auth on the client, including anonymous sign-in if desired. Link a
  permanent identity before purchases to preserve access after reinstall.
- Provide ONESUB_GATEWAY_TOKEN as a Worker secret. The HTTPS gateway in front of
  OneSub must enforce this Bearer token. ONESUB_ORIGIN is the HTTPS base URL
  including any gateway prefix (e.g. https://example.invalid/api/). The Worker
  appends onesub/purchase/validate. Configure any upstream tenant headers at the
  gateway. This is a gateway requirement, not a built-in
  OneSub header. Restrict direct origin access and use persistent purchase storage.
  Configure OneSub for the matching app, store environment and account binding.
- The client entry is dist/client.js after npm run build. Supply a fresh ID token
  through the callback. Never include server credentials in a client.

```ts
const game = createGame(location.origin, () => user.getIdToken());
const { customer } = await game.session();
const { revision, state } = await game.load();
await game.save({ revision, state: nextBoard });
```

A stale revision returns 409. Reload and resolve conflicts before retrying.
Save JSON is untrusted and limited to 256 KiB including the envelope.
Only the ledger determines paid balances.

## Consumable purchase flow

1. Bind the store purchase to customer (Apple appAccountToken or Google obfuscated
   account ID). Use a single unit of a configured consumable SKU.
2. Submit the signed Apple transaction or Google purchase token through
   `game.validatePurchase(platform, productId, receipt)`. The Worker calls
   [OneSub](https://github.com/jeonghwanko/onesub/blob/c60e6311ee7657df9dc2b696565b8287734bc1ae/packages/server/src/routes/purchase.ts)
   at POST /onesub/purchase/validate with server-owned userId, appId and type.
   Keep pending receipts for retry until recorded. Coordinate purchase completion
   with OneSub's consumption settings. Do not independently validate the same
   purchase through another client path.
3. Read game.economy() for the current assets and catalog. Both new and restored
   results use the same transaction key. PRODUCTS maps consumable IDs to paid
   diamond amounts or bundles. Keep IDs immutable and retain previous SKUs for retries.
   A paid bundle can exceed inventory capacity so a paid order is never discarded.
   Fetch localized cash prices from the store.

## Economy

Apply schema.sql again before upgrading. Stop legacy writes first. The new ledger
reads historical transaction IDs and initializes the first snapshot with previous
diamond balances and energy credits plus the new full starting meter. Never run
old and new writers together. Each accepted operation appends a full snapshot.
Size storage and plan compaction before high-frequency production play.

OFFERS defines server-approved exchanges. Costs and rewards are positive integer
maps. Spend diamonds through the diamonds key (free first). Only verified purchases
can issue paidDiamonds. Each item: key uses one stack in a 20-stack bag. Slots
increase capacity. Use unique permanent offer IDs, optional lifetime limit and
Unix-second startsAt (inclusive) and endsAt (exclusive). Free grants require a
limit. Every active offer is available to every authenticated player. Never use
these offers to represent unverified achievements or dungeon completions.

Energy starts at 100 and regenerates one unit per 120 seconds up to 100.
Purchased energy may exceed the cap. Recharge prices are 10, 20, 40, 80 then
160 diamonds, reset at UTC midnight. Pass the displayed price for energy.
Keep the same request ID per action across retries. A replay returns current state.

```ts
const catalog = await game.economy();
const offer = catalog.offers.find(o => o.id === 'energy_100')!;
const requestId = crypto.randomUUID();
await game.buyEnergy(requestId, offer.cost.diamonds);
// Example config only. Each exchange consumes and grants assets atomically.
await game.exchange('welcome', crypto.randomUUID());
await game.exchange('mine', crypto.randomUUID());
await game.exchange('mine', crypto.randomUUID());
const result = await game.exchange('forge', crypto.randomUUID());
console.log(result.assets['item:ingot']);
```

Before live use, test sandbox receipts on both stores, configure rate limits and
monitoring, and implement refund reconciliation and lost-device order recovery.
Subscriptions, permanent purchases, real-money purchase limits, offline board
synchronization are outside this package.

## Standalone Worker rewards and operations

For player calls on both backends, follow [Game API v1](API.md). The hosted
Node service does not expose admin or verified-ad routes. Its [private operator CLI](OPERATIONS.md) runs without a network listener. Use a separate
restricted Worker endpoint for these tools. Set its HTTPS base URL without
/v1, optionally including /api/{game_id} if a proxy strips that prefix.
The MCP client appends /v1/admin/{action} exactly once.

Reapply schema.sql before switching Workers. Configure these optional bindings on
the server. Absent campaigns are disabled. Example sandbox values:

```json
{
  "DAILY": [{"gold": 50}, {"energy": 10}],
  "COUPONS": {"example": {"expires": 2000000000, "rewards": {"gold": 50}}},
  "ADS": {"energy": {"energy": 25}}
}
```

- After session(), call attendance() and claimDaily(). The streak cycles the
  configured array and resets after a missed UTC day. Unclaimed streak is the
  next claim's streak. Dates and expiry use server Unix seconds.
- redeemCoupon(code) accepts case-sensitive, per-account codes until expiry.
  Never reuse codes. There is no shared redemption quota.
- mail() lists up to 100 active messages, earliest expiry first. Call
  claimMail(id) then refresh the inbox and economy. A successful retry means
  recorded, not an additional grant. Rewards bypass bag capacity just like paid
  bundles. Paid diamonds are forbidden for all operations in this section.
- Set distinct high-entropy Worker secrets ADMIN_TOKEN and AD_TOKEN. Never
  expose them to clients. A trusted verification service must validate the ad
  network signature and bind the placement, transaction and session customer
  before POST /v1/ads/verified with AD_TOKEN as Bearer and JSON
  `{ "customer": "...", "transaction": "...", "placement": "energy" }`.
  Use a globally unique transaction per impression without surrounding whitespace. The Worker uses configured
  rewards only. This endpoint does not accept raw ad network notifications.
- Run the local Mimi Seed MCP with MIMI_GAME_ORIGIN set to the HTTPS Worker
  origin (canonical HTTPS URL without credentials, query, fragment or dot segments)
  and MIMI_GAME_ADMIN_TOKEN matching ADMIN_TOKEN. Select the game domain
  if filtering tools. Inspect game_get_player before game_send_mail or
  game_grant_reward. Each write uses the standard MCP preview and confirmation
  flow. Reuse the same globally unique operation ID for retries.
- The corresponding admin routes accept POST /v1/admin/player (uid), grant
  (uid, id, rewards) and mail (same plus title and expires) with Bearer auth.
  Restrict these routes to trusted networks and rate limit before production.

## Isolated payment QA

See [the sandbox contract](SANDBOX.md) for the optional PostgreSQL test host. The normal runtime never imports this host.
