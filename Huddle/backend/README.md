# Swiggy Bell 9.2 — Backend

Pre-order timetable for campus food: order before a cut-off, pay your own share, collect at a known time and place.
NestJS + TypeScript, PostgreSQL via Drizzle ORM, phone-OTP login, UPI payments (mock or Razorpay), a hosted MCP server at `/mcp` (OAuth over phone OTP, scoped to each person's role and college), and a read-only stdio Ledger MCP server for ops.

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
| Chennai delivery stand-ins (play Swiggy's partners in development) | 9000110003–06 |
| Chennai desk attendants (Cauvery, Vaigai, warden desk, gate) | 9000110007–10 |
| Chennai kitchens (canteen, juice bar, Bowl Theory, Wraps, Kulfi, Instamart, Kumaran, Anna Tiffin, Bakehouse, Sri Annamalai, Velachery Street) | 9000110011–21 |
| Chennai students, staff, visitors | 9000010001–9000010087 |
| Pudukkottai campus lead / Principal / riders / gate / canteen | 9000120001–06 |
| Pudukkottai students and staff | 9000020001–9000020037 |

## Seed data

Every college, kitchen and person is fictional.

- **Kaveri Institute of Technology, Chennai** (Mode D): canteen, juice bar, tiffin stall and bakehouse (L1), three hostel desks plus a gate desk for staff (L2), a biryani hotel for weekend outings (L3), Instamart add-ons. Runs: 10:30 tea break, 12:45 lunch break, 7:30 PM evening pickup, 8:15 PM women's hostel run (before the 9:30 PM curfew), 8:30 PM dinner batch, 9:20 PM on nights the mess menu gets skipped, 10:15 PM night run, 12:15 AM exam run (exam week), weekend outing.
- **Thenmozhi College of Engineering, Pudukkottai** (Mode C): canteen (L1) and one gate desk (L2), served by a hotel that is not on Swiggy and gets its run sheet on WhatsApp. L3 is switched off.

The seed does not insert finished records. It **replays the last 14 days through the real services** on a manual clock: orders, group links, payments, locks, run sheets, packing, Swiggy bike jobs (pickup, drop with photo, a few slow ones that earn food-age credit), "Ready", collections, delegate codes, Last-Bite, late kitchens and credits. Today is replayed up to the current time, so tonight's runs are open. A typical seed gives about 1,500 orders and 9,000 Ledger scans.
`SEED_DAYS=7 npm run db:reset` changes the history length.

## How an order flows

```
open (trigger message) ─► orders + UPI (+ L1 pickup slot) ─► lock T-75 ─► run sheet + Swiggy bike jobs (≤8 bags)
   ─► packed T-25 ─► Swiggy partner picks up ─► drop + photo at the desk T-10 (food age checked)
   ─► "Ready" at T ─► scan-to-collect ─► Last-Bite at T+30
```

**The plate rule** (`src/domain/plate.ts`) sets a hostel run's menu from the mess dinner of that day, for runs ready at 18:00 or later:

| Mess dinner | `menuFactor` | On the run |
| --- | --- | --- |
| Good (biryani) | 0.85 or less | Only what goes with it: sides, sweets, drinks |
| Ordinary | between | The full menu |
| Weak (upma) | 1.2 or more | The full menu, with meals leading |

A dish the mess is serving, and anything in the campus's `vending_items`, is always left off. A menu the campus lead set by hand is never changed. Students are never told the reason (SYS-070).

The scheduler (`src/services/scheduler.service.ts`) runs every 30 s. Every step is idempotent and driven by timestamps stored on the run, so it can stop and restart safely. `POST /ops/tick` runs it on demand.

## API

| Area | Endpoints |
|---|---|
| Login | `POST /auth/otp/request`, `POST /auth/otp/verify` |
| Browse | `GET /campuses`, `/campuses/:id`, `/campuses/:id/runs`, `/campuses/:id/snap?lane=L2&time=22:00`, `/runs/:id`, `/runs/:id/activity`, `/pickup-points/:id/last-bite` |
| Account | `GET/PATCH /me`, `POST /me/college/email` and `/me/college/verify` (join by college email), `GET /me/orders`, `/me/orders/:id`, `/me/credits`, `/me/savings`, `/me/taste` (favourites and the college's most ordered), `/me/notifications` |
| Order | `POST /orders/quote`, `POST /orders`, `POST /me/orders/:id/cancel` (until the cut-off), `POST /me/orders/:id/delegate`, `POST /me/orders/:id/leaving-now`, `POST /runs/:id/waitlist` |
| Group | `POST /share-links`, `GET /share-links/:code` |
| Collect | `POST /collect` (owner, or a friend with the delegate code), `POST /collect/group` (`{ bags: [{ bagCode, delegateCode }] }`), `POST /last-bite/:id/buy` |
| Payments | `POST /payments/webhooks/razorpay`; dev only: `POST /payments/mock/:id/succeed` and `/fail` |
| Kitchen | `GET /kitchen/run-sheets`, `POST /kitchen/batches/:id/pack`, `GET /kitchen/menus`, `PATCH /kitchen/runs/:runId/items/:itemId` (sold out) |
| Delivery (dev stand-in for Swiggy's app) | `GET /rider/assignments`, `POST /rider/assignments/:id/pickup`, `/delivered`, `/leave-desk` |
| Development demo | `GET /integration/v1/dev/demo/orders/:id`, `POST …/advance` (signed-in owner, development only): steps one paid order through lock, pack, Swiggy pickup and drop, and Ready on the real code paths, skipping the clock. `POST …/open-run` returns a hostel run the student can order from now, opening the next scheduled one through the scheduler if none is open, so the prototype never says "come back later" |
| Development demo, the partner | `GET` and `POST /integration/v1/dev/demo/orders/:id/trip` (development only): the bike trip carrying an order; `{ step: accept \| decline \| pickup \| move \| drop }` sends the same signed job event Swiggy dispatch would |
| Kitchen tablet | `GET /kitchen/run-sheets` also returns `sheet.bags` (dishes per bag code) and, for eating out, `guests`: everyone who tapped "I'm leaving", with their arrival time. `POST /kitchen/batches/:id/pack` with `bagCodes` hands over one guest's bag while others can still order |
| Swiggy dispatch | Bell → Swiggy `POST /bell/v1/dispatch-jobs`; Swiggy → Bell `POST /integration/v1/dispatch-events` (signed: `job.assigned`, `job.picked_up`, `job.location` with lat/lng for the student's live map, `job.delivered`, `job.cancelled`) |
| Desk | `GET /desk/batches` (with each Swiggy drop), `/desk/batches/:id/bags`, `POST /desk/batches/:id/arrival` (confirm a drop) |
| College admin | college code (`GET /admin/campuses/:id/join-code`, `POST …/join-code/rotate`), lanes (kill switch), pickup points, kitchens and whitelist, menu items, mess menu, calendar, schedules, run menu, cancel run, members (`PATCH /admin/campuses/:id/members` with `moveHere`: ops only, moves a user to this college) |
| Reports | monthly page, waste, kitchen on-time, density, attendant payouts, bag trace, run summary |
| Ops | `POST /ops/tick`, `GET /ops/colleges` (every college: how students join, members, new this week, orders and value this month, on-time %, Last-Bite, today's runs; counts only, no personal data) |

Errors are `{ code, message }` with a stable `code` (for example `run_full`, `one_kitchen`, `small_basket`, `after_curfew`, `no_freezer`, `not_ready`, `sold_out`, `kitchen_closed`, `past_cutoff`, `bad_join_code`, `not_your_bag`).

## Bell MCP server (`/mcp`)

Bell's own features, offered to AI assistants (Claude, ChatGPT, any MCP client) over Streamable HTTP. It is not a chatbot inside Bell: people keep using Bell's screens, and the assistant they already use can do the same things as them, no more.

**Connect:** in Claude, Settings → Connectors → Add custom connector → `https://<your host>/mcp`. The client registers itself (dynamic client registration), opens Bell's sign-in page, the person enters their phone and OTP, and the client gets a 1-hour access token (refresh tokens last 30 days and rotate on use). Locally: `http://localhost:3000/mcp`, OTP `123456`.

**What it sees:** the signed-in person's roles, exactly as in the app.

| Who | Tools |
|---|---|
| Everyone | `list_campuses`, `whats_on`, `run_menu`, `snap_to_run`, `quote_order`, `place_order`, `my_orders`, `order_status`, `cancel_order`, `last_bite_nearby`, `my_savings` |
| Kitchen staff | `kitchen_run_sheets`, `kitchen_menus`, `set_sold_out`, `waste_report`, `trace_bag` |
| College and campus admins | `campus_month_report`, `kitchen_on_time`, `pickup_point_density`, `attendant_payouts`, `runs_on_day`, `menu_factor_hint`, `add_calendar_event`, `waste_report`, `trace_bag`; campus admins also `preview_mess_menu`, `save_mess_menu` |
| Ops | all of the above for any college, plus `ops_colleges` |

**Rules it keeps:**
- Writes are confirmed by the person. `place_order`, `cancel_order` and `save_mess_menu` ask through MCP elicitation, on the tool call's own stream so it reaches clients that open no other (desk choice, then "place this order for ₹X?"). Clients that cannot ask must first show the quote and send back `confirm_total_paise`.
- Payment always happens in Bell. An order placed over MCP waits as `pending_payment` for 10 minutes; the tool returns `payInAppUrl` (`/orders/<id>?pay=1`), which opens the payment sheet.
- Each person's own college only (another college's bag reads as not found), and counts, not names: for non-ops, `trace_bag` shows "collected" and "by staff", not who.
- Campus names are never guessed: a name matching two colleges returns `campus_ambiguous` with the candidates.
- Errors are `{ error: { code, message, nextStep } }`, using the same codes as the API, plus the desks that would work.
- App tokens do not work on `/mcp`, and MCP tokens do not work on the REST API (different audience). An MCP session belongs to one user. Each user gets 120 calls a minute.

**Also:**
- Resources: `bell://guide/ordering-rules`, `bell://me`, `bell://campus/{code}` (with completion), `bell://runs/{run_id}`, `bell://orders/{order_id}`.
- Runs and orders can be **subscribed to**. The server sends `notifications/resources/updated` when the status changes, a dish sells out, places fill, the rider leaves, the bag arrives or the bag is collected. It polls the database every `MCP_FEED_SECONDS`, so a change made from any screen is caught.
- Prompts: `plan_my_order`; for admins `weekly_college_review` and `why_was_this_run_late` (campus completion); for kitchen and admins `trace_missing_bag`.

**Bell's own AI goes through it too.** "Read a photo" on the College screen's mess-menu card sends the photo to `POST /admin/campuses/:id/mess-menu/read-photo`. That calls a **free OpenRouter model with two free fallbacks** (`nvidia/nemotron-3.5-super-vl:free`, then `google/gemma-4-31b-it:free`, then `google/gemma-4-26b-a4b-it:free`), with a short-lived MCP token for the admin. OpenRouter moves to the next model on a rate limit, downtime or error. The model may use only `preview_mess_menu` and `menu_factor_hint`, read from `/mcp`, so the server's own scoping applies. It fills the form and the app shows which model did it; the admin checks it and taps Save. Without `OPENROUTER_API_KEY` the endpoint answers `503 ai_unavailable` and the button is hidden.

Free-model limits: 20 requests a minute and 50 a day per OpenRouter account (1,000 a day once 10 credits have been bought). One photo uses 2–5 requests. If OpenRouter answers "No endpoints found matching your data policy", allow free endpoints in the account's privacy settings. Free providers may keep or train on what they are sent, so send only notice-board photos (no personal data); the prompt holds the college name and today's date only.

```bash
npm run test:mcp      # OAuth, roles, scoping, elicitation, payment, subscriptions, mess menu, AI via MCP
                      # (the OpenRouter adapter itself is in test:unit, against a local fake)
                      # (needs a running seeded API; API_URL=http://localhost:3000 by default)
```

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:$PORT` | The address clients reach Bell at. It is the OAuth issuer and the `/mcp` resource, and must be `https` in production |
| `MCP_FEED_SECONDS` | `3` | How often subscriptions check for changes |
| `MCP_CALLS_PER_MINUTE` | `120` | Per-user limit on `/mcp` |
| `MCP_SELF_URL` | `http://127.0.0.1:$PORT/mcp` | Where Bell's own AI features reach `/mcp` |
| `OPENROUTER_API_KEY` | (none) | Turns on "Read a photo" |
| `OPENROUTER_MODELS` | the three above | Comma-separated, at most 3: the first model, then fallbacks. Keep them `:free` (a paid fallback is billed) and able to read images and call tools |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | For tests or a proxy |
| `AI_ENABLED` | `true` | `false` turns Bell's own AI features off |

## Bell inside the Swiggy app (`src/integration/`)

Bell is a feature of the Swiggy app. Swiggy owns the customer's identity, payment, order history and notifications; Bell owns campus runs. Full contract and bridge protocol: [`../web/INTEGRATION.md`](../web/INTEGRATION.md).

| Piece | Where | What it does |
|---|---|---|
| Signing | `integration/platform.ts` | HMAC-SHA256 over timestamp, method, path and raw body, both directions, 5-minute window. `PlatformClient` sends Bell's calls (logged instead when `SWIGGY_PLATFORM_URL` is unset). |
| Session exchange | `POST /integration/v1/session` → `IntegrationService.exchange` | Swiggy user → Bell session (12 h). Keyed by `users.swiggy_user_id`; links an existing account with the same phone; adopts the person's Swiggy MCP token (`SwiggyAuth.adoptHostToken`). |
| Swiggy Pay | `SwiggyPayGateway` (`common/gateway.ts`), `GET /integration/v1/checkouts/:id`, `POST /integration/v1/payments` | The default payment rail. Swiggy reads the amount from Bell and reports the result, signed and idempotent per event. Refunds go to `/bell/v1/refunds` with Bell's refund id as the idempotency key. |
| Order history | `PlatformSyncService` (scheduler step `swiggyOrders`) | Sends Swiggy the paid orders whose status changed since `order_platform_sync` last recorded them. No status change in Bell has to call Swiggy itself. |
| Push | `NotifyService.dispatch` | Push messages for Swiggy customers go to `/bell/v1/notifications` instead of FCM or WhatsApp. |
| Accounts | `AuthService.verifyOtp` | Outside development, phone sign-in never creates an account (`403 use_swiggy_app`): customers come only from Swiggy; partner staff are added by ops. |
| Development | `POST /integration/v1/dev/session`, stand-in `/__issue`, `/bell/v1/*`, `/__platform` | Plays Swiggy's backend locally; the stand-in verifies Bell's signatures and records what it received. |

Tests: `test/unit/swiggy-platform.test.ts` (signing, replay, status mapping), `test/api/integration.test.ts` (the contract against a running API).

## Swiggy's MCP inside Bell (Bell as an MCP client)

Bell uses [Swiggy's official MCP servers](https://mcp.swiggy.com/builders/docs/) (Food, Instamart, Dineout) inside Bell's own screens. Students use their **own** Swiggy account. Ops use the Swiggy account they link (for scouting kitchens). Every use listed in `doc.txt` is built:

| # | Where | What people see | Swiggy tools |
|---|---|---|---|
| 1 | Run page, **"Bell or Swiggy?"** | Each run dish beside the same dish's live Swiggy price. Kitchens that ops linked are read from their own Swiggy menu, and other restaurant kitchens are found by dish name | `get_restaurant_menu`, `search_menu` |
| 2 | Cart, **"Same dishes on Swiggy"** | "Bell saves you ₹X": Bell fills the student's Swiggy cart, reads Swiggy's full bill (delivery, taxes), then empties it again. It only does this when their Swiggy cart is empty | `update_food_cart`, `get_food_cart`, `flush_food_cart` |
| 3 | Run page when a run is full, closed or cancelled | Restaurants near them, a menu, their Swiggy cart, then **"Pay in Swiggy app"** or **"Order from Bell"**: a backup order placed only after they pick a payment method, tick that it can't be cancelled, and confirm the exact total. UPI is paid on Swiggy's page while Bell asks Swiggy until the payment arrives, then confirms the order | `search_restaurants`, `get_payment_options`, `place_food_order`, `check_payment_status`, `confirm_order` |
| 4 | Orders, **"On Swiggy"** | Live status and ETA of their Swiggy and Instamart orders, refreshed every 30 s, and any UPI payment still waiting | `get_food_orders`, `track_food_order`, `get_food_delivery_status`, `get_orders` |
| 5 | Account | "Save my Bell desk as a Swiggy address", so ordinary Swiggy orders come to the same desk. Asks for the campus PIN code, which Swiggy needs and Bell does not keep | `create_address`, `get_addresses` |
| 6 | Swiggy menu sheet | The restaurant's coupons, applied to their Swiggy cart | `fetch_food_coupons`, `apply_food_coupon` |
| 7 | Run page, **"My usual"** | Dishes on this run they have ordered on Swiggy before. Read once when they tap it, never kept | `get_food_orders` |
| 8 | `/topups` | Instamart: search, go-to items, cart, then checkout after confirmation | `search_products`, `your_go_to_items`, `update_cart`, `get_cart`, `clear_cart`, `checkout` |
| 9 | `/outing` | Dineout near the college: free table slots for the next 7 days, booked in their account. Prepaid-deal slots are shown but left to the Swiggy app | `search_restaurants_dineout`, `get_available_slots`, `book_table` |
| 10 | Home, **"Ask Bell"** | "something spicy under ₹150 for tonight", typed or spoken, read by **plain rules, no AI model** (budget, veg, taste, kind, time, dish words). It shows how it read the request | (Bell's own runs) |
| 11 | Partner › Ops, **"Find kitchens near a college"** | Swiggy restaurants near the college's pickup points, with rating, distance and ETA. "Link to…" records a Bell kitchen's public Swiggy restaurant id (`kitchens.swiggy_restaurant_id`) | `search_restaurants` |
| 13 | The student's own assistant | Bell's MCP prompt `bell_run_or_swiggy`: tonight's Bell run first, then normal Swiggy (with Swiggy's own MCP connected) when the run is closed. Both prices are shown, and nothing is ordered without a yes | (Bell MCP + Swiggy MCP) |
| 14 | Everywhere | A "Test data" chip whenever Bell talks to the stand-in or Swiggy staging | — |
| 15 | `npm run swiggy:sample -- --phone <bell user>` | Pulls a few staging (or stand-in) restaurants and dishes into `seed/swiggy-sample.json` for realistic seed menus. Refuses production | `search_restaurants`, `get_restaurant_menu` |

Dish matching between Bell and Swiggy uses plain word rules, with no AI (`src/swiggy/match.ts`, unit-tested). The new features use no AI at all. The only AI left in Bell is the optional mess-menu photo reader, which runs only when an admin uploads a photo and `OPENROUTER_API_KEY` is set.

**Money switches** (`src/swiggy/flags.ts`):

| Server (`SWIGGY_MCP_URL`) | Orders, Instamart checkout, Dineout bookings (`SWIGGY_ORDERING`) |
|---|---|
| Stand-in (localhost) | on |
| Swiggy staging (`*staging*` host, or `SWIGGY_ENV=staging`) | on |
| Production `mcp.swiggy.com` | **off** until set to `on` (after Swiggy approves production access) |

Bell never orders its own batches through Swiggy's MCP: batches ride Swiggy's fleet as dispatch jobs on the signed platform API.

Turning one off hides its button in the app and makes its API answer `403 swiggy_ordering_off`. "Pay in Swiggy app" always works.

**Rules it keeps:**
- **Nothing is ordered without a person confirming the exact amount.** The order endpoints need `confirm: true` and `expectedToPayPaise`. Bell re-reads the Swiggy cart, and if the total changed it answers `409 swiggy_price_changed` and asks again. Payment methods come from Swiggy, and Bell never sees card or UPI details.
- **No order is sent twice.** `place_food_order`, `checkout`, `book_table`, `confirm_order` and `create_address` are never retried, and a second tap answers `409 swiggy_placing`. If Swiggy's answer is lost, Bell looks for one new active order; if it cannot tell, it answers `409 swiggy_outcome_unknown` and sends the person to the Swiggy app. Food orders from third-party apps are capped at ₹1,000 (`409 swiggy_cart_too_big`).
- **One audit line per order or booking Bell places** (`audit_logs`: who, Swiggy's order or booking id, amount). Nothing else Swiggy returns is stored.
- **It never replaces or loses a Swiggy cart without asking.** Filling an existing cart answers `409 swiggy_cart_not_empty` and the app asks "Replace it?". The savings check skips a cart that has items in it.
- **No Swiggy data is stored** (Swiggy is the data fiduciary under DPDP). Addresses are held in memory for 10 minutes. A comparison is held in memory for 2 minutes. "My usual" reads order history only when the student taps it.
- **Only tokens are kept, AES-256-GCM encrypted** (`swiggy_links`). Swiggy refreshes a token only while it still works, so Bell renews early. Disconnecting signs out at Swiggy too (`/auth/logout`). If Swiggy ends the sign-in, the link is removed and the app asks to connect again.
- **It follows Swiggy's operating guidance:** one MCP client per person and server (`/food`, `/im`, `/dineout`); look-ups retried up to 4 times within 30 s with growing, jittered waits and `Retry-After`; payment checks no faster than Swiggy asks; at most 40 look-ups a minute per person (`SWIGGY_CALLS_PER_MINUTE`).
- **Ops tools are ops-only** (`/ops/swiggy/*`, `ops_admin`).
- **"Powered by Swiggy / Instamart / Dineout"**, with that service's square logo, stays visible from discovery to the order (`web/public/img/swiggy`, from Swiggy's brand page).

**Signing in:** OAuth 2.1 with PKCE (S256) and dynamic client registration at Swiggy. People enter their Swiggy phone and OTP on Swiggy's page; Bell never sees them. The PKCE verifier travels encrypted inside the signed `state`, so an unfinished sign-in leaves nothing behind.

**The code** (`src/swiggy/`): `swiggy-auth.ts` (sign-in, tokens) → `swiggy-mcp.ts` (one call: token, retries, errors) → `views.ts` (the only place that reads Swiggy's field names) → `swiggy.service.ts`, `instamart.service.ts`, `dineout.service.ts`, `checkout.service.ts`. `result.ts` decides what a failure means.

**Going live**

1. Apply at [mcp.swiggy.com/builders/access](https://mcp.swiggy.com/builders/access/) for Food, Instamart and Dineout, with the redirect URI `https://<your domain>/swiggy/callback`. Swiggy matches it exactly; `http://localhost` callbacks are already allowed. Bell registers itself as a client (dynamic registration), so there is no client id or key to copy.
2. Staging: set `SWIGGY_MCP_URL` to the staging address Swiggy gives you, `SWIGGY_REDIRECT_URI`, `SWIGGY_TOKEN_KEY` (a long random string) and `WEB_URL`. Connect Swiggy in the app, then run `npm run swiggy:check -- --phone <that Bell user>`: it compares Swiggy's live tools with everything Bell calls. Then place test orders.
3. Production: `SWIGGY_MCP_URL=https://mcp.swiggy.com`, run the check again, and set `SWIGGY_ORDERING=on` only once Swiggy has approved ordering.

Tell Swiggy about use 2 above when applying: it fills the person's cart only to read the bill, then empties it.

**Until Bell is approved**, use the **stand-in**: a local server for `/food`, `/im` and `/dineout` with invented, clearly labelled data that follows Swiggy's documented tools, arguments and answers, and refuses unknown arguments. Its orders and bookings are pretend, and its UPI "payment" is a test page. It is not Swiggy and must never be deployed. The seed links the demo kitchens to the stand-in's restaurants (`si-201`…`si-204`).

```bash
npm run swiggy:stand-in                                  # http://localhost:3901
SWIGGY_MCP_URL=http://localhost:3901 npm run dev         # in another terminal (or put it in .env)
npm run swiggy:check                                     # settings and sign-in; add -- --phone <bell user> to compare the tools
npm run test:mcp                                         # includes test/mcp/swiggy.test.ts (needs both running; set SWIGGY_CALLS_PER_MINUTE=1000 on the API)
```

| Variable | Default | Meaning |
|---|---|---|
| `SWIGGY_MCP_URL` | (off) | `https://mcp.swiggy.com` once approved, Swiggy staging, or the stand-in. Unset: every Swiggy card is hidden |
| `SWIGGY_ORDERING` | on off production | Students may place orders, check out Instamart and book tables from Bell |
| `SWIGGY_ENV` | from the host | Set `staging` if the staging host name doesn't say so |
| `SWIGGY_CALLS_PER_MINUTE` | 40 | Swiggy look-ups per person per minute |
| `SWIGGY_REDIRECT_URI` | `$PUBLIC_URL/swiggy/callback` | Must be registered with Swiggy, exact match |
| `SWIGGY_TOKEN_KEY` | derived from `JWT_SECRET` | Key for encrypting Swiggy tokens at rest. Set it in production; changing it means everyone reconnects |
| `WEB_URL` | `PUBLIC_URL` | Where the browser returns after Swiggy sign-in, when the web app runs elsewhere (Vite dev: `http://localhost:5173`) |

Written from Swiggy's published reference and tested against the stand-in. It has not yet been run against Swiggy's own servers, which needs a signed-in, approved account: do step 2 before relying on it.

## Ledger MCP server (stdio, ops only)

Read-only and unscoped: it sees every college and names. Use it only on an ops machine; deans and canteen managers should use the hosted `/mcp` above. Tools: `list_campuses`, `campus_month_report`, `kitchen_on_time`, `waste_report`, `pickup_point_density`, `trace_bag`, `runs_on_day`, `attendant_payouts`.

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
| Physical layer by volume and weight, group covers | Packages per kitchen and temperature; Swiggy bike jobs of at most 8 bags | Lean build: Swiggy's existing fleet and bags, no crates or probes (see `BELL-LEAN-PLAN.md`) |
| Mess menu by OCR | Typed in by ops (`PUT /admin/campuses/:id/mess-menu`) | Menus change rarely |
| — | Added: lane switches, whitelist, calendar, schedules and schedule menus, Last-Bite, waitlist, payer phone and VPA, credit ledger | Requirements with no table in v4 |

Kept from v4: Run → DeliveryBatch (one handover point) → Slot (`orders`) → Package; three separate lifecycles; amounts in paise; snapshots of price and fee; one captured payment per order; webhook dedupe; outbox; audit log; composite FK so an order's kitchen batch is in the order's own batch.

## Not done yet

- **SMS**: OTP is fixed to `123456` outside production. Wire MSG91 or Twilio in `AuthService.requestOtp`.
- **WhatsApp and push**: sent only if `WHATSAPP_*` / `FCM_SERVER_KEY` are set; otherwise logged to the console. The push call uses FCM's legacy API as a placeholder; use the Firebase Admin SDK in production.
- **Razorpay**: implemented, but not tried against a live account (no keys here). The mock gateway is the default.
- **Weather** in the forecast is fixed at 1.0. Machine learning comes after 8 weeks of data, as planned.
- **Riders** are assigned at lock time (round robin). The architecture books them the day before.
- **MCP Apps UI widgets and sampling** are not used yet; Dineout and Instamart through Swiggy's MCP are not used yet, and the Swiggy client has been tested only against the stand-in (see *Swiggy's MCP inside Bell*).
- **Automated tests**: `npm run test:mcp` (hosted MCP server, see above), `npm run test:unit` (domain rules, security config), `npm run test:api` (API, access matrix, campus isolation; needs a running seeded API), `npm run test:flow` (one full order-to-collection flow on a simulated clock) plus the smoke script. Checkout now locks the run and user rows, but race-condition tests need a real Postgres, not PGlite.
- **Student verification**: joining a college means verifying an address at its email domain with a 6-digit code (codes expire in 10 minutes, 5 tries; 3 sends per user per 10 minutes and 5 per address per hour). One verified email belongs to one account; verifying it elsewhere moves it and tells the old account. The college code is a backup for colleges without email, with 5 wrong tries an hour. Before a pilot: connect an email provider in `src/common/email.ts`, set up SPF, DKIM and DMARC, test delivery to the pilot college's inboxes, and get legal advice on students under 18 (DPDP Act).

## Layout

```
src/db/schema.ts            all tables, enums, constraints
src/domain/                 pure rules: pricing, time, codes, vehicles, forecast, trigger messages
src/services/               business logic (orders, payments, fulfilment, scheduler, admin, Ledger queries)
src/http/                   controllers (thin: validate with zod, call a service)
src/mcp/                    hosted MCP server (bell-server, OAuth, live subscriptions) + stdio Ledger server
src/ai/                     Bell's own AI features (free OpenRouter models, working through /mcp)
src/swiggy/                 Swiggy MCP client (OAuth, sessions, features) + the local stand-in
seed/                       reference data + 14-day replay
scripts/                    smoke test, MCP check, in-memory Postgres, SQL helper
drizzle/                    generated SQL migrations
```
