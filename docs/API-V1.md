# Mise API v1 (read-only)

Base: `https://misesuite.com/api/v1`
Auth: `Authorization: Bearer mise_live_...` (key is bound to one restaurant). Limit: 60 requests/min.
Range endpoints take `?from=YYYY-MM-DD&to=YYYY-MM-DD` (max 92 days).

- `GET /me` — restaurant name/id.
- `GET /shifts` — shifts with `expenses` and `inkassations`.
- `GET /expenses` — all shift expenses with date (salary-related ones have `employee_id`).
- `GET /inkassations` — `inkassations` (with `salary`, `salary_note`) and balance `topups`.
- `GET /salary` — `payments`, `advances`, `absences`, `card_amounts`.
- `GET /employees` — name, salary, deduct_per_absence, card_amount, is_active.
- `GET /stock` — current hookah tobacco stock.

Errors: 401 bad/revoked key, 400 bad range, 429 rate limit.
Revoke: set `revoked_at = now()` on the row in `api_keys`.
