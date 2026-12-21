# AINPI frontend

The Next.js 15 App Router site served at <https://ainpi.dev>. The repository
README and `CLAUDE.md` at the repository root describe the project, its data
and its rules; this file only covers running the app.

## Run it

```bash
npm ci
cp .env.local .env          # Prisma reads .env
npm run dev                 # http://localhost:3000
npm run build               # prisma generate + next build
npm run lint
npm run test                # Vitest
npm run test:e2e            # Playwright
```

`.env.local` holds the Supabase URLs, the BigQuery settings and the email key.
The full list is in `CLAUDE.md` under "Required Environment Variables". A
local build needs either the Prisma URL or `SUPPRESSED_NPIS` once any NPI
removal request has been applied (see the NPI removal runbook in `CLAUDE.md`).

## Where things are

| Path | What |
| --- | --- |
| `src/app/` | Pages and API routes (`api/npd/*`, `api/v1/*`, `api/mcp`) |
| `src/lib/` | Data loaders, the rate limiter, the MCP server, provider lookup |
| `src/data/findings.ts` | The pre-registered hypothesis and finding catalog |
| `public/api/v1/` | The static public JSON contract |
| `prisma/` | Supabase schema; tables with row-level security come from `prisma/sql/*.sql` |
| `tests/`, `e2e/` | Vitest and Playwright |

The public API is documented at <https://ainpi.dev/developer>.
