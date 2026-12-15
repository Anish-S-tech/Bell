# Swiggy Bell 9.2 — Backend

Pre-order timetable for campus food: order before a cut-off, pay your own share, collect at a known time and place.
NestJS + TypeScript, PostgreSQL via Drizzle ORM, phone-OTP login, UPI payments (mock or Razorpay), and a read-only Ledger MCP server.

## Run it

**With your local PostgreSQL 16**

```bash
cd backend
npm install
createdb -U postgres swiggy_bell          # or create it in pgAdmin
cp .env.example .env                      # set DATABASE_URL with your postgres password
npm run db:reset                          # migrate + seed (about 2 minutes)
npm run dev                               # build and start on http://localhost:3000
npm run smoke                             # 41 end-to-end checks against the running API
```

**Without installing Postgres** (in-memory; data is lost when it stops)

```bash
npm run db:local                          # terminal 1: Postgres-compatible server on :5433
# .env: DATABASE_URL=postgres://postgres:postgres@localhost:5433/postgres
npm run db:reset && npm run dev           # terminal 2
```

Log in with any seeded phone. The development OTP is always `123456`.

**The app.** The customer and partner app lives in `../web` (see its README). Once built (`npm run build` in the project root), this server serves it at **http://localhost:3000/** alongside the API: browser page loads get the app, JSON requests reach the controllers. For hot reload during development run `npm run dev` in the project root instead (API on :3000, app on :5173).

**API test tool.** Outside production the single-file tool in `../frontend` is served at **http://localhost:3000/app/**: an API console for every endpoint with a live request log.

| Who | Phone |
|---|---|
| Bell ops admin (every role) | 9000099999 |
| Chennai campus lead / Dean | 9000110001 / 9000110002 |
| Chennai riders | 9000110003–06 |
| Chennai desk attendants (Cauvery, Vaigai, warden desk, gate) | 9000110007–10 |
| Chennai kitchens (canteen, juice bar, Bowl Theory, Wraps, Kulfi, Instamart, Kumaran) | 9000110011–17 |
| Chennai students, staff, visitors | 9000010001–9000010087 |
| Pudukkottai campus lead / Principal / riders / gate / canteen | 9000120001–06 |
| Pudukkottai students and staff | 9000020001–9000020037 |

## Seed data

Every college, kitchen and person is fictional.

- **Kaveri Institute of Technology, Chennai** (Mode D): canteen shelf and juice bar (L1), three hostel desks plus a gate desk for staff (L2), a biryani hotel for weekend outings (L3), Instamart add-ons. Runs: 10:30 tea break, 12:45 lunch break, 8:15 PM women's hostel run (before the 9:30 PM curfew), 10:15 PM night run, 12:15 AM exam run (exam week), weekend outing.
- **Thenmozhi College of Engineering, Pudukkottai** (Mode C): canteen (L1) and one gate desk (L2), served by a hotel that is not on Swiggy and gets its run sheet on WhatsApp. L3 is switched off.

The seed does not insert finished records. It **replays the last 14 days through the real services** on a manual clock: orders, group links, payments, locks, run sheets, packing, riders, desk scans with probe readings, "Ready", collections, delegate codes, Last-Bite, late kitchens and credits. Today is replayed up to the current time, so tonight's runs are open. A typical seed gives about 1,500 orders and 9,000 Ledger scans.
`SEED_DAYS=7 npm run db:reset` changes the history length.

## How an order flows

```
open (trigger message) ─► orders + UPI ─► lock T-75 ─► run sheet + vehicles ─► packed T-25
   ─► rider pickup ─► desk scan + probes T-10 ─► "Ready" at T ─► scan-to-collect ─► Last-Bite at T+30
```

The scheduler (`src/services/scheduler.service.ts`) runs every 30 s. Every step is idempotent and driven by timestamps stored on the run, so it can stop and restart safely. `POST /ops/tick` runs it on demand.

## API

| Area | Endpoints |
|---|---|
| Login | `POST /auth/otp/request`, `POST /auth/otp/verify` |
| Browse | `GET /campuses`, `/campuses/:id`, `/campuses/:id/runs`, `/campuses/:id/snap?lane=L2&time=22:00`, `/runs/:id`, `/runs/:id/activity`, `/pickup-points/:id/last-bite` |
| Account | `GET/PATCH /me`, `POST /me/college/email` and `/me/college/verify` (join by college email), `GET /me/orders`, `/me/orders/:id`, `/me/credits`, `/me/savings`, `/me/notifications` |
| Order | `POST /orders/quote`, `POST /orders`, `POST /me/orders/:id/cancel` (until the cut-off), `POST /me/orders/:id/delegate`, `POST /me/orders/:id/leaving-now`, `POST /runs/:id/waitlist` |
| Group | `POST /share-links`, `GET /share-links/:code` |
| Collect | `POST /collect` (owner, or a friend with the delegate code), `POST /collect/group` (`{ bags: [{ bagCode, delegateCode }] }`), `POST /last-bite/:id/buy` |
| Payments | `POST /payments/webhooks/razorpay`; dev only: `POST /payments/mock/:id/succeed` and `/fail` |
| Kitchen | `GET /kitchen/run-sheets`, `POST /kitchen/batches/:id/pack`, `GET /kitchen/menus`, `PATCH /kitchen/runs/:runId/items/:itemId` (sold out) |
| Rider | `GET /rider/assignments`, `POST /rider/assignments/:id/pickup`, `/leave-desk` |
| Desk | `GET /desk/batches`, `/desk/batches/:id/bags`, `POST /desk/batches/:id/arrival` |
| College admin | college code (`GET /admin/campuses/:id/join-code`, `POST …/join-code/rotate`), lanes (kill switch), pickup points, kitchens and whitelist, menu items, mess menu, calendar, schedules, run menu, cancel run, members (`PATCH /admin/campuses/:id/members` with `moveHere`: ops only, moves a user to this college) |
| Reports | monthly page, waste, kitchen on-time, density, attendant payouts, bag trace, run summary |
| Ops | `POST /ops/tick`, `GET /ops/colleges` (every college: how students join, members, new this week, orders and value this month, on-time %, Last-Bite, today's runs; counts only, no personal data) |

Errors are `{ code, message }` with a stable `code` (for example `run_full`, `one_kitchen`, `small_basket`, `after_curfew`, `no_freezer`, `not_ready`, `sold_out`, `kitchen_closed`, `past_cutoff`, `bad_join_code`, `not_your_bag`).

## Ledger MCP server

Read-only. Lets a dean, canteen manager or ops lead ask the Ledger questions in plain language. Tools: `list_campuses`, `campus_month_report`, `kitchen_on_time`, `waste_report`, `pickup_point_density`, `trace_bag`, `runs_on_day`, `attendant_payouts`.

```bash
npm run mcp:check        # starts it, lists the tools, calls two
```

Claude Desktop or Claude Code config:

```json
{
  "mcpServers": {
    "bell-ledger": {
      "command": "npx",
      "args": ["tsx", "C:/Users/HP/Swiggy-Bell/backend/src/mcp/ledger-server.ts"],
      "env": { "DATABASE_URL_READONLY": "postgres://bell_readonly:PASSWORD@localhost:5432/swiggy_bell" }
    }
  }
}
```

Create the read-only role once:

```sql
CREATE ROLE bell_readonly LOGIN PASSWORD 'choose-one';
GRANT CONNECT ON DATABASE swiggy_bell TO bell_readonly;
GRANT USAGE ON SCHEMA public TO bell_readonly;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO bell_readonly;
```

## Changes from the database plan (v4)

| Plan v4 | Built | Why |
|---|---|---|
| `STUDENT` with verification | `users` for anyone + saved pickup point | Staff and visitors order too; no verification |
| `ACTOR` table | `staff_roles` on `users` | Riders, kitchens, desks and admins log in the same way |
| One 4-digit code per group | Per-person bag code (QR) + one-time delegate code; any paid group member can collect the group's bags | Keeps "who took which bag" (SYS-052) and SYS-005 |
| Physical layer by volume and weight, group covers | Packages per kitchen and temperature, containers, container loads; vehicles by order count | Matches SYS-032 (8 per bike, auto at 19+); simpler |
| Floor crates | Crates per drop point | As decided |
| Mess menu by OCR | Typed in by ops (`PUT /admin/campuses/:id/mess-menu`) | Menus change rarely |
| — | Added: lane switches, whitelist, calendar, schedules and schedule menus, Last-Bite, waitlist, payer phone and VPA, credit ledger | Requirements with no table in v4 |

Kept from v4: Run → DeliveryBatch (one handover point) → Slot (`orders`) → Package; three separate lifecycles; amounts in paise; snapshots of price and fee; one captured payment per order; webhook dedupe; outbox; audit log; composite FK so an order's kitchen batch is in the order's own batch.

## Not done yet

- **SMS**: OTP is fixed to `123456` outside production. Wire MSG91 or Twilio in `AuthService.requestOtp`.
- **WhatsApp and push**: sent only if `WHATSAPP_*` / `FCM_SERVER_KEY` are set; otherwise logged to the console. The push call uses FCM's legacy API as a placeholder; use the Firebase Admin SDK in production.
- **Razorpay**: implemented, but not tried against a live account (no keys here). The mock gateway is the default.
- **Weather** in the forecast is fixed at 1.0. Machine learning comes after 8 weeks of data, as planned.
- **Riders** are assigned at lock time (round robin). The architecture books them the day before.
- **Automated tests**: `npm run test:unit` (domain rules, security config), `npm run test:api` (API, access matrix, campus isolation; needs a running seeded API), `npm run test:flow` (one full order-to-collection flow on a simulated clock) plus the smoke script. Checkout now locks the run and user rows, but race-condition tests need a real Postgres, not PGlite.
- **Student verification**: joining a college means verifying an address at its email domain with a 6-digit code (codes expire in 10 minutes, 5 tries; 3 sends per user per 10 minutes and 5 per address per hour). One verified email belongs to one account; verifying it elsewhere moves it and tells the old account. The college code is a backup for colleges without email, with 5 wrong tries an hour. Before a pilot: connect an email provider in `src/common/email.ts`, set up SPF, DKIM and DMARC, test delivery to the pilot college's inboxes, and get legal advice on students under 18 (DPDP Act).

## Layout

```
src/db/schema.ts            all tables, enums, constraints
src/domain/                 pure rules: pricing, time, codes, vehicles, forecast, trigger messages
src/services/               business logic (orders, payments, fulfilment, scheduler, admin, Ledger queries)
src/http/                   controllers (thin: validate with zod, call a service)
src/mcp/ledger-server.ts    read-only MCP server
seed/                       reference data + 14-day replay
scripts/                    smoke test, MCP check, in-memory Postgres, SQL helper
drizzle/                    generated SQL migrations
```
