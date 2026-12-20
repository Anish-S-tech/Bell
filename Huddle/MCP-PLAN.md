# Swiggy Bell: MCP and AI plan (v2)

*Author: AI Engineering · Status: phase 1 built (see below) · Builds on `mcp-use.md` · Replaces v1, which was too focused on a chat assistant*

## What is built (December 2026)

One change from the plan below: MCP is a requirement of the hackathon, so Bell's in-app AI features use **the real hosted MCP server**, not an in-process tool layer. Bell's own AI and outside assistants call the same server under the same rules.

- **Hosted server at `/mcp`** (`backend/src/mcp/bell-server.ts`): Streamable HTTP, OAuth 2.1 with PKCE and dynamic client registration. People sign in with Bell's phone OTP. Tools are scoped to the person's roles and college, have annotations and output schemas, and return errors with a next step.
- **G1–G3 fixed:**
  - The hosted server scopes every call and hides names from non-ops.
  - The stdio Ledger server is documented as ops-only.
  - Campus lookup returns the candidates instead of guessing.
  - App and MCP tokens are kept apart by audience.
- **Elicitation:** the person picks a desk and confirms an order or cancellation, or a mess-menu save. Clients that cannot ask must echo the quoted total back. **Payment stays in the app:** `payInAppUrl`, with a "Pay" button on the order screen.
- **Resource subscriptions:** runs and orders send live `resources/updated` notifications; there are also prompts and argument completion.
- **In-app feature through MCP:** the mess-menu card's "Read a photo" (College screen). A free OpenRouter model (two free fallbacks) calls `preview_mess_menu` and `menu_factor_hint` on `/mcp` as the admin, using a 5-minute token; it fills the form and the admin saves it.
- **Account screen:** shows the connector address.
- **Tests:** `npm run test:mcp`, 21 end-to-end tests.
- **Swiggy's MCP as a client (section 4), built, 14 of the 15 uses in `backend/doc.txt`:** live price comparison and "Bell saves you", backup orders and tracking, the desk address, coupons, "my usual", Instamart, Dineout, "Ask Bell" (rules, no AI), kitchen scouting, a `bell_run_or_swiggy` prompt, a test-data chip, and staging sample data. Money-moving uses need a person to confirm the exact amount, and they are off on production Swiggy until switched on (`SWIGGY_ORDERING`). Use #12, Bell ordering whole batches on its own Swiggy account, was removed in the lean build: batches ride Swiggy's fleet as signed dispatch jobs, not MCP orders (`BELL-LEAN-PLAN.md`). Tested against a local stand-in for `/food`, `/im` and `/dineout` that follows Swiggy's documented contract, until Swiggy approves Bell. Details: `backend/README.md`.
- **Not built yet:** MCP Apps widgets, sampling, Dineout and Instamart through Swiggy's MCP, insight cards and the other section 3 features.

## The rule this plan follows

**Bell's app stays the product.** AI and MCP work *inside* screens people already use: they fill in a form, propose an action, or bring in outside data. A person still sees the result and taps the button. Nothing important moves into a chat window. Every AI feature has a manual path that keeps working when AI is switched off (`AI_ENABLED=false`) or fails.

MCP's job here is **plumbing**. It is one typed, permission-checked set of Bell actions, plus a standard way to bring in outside systems (Swiggy, calendars, partners). A chat assistant is one possible consumer of that plumbing, and it comes last (section 6).

---

## 1. Fix first: problems in today's Ledger MCP server

`backend/src/mcp/ledger-server.ts` (8 read-only report tools, stdio):

| # | Problem | Fix |
|---|---|---|
| G1 | **It shows student names across colleges.** It has no idea who is calling. `trace_bag` returns any college's bag with `collected_by` (a student's name), which the HTTP `/reports/bags/:code` deliberately hides (`ownCampusOrNotFound`). | Run it as ops-only, and drop names from `trace_bag` except for ops. Later it moves onto the shared tool layer (section 2), which checks permissions. |
| G2 | **It can report on the wrong college.** `campusId()` matches `name ILIKE '%x%' LIMIT 1` with no ordering, so an input like "tech" can return the wrong college. | Match the code exactly; otherwise return the candidates. |
| G3 | **No tests.** The only check is `scripts/mcp-check.ts`. | Add vitest cases, including denial across colleges. |

About 2 days. Do this whatever else is decided.

---

## 2. Foundation: one Bell tool layer, used three ways

```
                       ┌──────────────── src/tools/ (defined once: zod input, role check, calls a service) ────────────────┐
                       │ whats_on · quote_order · trace_bag · campus_month_report · kitchen_on_time · set_mess_menu ·   │
                       │ add_calendar_event · set_schedule_capacity · set_sold_out · ops_colleges · forecast_run · …    │
                       └──────────────┬──────────────────────────────┬──────────────────────────────┬───────────────────┘
                                      │                              │                              │
                 ① In-app AI features (section 3)       ② MCP server /mcp (sections 5, 6)   ③ Ledger stdio (ops, dev)
                 server-side, Claude calls tools        Swiggy / partner systems and         unchanged behaviour,
                 as the logged-in user                  AI clients, OAuth via Bell OTP       now on the same layer
```

- Each tool wraps an existing service (`OrdersService`, `CatalogService`, `FulfilmentService`, `AdminService`, `ledger-queries`). The business rules and the access checks (`assertCampusAdmin`, role grants) stay in one place.
- **Write tools only preview.** They return what *would* change. The change itself goes through the existing HTTP endpoint when the person taps **Save** in the app. That keeps one audited path (`audit_logs`) for every change, whatever produced it.
- **In-app AI** calls free OpenRouter models (one model plus two fallbacks, set by `OPENROUTER_MODELS`) through OpenRouter's OpenAI-compatible chat API, and works through Bell's own `/mcp` as the requester, so the server's scoping applies. Previews come back from the tool's output schema (`structuredContent`), so the UI renders a typed table rather than free text.

About 1 week, mostly moving the existing Ledger tools and adding the tool definitions.

---

## 3. AI inside Bell's screens (the main value)

Ranked by value to the people who use Bell.

### 3.1 Mess menu from a photo, on Partner → College
- **Today:** the architecture (SS-3) asks for "a weekly photo read by OCR". It was dropped, and ops types the menu in (`PUT /admin/campuses/:id/mess-menu`).
- **With AI:** the admin uploads a photo of the notice board. A vision model (free OpenRouter models, with fallbacks) reads it and fills in the **existing mess-menu form**: date, meal, dishes, and a suggested `menuFactor` based on past order lift for similar dishes (`ledger` query). The admin edits any cell and taps Save.
- **Why it matters:** `menuFactor` drives both the forecast (`domain/forecast.ts`) and which message goes out when a run opens (`domain/triggers.ts`). A menu that is accurate and up to date improves riders, stock and messages at once. The photo contains no personal data.

### 3.2 Insight cards, on Partner → Ops and the College tab
- A nightly job (in `SchedulerService`) runs Claude over the Ledger tools for each college. It writes `insights` rows: severity, a one-line finding, links to the evidence (run, kitchen or desk), and **an action button that maps to an existing endpoint**.
- Examples (from data the seed already produces):
  - "Bowl Theory packed late on 3 of the last 5 night runs (avg +9 min)" → *Message kitchen* / *Lower max batch to 25*
  - "Night run sold out 4 nights running; 11 on the waitlist" → *Raise capacity 120 → 150* (`PATCH /admin/campuses/:id/schedules/:id`)
  - "Vaigai desk: 2.1 orders per run" → *Merge with Cauvery desk* (the Ledger's own density proposal, SYS-090)
  - "Probe out of range twice at the warden desk this week" → *Open trace*
- **Why AI here:** the threshold checks are plain code, and they decide *what* gets flagged. Claude adds the *why*: it joins scans, late notices and probe readings into one finding a dean can act on, and leaves out the noise. A card is dismissible and never acts on its own.

### 3.3 "My bag isn't here", on the order screen
- **Today:** a missing bag becomes a support ticket, and someone runs SQL.
- **With AI:** the student taps the button. The server calls `trace_bag` with the student's own permissions and shows **in the order screen** the last scan, where the bag probably is ("Arrived at Cauvery desk 10:12, not collected; Last-Bite at 10:45"), and what to do next. When the scans support a missing bag, ops gets a **prepared credit case** (`missing_bag` credit reason already exists) to approve in one tap.
- No names leave the student's own order.

### 3.4 Run-open messages, on Partner → College → Schedules
- The rule engine (`triggers.ts`) still picks the rule and the dishes. Claude writes **two or three wordings in the college's language** (`campuses.language`, e.g. Tamil for Thenmozhi). Each must pass the existing `validateMessage` check (no mess names, no "cheap", no "budget"). The admin picks one once, and it becomes the template.
- The architecture also plans machine learning "after 8 weeks of data". This is a safe step before that.

### 3.5 Exam weeks and holidays, proposed into the college calendar
- Exam weeks change everything: the forecast ×1.3 and the 12:15 AM exam run. Today someone must remember to add them.
- The admin uploads the college's exam circular (PDF or photo), or Bell reads the college's shared calendar through its MCP connector. AI proposes `campus_calendar` rows, and the admin confirms them in the **existing calendar screen**.

### Not AI, on purpose
Some problems look like AI work, but the rules already decide them. Plain code does these better and for free:
- **Fixing a basket after a rule error:** `no_freezer` → desks with freezers, `run_full` → `nextRun`, `small_basket` → items that reach ₹40. Add these as **buttons on the Cart screen**, from the error payloads the API already returns.
- **The forecast itself:** keep the formula. AI only feeds it better inputs (3.1, 3.5).
- **Riders and desk attendants:** their work is scanning QR codes. No AI.

---

## 4. Bell as an MCP *client*: outside data in Bell's own UI

| Source | Shows up as | Rules |
|---|---|---|
| **Swiggy Food MCP** (after Builders Club approval) | On the `run_full` / `run_closed` screen, a native card: *"Order on Swiggy now: ₹X fee, about Y min"* (the alternative the architecture names in SS-2) | Uses the **student's own Swiggy login** (host sign-in when Bell is a Swiggy tab). Nothing is copied into Bell's database; it's looked up live per user. Ordering happens in Swiggy's flow, not ours |
| **Swiggy Food cart** (built as the cart step above) | On the quote screen, "You save ₹X" **checked against a real Swiggy cart** instead of the fixed `onDemandFeePaise` | Build the cart, never place it. Show the comparison only when the user is signed in to Swiggy |
| **Swiggy Dineout MCP** | On the L3 weekend-outing screen, real table slots next to Bell's pre-order | Booked in the user's own account |
| **College calendar / ERP** (Google Calendar or the college's own MCP connector) | Proposed exam weeks (3.5) | Admin confirms |
| **Weather** | `weatherFactor` in the forecast (README: "fixed at 1.0") | Use a plain weather API; MCP adds nothing here, so don't force it |

Swiggy's own pages disagree on what third-party apps may do (see `mcp-use.md`). **Confirm with Swiggy before building anything in this table.** Use the staging server for demos.

---

## 5. Bell as an MCP *server* for partner systems

The same `/mcp` endpoint, machine to machine. The partners don't have to be chatbots:

- **Swiggy's own systems or agents.** If Swiggy adopts Bell, Bell is a provider they can call (`whats_on`, `quote_order`, `order_status`). That makes it easy for Swiggy to show Bell runs inside *their* surfaces. This is distribution, not a Bell chatbot.
- **College systems.** A college helpdesk or ERP reads its own monthly report (`campus_month_report`, counts only) and attendant payouts (`attendant_payouts`) for payroll.
- **Kitchens not on Swiggy** (Thenmozhi's hotel gets its run sheet on WhatsApp today). Later, a WhatsApp bridge could turn the kitchen's reply ("paneer over", "20 min late") into a `set_sold_out` / late-notice **preview** that the kitchen confirms with one tap.

Auth is OAuth over Bell's existing phone OTP, and tokens are scoped per role and per campus. Each partner gets only the tools its role allows.

---

## 6. Optional: personal AI assistants

Because `/mcp` exists anyway, a student or dean *can* add Bell to Claude or ChatGPT as a connector, with the same scoped tools. This is an extra way in for people who want it, not the way Bell is used. It gets no special features, and the app never depends on it. Low priority.

---

## 7. Safety and data protection

- **People approve every change.** AI output is a preview, and the existing endpoint makes the change. No autonomous writes, no payments.
- **Counts, not names, go to the model** (SYS-080, DPDP). Photos of menus and circulars carry no personal data. A student's bag trace goes only to that student.
- **Prompt injection.** Dish, kitchen and run names are admin-entered text that reaches the model. They are passed as data fields. Insight cards and previews can only *suggest* one of a fixed set of actions.
- **Cost guard:** run jobs nightly rather than per request where possible (insights, messages), and cap calls per college per day.
- **Students under 18:** follow the legal advice the backend README already asks for before student-facing AI (3.3) ships.

## 8. Roadmap

| Phase | Scope | Effort (estimate) |
|---|---|---|
| **0** | Fix G1–G3 in the Ledger server | ~2 days |
| **1** | Shared tool layer (section 2) and `AiService` | ~1 week |
| **2** | Mess menu from a photo (3.1) and Cart fix buttons (plain code) | ~1 week |
| **3** | Insight cards (3.2) and "My bag isn't here" (3.3) | ~1.5 weeks |
| **4** | Run messages (3.4), calendar proposals (3.5), `/mcp` with OAuth for partners (section 5) | ~2 weeks |
| **5** | Swiggy MCP in the UI (section 4), after approval | depends on Swiggy |

**Pilot recommendation:** phases 0–3. They fill a feature the spec asked for and the build dropped (menu photos), turn the Ledger from reports into actions (insights), and remove a support burden (missing bags). None of them change how a student orders.

## 9. How we'll know it worked

- Mess menu: minutes per week to enter it, and corrections made after saving.
- Insight cards: share acted on vs dismissed, and the change in on-time % and waste for colleges that act.
- Missing bags: time to resolve, and the share closed without ops writing SQL.
- Forecast error (forecast vs actual orders) before and after the menu and calendar inputs.
