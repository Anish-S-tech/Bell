# Bell — customer and partner app

React 19 + TypeScript + Vite, TanStack Query for server state, React Router. Mobile-first, with a desktop layout from 900px.

## Run it

From the project root (`Swiggy-Bell/`):

```bash
npm run setup      # once: installs root, backend and web dependencies
npm run dev        # API on :3000 and this app on http://localhost:5173 with hot reload
```

Or production style, one server:

```bash
npm run build      # builds web/dist and the backend
npm start          # http://localhost:3000 serves the app and the API
```

Postgres must be running and seeded (`npm --prefix backend run db:reset`). Log in with a demo account on the login screen; the development OTP fills itself in.

`VITE_API_URL` points the app at an API on another host (default: same origin; in development Vite forwards API paths to `API_URL`, default `http://localhost:3000`).

## Inside a host app (Swiggy tab)

The same build runs as a tab inside a host app: an iframe on the web, or a WebView on Android, iOS or React Native. It follows the host's theme and accent, uses the host's session, and leaves the bottom navigation to the host. Hosts mount it with the dependency-free SDK at `/sdk/bell-tab.js`.

- **Live demo:** `/host-preview.html` is an iPhone running the Swiggy app with **Huddle** (the add-on's product name; the code still calls it Bell). Nothing beside the phone explains it: the app has to. The bar on top only switches whose screen you see.
  - **Swiggy's own layout, plus one option.** Food Delivery and Instamart work as they do today (search, cart, pay, track). Huddle is the third tile and the centre tab. It opens on the hostel. Food and a drink go in one order, on one bike. One switch asks how you want it: **Pick up** (marked *inside college*, blue), or **To my hostel** and **Eat there** (marked *outside*, orange). Under them: **your favourites** (what this student orders most, one tap to add), then the **restaurants**, busiest first. Tap one for its menu, which opens with a pair that goes together and **Most ordered here**. The counts come from paid orders (`GET /me/taste`). A menu carries the side's colour, and its block or distance. Both can be ordered for later or for now.
  - **The menu follows the college mess.** Biryani Sunday sells only what goes with it; upma Thursday sells full dinners. Tap any night on the college's console to see it.
  - **Instamart on the run:** a short list at batch price (energy drink, iced coffee, brownie...), alone or beside a dish. The cart shows what the same things cost if ordered now.
  - **Batches.** Fixed times every day. A night the mess menu gets skipped adds a batch. A batch that reaches 80% opens another 25 minutes later.
  - **Friends.** Share the hostel's bike, or get one of your own for ₹1,200 of food between you (money, not people: three friends with a party order count as much as eight with fried rice). Short of that by the cut-off, the group joins the hostel's batch.
  - **One tap adds a dish**, from the menu or from search. Another restaurant replaces the cart, with Undo. Name and desk are edited in the account.
  - **Everything works by hand.** Waiting states have *Skip the wait* on the phone; left alone, the kitchen cooks and the bike rides by itself. *Play* presses the same buttons, for all three ways, in about two minutes, and ends on the one fact that matters: 8 orders, 1 ride.
  - **Kitchen (tablet, `crew.ts`):** the day's batches with orders, takings and the four times to work to; cook by dish (what to start first, what to cook last), seal by bag code, hand over; running late; sold out. A restaurant sees each guest from the moment they tap "I'm leaving", and hands over that one bag.
  - **Rider (phone, `rider.ts`):** the evening's pickups and the week so far; accept or decline, ride to the kitchen, scan every bag, ride to the desk (or say you are held at the gate), photo. Each tap sends the signed job event Swiggy's app would send, so the student's map moves with it.
  - **College (tablet):** switch any of the three off, tonight's bikes and why each exists, *Make it a busy night*, the month's numbers, the mess week.
  - **AI assistant (`mcp.ts`, `ask.ts`):** a real MCP client of `/mcp`. It registers itself, signs in on Huddle's own OAuth page, and cannot order until Huddle's server has asked the student (elicitation). It never pays. *Ask Huddle* inside Swiggy is the same client without the sign-in. Understanding is plain rules (`understand.ts`, `npm test`), not an AI model.
  - **All features** lists 22 features in seven groups, each with *Show me*. **How it's built** lights each call as it happens, and has the command to connect a real assistant.
  - **Colour:** green = go, red = stop or cancel, orange = Huddle.
  - Simulated: the clock, the people, the payment and Swiggy itself (`npm run swiggy:stand-in` in `backend/`). Real: every call between them. Development only (`/integration/v1/dev/demo/*`).
- **Guide and protocol:** [INTEGRATION.md](INTEGRATION.md).
- **Code:** `src/integration/host.ts` (detection, theme, bridge) and `src/integration/HostBridge.tsx` (route, cart, auth and back wiring).
- **Configuration:** `VITE_HOST_ORIGINS` (web build) and `BELL_FRAME_ANCESTORS` (backend) list the host origins allowed to embed Bell.

Standalone, Account → Appearance offers light, dark or device theme.

## Screens

| Area | Route | API |
|---|---|---|
| Login (phone + OTP) | `/login` | `POST /auth/otp/request`, `/auth/otp/verify` |
| First run, pickup point | `/welcome`, `/location` | `GET /campuses`, `/campuses/:id`, `PATCH /me` |
| Home: banners, categories, runs, time-snap, kitchens | `/` | `GET /campuses/:id/runs`, `/runs/:id`, `/campuses/:id/snap`, `/me/savings` |
| Search across today's menus | `/search?q=` | `GET /runs/:id` |
| Run (restaurant page) | `/run/:id` | `GET /runs/:id`, `/runs/:id/activity`, `POST /share-links`, `/runs/:id/waitlist` |
| Cart and payment | `/cart` | `POST /orders/quote`, `/orders`, `/payments/mock/:id/succeed` or Razorpay Checkout |
| Orders and tracking (QR bag pass, scan to collect, friend code, leaving now) | `/orders`, `/orders/:id` | `GET /me/orders`, `/me/orders/:id`, `POST /collect`, `/me/orders/:id/delegate`, `/me/orders/:id/leaving-now` |
| Bell Share group | `/g/:code` | `GET /share-links/:code`, `POST /collect/group` |
| Last-Bite | `/last-bite` | `GET /pickup-points/:id/last-bite`, `POST /last-bite/:id/buy` |
| Account, credit, notifications, about | `/account…`, `/about` | `GET /me`, `/me/credits`, `/me/notifications` |
| Partner tools: kitchen, rider, desk, college, ops | `/partner?tab=` | kitchen, rider, desk, admin, reports and ops endpoints |

Payments: with `PAYMENT_PROVIDER=mock` the pay sheet confirms through the dev endpoint (and can simulate a failure). With `razorpay` it opens Razorpay Checkout and the order is confirmed by the webhook; the order page polls until it is.

Collecting: the bag's QR is scanned with the camera where the browser supports `BarcodeDetector` (Chrome on Android); elsewhere the code is typed.

## Photos

Food photos are freely licensed images from Wikimedia Commons, bundled in `public/img/food/`. Dishes are matched to photos by name in `src/lib/images.ts` (the API has no image field). Authors and licences are in `src/data/image-credits.json` and shown on the About page, as the licences require. `npm run images` re-downloads them; add a slug and Wikipedia article titles in `scripts/fetch-images.mjs` to add more. When the menu gains real dish photos, replace `dishImage()` with the API's URL.

## Layout

```
src/lib/        api client (typed endpoints, error copy), types, formatting, photo matching
src/state/      auth (token, roles, me), cart (one run, one kitchen + Instamart), toasts
src/integration/ host detection, theme, message bridge (Bell as a tab in another app)
src/host-preview/ the demo host app (host-preview.html)
public/sdk/     bell-tab.js + .d.ts: the SDK host apps load
src/components/ ui kit, dish row and run card, payment and scan sheets, app shell
src/pages/      one file per screen; Partner.tsx holds the five partner tabs
```
