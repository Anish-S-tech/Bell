/*!
 * Bell tab SDK v1: embed Swiggy Bell as a tab in a host web app.
 * No dependencies. Types: /sdk/bell-tab.d.ts. Protocol: web/INTEGRATION.md.
 *
 *   const tab = BellTab.mount(document.getElementById('bell'), {
 *     src: 'https://bell.example.com/', hostName: 'Swiggy', theme: 'light',
 *     getToken: async () => (await fetch('/api/bell-session')).json().then((r) => r.token),
 *   });
 *   tab.on('cart', ({ count }) => setBadge(count));
 *
 * Or declaratively: <bell-tab src="https://bell.example.com/" theme="dark"></bell-tab>
 */
(function (global) {
  'use strict';
  var VERSION = 1;
  var uid = 0;

  function BellTab(container, opts) {
    if (!container) throw new Error('BellTab: a container element is required');
    opts = opts || {};
    this.opts = opts;
    this.container = container;
    this.listeners = {};
    this.queue = [];
    this.ready = false;
    this.pendingBack = {};
    this.visible = opts.visible !== false;

    var src = new URL(opts.src || '/', location.href);
    this.origin = src.origin;
    var p = src.searchParams;
    p.set('embed', '1');
    p.set('platform', 'web');
    p.set('origin', location.origin);
    if (opts.hostName) p.set('host', opts.hostName);
    if (opts.theme) p.set('theme', opts.theme);
    if (opts.accent) p.set('accent', opts.accent);
    if (opts.hostNav === false) p.set('host_nav', '0');
    if (opts.sso === false) p.set('sso', '0');
    if (opts.insets && opts.insets.top) p.set('inset_top', String(opts.insets.top));
    if (opts.insets && opts.insets.bottom) p.set('inset_bottom', String(opts.insets.bottom));
    this.url = src.toString();

    var frame = document.createElement('iframe');
    frame.title = opts.title || 'Bell';
    frame.className = 'bell-tab-frame';
    frame.setAttribute('allow', 'camera; clipboard-write; web-share; payment');
    frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    frame.style.cssText = 'border:0;width:100%;height:100%;display:block;background:transparent;color-scheme:normal';
    this.frame = frame;

    var self = this;
    this._onMessage = function (e) {
      if (e.source !== frame.contentWindow || e.origin !== self.origin) return;
      var m = e.data;
      if (!m || m.source !== 'bell' || typeof m.type !== 'string') return;
      self._handle(m.type, m.payload || {});
    };
    window.addEventListener('message', this._onMessage);

    // Lazy by default: the iframe loads on first show, or right away if visible.
    if (opts.lazy === false || this.visible) this._load();
  }

  BellTab.prototype._load = function () {
    if (this.frame.src) return;
    this.frame.src = this.url;
    this.container.appendChild(this.frame);
  };

  BellTab.prototype._handle = function (type, payload) {
    var self = this;
    if (type === 'ready') {
      this.ready = true;
      var q = this.queue; this.queue = [];
      q.forEach(function (m) { self._post(m.type, m.payload, m.id); });
      this._post('visibility', { visible: this.visible });
    }
    if (type === 'auth-required' && typeof this.opts.getToken === 'function') {
      Promise.resolve()
        .then(function () { return self.opts.getToken(payload.reason); })
        .then(function (token) { if (token) self.setToken(token); })
        .catch(function (err) { self._emit('error', { message: 'getToken failed: ' + (err && err.message), fatal: false }); });
    }
    if (type === 'back-result' && payload.id && this.pendingBack[payload.id]) {
      this.pendingBack[payload.id](!!payload.handled);
      delete this.pendingBack[payload.id];
    }
    this._emit(type, payload);
  };

  BellTab.prototype._emit = function (type, payload) {
    (this.listeners[type] || []).concat(this.listeners['*'] || []).forEach(function (fn) {
      try { fn(payload, type); } catch (e) { console.error('[bell-tab] listener failed', e); }
    });
  };

  BellTab.prototype._post = function (type, payload, id) {
    var msg = { source: 'host', v: VERSION, type: type, payload: payload || {} };
    if (id) msg.id = id;
    if (!this.ready || !this.frame.contentWindow) { this.queue.push({ type: type, payload: payload, id: id }); return; }
    this.frame.contentWindow.postMessage(msg, this.origin);
  };

  /** Listen to a Bell event ('ready', 'route', 'cart', 'order-placed', 'auth-required', …) or '*' for all. Returns an unsubscribe function. */
  BellTab.prototype.on = function (type, fn) {
    var l = (this.listeners[type] = this.listeners[type] || []);
    l.push(fn);
    return function () { var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
  };
  /** Opens a Bell screen, e.g. '/orders' or '/run/<id>'. */
  BellTab.prototype.navigate = function (path) { this._post('navigate', { path: path }); };
  /** Hands Bell a session token (or null to sign out of Bell). */
  BellTab.prototype.setToken = function (token) { this._post('auth', { token: token }); };
  BellTab.prototype.setTheme = function (theme, accent) {
    var p = {}; if (theme) p.theme = theme; if (accent !== undefined) p.accent = accent;
    this._post('theme', p);
  };
  BellTab.prototype.setInsets = function (insets) { this._post('insets', insets || {}); };
  /**
   * Answers Bell's 'checkout' event after your Swiggy Pay checkout closes: 'success', 'failed' or
   * 'cancelled'. This only moves Bell's screen along; your backend's signed call to
   * /integration/v1/payments is what marks the order paid.
   */
  BellTab.prototype.checkoutResult = function (checkoutId, status) { this._post('checkout-result', { checkoutId: checkoutId, status: status }); };
  /** Tell Bell something changed outside it (a Swiggy push about an order, say): it refetches the screen. */
  BellTab.prototype.refresh = function () { if (this.ready) this._post('refresh', {}); };
  /** Tell Bell the tab was shown or hidden. Showing it the first time loads it. */
  BellTab.prototype.setVisible = function (visible) {
    this.visible = !!visible;
    if (visible) this._load();
    if (this.ready) this._post('visibility', { visible: this.visible });
  };
  /** Asks Bell to go back. Resolves true if Bell handled it, false if the host should (e.g. leave the tab). */
  BellTab.prototype.back = function () {
    var self = this;
    if (!this.ready) return Promise.resolve(false);
    var id = 'b' + (++uid);
    return new Promise(function (resolve) {
      self.pendingBack[id] = resolve;
      self._post('back', {}, id);
      setTimeout(function () { if (self.pendingBack[id]) { delete self.pendingBack[id]; resolve(false); } }, 1500);
    });
  };
  BellTab.prototype.destroy = function () {
    window.removeEventListener('message', this._onMessage);
    if (this.frame.parentNode) this.frame.parentNode.removeChild(this.frame);
    this.listeners = {}; this.queue = []; this.ready = false;
  };

  BellTab.mount = function (container, opts) { return new BellTab(container, opts); };
  BellTab.version = VERSION;

  // <bell-tab src theme accent host-name host-nav sso>: fires DOM events named 'bell:<type>'.
  if (global.customElements && !global.customElements.get('bell-tab')) {
    var El = class extends global.HTMLElement {
      static get observedAttributes() { return ['theme', 'accent']; }
    };
    El.prototype.connectedCallback = function () {
      if (this.tab) return;
      var el = this;
      if (!el.style.display) el.style.display = 'block';
      el.tab = BellTab.mount(el, {
        src: el.getAttribute('src') || '/',
        hostName: el.getAttribute('host-name') || undefined,
        theme: el.getAttribute('theme') || undefined,
        accent: el.getAttribute('accent') || undefined,
        hostNav: el.getAttribute('host-nav') !== 'false',
        sso: el.getAttribute('sso') !== 'false',
        getToken: function (reason) { return typeof el.getToken === 'function' ? el.getToken(reason) : null; },
      });
      el.tab.on('*', function (payload, type) { el.dispatchEvent(new CustomEvent('bell:' + type, { detail: payload, bubbles: true })); });
    };
    El.prototype.disconnectedCallback = function () { if (this.tab) { this.tab.destroy(); this.tab = null; } };
    El.prototype.attributeChangedCallback = function () {
      if (this.tab) this.tab.setTheme(this.getAttribute('theme') || undefined, this.getAttribute('accent') || undefined);
    };
    global.customElements.define('bell-tab', El);
  }

  global.BellTab = BellTab;
})(typeof window !== 'undefined' ? window : this);
