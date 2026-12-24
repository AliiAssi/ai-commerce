# BEIT (بيت)

[![CI](https://github.com/AliiAssi/ai-commerce/actions/workflows/ci.yml/badge.svg)](https://github.com/AliiAssi/ai-commerce/actions/workflows/ci.yml)
[![Deploy](https://github.com/AliiAssi/ai-commerce/actions/workflows/deploy.yml/badge.svg)](https://github.com/AliiAssi/ai-commerce/actions/workflows/deploy.yml)

A storefront for Lebanese goods with Arabic and English search, an AI shopping assistant, and an
MCP server that lets outside agents query the same store.

**[Live demo](https://beit-lebanon.vercel.app/)** (payments are simulated, so nothing is charged)

| Home | Arabic search |
|---|---|
| ![BEIT home page with a 3D map of Lebanon](docs/images/beit-home.jpg) | ![Search results for olive oil in Arabic](docs/images/beit-arabic-search.jpg) |

## Architecture

Three independent services:

- **[`frontend/`](frontend/README.md)** — the user interface. Next.js 16 (App Router), React 19,
  Tailwind v4. Storefront, cart and checkout, account, admin, and the assistant widget. The
  only thing a browser ever talks to.
- **[`web/`](web/README.md)** — the store. A FastAPI JSON API under `/api/v1`: catalog, cart,
  checkout, orders, reviews, users, admin operations, and a proxy to the AI service.
- **[`ai/`](ai/README.md)** — the AI service. A chat-based shopping assistant answering from
  live store data (products, prices, stock, a signed-in customer's own orders), plus an MCP
  server at `/mcp` so any MCP client — Claude Code, Claude Desktop, MCP Inspector, a custom
  agent — can query the store the same way.

```
browser ──httpOnly cookie──▶ frontend ──Bearer──▶ web ──X-Internal-Key──▶ ai
                                                              │
                                                          Postgres
```

The session lives in an httpOnly cookie set by `frontend/`, which calls `web/` server-side.
The API's address and the token never reach the browser, so there is no CORS anywhere in the
repo. `ai/` never faces the browser at all, never sees more of a customer's data than their
own orders, and its credentials stay inside `web/`.

Built with Next.js, FastAPI, SQLAlchemy, OpenRouter and Postgres with pgvector. Everything also
runs locally.

The catalog ships seeded with demo data: real Lebanese goods (olive oil, ceramics, textiles
and more) standing in for a real catalog.

## Search

Shoppers can type in Arabic or English, with typos or a price limit ("soap from Tripoli under
$15"). A query goes through these steps:

1. The text is normalized and parsed into filters such as category, origin and price.
2. Postgres full-text search, fuzzy spelling matches (pg_trgm) and Gemini embeddings (pgvector)
   each return candidates.
3. Reciprocal rank fusion merges the lists into one ranking.
4. An optional reranker reorders the top results. It has a one-second limit, so a slow or
   unavailable reranker never blocks a search.

The code is in [`ai/app/application/search`](ai/app/application/search) and
[`ai/app/application/rerank`](ai/app/application/rerank).

## Run locally

Order matters — `web/` seeds the catalog that both other services read.

```bash
# 1. the store
cd web && uv sync
cp ../.env.example ../.env          # one shared .env at the repo root
uv run alembic upgrade head
uv run python -m app.application.jobs.seed_catalog
uv run uvicorn app.main:app --reload            # :8000

# 2. the UI
cd ../frontend && nvm use && npm install
cp .env.example .env.local          # API_BASE_URL points at :8000
npm run dev                                      # :3000

# 3. optional — the assistant
cd ../ai && uv sync
uv run alembic upgrade head
uv run uvicorn app.main:app --reload --port 8001
```

The Python services share **one** `.env` at the repo root; `frontend/` has its own
`.env.local`, because it needs different values and must never be handed the AI keys.

Without `AI_SERVICE_URL` + `INTERNAL_API_KEY` the store runs normally and the assistant simply
reports itself unavailable; set `AI_ENABLED=false` in `frontend/` to hide the widget entirely.

## Tests

| Service | Command | Needs |
|---|---|---|
| `web/` | `uv run pytest` | `TEST_DATABASE_URL` for the integration half, else it skips |
| `ai/` | `uv run pytest` | same |
| `frontend/` | `npm run test` | nothing — `fetch` is stubbed |
| `frontend/` | `npm run test:e2e:stack` | Docker; brings up its own Postgres and API |

The end-to-end suite is the one that catches the bugs the others structurally cannot — see
[frontend/tests/e2e/README.md](frontend/tests/e2e/README.md).

## CI

[.github/workflows/ci.yml](.github/workflows/ci.yml) runs three jobs on every push: `web`,
`ai`, and `frontend`. Each Python job gets a throwaway Postgres. The `frontend` job also
stands up the API, because `next build` prerenders real product pages and the Playwright suite
drives a real browser — so a broken prerender or a broken flow fails the PR, not the deploy.

## Deployment

The frontend runs on Vercel, the two Python services on a Google Cloud VM behind nginx, and the
database on Supabase. All three are described in OpenTofu under
[`infra/terraform`](infra/terraform).

[.github/workflows/deploy.yml](.github/workflows/deploy.yml) starts when CI passes on `main`. It
deploys the backend first and publishes the frontend only once the backend is healthy. If a
health check fails, [`infra/deploy/deploy.sh`](infra/deploy/deploy.sh) returns the VM to the
previous release (database migrations are not reverted).
