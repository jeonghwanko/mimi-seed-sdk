# PostgreSQL payment sandbox

Use a separate database and role with a single private game_qa_* schema in search_path. Provision postgres.sql followed by sandbox.sql as its owner. Do not grant the runtime role access to any live schema. The production runtime does not mount sandbox routes.

After npm run build, sandboxServer({ id, issuer, pool, products, verify }) returns a Node server. Bind to loopback behind a trusted HTTPS proxy. The tenant ID must end in _qa or _ios. Use a dedicated pool per tenant. The issuer is the Supabase origin. Anonymous accounts are refused.

Under /api/<tenant>/v1, POST session establishes a customer UUID. GET economy returns the sandbox marker, customer, assets, available SKU IDs and adFree with adFreeUntil in epoch milliseconds. POST apple/test and POST google/test accept platform, productId and receipt. POST purchase remains disabled. All player requests require a Supabase bearer token.

The server-owned catalog supplies id, kind, level, limit and grant. Optional week policies use count and UTC Mondays. Active passes use days, daily, bonus and bonusDays. Set sandbox_levels only through trusted test provisioning. Snapshot each policy at purchase. Refunds reverse accrued rewards and stop future installments.

Supply verify(platform, sku, kind, receipt) from a trusted host. It must verify the app, signed Apple sandbox transaction or Google API test response, SKU, quantity, purchase state and account binding. Return test true, platform, sku, customer, stable id, bought, revoked and subscription expires in milliseconds. Never use user input as verification output. Keep raw receipts out of logs and storage. Use a token digest for Play order identity.

For trusted event redelivery use sandboxLedger(pool, products, verify)(null, 'reconcile', {platform, productId, receipt}). This revalidates evidence and derives the recipient from the store account. There is no HTTP reversal command. A verified reversal arriving before delivery permanently blocks that order. Provision notification delivery separately. A stale receipt alone cannot reveal later refunds.

Run npm test. Set ONESUB_ROOT to a locally built OneSub checkout for the optional tenant integration test.
