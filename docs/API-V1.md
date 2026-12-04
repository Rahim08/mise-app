# Mise API v1 (read-only)

Base: `https://misesuite.com/api/v1`
Auth: `Authorization: Bearer mise_live_...` (key is bound to one restaurant). Limit: 60 requests/min.

- `GET /me` — restaurant name/id.
- `GET /shifts?from=YYYY-MM-DD&to=YYYY-MM-DD` — shifts (max 92 days) with `expenses` and `inkassations`. Salary data excluded.
- `GET /stock` — current hookah tobacco stock.

Errors: 401 bad/revoked key, 400 bad range, 429 rate limit.
Revoke: set `revoked_at = now()` on the row in `api_keys`.
