# Game API v1

## Base URL and login

Set the origin to `https://example.invalid/api/my_game`. Replace the host and
game ID with the values assigned by the operator. IDs match
`^[a-z][a-z0-9_]{0,47}$`. Both the SDK and Godot append `/v1` exactly once.
The only hosted player route format is `/api/{game_id}/v1/{operation}`.
Bare origins in the SDK target a standalone Worker mounted at its own root.

1. Sign in to the assigned Supabase project. Supply the non-anonymous
   session's short-lived `access_token` as `Authorization: Bearer <access_token>`.
   Google ID tokens, refresh tokens, project keys and local fixtures are invalid.
   A game configured with `guests` also accepts an anonymous session, only for
   session, economy and purchase (403 elsewhere until an identity is linked).
   The Node service checks the project's ES256 signature, issuer, authenticated
   audience and role, expiry, subject and session ID. Offline signature checks
   cannot detect logout before expiry. Clear local credentials on sign-out.
2. Call session with `{}`, then read the save and economy. Isolate local data by
   origin and customer. Never pass a client-selected uid or overwrite the current
   account with a guest save. Renew with the auth provider outside this API.
3. Send JSON with `Content-Type: application/json`, maximum 262144 bytes including
   the envelope. Responses below are HTTP 200. All timestamps are UTC Unix
   seconds except day, which counts UTC days since the epoch.

| Method | Path | JSON request | JSON result |
|---|---|---|---|
| POST | /v1/session | `{}` | `{"customer":"<uuid>"}`, stable for the same account |
| GET | /v1/save | none | initially `{"revision":0,"state":null}` |
| POST | /v1/save | `{"revision":0,"state":{"version":21,"state":{"coins":123}}}` | `{"revision":1}` |
| GET | /v1/economy | none | `assets`, `capacity`, `serverTime`, `nextEnergyAt`, `offers` and `purchases` |
| GET | /v1/wallet | none | `{"diamonds":0,"energy":100}` |
| GET | /v1/mail | none | array of `{id,title,rewards,expires}`, up to 100 unclaimed messages |
| POST | /v1/mail/claim | `{"id":"mail_001"}` | `{"recorded":true}` |
| GET | /v1/daily | none | `{day,claimed,streak,rewards}`, rewards may be null |
| POST | /v1/daily | `{}` | `{"recorded":true}` |
| POST | /v1/coupon | `{"code":"example"}` | `{"recorded":true}` |
| POST | /v1/energy | `{"requestId":"request_01","price":10}` | wallet |
| POST | /v1/exchange | `{"requestId":"request_02","productId":"offer"}` | economy |
| POST | /v1/purchase | `{platform,productId,receipt}` | 503 sales_disabled on the Node host |

## Consistency and errors

Save the entire game record inside state. Re-read after 409 or an ambiguous
timeout and reconcile versions before retrying. Never blindly overwrite a
newer save. Only the ledger grants assets. After a successful claim refresh
economy and replace the displayed balances. A replay can return recorded
without another grant. Reuse the same requestId for exchange retries.

Mail IDs and request IDs contain 8–80 letters, digits, underscores or hyphens.
Daily claims are unique per account and UTC day. Missed days reset the streak.
Coupons are case-sensitive, limited to 128 characters and unique per account.
Configure each game's optional `daily` array of asset maps and `coupons` map
of `{expires,rewards}` in the server credential. Missing campaigns are disabled.
Never reuse a coupon or mail ID. Do not enable local demo campaigns by default.

Errors have a string `error` field. Branch on HTTP status. Handle 400 malformed
input, 401 expired or invalid login, 404 unknown game or unavailable reward,
405 method, 409 conflict or insufficient balance, 413 size, 415 content type,
422 rejected purchase, 429 rate limit and 503 unavailable. Back off with jitter
on transient errors. Do not retry disabled sales. No player endpoint sends mail,
grants arbitrary rewards, accepts operator tokens or processes raw ad callbacks.

Unauthenticated GET /api/health checks the process. GET /api/ready checks the
database pools. Neither proves a particular user's login or a completed payment.
