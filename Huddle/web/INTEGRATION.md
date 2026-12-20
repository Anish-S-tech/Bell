# Swiggy Bell inside the Swiggy app

Bell is a feature of the Swiggy app, not an app of its own. It is an **add-on inside Swiggy**: pre-ordered campus food on a timetable, opened from a card on the Swiggy home, a strip on Food or a Bell button, as a sheet over Swiggy (the SDK mounts the same way in a tab, if Swiggy prefers one). Customers never download, sign up for or pay "Bell". They are Swiggy customers using a Swiggy feature.

## Who owns what

| Concern | Owner | How Bell uses it |
|---|---|---|
| Identity and sign-in | **Swiggy** | Signed session exchange. Customers are keyed by `swiggy_user_id`. Bell has no customer sign-up. |
| Payment and refunds | **Swiggy Pay** | Bell creates a checkout id. Swiggy charges the amount it reads from Bell and reports the result, signed. Refunds go back through Swiggy. |
| Order history | **Swiggy's Orders tab** | Bell sends every status change of a paid order (`/bell/v1/orders`). |
| Notifications | **Swiggy push** | "Ready", "late", "credit" and run-open messages go through Swiggy (`/bell/v1/notifications`) and open the Bell tab. |
| Regular delivery, Instamart, Dineout | **Swiggy's own screens** | Bell fills the Swiggy cart or finds a table, then hands over with `open-host`. It never runs a second checkout. |
| Campus runs: batching, kitchens' run sheets, riders, desks, bag codes, Last-Bite, college reports | **Bell** | Swiggy has no equivalent, so this is Bell's whole job. |

Outside the Swiggy app, Bell runs only as:
- the **partner console** for kitchens, riders, desk attendants, college admins and Bell ops (phone code, existing accounts only);
- a **development preview** (demo accounts, simulated Swiggy) on a development server.

A customer who opens Bell's URL directly on a real server is told to open the Swiggy app.

---

## 1. Server-to-server contract

### Signing (both directions)

Every call between Swiggy's backend and Bell's backend carries:

```
X-Bell-Timestamp: <unix seconds>
X-Bell-Signature: hex(HMAC-SHA256(SWIGGY_PLATFORM_SECRET, "<timestamp>\n<METHOD>\n<path with query>\n<raw body>"))
```

A request more than 5 minutes from the receiver's clock is refused (`401 bad_signature`). The secret is 32+ characters and shared out of band. Code: `backend/src/integration/platform.ts`.

### Swiggy → Bell

| Call | Body / answer | Notes |
|---|---|---|
| `POST /integration/v1/session` | `{ swiggyUserId, phone, name?, swiggyToken?: { accessToken, expiresIn } }` → `{ token, expiresIn: 43200, user, needsLocation, isNew }` | Finds the person by Swiggy id. A pre-existing Bell account with the same phone (and no Swiggy id) is linked, so its orders and credits are kept. A phone already held by another Swiggy id answers `409 phone_in_use`. `swiggyToken` is the person's token for Swiggy's MCP (Food, Instamart, Dineout), so Bell never asks them to "connect Swiggy". |
| `GET /integration/v1/checkouts/:checkoutId` | → `{ checkoutId, amountPaise, currency, status, purpose, swiggyUserId, description, payable }` | Swiggy Pay charges **this** amount, not anything the app sent. It must also check that the payer is `swiggyUserId`. |
| `POST /integration/v1/payments` | `{ eventId, type: 'payment.captured' \| 'payment.failed', checkoutId, paymentId?, amountPaise }` | Applied once per `eventId` (a repeat answers `{ duplicate: true }`). A capture for the wrong amount answers `400 amount_mismatch`. A payment that arrives after the order closed is refunded automatically. |
| `GET /integration/v1/config` (public) | → `{ platform, customerSignIn, payments, simulatedSwiggy, swiggyMcp }` | Read by the Bell app. |

### Bell → Swiggy (`SWIGGY_PLATFORM_URL`)

| Call | Body | When |
|---|---|---|
| `POST /bell/v1/orders` | `{ orders: [{ bellOrderId, swiggyUserId, status, bellStatus, title, subtitle, totalPaise, placedAt, readyAt, windowEndAt, collectedAt, deepLink }] }` | Each scheduler tick (30 s), for paid orders whose status changed since Swiggy last heard. `status` is one of `confirmed`, `preparing`, `on_the_way`, `ready_for_pickup`, `collected`, `not_collected`, `refunded`. A failed call is retried on the next tick. |
| `POST /bell/v1/notifications` | `{ swiggyUserId, kind, body, promotional, deepLink }` | Every queued customer message. Promotional ones are already capped by Bell (1 per run, 2 per day). |
| `POST /bell/v1/refunds` | `{ paymentId, amountPaise, idempotencyKey }` → `{ refundId }` | Cancellations, late kitchens, payments that arrive after close. `idempotencyKey` is Bell's refund id; drop repeats. |

`deepLink` values are Bell paths; open the Bell tab and send `navigate` with that path.

Without `SWIGGY_PLATFORM_URL` (development), these calls are printed in the API log instead of sent.

---

## 2. Mounting the tab

| Surface | How | Bridge |
|---|---|---|
| Swiggy Android | `WebView` on Bell's URL | `addJavascriptInterface(obj, "BellAndroid")` → Bell; `evaluateJavascript("BellBridge.receive(…)")` → Bell |
| Swiggy iOS | `WKWebView` | `WKScriptMessageHandler` named `bell`; `evaluateJavaScript("BellBridge.receive(…)")` |
| React Native | `react-native-webview` | `onMessage`; `injectJavaScript("BellBridge.receive(…)")` |
| swiggy.com | `<iframe>` via `/sdk/bell-tab.js` | `postMessage`, origin-checked both ways |

Native: inject the configuration before the page loads, including a token from the session exchange, so the person never sees a sign-in:

```js
window.__BELL_HOST__ = {
  embedded: true, platform: 'android', hostName: 'Swiggy',
  theme: 'dark', accent: '#fc8019', hostNav: true, sso: true,
  insets: { top: 0, bottom: 0 },
  token: '<token from POST /integration/v1/session>',
};
```

Web:

```html
<script src="https://bell.swiggy.example/sdk/bell-tab.js"></script>
<script>
  const tab = BellTab.mount(document.getElementById('bell'), {
    src: 'https://bell.swiggy.example/', hostName: 'Swiggy', accent: '#fc8019', visible: false,
    // Your backend calls POST /integration/v1/session (signed) and returns the token.
    getToken: async () => (await fetch('/api/bell/session', { method: 'POST' })).json().then((r) => r.token),
  });
  tab.on('cart', ({ count }) => setTabBadge('bell', count));
  tab.on('checkout', async ({ checkoutId }) => tab.checkoutResult(checkoutId, await swiggyPay.open({ bellCheckoutId: checkoutId })));
  tab.on('open-host', (t) => openSwiggyScreen(t));
  onTabChange((name) => tab.setVisible(name === 'bell'));
  onBackPressed(async () => (await tab.back()) || leaveTab());
</script>
```

## 3. Bridge protocol (v1)

Every message is `{ source, v: 1, type, payload, id? }`. Bell sends with `source: 'bell'` and accepts only `source: 'host'`.

**Bell → Swiggy app**

| Event | Payload | Swiggy app does |
|---|---|---|
| `ready` | `version, path, authenticated, capabilities[]` | Flush queued commands (the SDK does this) |
| `auth-required` | `reason: no-session \| expired \| user` | Run the session exchange and reply with `auth`. `expired` also covers an expired Swiggy token. Bell never shows its own sign-in in the tab. |
| `checkout` | `checkoutId, amountPaise, label` | Open Swiggy Pay's checkout for `checkoutId` (amount read server-side), then reply `checkout-result` |
| `open-host` | `{ target: 'food-cart' }` · `{ target: 'restaurant', restaurantId }` · `{ target: 'instamart', query? }` · `{ target: 'dineout', restaurantId?, query? }` · `{ target: 'orders' }` | Open that Swiggy screen. Restaurant ids are Swiggy's own. For `food-cart`, Bell has already filled the person's Swiggy cart. |
| `route` | `path, canGoBack` | Analytics; back affordance |
| `cart` | `count, totalPaise, runName` | Badge on the Bell tab |
| `order-placed` | `orderId, totalPaise` | Optional; the order reaches the Orders tab through `/bell/v1/orders` once paid |
| `share` | `text, url?, title?` | Native share sheet |
| `haptic` | `style` | Native haptic feedback |
| `back-result` | `id, handled` | If `handled` is false, leave the tab |
| `error` | `message, fatal` | Crash reporting |

**Swiggy app → Bell**

| Command | Payload | Effect |
|---|---|---|
| `auth` | `token` | Uses the session |
| `refresh` | none | Something changed outside Bell (a Swiggy push about an order): Bell refetches what is on screen |
| `checkout-result` | `checkoutId, status: success \| failed \| cancelled` | Moves Bell's pay sheet along. **Display only.** Orders turn paid only on the signed `/integration/v1/payments` call. |
| `navigate` | `path` | Opens a Bell screen: `/`, `/run/:id`, `/search?q=`, `/cart`, `/orders`, `/orders/:id`, `/g/:code`, `/last-bite`, `/account` |
| `theme` | `theme?, accent?` | Re-themes without a reload |
| `back` | (send an `id`) | Closes a sheet or goes back; answers `back-result` |
| `visibility` | `visible` | `true` refreshes live data |
| `insets` | `top?, bottom?` | Padding for overlapping chrome |

## 4. What Bell looks like inside Swiggy

- No sign-in, sign-out or "Connect Swiggy". The account screen says which Swiggy account is in use.
- Paying opens Swiggy's checkout. There is no UPI or Razorpay sheet of Bell's own.
- When a run is full or closed, "Hungry now? Regular delivery" lists Swiggy restaurants. Choosing dishes fills the person's Swiggy cart, and **Go to checkout** opens Swiggy's cart. Bell never places a Swiggy order itself inside the app.
- Run dishes can be compared with **regular delivery** ("Run price or regular delivery?"). There is no "Bell vs Swiggy" wording, and no "Powered by Swiggy" badge.
- Instamart top-ups and Dineout bookings open Swiggy's own tabs. Bell's Dineout search can still find a table near the college, and booking opens Dineout.
- Swiggy orders placed from those screens appear in Swiggy's Orders tab, not in Bell.
- Bell's own bottom navigation is hidden. Theme and accent follow Swiggy.

## 5. Security checklist

- `SWIGGY_PLATFORM_SECRET` (32+ characters) is required outside development. Rotate it by deploying the new secret to both sides.
- `BELL_FRAME_ANCESTORS` lists swiggy.com's origins. `VITE_HOST_ORIGINS` lists the same at build time.
- Never put a token in a URL. Use the SDK, `postMessage` or document-start injection.
- Bell sessions from the Swiggy app last 12 hours. On `auth-required` / `expired`, run the exchange again.
- Swiggy Pay must re-read the amount from `GET /integration/v1/checkouts/:id` and check `swiggyUserId` before charging.
- Phone sign-in never creates an account outside development, so the only way to become a Bell customer is through Swiggy.

## 6. Trying it locally

1. `npm run dev` in the project root, then open **http://localhost:5173/host-preview.html**. It shows an iPhone running the Swiggy app with Bell (product name **Huddle**) as an add-on: a third tile on Swiggy's home and a centre tab, beside Swiggy's ordinary Food and Instamart, whose screens use data read through Swiggy's MCP. After payment the run plays out through the real backend, by itself or by hand: the bar on top switches to the kitchen's tablet, the partner's phone, the college's console and an AI assistant connected over MCP. It signs in through `POST /integration/v1/dev/session`, a development-only stand-in for Swiggy's backend calling the signed exchange.
2. Pay in Bell: the preview shows a Swiggy checkout sheet and answers `checkout-result`. Development's simulated Swiggy Pay confirms the payment.
3. For Swiggy's Food, Instamart and Dineout data, run `npm run swiggy:stand-in` in `backend/` and start the API with `SWIGGY_MCP_URL=http://localhost:3901`. The dev session then brings the student's stand-in Swiggy token, so nothing needs connecting.
4. To watch the signed calls Bell sends to Swiggy, also set `SWIGGY_PLATFORM_URL=http://localhost:3901`. The stand-in verifies each signature and lists what it received at `http://localhost:3901/__platform`. With the platform URL set, payments are no longer simulated; confirm them with a signed `POST /integration/v1/payments` (see `backend/test/api/integration.test.ts`).

Opening http://localhost:5173 directly gives the development preview with demo accounts. The demo **Student** button signs in the way Swiggy would hand them over.
