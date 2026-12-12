# Running Bell as a tab in a host app

Bell is built to sit inside a larger app as one more tab, next to the host's own sections (for example Food, Instamart and Dineout in Swiggy). The host keeps its own header and bottom tab bar. Bell draws only its own content, uses the host's theme and accent colour, and signs the user in with the host's session.

The same build runs on its own at `/` and as an embedded tab. Nothing needs forking.

**See it working:** run the app (`npm run dev` in the project root) and open **http://localhost:5173/host-preview.html** (or `/host-preview.html` on the backend after `npm run build`). It is a stand-in host app with four tabs. Bell is mounted as the fourth through the public SDK, and a console on the left shows every message.

## 1. Pick a surface

| Host | How Bell is mounted | Bridge |
|---|---|---|
| Web (React, Next, anything) | `<iframe>` via `/sdk/bell-tab.js` | `window.postMessage`, origin-checked both ways |
| Android (native) | `WebView` on `https://bell…/` | `addJavascriptInterface(obj, "BellAndroid")` → Bell; `evaluateJavascript("BellBridge.receive(…)")` → Bell |
| iOS (native) | `WKWebView` | `WKScriptMessageHandler` named `bell`; `evaluateJavaScript("BellBridge.receive(…)")` |
| React Native | `react-native-webview` | `onMessage`; `injectJavaScript("BellBridge.receive(…)")` |

### Web host

```html
<script src="https://bell.example.com/sdk/bell-tab.js"></script>
<div id="bell" style="height:100%"></div>
<script>
  const tab = BellTab.mount(document.getElementById('bell'), {
    src: 'https://bell.example.com/',
    hostName: 'Swiggy',
    theme: 'light',             // 'light' | 'dark' | 'system'
    accent: '#fc8019',
    visible: false,             // load the first time the tab opens
    getToken: async () => (await fetch('/api/bell/session', { method: 'POST' })).json().then((r) => r.token),
  });
  tab.on('cart', ({ count }) => setTabBadge('bell', count));
  onTabChange((name) => tab.setVisible(name === 'bell'));
  onBackPressed(async () => (await tab.back()) || leaveTab());
</script>
```

A declarative version is also available: `<bell-tab src="https://bell.example.com/" theme="dark" host-name="Swiggy"></bell-tab>`. It fires DOM events named `bell:<event>` and you set `element.getToken = async () => …`. Types are in `/sdk/bell-tab.d.ts`.

### Native host

Load `https://bell.example.com/` and inject the configuration **before the page loads**. The configuration takes the place of URL parameters and can carry a token, so the user never sees a login screen:

```js
// Android: WebViewCompat.addDocumentStartJavaScript / iOS: WKUserScript(injectionTime: .atDocumentStart)
window.__BELL_HOST__ = {
  embedded: true, platform: 'android', hostName: 'Swiggy',
  theme: 'dark', accent: '#fc8019', hostNav: true, sso: true,
  insets: { top: 0, bottom: 0 },
  token: '<Bell token from your token exchange>',
};
```

Bell's messages arrive as JSON strings on `BellAndroid.postMessage` (Android) or `ReactNativeWebView.postMessage` (React Native), or as objects on `webkit.messageHandlers.bell` (iOS). Send commands with `window.BellBridge.receive({ source: 'host', v: 1, type, payload })`.

## 2. Protocol (v1)

Every message is `{ source, v: 1, type, payload, id? }`. Bell sends with `source: 'bell'` and accepts only `source: 'host'`.

**Bell → host**

| Event | Payload | Typical host reaction |
|---|---|---|
| `ready` | `version, path, authenticated, capabilities[]` | Flush queued commands (the SDK does this) |
| `route` | `path, canGoBack` | Analytics; enable or disable your back affordance |
| `cart` | `count, totalPaise, runName` | Badge on the Bell tab |
| `order-placed` | `orderId, totalPaise` | Show it in your order history or notifications |
| `auth-required` | `reason: no-session \| expired \| user` | Reply with `auth` (the SDK calls `getToken`) |
| `signed-out` | — | Optional |
| `share` | `text, url?, title?` | Open the native share sheet (native hosts only; on the web Bell uses Web Share) |
| `haptic` | `style: light \| medium \| success \| error` | Native haptic feedback |
| `back-result` | `id, handled` | If `handled` is false, handle back yourself (leave the tab) |
| `error` | `message, fatal` | Log it to your crash reporting |

**Host → Bell**

| Command | Payload | Effect |
|---|---|---|
| `auth` | `token` (or `null`) | Uses the token as the Bell session. `null` signs out of Bell |
| `navigate` | `path` | Opens a Bell screen: `/`, `/run/:id`, `/search?q=`, `/cart`, `/orders`, `/orders/:id`, `/g/:code`, `/last-bite`, `/account` |
| `theme` | `theme?, accent?` | Re-themes immediately, with no reload |
| `back` | — (send an `id`) | Closes an open sheet or goes back one screen; answers `back-result` |
| `visibility` | `visible` | When `true`, refreshes live data (runs, countdowns, orders) |
| `insets` | `top?, bottom?` | Extra padding for host chrome that overlaps the WebView |

## 3. Sign-in (single sign-on)

Bell sessions are Bell JWTs. A host must not share its own session cookie with Bell. Instead, its backend exchanges the host session for a short-lived Bell token, server to server, and hands that token to the tab through `getToken`, `auth` or `__BELL_HOST__.token`. If the user has no host session, Bell falls back to its own phone and OTP login, which still works inside the tab.

> The Bell backend does not have the exchange endpoint yet (`POST /auth/partner/exchange`, signed with a shared secret, returning `{ token }`). The preview page imitates it with the development OTP for a seeded student, so it works only against a development server.

## 4. Security checklist

- **Who may frame Bell:** the backend sends `Content-Security-Policy: frame-ancestors 'self' $BELL_FRAME_ANCESTORS`. List the host's web origins there.
- **Who Bell talks to:** build the web app with `VITE_HOST_ORIGINS=https://www.swiggy.com,https://m.swiggy.com`. Bell posts only to that exact origin and drops messages from any other window or origin. In development, localhost is allowed.
- **Navigation:** `navigate` accepts only Bell's own paths. Protocol-relative URLs and other origins are ignored.
- **Tokens:** never put a token in a URL. Use `postMessage`, the SDK or document-start injection.
- **Iframe permissions:** the SDK grants only `camera` (bag QR scanning), `clipboard-write`, `web-share` and `payment`.

## 5. What changes in embedded mode

- Bell's bottom navigation is hidden (`hostNav`). Its sections move into a compact strip under its header (Runs · Last-Bite · Orders · Account), with search and cart as icons.
- Theme and accent follow the host, including dark mode. Every brand shade comes from the single accent colour.
- The login screen offers **Continue with your {host} account** first.
- Sharing (group invites, friend-collect codes) goes through the host's native share sheet.
- Bell's own Appearance setting is replaced by "follows {host}".
- Host parameters are read once, kept for the session, and removed from the URL, so deep links stay clean.
