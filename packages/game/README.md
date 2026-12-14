# Mimi Seed Game

Independent, unpublished Workers + D1 package. Run `npm ci && npm test` here on Node 24.
Tests use SQLite, a local signing key and simulated OneSub replies. The root release
and test scripts do not install this package.

## Sandbox

- Use a separate Worker, D1 database, Firebase project and OneSub purchase store per game
  and environment. Apply schema.sql to D1. Use wrangler.example.jsonc as an external
  config template. Keep credentials, app IDs and actual catalog outside this repository.
- Mount the Worker on the game's own origin under /v1/* (no cross-origin access).
  Use Firebase Auth on the client, including anonymous sign-in if desired. Link a
  permanent identity before purchases to preserve access after reinstall.
- Provide ONESUB_GATEWAY_TOKEN as a Worker secret. The HTTPS gateway in front of
  OneSub must enforce this Bearer token. This is a gateway requirement, not a built-in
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
   account ID). Use a single unit of a configured diamond SKU.
2. Submit the signed Apple transaction or Google purchase token through
   `game.validatePurchase(platform, productId, receipt)`. The Worker calls
   [OneSub](https://github.com/jeonghwanko/onesub/blob/c60e6311ee7657df9dc2b696565b8287734bc1ae/packages/server/src/routes/purchase.ts)
   at POST /onesub/purchase/validate with server-owned userId, appId and type.
   Keep pending receipts for retry until recorded. Coordinate purchase completion
   with OneSub's consumption settings. Do not independently validate the same
   purchase through another client path.
3. Read game.wallet(). Both new and restored results use the same transaction key.
   game.buyEnergy(crypto.randomUUID()) exchanges 10 diamonds for 100 energy credits.
   Reuse the same ID on network retries. Credits are cumulative in this prototype.

Before live use, test sandbox receipts on both stores, configure rate limits and
monitoring, and implement refund reconciliation, energy consumption and recovery
of pending orders after device loss. Subscriptions, permanent items, game-specific
pricing and administrative MCP tools are outside this initial package.
