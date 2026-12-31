# PostgreSQL payment sandbox

Use a separate database and role with a single private game_qa_* schema in search_path. Provision postgres.sql followed by sandbox.sql as its owner. Do not grant the runtime role access to any live schema. The production runtime does not mount sandbox routes.

After npm run build, sandboxServer({ id, issuer, pool, products, verify }) returns a Node server. Bind to loopback behind a trusted HTTPS proxy. The tenant ID must end in _qa or _ios. Use a dedicated pool per tenant. The issuer is the Supabase origin. Anonymous accounts are refused; a host that accepts guests verifies with supabaseSession from dist/worker.js instead.

Under /api/<tenant>/v1, POST session establishes a customer UUID. GET economy returns the sandbox marker, customer, assets, available SKU IDs and adFree with adFreeUntil in epoch milliseconds. POST apple/test and POST google/test accept platform, productId and receipt. POST purchase remains disabled. All player requests require a Supabase bearer token.

The server-owned catalog supplies id, kind, level, limit and grant. Optional week policies use count and UTC Mondays. Active passes use days, daily, bonus and bonusDays. Set sandbox_levels only through trusted test provisioning. Snapshot each policy at purchase. Refunds reverse accrued rewards and stop future installments.

Supply verify(platform, sku, kind, receipt) from a trusted host. It must verify the app, signed Apple sandbox transaction or Google API test response, SKU, quantity, purchase state and account binding. Return test true, platform, sku, customer, stable id, bought, revoked and subscription expires in milliseconds. Never use user input as verification output. Keep raw receipts out of logs and storage. Use a token digest for Play order identity.

For trusted event redelivery use sandboxLedger(pool, products, verify)(null, 'reconcile', {platform, productId, receipt}). This revalidates evidence and derives the recipient from the store account. There is no HTTP reversal command. A verified reversal arriving before delivery permanently blocks that order. Provision notification delivery separately. A stale receipt alone cannot reveal later refunds.

Run npm test. Set ONESUB_ROOT to a locally built OneSub checkout for the optional tenant integration test.

## Account-bound catalog

The QA ledger accepts a pass with an empty initial grant only when its daily reward is nonempty.
Day one includes the first daily grant and any scheduled day-one bonus. Replays accrue only
the remaining days. A reversal uses the recorded grant, including prior daily accruals.

Keep the normal tenant billing configuration absent. The optional catalogVersion 1 host
requires a fresh private paid.sql schema, explicit role grants and RLS policies, a matching
tenant binding and verified refund handling. Do not migrate an existing order history by
switching flags. Keep trusted paid_levels current before exposing level-gated products.
The host derives kind from its catalog. Use limit none for a subscription. Its display limit
is active. The shop reads customer, sandbox, purchases and eligibility from economy.
A purchase acknowledgement must match customer and productId. No local save grants are allowed.
Expired subscriptions lose their benefits by server time. Connect and verify the trusted store
notification pipeline for early revocations before authorizing any rollout.
