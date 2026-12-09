# Imspoof

Android (Expo) app + Roblox Studio plugin pairing service for the "Spoof ID Animation dan Audio" flow.

## Pairing bridge storage

The Studio-link pairing API (`/api/bridge/*`) stores short-lived sessions in one of two backends, selected automatically at startup:

| Backend | When | Notes |
| --- | --- | --- |
| MySQL (drizzle) | `DATABASE_URL`, `MYSQL_URL`, or `MYSQL_PUBLIC_URL` is set | Recommended for multi-instance deploys. Run `pnpm db:push` once to create the tables. |
| Embedded JSON file | no database env var set | Works out of the box on a single instance (e.g. one Railway service). Sessions persist to `BRIDGE_STORE_PATH` (default `./data/bridge-sessions.json`). |

The embedded backend exists because the production image has no database by default, which used to make `POST /api/bridge/sessions` fail with `503 Layanan pairing belum siap.` — the app then never showed a pairing code even though `/api/bridge/health` returned `ok: true`. Check the health endpoint to see which mode is active:

```
curl https://<your-host>/api/bridge/health
# {"ok":true,"service":"ispoofermotion-bridge","storage":"embedded","dbConfigured":false,"dbOk":true,"dbError":null}
```

Notes for the embedded backend:

- Single instance only — do not scale the service horizontally without MySQL.
- Pairing codes live for 10 minutes, so ephemeral storage is usually fine.
- To survive redeploys, mount a volume at `/app/data` (the Dockerfile sets `BRIDGE_STORE_PATH=/app/data/bridge-sessions.json`).
- To use MySQL instead, provision a MySQL service and set `DATABASE_URL`, then run `pnpm db:push` (or apply the SQL files in `drizzle/`) once.
