# Bell 9.2: lean version on Swiggy's existing hardware

The plan in `Swiggy Bell 9.2 — Final System Architecture.pdf` keeps the four-step loop (Trigger → Pool → Batch → Collect), the three lanes, pricing and the Ledger. This version removes every piece of **new physical kit** and puts the batch on what Swiggy already runs. The pages below cover three things: what is built today, what changes, and where the backend and MCP each fit.

---

## 1. What is already built (audit of `C:\Bell-main`, 18 Dec 2026)

About 9,500 lines of backend (NestJS + Postgres/Drizzle, 46 tables, 10 migrations), a React app for the Bell tab and the partner console, a Swiggy-app host preview, and test suites (unit, API, flow, MCP). `node_modules` is not installed in this copy, so none of the tests were run during this audit.

| Plan item (PDF) | Status | Where |
|---|---|---|
| Slot = items + handover point + window; prepaid before accept (SYS-001/002) | Done | `orders.service.ts`, `payments.service.ts` |
| Lock at cut-off, fee fixed at checkout, cancel until cut-off (SYS-003/004) | Done | `scheduler.service.ts lockRun`, `domain/pricing.ts` |
| Delegate one-time code (SYS-005) | Done | `orders.issueDelegateCode`, `/collect` |
| **Student Rewards verification (SYS-006)** | **Different**: college email or college code instead | `account.service.ts` |
| Bell Share: own items, own fee, nobody sees the total, host free at 5+ paid (SYS-010–013) | Done | `share.service.ts`, `scheduler.hostPerks` |
| Time-snap, fixed runs, overflow at 6 waiting (SYS-020–022) | Done | `/campuses/:id/snap`, `scheduler.overflow` |
| T-75 lock / T-25 packed / late kitchen → message + ₹20 credit (SYS-023–025) | Done | `scheduler.lateKitchens` |
| One kitchen per vehicle, bike ≤ 8, auto ≥ 19 (SYS-030–033) | Done, **built on bike/auto vehicles** | `domain/vehicles.ts`, `vehicle_assignments` |
| Hot crates, cold boxes, probe at desk, credit on bad reading (SYS-040–045) | Done, **built on crates and probes** | `containers`, `container_loads`, `probe_readings`, `fulfilment.pack / deskArrival` |
| Drop points only, scan-to-take, bag code only on bag, "Ready" on scan (SYS-050–054) | Done | `fulfilment.service.ts`, `scan_events` |
| **L1 slot caps per 5 minutes (SYS-056)** | **Missing**: only a whole-run `capacity` | `orders.service.ts:148` |
| L3 "leaving now" sets finish time (SYS-057) | Done | `orders.leavingNow` |
| Women's run before curfew (SYS-058) | Done (`after_curfew`) | `orders.service.ts` |
| Lane kill switch, whitelist, canteen-category rule (SYS-060–062) | Done | `lane_switches`, `orders.service.ts:139` |
| Mess never named; ≤ 1 push per run, 2 per day (SYS-070/071) | Done | `domain/triggers.ts validateMessage`, `notify.service.ts` |
| Counts not names (SYS-072); fee by basket only (SYS-080) | Done | `ledger-queries.ts`, `pricing.ts` |
| Density map proposes drop points (SYS-090) | Done (report); proposal text is basic | `pickup_point_density` |
| Last-Bite at T+30 | Done | `scheduler.lastBite` |
| Forecast formula | Done; **weather fixed at 1.0**, no ML | `domain/forecast.ts` |
| Mess menu from a photo (OCR) | Done through AI + MCP (OpenRouter free models) | `ai/ai.service.ts` |
| Inside the Swiggy app: session handover, Swiggy Pay, order history, push | Done against a **local stand-in**, not real Swiggy | `integration/`, `web/INTEGRATION.md` |
| Bell MCP server `/mcp` (OAuth, role-scoped tools, elicitation, subscriptions) | Done | `mcp/bell-server.ts` |
| Swiggy MCP as client (menus, savings, Dineout, Instamart, backup order) | Done against the stand-in; production use gated by flags | `swiggy/` |
| Real rider dispatch through Swiggy's fleet | **Not built**: Bell runs its own rider screen | `Partner.tsx`, `fulfilment.pickup` |

**Summary:** the software loop is essentially complete. What is wrong for your goal is not missing code. The fulfilment layer assumes **Bell-owned hardware and a Bell-run rider pool** (crates, cold boxes, probes, crate swap, autos), and that layer is the part to cut.

---

## 2. Lean rule: no new hardware

Bell uses only what Swiggy and the campus already have:

| Need | PDF 9.2 | Lean version (existing) |
|---|---|---|
| Keep food hot | Sealed passive crates, ~2 per floor in circulation, crate swap | **Rider's standard Swiggy insulated bag.** Each restaurant packs and seals each order as it does today (tamper-proof tape) |
| Cold items | Separate cold box + gel packs; frozen only with freezer | **No cold chain.** Only sealed packaged drinks or ambient desserts on runs. Chilled and frozen go via **Instamart's own normal delivery** |
| Food safety check | Probe one item per crate at the desk | **Time, not temperature:** the Ledger already records packed-at and collected-at. Ready ≤ 45 min after packing, Last-Bite cut at 60 min. A breach auto-credits ₹20. No probe |
| Vehicles | Bike ≤ 8, **auto** at 19+ | **Swiggy delivery partners on bikes only.** 9+ bags from one kitchen = 2 riders (same pickup, same drop). No autos |
| Riders | Bell books its own riders the day before | **Swiggy's fleet** via a scheduled *batched pickup* job (one kitchen → one drop point) |
| Desk | Paid attendant, opens crates by floor wave | **Hostel security / gate desk that already takes courier parcels.** Rider leaves the bags, taps "delivered" with photo proof (the delivery app already does this). Students collect by scanning |
| Labels | Bell bag code | **Bag code + QR printed on the order sticker restaurants already print.** Hotels not on Swiggy: handwrite the 4-character code |
| Desk phone | Phone at each desk | None needed. The student's phone scans; the rider's app marks arrival. Offline fallback: printed code list |

What stays exactly as in the PDF: Slot, the three lanes, cut-offs, Bell Share and host perk, pricing, kill switches, mess-menu trigger, Last-Bite, Ledger, density map.

**Honest trade-offs to state in the submission:**
- Without crates, a floor's bags are not opened "once per wave". Instead each bag stays individually sealed until its owner scans it. Custody is per bag, not per crate.
- Without a probe, food safety rests on time limits plus Swiggy's existing restaurant hygiene rules. A probe can come back later as an *option* for big desks.
- The economics improve: drop crate washing/loss (−₹0.5), cold box (−₹0.3), and most of the desk attendant line (−₹1). Transport may cost more, since Swiggy's batched-job rate (not a Bell rider minimum) applies. Keep that cost marked [A].

---

## 3. Lean architecture

```
                 ┌──────────── Swiggy app (Bell tab) ────────────┐
 Student ───────►│ browse run · cart · Bell Share · Swiggy Pay    │
                 │ scan bag QR to collect                          │
                 └───────────────┬────────────────────────────────┘
                                 │ REST (signed session handover)
┌────────────────────────────────▼──────────────────────────────────────────┐
│ BELL BACKEND (plain code, no MCP inside the loop)                          │
│  Campus Profile · Catalog/Run Menu · Orders+Pricing · Share links          │
│  Scheduler: open → lock T-75 → run sheet → dispatch job → ready → Last-Bite│
│  Ledger: scan_events (lock, packed, picked up, at desk, collected)         │
└──┬──────────────────┬──────────────────────┬──────────────────────┬───────┘
   │ run sheet T-75   │ batched pickup job   │ order status, push,  │ pick list
   ▼                  ▼ (kitchen→drop point) ▼ refunds              ▼
 Restaurant        Swiggy dispatch        Swiggy platform        Instamart
 partner app       (existing fleet)       (orders tab, push,     (own normal
 / WhatsApp PDF    → "picked up",         Swiggy Pay)             delivery)
                   "delivered" webhooks

 MCP sits OUTSIDE this loop:
   Bell /mcp server  ◄── students' Claude/ChatGPT, college admins, Bell's own AI (mess-menu photo)
   Swiggy MCP client ──► live menus/prices, honest-savings cart, Dineout slots (L3), Instamart
```

### 3.1 How one night run flows (L2)

| Time | Event | Who / system |
|---|---|---|
| 19:00 | Run opens; trigger push from the mess-menu rule | Bell scheduler → Swiggy push |
| until 21:00 | Orders and Bell Share; each pays own share by Swiggy Pay | Swiggy app → Bell |
| 21:00 (T-75) | Lock. Run sheet to the kitchen. Bell creates **one batched pickup job per kitchen** (or 2 if 9+ bags) for 21:50 | Bell → restaurant app, Bell → Swiggy dispatch |
| 21:00–21:50 | Kitchen cooks to count, seals each order, sticks on the bag code | Restaurant |
| 21:50 (T-25) | Rider picks up; "picked up" webhook → Ledger | Swiggy dispatch → Bell |
| ~22:05 (T-10) | Rider drops all bags at the hostel desk, taps delivered with photo; webhook → Ledger | Swiggy dispatch → Bell |
| 22:15 (T) | "Ready" sent (on the arrival event, never by the clock) | Bell → Swiggy push |
| 22:15–22:25 | Student scans their bag QR → collected | Bell tab |
| 22:45 (T+30) | Unclaimed → Last-Bite 50% off | Bell scheduler |
| 22:50 | Food-age check: anything over 60 min from packing is pulled and credited | Bell scheduler |

L1 (canteen) and L3 (restaurant counter) have no rider at all. They already work this way in the code.

---

## 4. Backend changes (built 18 Dec 2026)

The lean build replaces the crate path outright (no `fulfilment_mode` flag): two physical paths would have doubled the tests for no gain. Migration `drizzle/0010_lean_swiggy_fleet.sql` drops `containers`, `container_loads` and `probe_readings`.

| # | Change | Where |
|---|---|---|
| 1 | Kitchens pack with no crate codes; packages go straight to `packed` | `services/fulfilment.service.ts` `pack()` |
| 2 | Bike jobs only: ⌈bags / 8⌉ per kitchen and desk, split evenly; each bag code on exactly one job | `domain/vehicles.ts`, `scheduler.service.ts` `lockRun()` |
| 3 | Dispatch adapter: `POST /bell/v1/dispatch-jobs` once per job after lock, signed; inbound `POST /integration/v1/dispatch-events` (`job.assigned / picked_up / delivered / cancelled`), signed and idempotent. Cancelled jobs are re-requested on the next tick | `integration/dispatch.service.ts`, `http/integration.controller.ts` |
| 4 | Pickup and drop move only that job's bags; "On the way: Murugan picked up bag …" names the Swiggy partner; the drop stores the photo URL | `fulfilment.service.ts` `markPickedUp()` / `markDelivered()` |
| 5 | Food-age rule replaces probes: ₹20 credit (`credit_reason = food_age`) when a drop is over 45 min after packing; Last-Bite on L2 expires at max(listed + 10, packed + 60 min) | `fulfilment.service.ts`, `scheduler.service.ts` |
| 6 | L2 menus carry hot and ambient restaurant food only (`needs_cold_chain` otherwise); Instamart add-ons may be chilled | `domain/vehicles.ts` `rideTemperatureOk()`, `catalog.service.ts`, `orders.service.ts` |
| 7 | L1 pickup slots (SYS-056): `slot_minutes` / `slot_cap` on schedules and runs; `slotAt` at checkout; `bad_slot`, `slot_full` | `orders.service.ts` `pickSlot()`, `catalog.service.ts` `slots()` |
| 8 | Student Rewards (SYS-006): `campuses.require_student_rewards`, `users.student_rewards_verified` from the session handover | `orders.service.ts`, `integration.service.ts`, `PATCH /admin/campuses/:id/student-rewards` |
| 9 | Reports: monthly `foodAge {deliveries, over_limit, avg_minutes}`, kitchen `food_age_breaches`; bag trace without crates | `services/ledger-queries.ts` |
| 10 | Swiggy stand-in plays dispatch: accepts jobs, and `POST /__dispatch/:bellJobId/:event` fires a signed event at Bell (`BELL_API_URL`) | `swiggy/stand-in.ts` |

Development: without `SWIGGY_PLATFORM_URL` the job request is logged, and the seeded riders in the partner console's **Delivery** tab play Swiggy's delivery app.

---

## 5. MCP: where it goes and where it doesn't

**Rule:** MCP is for *people and AI assistants reaching Bell*, and for *Bell reading a student's own Swiggy data*. The operational loop (lock, pricing, payment, dispatch, scans, Ready) is **plain backend code and signed server-to-server APIs, never MCP**. Swiggy's MCP is customer-side only and has no tools for restaurants, riders or desks.

| Use | Direction | Keep? | Why |
|---|---|---|---|
| Student orders, checks status, cancels from Claude/ChatGPT (`whats_on`, `quote_order`, `place_order`, `order_status`) | Assistant → **Bell /mcp** | **Keep** | Built; payment still completes in the Bell tab |
| College admin reports (`campus_month_report`, `kitchen_on_time`, `pickup_point_density`, `waste_report`) | Admin's assistant → Bell /mcp | **Keep** | Built; scoped to their own college |
| Mess-menu photo → form (`preview_mess_menu`, `menu_factor_hint`) | Bell's AI → Bell /mcp | **Keep** | The one in-app AI feature; drives the trigger |
| Kitchen `set_sold_out`, `kitchen_run_sheets` | Kitchen → Bell /mcp | Keep, low priority | Real kitchens use the partner app |
| `trace_bag` | Admin/kitchen → Bell /mcp | Keep | Now traces to "delivered (photo)" instead of crate |
| Live menu and price on the run page | Bell → **Swiggy MCP** (`get_restaurant_menu`) | **Keep (staging)** | Shows real data to judges |
| "Bell saves you ₹X" against a real Swiggy cart | Bell → Swiggy MCP (cart, never placed) | **Keep (staging)** | Core pitch: same food, lower fee |
| L3 outings: Dineout table slots | Bell → Swiggy MCP Dineout | Keep (staging) | Fits L3 directly |
| Run full → "order on Swiggy now" | Bell fills Swiggy cart, Swiggy's own checkout | Keep | Already built as cart-fill; Bell never places it |
| Instamart top-ups | Hand off to the Instamart tab | Keep as a link | Swiggy's own flow; no MCP needed inside Swiggy |
| **Bell's account orders the whole batch on Swiggy (#12 in `doc.txt`)** | Bell → Swiggy MCP `place_food_order` | **Dropped (removed from the code)** | Reselling under a consumer account, uncancellable, ToS risk. Replaced by the dispatch API (section 4, row 3) |
| Rider dispatch, run sheets, payments, push | — | **Not MCP** | Signed platform APIs (`integration/platform.ts` pattern) |
| Insight cards, AI message wording, exam-circular reader (MCP-PLAN §3.2–3.5) | Bell AI → Bell /mcp | Later | Nice, not needed for the case |

---

## 6. Status

| # | Task | Status |
|---|---|---|
| 1 | Setup, seed, baseline tests | Done |
| 2 | Swiggy-fleet only: no crates or probes, bike-only split, hot/ambient on L2 | Done |
| 3 | Food-age credit replacing probe credit | Done |
| 4 | Dispatch adapter + stand-in webhooks (Delivery tab as dev fallback) | Done |
| 5 | L1 5-minute slot caps | Done (seeded on Tea-break and Lunch-break runs) |
| 6 | MCP: `slot_at` on quote/place, slots in `run_menu`, new error hints, food age in report tools, batch ordering removed | Done |
| 7 | Frontend: Swiggy host preview with Bell as a full-orange add-on sheet over dimmed Swiggy; partner console without crates/probes; slot picker; partner name on orders | Done |
| 8 | `student_rewards_verified` flag in the session handover | Done |
| 8a | Live rider map: kitchen coordinates, `job.location` dispatch events, `tracking` on the order view, map on the order screen | Done |
| 8b | Swiggy preview on today's layout (folder tabs, bottom bar), end-to-end judge walk, live MCP panel | Done |
| 9 | Update the PDF: §8 SS-4/SS-6, §11 thermal, §12–13 economics lines, §18 decisions ("crates → existing Swiggy bags") | **Yours to do** |
| 10 | Weather factor, ML forecast, insight cards, MCP Apps widgets | Post-pilot |

Verified 18 Dec 2026 on the in-memory database (`SEED_DAYS=3`): unit 87/87, flow 1/1, API 109 (+1 skipped), MCP 43 (+1 skipped: the canteen-slot test needs an open L1 run, so it skips in the evening), smoke 42/42, signed dispatch webhook end to end through the stand-in.

**One line for the deck:** *Bell adds no hardware: it puts pre-ordered, prepaid, locked batches onto Swiggy's existing riders, bags and restaurant packing, and hands them over at desks colleges already run.*
