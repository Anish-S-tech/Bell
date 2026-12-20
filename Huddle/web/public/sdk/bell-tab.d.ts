/** Types for /sdk/bell-tab.js (Bell tab SDK, protocol v1). */
export type BellTheme = 'light' | 'dark' | 'system';

export interface BellEvents {
  ready: { version: number; path: string; authenticated: boolean; capabilities: string[] };
  route: { path: string; canGoBack: boolean };
  cart: { count: number; totalPaise: number; runName: string | null };
  'order-placed': { orderId: string; totalPaise: number };
  'auth-required': { reason: 'no-session' | 'expired' | 'user' };
  'signed-out': Record<string, never>;
  share: { text: string; url?: string; title?: string };
  haptic: { style: 'light' | 'medium' | 'success' | 'error' };
  'back-result': { id?: string; handled: boolean };
  error: { message: string; fatal: boolean };
  /** Pay with Swiggy Pay: open your checkout for this id (read the amount server-side), then call checkoutResult. */
  checkout: { checkoutId: string; amountPaise: number; label: string };
  /** Open one of your own screens instead of Bell rebuilding it. */
  'open-host': BellHostTarget;
}

/** Swiggy screens Bell hands over to. Ids are Swiggy's own. */
export type BellHostTarget =
  | { target: 'food-cart' }
  | { target: 'restaurant'; restaurantId: string }
  | { target: 'instamart'; query?: string }
  | { target: 'dineout'; restaurantId?: string; query?: string }
  | { target: 'orders' };

export interface BellTabOptions {
  /** Where Bell is served, e.g. "https://bell.example.com/". Its origin must allow-list yours (VITE_HOST_ORIGINS). */
  src: string;
  /** Your app's name, used in copy such as "Continue with your … account". */
  hostName?: string;
  theme?: BellTheme;
  /** Accent colour as #rrggbb. */
  accent?: string;
  /** You draw the bottom navigation (default true). */
  hostNav?: boolean;
  /** You can sign the user in to Bell (default true). */
  sso?: boolean;
  insets?: { top?: number; bottom?: number };
  /** Called when Bell needs a session. Return a Bell token from your backend's token exchange, or null. */
  getToken?: (reason: BellEvents['auth-required']['reason']) => Promise<string | null> | string | null;
  /** Start visible (loads now). Default true; pass false to load on first setVisible(true). */
  visible?: boolean;
  lazy?: boolean;
  title?: string;
}

export declare class BellTab {
  static mount(container: HTMLElement, opts: BellTabOptions): BellTab;
  static version: number;
  readonly frame: HTMLIFrameElement;
  readonly ready: boolean;
  on<K extends keyof BellEvents>(type: K, fn: (payload: BellEvents[K]) => void): () => void;
  on(type: '*', fn: (payload: unknown, type: keyof BellEvents) => void): () => void;
  navigate(path: string): void;
  setToken(token: string | null): void;
  setTheme(theme?: BellTheme, accent?: string | null): void;
  setInsets(insets: { top?: number; bottom?: number }): void;
  setVisible(visible: boolean): void;
  /** Something changed outside Bell (e.g. a Swiggy push about an order): Bell refetches the screen. */
  refresh(): void;
  /** Answers a 'checkout' event. Display only: the server-side payment call is what counts. */
  checkoutResult(checkoutId: string, status: 'success' | 'failed' | 'cancelled'): void;
  /** Resolves true if Bell went back (or closed a sheet); false if the host should handle back. */
  back(): Promise<boolean>;
  destroy(): void;
}

declare global {
  interface Window { BellTab: typeof BellTab }
  interface HTMLElementTagNameMap { 'bell-tab': HTMLElement & { tab: BellTab | null; getToken?: BellTabOptions['getToken'] } }
}
