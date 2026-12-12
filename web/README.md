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

- **Live demo:** `/host-preview.html` is a stand-in host app with Bell as its fourth tab and a console of every bridge message.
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
