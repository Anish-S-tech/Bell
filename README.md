# Swiggy Bell 9.2

Pre-order campus food on a timetable. Students order before a cut-off, pay only their own share over UPI, and collect a sealed bag at a known time and place (hostel desk, canteen shelf or restaurant counter). Bags nobody collects go on sale at half price ("Last-Bite").

The project has three parts:

| Folder | What it is | Stack |
|---|---|---|
| `backend/` | REST API, scheduler and Ledger MCP server | NestJS, TypeScript, PostgreSQL (Drizzle ORM) |
| `web/` | Customer and partner app. Runs on its own **or as a tab inside a host app such as Swiggy** | React 19, Vite, TanStack Query |
| `frontend/` | Single-file API test console (development only) | Plain HTML |

Design documents are in the repository root: `Swiggy Bell 9.2 — Final System Architecture.pdf`, `ER-Diagram-Database.pdf` and `Swiggy-data-base-plan-1.pdf`.

---

## Quick start (about 10 minutes)

### 1. Install the prerequisites

| Tool | Version | Check with |
|---|---|---|
| Node.js | **22 LTS** (20.19 or newer works) | `node -v` |
| npm | 10 or newer (comes with Node) | `npm -v` |
| PostgreSQL | **16** (optional, see option B below) | `psql --version` |
| Git | any recent version | `git --version` |

On Windows, install PostgreSQL with the EDB installer and remember the password you set for the `postgres` user. pgAdmin comes with it.

### 2. Install dependencies

From the project root:

```bash
npm run setup
```

This installs the root, `backend/` and `web/` dependencies in one go.

### 3. Set up the database

Pick **one** option.

**Option A: local PostgreSQL 16 (recommended; your data survives restarts)**

```bash
createdb -U postgres swiggy_bell        # or: pgAdmin → Databases → Create → "swiggy_bell"
cd backend
cp .env.example .env                    # Windows PowerShell: Copy-Item .env.example .env
```

Open `backend/.env` and set your password in `DATABASE_URL`:

```
DATABASE_URL=postgres://postgres:YOUR_PASSWORD@localhost:5432/swiggy_bell
```

> If your password contains special characters such as `@`, `#`, `/` or `:`, URL-encode them (`@` → `%40`, `#` → `%23`).

**Option B: no PostgreSQL install (in-memory; data is lost when it stops)**

```bash
cd backend
cp .env.example .env
npm run db:local                        # keep this terminal open: Postgres-compatible server on :5433
```

In `backend/.env`, set:

```
DATABASE_URL=postgres://postgres:postgres@localhost:5433/postgres
```

### 4. Create the tables and the demo data

In a terminal in `backend/`:

```bash
npm run db:reset
```

This drops and recreates the schema, runs the migrations, and seeds two fictional colleges. It then **replays the last 14 days through the real services** (about 1,500 orders), so it takes around **2 minutes**. Use `SEED_DAYS=3 npm run db:reset` for a faster, smaller seed.

> `db:reset` **deletes everything** in that database. Run it only against your own local database.

### 5. Run it

From the project root:

```bash
npm run dev
```

| What | URL |
|---|---|
| **Bell app** (hot reload) | http://localhost:5173 |
| **Host-app preview** (Bell as a tab in a Swiggy-style app) | http://localhost:5173/host-preview.html |
| API | http://localhost:3000 (health check: `/health`) |
| API test console | http://localhost:3000/app/ |

Stop everything with `Ctrl + C`.

### 6. Log in

On the login screen, click any **demo account** and it signs you in. To type a number yourself, use any seeded phone; in development the OTP is always **`123456`** (the app fills it in).

| Who | Phone |
|---|---|
| Student (Chennai) | 9000010001 to 9000010087 |
| Ops admin (every role, all partner tools) | 9000099999 |
| Kitchen staff | 9000110011 to 9000110017 |
| Rider | 9000110003 to 9000110006 |
| Hostel desk attendant | 9000110007 to 9000110010 |
| Campus lead / Dean | 9000110001 / 9000110002 |
| Pudukkottai campus (students) | 9000020001 to 9000020037 |

Partner accounts get a **Partner** section with kitchen run sheets, rider trips, desk scan-in, college reports and the scheduler. All the full lists are in [`backend/README.md`](backend/README.md).

---

## Things worth knowing before you test

- **Runs follow the real clock (IST).** Each run opens a few hours before its ready time and closes at a cut-off. What you can order depends on the time of day: the Tea-break run takes orders in the morning, Lunch-break around midday, the Women's hostel and Night runs from about 5 to 9 PM. Other runs show "Opens soon".
- **Payments are mocked.** With `PAYMENT_PROVIDER=mock`, the pay sheet confirms at once and can also simulate a failed payment. No real money moves.
- **The scheduler runs every 30 seconds** inside the API and moves runs along (open → lock → packed → ready → Last-Bite). To move it on demand, sign in as the ops admin and open Partner → Ops → *Run scheduler now*, or call `POST /ops/tick`.
- **OTP limit:** each phone can request 3 codes per 10 minutes. If you see "Too many codes requested", use another seeded phone.
- **Messages:** WhatsApp and push messages are printed in the API console unless their keys are set in `.env`.
- **Joining a college:** new users search for their college (only colleges on Bell are listed), then verify their college email with a 6-digit code. Seeded: Kaveri uses `@kaveri.test` or `@staff.kaveri.test`, and the email code is always `123456` in development. A college without email (seeded: Thenmozhi) uses its college code instead (`THENMOZHI26`); wrong codes are limited to 5 an hour. Email verification lasts until 30 June. Student or staff is optional. The login page's demo panel shows these and must go before a real pilot.
- **College and women's hostel:** verifying another college's email moves a user there; a user who joined by code can change college only until their first order, after that ops moves them (`PATCH /admin/campuses/:id/members` with `moveHere`). Any verified user can pick any desk, including the women's hostel block: the rider leaves sealed bags at the entrance and the warden hands each over against its bag code. There is no resident list.
- **Bell ops:** the ops account (seeded 9000099999) skips customer sign-up and lands on Partner → Ops, which lists every college on Bell with counts only (how students join, members, new this week, orders this month, on-time %, Last-Bite, today's runs). Tapping a college opens its College tab. Ops do not order from that account.
- **Ordering rules students see:** each run has a fixed "order by" time; students can cancel for a full refund until then. Kitchens switch a dish to "Sold out" per run (Partner → Kitchen), and dishes from a kitchen that is closed when the run cooks are greyed out. Only the owner collects a bag, or a friend with the owner's one-time delegate code; being in the same group is not enough.
- **Arrival:** the order page shows the batch (counts only), when the bag can be collected, and refreshes itself; "On the way" and "Ready" appear in the app (and as a browser notification if the student allows it). WhatsApp and push sending are still not connected.
- **After pulling these changes,** run `npm run db:migrate` in `backend/` (or `db:reset` and reseed) before starting the API. Migrations 0003 and 0004 add `campuses.email_domains`, the user's verified email and dates, the `email_codes` and `join_code_failures` tables, make `users.type` optional and remove `users.women_only_access`. An existing database has no email domains, so its colleges keep joining by college code until ops sets domains. Real email sending is not connected: outside development, asking for an email code answers `email_unavailable`.

---

## Bell as a Swiggy tab

The same web build can run inside a host app: an iframe on the web, or a WebView on Android, iOS or React Native. It takes the host's theme, accent colour and login, and leaves the bottom navigation to the host. Hosts load the SDK at `/sdk/bell-tab.js`.

- Try it at **http://localhost:5173/host-preview.html**. Open the **Bell** tab, then use the console on the left to switch theme or accent, open screens by deep link, press back, and watch every bridge message.
- Read [`web/INTEGRATION.md`](web/INTEGRATION.md) for the integration guide, message protocol and security checklist.
- The preview's "Continue with your Swiggy account" signs in seeded student 9000010001 using the development OTP. It does not work against a production server.

---

## Common commands

Run these from the **project root**:

| Command | What it does |
|---|---|
| `npm run setup` | Install all dependencies |
| `npm run dev` | API on :3000 and app on :5173 with hot reload |
| `npm run build` | Build the app (`web/dist`) and the API (`backend/dist`) |
| `npm start` | Production-style: one server on :3000 serves the API **and** the built app |

Run these in **`backend/`**:

| Command | What it does |
|---|---|
| `npm run db:reset` | Drop, migrate and seed (deletes all data) |
| `npm run db:migrate` | Apply new migrations only |
| `npm run db:generate` | Create a migration after changing `src/db/schema.ts` |
| `npm run db:local` | In-memory Postgres on :5433 |
| `npm run smoke` | 41 end-to-end checks against a running API (see the note below) |
| `npm run test:unit` | Unit tests (no database needed) |
| `npm run test:api` | API and security tests against a running, seeded API (`API_URL`, default `http://localhost:3100`). Order tests need a hostel run taking orders (Night run 7–9 PM IST, or the exam late run in exam week). Outside that window, seed and start the API with the same `BELL_CLOCK_SHIFT_MIN` (development only), for example `-150` at 10 PM |
| `npm run test:flow` | End-to-end order → cook → ride → desk → collect on a simulated clock, straight against a seeded database with no API connected. Moves that database's runs forward a day: run it last, then reseed |
| `npm run typecheck` | TypeScript check |
| `npm run mcp:check` | Start the Ledger MCP server and call two tools |

Run these in **`web/`**:

| Command | What it does |
|---|---|
| `npm run dev` | App only, on :5173 (the API must already be running) |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Production build to `web/dist` |

> **Smoke test timing:** `npm run smoke` places an order on tonight's **Night run**, which takes orders only from **7:00 PM to 9:00 PM IST**. Run it in that window, against a freshly seeded database. At other times it stops at "tonight's night run is open". That is expected and does not mean the API is broken.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `EADDRINUSE: address already in use :::3000` (or 5173) | Another copy is still running. Stop it, or find the process: on Windows `Get-NetTCPConnection -LocalPort 3000` then `Stop-Process -Id <id>`; on macOS or Linux `lsof -i :3000`. Or set a different `PORT` in `backend/.env`. |
| `password authentication failed for user "postgres"` | The password in `DATABASE_URL` is wrong, or has special characters that need URL-encoding. |
| `database "swiggy_bell" does not exist` | Run `createdb -U postgres swiggy_bell`, or create it in pgAdmin. |
| `createdb` / `psql` not found (Windows) | Add `C:\Program Files\PostgreSQL\16\bin` to PATH, or use pgAdmin. |
| App loads but every screen says "We could not reach Bell" | The API isn't running. Start it with `npm run dev` from the root, and check http://localhost:3000/health. |
| "No run is taking orders right now" | Normal outside run windows (see "Things worth knowing" above). Check back later, or look at upcoming runs. |
| "Too many codes requested" | OTP limit (3 per phone per 10 minutes). Use another seeded phone. |
| Empty app after `db:local` restarted | In-memory data is gone. Run `npm run db:reset` again. |
| `db:reset` is slow | Expected: it replays 14 days of activity. Use `SEED_DAYS=3` for a quick seed. |

---

## Project layout

```
Swiggy-Bell/
├── backend/
│   ├── src/db/schema.ts        all tables, enums and constraints
│   ├── src/domain/             pure rules: pricing, time, codes, vehicles, forecast
│   ├── src/services/           business logic: orders, payments, fulfilment, scheduler, reports
│   ├── src/http/               thin controllers (zod validation → service)
│   ├── src/mcp/                read-only Ledger MCP server
│   ├── seed/                   reference data and the 14-day replay
│   ├── scripts/                smoke test, in-memory Postgres, SQL helper
│   └── drizzle/                generated SQL migrations
├── web/
│   ├── src/pages/              one file per screen (Partner.tsx holds the partner tools)
│   ├── src/components/         UI kit, dish and run cards, payment and scan sheets, app shell
│   ├── src/state/              auth, cart, toasts
│   ├── src/integration/        host-app bridge (Bell as a tab)
│   ├── src/host-preview/       the demo host app
│   ├── public/sdk/             bell-tab.js SDK for host apps
│   └── INTEGRATION.md          host integration guide
└── frontend/                   API test console (served at /app/ in development)
```

More detail: [`backend/README.md`](backend/README.md) covers the API, data model, order flow and MCP server. [`web/README.md`](web/README.md) covers screens, routes and photos.

---

## Environment variables

`backend/.env` (copy it from `backend/.env.example`; **never commit `.env`**):

| Variable | Needed | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `PORT` | no | API port, default `3000` |
| `NODE_ENV` | yes | Must be exactly `development` (or `test`) for the fixed OTP `123456`, mock payments and the test console. Any other value, or none, gets production behaviour: real OTPs, a required 32-character `JWT_SECRET`, and `PAYMENT_PROVIDER=razorpay` |
| `JWT_SECRET` | yes in production | At least 32 random characters in production |
| `PAYMENT_PROVIDER` | no | `mock` (default) or `razorpay` (with the `RAZORPAY_*` keys) |
| `WHATSAPP_*`, `FCM_SERVER_KEY` | no | Real messaging; when blank, messages are logged to the console |
| `BELL_FRAME_ANCESTORS` | no | Web host origins allowed to embed Bell in an iframe |
| `SCHEDULER_TICK_SECONDS` | no | Scheduler interval; `0` turns it off |

`web/` (optional, at build time):

| Variable | Meaning |
|---|---|
| `VITE_API_URL` | Call an API on another host (default: same origin) |
| `API_URL` | Where the dev server forwards API calls (default `http://localhost:3000`) |
| `VITE_HOST_ORIGINS` | Comma-separated host origins allowed to talk to Bell when it is embedded |

---

## Contributing

1. Branch from `main`, for example `feature/last-bite-filters`.
2. Before you push, run `npm run typecheck` in `backend/` and `web/`, and run `npm run build` from the root.
3. If you change `backend/src/db/schema.ts`, run `npm run db:generate` and commit the new file in `backend/drizzle/`.
4. Never commit `.env`, `node_modules/` or `dist/` (the root `.gitignore` already excludes them).

All colleges, kitchens and people in the seed data are fictional. Food photos are from Wikimedia Commons; their credits are on the app's About page.
