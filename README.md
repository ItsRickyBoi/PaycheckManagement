# Spending Tracker

Self-hosted personal and household finance web application built with Node.js, Express, SQLite (`better-sqlite3`), and vanilla HTML/CSS/JS. Tracks daily expenses in IDR across custom billing cycles (default 25th–24th, `Asia/Jakarta`), shared household budgeting, live investment portfolios (Reksa Dana, IDX stocks, and crypto), standalone HTML reports, and Discord webhook alerts.

## Features

- **Dashboard & Spending Ledger** (`/`, `/spending`, `/categories`): Quick-add expense modal (`N` shortcut) with user-scoped top-5 frequent presets (`GET /api/expenses/presets`), search/filter/pagination, cycle totals, pace-adjusted cycle-over-cycle delta pill, daily average, category breakdown charts, customizable color-coded categories (archives categories that have expenses), per-member `All / Member` filtering with `By Member` breakdown card/badges in shared workspaces, and mobile 5-tab bottom nav with a shared `More` sheet.
- **Live Cross-Device Updates** (`/api/events`): Server-Sent Events (SSE) push workspace updates across open Dashboard, Spending, Budget, and Savings tabs in real time without manual refresh (defers while typing or editing forms).
- **Budgeting & Spending Habits** (`/budget`): Per-member monthly salaries summed into combined household income, per-member cycle adjustments (`extraIncome` / salary overrides), shared savings target, per-member `By Member` table and `All / Member` filter, category spending limits, weekday/weekend habit analysis, and automatic 80% / 100% Discord budget alerts.
- **Google Colab AI Habit Coach** (`/budget`, `/`, `/workspace`, `colab/habit_analyzer.ipynb`): Runs `scikit-learn` `IsolationForest` and local 4-bit `Qwen3-14B` (`unsloth/Qwen3-14B-unsloth-bnb-4bit`) on Colab T4 GPU (with deterministic CPU fallback) — no paid LLM API keys. Uses owner-managed SHA-256-hashed `st_ai_*` Bearer tokens (`GET /api/ai/export`, `POST /api/ai/insights`) with live SSE updates to the Budget coach card and Dashboard summary banner.
- **Savings & Portfolio** (`/savings`):
  - **Reksa Dana** (mutual funds via Bibit SSR with `reksadana.risanb.com` fallback).
  - **IDX Stocks** (`*.JK` tracked in 100-share lots via Yahoo Finance, plus live `^JKSE` IHSG benchmark chart).
  - **Crypto** (`<SYM>-USD` converted to IDR via `IDR=X` at 8-decimal precision, showing both IDR value and USD unit price).
  - **Savings Goals** (`/savings#goals-section`, `/api/goals`, Dashboard summary strip): Workspace-shared standalone goal buckets with target amounts, optional deadlines/colors, `+ Add` / `Withdraw` contribution ledger with author attribution (blocks overdrafts and unsafe entry deletions), `Completed` badge at 100%, archive/restore/delete, and live SSE sync.
  - Market-price deposits or exact unit/lot/coin edits, interactive historical charts (`1M`, `3M`, `6M`, `1Y`, `ALL`), and scheduled weekday 19:30 WIB Discord 1-day + all-time P&L reports.
- **Installable PWA**: Web app manifest (`/manifest.json`), generated emerald `Rp` icons (`/icons/*`), static-only service worker (`/sw.js`, never caches `/api/*`, `/auth/*`, `/login`, or report HTML), offline fallback (`/offline.html`), home-screen `Add Spending` shortcut (`/?quickAdd=1`), and optional `Install app` prompt button in the sidebar and mobile `More` sheet.
- **Standalone HTML Reports** (`/reports`): Interactive preview with Chart.js, preset & custom date ranges (up to 5 years), Print / PDF export, and self-contained `.html` download containing summary stats, budget summary, spending habits, member breakdown, portfolio snapshot, and entry ledger. Automatically dispatched via Discord at cycle close with catch-up on downtime.
- **Collaborative Workspaces** (`/workspace`): Single workspace per user with data-loss warning when joining another workspace, auto-generated `@handle` (`@slug_xxxx`) for login and invites, shared spending/budget/savings with preserved `Added By` author attribution, owner-editable member salaries/cycle income (non-owners edit their own only), instant access revocation when removed, and per-account password management.
- **Super Admin** (`/admin`): Single `super_admin` account enforced by SQLite partial unique index (first user on a fresh DB, or `rik` via migration `010_super_admin.sql`). Dedicated `/admin` page (hidden from non-admins; `403` server-side) to create users with copyable one-time credentials, list account/lock status, unlock accounts, reset other users' passwords, and delete users safely (reassigning shared-workspace ownership/expenses and clearing solo data).
- **Security**: `bcrypt` (cost 12) password hashing, DB-backed 5-attempt / 15-minute account lockout across username & `@handle`, SQLite session store (`__Host-sid` in production), double-submit CSRF protection (`csrf-csrf`), strict `'self'` Helmet CSP (including `fontSrc`, `workerSrc`, and `manifestSrc`; per-request nonce on report previews), `Permissions-Policy`, loopback-gated `CF-Connecting-IP` trust, rate limiting (`login`, `invite`, `ai`, `admin`, `api`), and Discord alerts on lockouts, password changes, admin password resets, and user deletions.

## Tech Stack

- **Backend**: Node.js, Express, `better-sqlite3`, Zod, Luxon, `node-cron`, Pino
- **Frontend**: Vanilla ES modules, Monochrome + Emerald design system (`design-system/spending-tracker/MASTER.md`, dark & light themes), self-hosted `IBM Plex Sans` & `IBM Plex Mono` (`@fontsource`), local `gsap` motion, bundled Chart.js (`chart.js`)
- **Security**: `helmet`, `express-session`, `better-sqlite3-session-store`, `csrf-csrf`, `express-rate-limit`, `bcrypt`
- **Tests**: Node built-in test runner (`node --test`) + `supertest`

## Quick Start

### 1. Prerequisites

- Node.js 20+ (with `npm`)
- Optional: `cloudflared` (Cloudflare Tunnel) and `pm2` for production hosting

### 2. Install & Configure

```bash
npm install
cp .env.example .env
```

Edit `.env` and set strong random values (at least 32 characters; 64+ recommended) for `SESSION_SECRET` and `CSRF_SECRET`:

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | Set `production` behind HTTPS / Cloudflare Tunnel (`__Host-` secure cookies & HSTS) |
| `PORT` | No | `3000` | HTTP port bound to `HOST` (defaults to `127.0.0.1`) |
| `SESSION_SECRET` | **Yes** | — | Express session signing secret (min 32 chars) |
| `CSRF_SECRET` | **Yes** | — | Double-submit CSRF secret (min 32 chars) |
| `DATABASE_PATH` | No | `./data/app.db` | SQLite database file path (auto-migrates on boot) |
| `DISCORD_WEBHOOK_URL` | No | — | Discord webhook for expenses, budget alerts, monthly reports, and security alerts |
| `DISCORD_SAVINGS_WEBHOOK_URL` | No | — | Dedicated Discord webhook for weekday 19:30 WIB portfolio P&L reports |
| `APP_TIMEZONE` | No | `Asia/Jakarta` | IANA timezone for billing cycles and schedules |
| `MONTHLY_REPORT_TIME` | No | `23:55` | `HH:MM` (24h) on cycle end day to send monthly report |
| `CYCLE_START_DAY` | No | `25` | Billing cycle start day (`1`–`28`) |
| `PUBLIC_URL` | No | — | Public HTTPS URL used in Discord embed links |
| `BACKUP_DIR` | No | `./data/backups` | Online SQLite backup directory |
| `COLAB_NOTEBOOK_URL` | No | — | Saved Google Colab notebook URL (`https://colab.research.google.com/...`) for the `Run in Colab ↗` button |

### 3. Create User(s) & Run

Create your first account (or add/reset accounts later):

```bash
npm run create-user
# or on Windows: create-user.bat
```

CLI flags are also supported: `node scripts/create-user.js --add --username <name> --password <pass> --name "<Display Name>"` (or `--force` to reset a password and revoke active sessions).

Start the server:

```bash
npm start
# or dev auto-reload:
npm run dev
```

Open `http://127.0.0.1:3000` in your browser.

### Production (PM2 + Cloudflare Tunnel)

```bash
pm2 start ecosystem.config.js
```

`src/server.js` binds to `127.0.0.1` by default and trusts `CF-Connecting-IP` only when the peer connection is loopback (`cloudflared`). Run `cloudflared tunnel --url http://127.0.0.1:3000 run <tunnel-id>` to expose it via Cloudflare Tunnel.

## Scripts & Testing

| Command | Description |
| --- | --- |
| `npm start` | Run production server (`src/server.js`) |
| `npm run dev` | Run server with `node --watch` |
| `npm run create-user` | Interactive CLI to create a user, add a member, or reset a password |
| `npm run backup` | Write an online SQLite backup to `BACKUP_DIR` |
| `npm test` | Run all integration and unit tests (`node --test`) |

On Windows PowerShell with execution policy restrictions, use `npm.cmd test` or `node --test`.

## Project Structure

```text
colab/
  habit_analyzer.ipynb   Google Colab notebook (pandas + IsolationForest + 4-bit Qwen3-14B)
src/
  app.js                 Express app wiring, static routes, middleware
  config.js              Zod-validated environment configuration
  server.js              HTTP server, Pino logger, scheduler startup
  db/
    index.js             SQLite connection (WAL, foreign keys, auto-migrate)
    migrate.js           Forward-only SQL migration runner & seed helpers
    migrations/          001_init.sql .. 011_savings_goals.sql
  lib/                   Billing cycle math, Jakarta dates, IDR formatting
  middleware/            Helmet CSP, rate limiters, SQLite sessions, CSRF, auth/workspace/admin guards
  report/                Standalone HTML report renderer, template, and CSS
  routes/                Express routers (/api/auth, /expenses, /categories, /budget, /savings, /goals, /workspace, /reports, /ai, /admin)
  services/              Business logic, market feeds, goals, AI export/insights, admin, notification outbox, Discord embeds, cron scheduler
  validation/            Zod request schemas
design-system/
  spending-tracker/      MASTER.md design system specification
public/
  auth/                  Split editorial login page
  pwa/                   manifest.json, static-only sw.js, offline.html, and PNG icons
  app/                   Authenticated multi-page UI (HTML, CSS tokens/components, ES modules)
scripts/                 User management & SQLite online backup CLIs
tests/                   Node test suite (API, security, admin, AI, budgets, savings, scheduler, workspaces)
```
