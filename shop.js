// Maria's Cookies cart and checkout. Prices, stock and totals are always re-checked on the server.
(function () {
  var API = 'https://umprnellfgpuaviemmzx.supabase.co/functions/v1/checkout';
  // Public key: it only identifies the project, it gives no access to orders.
  var KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVtcHJuZWxsZmdwdWF2aWVtbXp4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTczNDAyNjMsImV4cCI6MjExMjkxNjI2M30.C6uRwiW0WjsDdzLkpzr5w1s_ti_p07ejERjJFg9HjBQ';
  var store = null, cart = [], card = null, orderId = null, busy = false, method = null;
  try { cart = JSON.parse(localStorage.getItem('mc-cart')) || []; } catch (e) {}

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function usd(c) { return '$' + (c / 100).toFixed(2); }
  function product(sku) { return store.products.find(function (p) { return p.sku === sku; }); }
  function flavor(id) { return store.flavors.find(function (f) { return f.id === id; }); }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128;
    var h = Array.from(b, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
    return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
  }
  function save() { try { localStorage.setItem('mc-cart', JSON.stringify(cart)); } catch (e) {} badge(); }
  function badge() {
    var n = cart.reduce(function (a, i) { return a + i.qty; }, 0), el = $('cart-count');
    el.textContent = n; el.hidden = !n;
  }
  // Drop lines whose product or flavor is gone since the last visit.
  function tidy() {
    cart = cart.filter(function (i) {
      return i && product(i.sku) && i.qty > 0 && (i.flavors || []).every(function (f) { return flavor(f.id); });
    });
    save();
  }
  function left(id) {
    return flavor(id).stock - cart.reduce(function (a, i) {
      return a + i.flavors.reduce(function (s, f) { return s + (f.id === id ? f.count * i.qty : 0); }, 0);
    }, 0);
  }
  function leftSku(sku) {
    var p = product(sku);
    return p.stock === null ? Infinity : p.stock - cart.reduce(function (a, i) { return a + (i.sku === sku ? i.qty : 0); }, 0);
  }
  function canAdd(line) {
    return leftSku(line.sku) >= 1 && line.flavors.every(function (f) { return left(f.id) >= f.count; });
  }

  var root = document.createElement('div');
  root.innerHTML = '<div class="mc-back" id="mc-back"><div class="mc-panel" id="mc-panel" role="dialog" aria-modal="true" aria-labelledby="mc-title" tabindex="-1">' +
    '<div class="mc-head"><h3 id="mc-title"></h3><button class="mc-x" type="button" data-act="close" aria-label="Close">&times;</button></div>' +
    '<div class="mc-body" id="mc-body"></div></div></div>';
  document.body.appendChild(root);
  var lastFocus = null;
  function open(title, html) {
    if (!$('mc-back').classList.contains('show')) lastFocus = document.activeElement;
    $('mc-title').textContent = title; $('mc-body').innerHTML = html; $('mc-body').scrollTop = 0;
    $('mc-back').classList.add('show'); document.body.style.overflow = 'hidden'; $('mc-panel').focus();
  }
  function dropCard() { if (card) { try { card.destroy(); } catch (e) {} card = null; } }
  function close() {
    if (busy) return;
    dropCard(); $('mc-back').classList.remove('show'); document.body.style.overflow = '';
    if (lastFocus) lastFocus.focus();
  }

  // ---- choose flavors ----
  var pick = null;
  function choose(sku) {
    var p = product(sku);
    if (!p) return;
    pick = { sku: sku, n: {} };
    if (!p.has_flavors) {
      if (leftSku(sku) < 1) return open(p.name, '<p class="mc-note">Sold out for this week. A new batch is coming soon.</p>');
      cart = add({ sku: sku, qty: 1, flavors: [] }); save(); return showCart();
    }
    var total = store.flavors.reduce(function (a, f) { return a + Math.max(0, left(f.id)); }, 0);
    if (total < p.cookies) return open(p.name, '<p class="mc-note">Sold out for this week. A new batch is coming soon.</p>');
    // A box opens already filled, spread evenly over the flavors in stock; a single cookie only if there is one flavor.
    var open_ = store.flavors.filter(function (f) { return left(f.id) > 0; });
    if (p.cookies > 1 || open_.length === 1) {
      for (var k = 0, n = 0; n < p.cookies; k++) {
        var f = open_[k % open_.length];
        if ((pick.n[f.id] || 0) < left(f.id)) { pick.n[f.id] = (pick.n[f.id] || 0) + 1; n++; }
      }
    }
    drawPick();
  }
  function picked() { return Object.keys(pick.n).reduce(function (a, k) { return a + pick.n[k]; }, 0); }
  function drawPick() {
    var p = product(pick.sku), n = picked(), done = n === p.cookies, y = n ? $('mc-body').scrollTop : 0;
    open(p.name, '<p class="mc-note">' + (p.cookies === 1 ? 'Pick this week\'s flavor.' : 'One box with ' + p.cookies + ' cookies inside, ready to go.' + (store.flavors.length > 1 ? ' Want to swap a flavor? Tap \u2212 on one and + on another.' : '')) + '</p>' +
      store.flavors.map(function (f) {
        var q = pick.n[f.id] || 0, l = left(f.id);
        return '<div class="mc-row"><span><b>' + esc(f.name) + '</b>' + (l <= 0 ? '<small>Sold out</small>' : l <= 6 ? '<small>Only ' + l + ' left</small>' : '') + '</span>' +
          '<span class="mc-step"><button type="button" data-act="less" data-id="' + f.id + '" aria-label="Remove one ' + esc(f.name) + '"' + (q ? '' : ' disabled') + '>&minus;</button><i>' + q + '</i>' +
          '<button type="button" data-act="more" data-id="' + f.id + '" aria-label="Add one ' + esc(f.name) + '"' + (done || q >= l ? ' disabled' : '') + '>+</button></span></div>';
      }).join('') +
      '<div class="mc-foot"><span aria-live="polite">' + (p.cookies === 1 ? '' : done ? '1 box &middot; ' + p.cookies + ' cookies' : n + ' of ' + p.cookies + ' cookies in your box') + '</span><button class="mc-go' + (done ? '' : ' wait') + '" type="button" data-act="add">' + (done ? (p.cookies > 1 ? 'Add box to cart' : 'Add to cart') + ' &middot; ' + usd(p.price_cents) : 'Choose ' + (p.cookies - n) + (n ? ' more' : p.cookies > 1 ? ' cookies' : ' flavor')) + '</button></div>');
    $('mc-body').scrollTop = y;
  }
  function key(i) { return i.sku + '|' + i.flavors.map(function (f) { return f.id + ':' + f.count; }).sort().join(); }
  function add(line) {
    var same = cart.find(function (i) { return key(i) === key(line); });
    if (same) same.qty += 1; else cart.push(line);
    return cart;
  }

  // ---- cart ----
  function subtotal() { return cart.reduce(function (a, i) { return a + product(i.sku).price_cents * i.qty; }, 0); }
  function showCart() {
    dropCard();
    if (!cart.length) return open('Your cart', '<p class="mc-note">Your cart is empty. Let\'s fix that.</p><button class="mc-go" type="button" data-act="shop">See the cookies</button>');
    open('Your cart', cart.map(function (i, x) {
      var p = product(i.sku);
      return '<div class="mc-row"><span><b>' + esc(p.name) + '</b>' +
        (i.flavors.length ? '<small>' + i.flavors.map(function (f) { return f.count + ' ' + esc(flavor(f.id).name); }).join(', ') + '</small>' : '') + '<em>' + usd(p.price_cents * i.qty) + '</em></span>' +
        '<span class="mc-step"><button type="button" data-act="minus" data-x="' + x + '" aria-label="Remove one">&minus;</button><i>' + i.qty + '</i><button type="button" data-act="plus" data-x="' + x + '" aria-label="Add one"' + (canAdd(i) ? '' : ' disabled') + '>+</button></span></div>';
    }).join('') + '<div class="mc-sum"><span>Subtotal</span><b>' + usd(subtotal()) + '</b></div><p class="mc-note">Delivery or shipping is added at checkout.</p>' +
      '<button class="mc-go" type="button" data-act="checkout">Checkout</button><button class="mc-alt" type="button" data-act="shop">Keep shopping</button>');
  }

  // ---- checkout ----
  function canShip() { return cart.every(function (i) { return product(i.sku).ships; }); }
  function fee() { return method === 'usps' ? store.uspsFee : store.deliveryFee; }
  function field(id, label, auto, extra) {
    return '<label class="mc-f' + (extra && extra.half ? ' half' : '') + '"' + (extra && extra.hide ? ' hidden' : '') + '><span>' + label + (extra && extra.opt ? '' : ' <i aria-hidden="true">*</i>') + '</span><input id="mc-' + id + '" name="' + id + '" autocomplete="' + auto + '" ' + (extra && extra.attr || '') + (extra && (extra.opt || extra.hide) ? '' : ' required') + '><small class="mc-fe" id="mc-' + id + '-e"></small></label>';
  }
  function showCheckout() {
    var local = store.deliveryFee !== null, usps = canShip();
    method = method === 'usps' && usps ? 'usps' : local ? 'delivery' : usps ? 'usps' : null;
    if (!method) return open('Checkout', '<p class="mc-note">Local delivery opens soon. Boxes of 6 and 12 ship by USPS anywhere in the U.S.</p><button class="mc-go" type="button" data-act="cart">Back to cart</button>');
    function opt(v, t, s, ok) { return '<label class="mc-opt"><input type="radio" name="method" value="' + v + '"' + (method === v ? ' checked' : '') + (ok ? '' : ' disabled') + '><span><b>' + t + '</b><small>' + s + '</small></span></label>'; }
    open('Checkout', '<form id="mc-form" novalidate><div id="mc-fields">' +
      opt('delivery', 'Local delivery', local ? usd(store.deliveryFee) + ' · every day, 10 AM to 9 PM' : 'Opens soon', local) +
      opt('usps', 'USPS shipping', usps ? usd(store.uspsFee) + ' · anywhere in the U.S.' : 'For boxes of 6 and 12 only', usps) +
      '<p class="mc-note" style="margin:14px 0 0"><i class="mc-star">*</i> Required</p><div class="mc-grid">' + field('name', 'Full name', 'name') + field('email', 'Email', 'email', { attr: 'type="email" inputmode="email"' }) + field('phone', 'Phone', 'tel', { attr: 'type="tel"' }) +
      field('address', 'Street address', 'address-line1') + '<fieldset class="mc-home"><legend>Is it a house or an apartment? <i aria-hidden="true">*</i></legend><label><input type="radio" name="home" value="house" required> House</label><label><input type="radio" name="home" value="apt" required> Apartment or unit</label><small class="mc-fe" id="mc-home-e"></small></fieldset>' +
      field('unit', 'Apt or unit number', 'address-line2', { hide: 1 }) + field('city', 'City', 'address-level2') +
      field('state', 'State', 'address-level1', { half: 1, attr: 'maxlength="2" value="FL"' }) + field('zip', 'ZIP code', 'postal-code', { half: 1, attr: 'inputmode="numeric" maxlength="10"' }) +
      field('notes', 'Notes for us (optional)', 'off', { opt: 1, attr: 'maxlength="500"' }) + '</div></div>' +
      '<b class="mc-lab">Card</b><div id="mc-card"></div>' +
      '<div id="mc-total"></div><p class="mc-err" id="mc-err" role="alert"></p>' +
      '<button class="mc-go" id="mc-pay" type="submit" disabled>Loading secure payment…</button><p class="mc-note c">Secure payment by Square' + (store.environment === 'sandbox' ? ' · <b>TEST MODE: no real charges</b>' : '') + '</p></form>');
    totals(); orderId = orderId || uuid(); loadCard();
  }
  function totals() {
    $('mc-total').innerHTML = '<div class="mc-sum s"><span>Subtotal</span><span>' + usd(subtotal()) + '</span></div><div class="mc-sum s"><span>' + (method === 'usps' ? 'USPS shipping' : 'Local delivery') + '</span><span>' + usd(fee()) + '</span></div><div class="mc-sum"><span>Total</span><b>' + usd(subtotal() + fee()) + '</b></div>';
    if (card && !busy) $('mc-pay').textContent = 'Pay ' + usd(subtotal() + fee());
  }
  var sdk = null;
  function loadSdk() {
    return sdk || (sdk = new Promise(function (ok, no) {
      var s = document.createElement('script');
      s.src = store.environment === 'production' ? 'https://web.squarecdn.com/v1/square.js' : 'https://sandbox.web.squarecdn.com/v1/square.js';
      s.onload = ok; s.onerror = function () { sdk = null; no(new Error('sdk')); }; document.head.appendChild(s);
    }));
  }
  async function loadCard() {
    var box = $('mc-card');
    try {
      await loadSdk();
      var c = await window.Square.payments(store.appId, store.locationId).card();
      if (!box.isConnected) return c.destroy();
      await c.attach(box);
      if (!box.isConnected) return c.destroy();
      card = c; $('mc-pay').disabled = false; totals();
    } catch (e) {
      if (!box.isConnected) return;
      $('mc-err').textContent = 'The secure card form could not load. Please refresh the page and try again.';
      $('mc-pay').textContent = 'Payment unavailable';
    }
  }
  function fail(msg, stop) {
    busy = false; $('mc-fields').inert = false;
    $('mc-err').textContent = msg; $('mc-pay').disabled = !!stop; totals();
    $('mc-err').scrollIntoView({ block: 'nearest' });
  }
  // Shows the problem under the field; returns true when the field is fine.
  function check(i) {
    var id = i.name, e = $('mc-' + id + '-e');
    if (!e) return true;
    var v = i.value.trim(), m = '';
    if (i.type === 'radio') m = $('mc-form').querySelector('[name=' + i.name + ']:checked') ? '' : 'Please choose one';
    else if (i.required && !v) m = 'Required';
    else if (id === 'name' && !/\S\s+\S/.test(v)) m = 'Enter your first and last name';
    else if (id === 'email' && !/^\S+@\S+\.\S+$/.test(v)) m = 'Check your email address';
    else if (id === 'phone' && v.replace(/\D/g, '').replace(/^1/, '').length !== 10) m = 'Enter a 10-digit phone number';
    else if (id === 'state' && !/^[a-z]{2}$/i.test(v)) m = 'Use 2 letters, like FL';
    else if (id === 'zip' && !/^\d{5}(-\d{4})?$/.test(v)) m = 'Enter a 5-digit ZIP code';
    e.textContent = m; i.classList.toggle('bad', !!m); i.setAttribute('aria-invalid', !!m); i.setAttribute('aria-describedby', e.id);
    return !m;
  }
  async function pay() {
    if (busy || !card) return;
    var first = null;
    Array.from($('mc-form').querySelectorAll('input')).forEach(function (i) { if (!check(i) && !first) first = i; });
    if (first) { $('mc-err').textContent = 'Please fill in the fields marked in red.'; first.focus(); return first.scrollIntoView({ block: 'center' }); }
    busy = true; $('mc-fields').inert = true; $('mc-err').textContent = ''; $('mc-pay').disabled = true; $('mc-pay').textContent = 'Processing…';
    var c = {}; ['name', 'email', 'phone', 'address', 'unit', 'city', 'state', 'zip', 'notes'].forEach(function (k) { c[k] = $('mc-' + k).value.trim(); });
    if (!$('mc-unit').required) c.unit = '';
    var total = subtotal() + fee(), names = c.name.split(/\s+/), t;
    try {
      t = await card.tokenize({ amount: (total / 100).toFixed(2), currencyCode: 'USD', intent: 'CHARGE', customerInitiated: true, sellerKeyedIn: false,
        billingContact: { givenName: names[0], familyName: names.slice(1).join(' ') || undefined, email: c.email, phone: c.phone, countryCode: 'US' } });
    } catch (e) { return fail('Please check your card details.'); }
    if (t.status !== 'OK') return fail('Please check your card details.');
    var r, d;
    try {
      r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
        body: JSON.stringify({ orderId: orderId, sourceId: t.token, method: method, customer: c, expectedTotal: total, items: cart }) });
      d = await r.json();
    } catch (e) {
      // Same orderId is kept on purpose: trying again can never charge twice.
      return fail('We lost the connection. Please press Pay again; you will not be charged twice.');
    }
    if (d.ok) {
      busy = false; cart = []; save(); orderId = null; dropCard(); load();
      var link = /^https:\/\/([a-z]+\.)?squareup(sandbox)?\.com\//.test(d.receiptUrl || '') ? '<a class="mc-alt" target="_blank" rel="noopener" href="' + esc(d.receiptUrl) + '">View receipt</a>' : '';
      return open('Thank you!', '<div class="mc-ok"><img src="/logo.jpg" alt=""><p class="serif">Order #' + esc(d.number) + ' is in.</p><p class="mc-note c">You paid ' + usd(d.total) + '. We\'ll be in touch at ' + esc(c.email) + ' or ' + esc(c.phone) + '.</p>' + link + '<button class="mc-go" type="button" data-act="close">Done</button></div>');
    }
    if (r.status === 400) {
      var stop = /contact us/i.test(d.error);
      if (!stop) orderId = uuid();
      return fail(d.error, stop);
    }
    fail(d.error || 'Something went wrong. Please try again.');
  }

  root.addEventListener('click', function (e) {
    if (e.target.id === 'mc-back') return close();
    var b = e.target.closest('[data-act]'); if (!b || busy) return;
    var a = b.dataset.act, id = +b.dataset.id, x = +b.dataset.x;
    if (a === 'close') close();
    else if (a === 'more') { pick.n[id] = (pick.n[id] || 0) + 1; drawPick(); }
    else if (a === 'less') { pick.n[id]--; drawPick(); }
    else if (a === 'add') {
      if (picked() !== product(pick.sku).cookies) {
        root.querySelectorAll('[data-act=more]:not([disabled])').forEach(function (p) { p.classList.remove('nudge'); void p.offsetWidth; p.classList.add('nudge'); });
        return;
      }
      add({ sku: pick.sku, qty: 1, flavors: Object.keys(pick.n).filter(function (k) { return pick.n[k]; }).map(function (k) { return { id: +k, count: pick.n[k] }; }) });
      save(); showCart();
    }
    else if (a === 'plus') { if (canAdd(cart[x])) cart[x].qty++; save(); showCart(); }
    else if (a === 'minus') { if (--cart[x].qty < 1) cart.splice(x, 1); save(); showCart(); }
    else if (a === 'shop') { close(); $('boxes').scrollIntoView({ behavior: 'smooth' }); }
    else if (a === 'checkout') showCheckout();
    else if (a === 'cart') showCart();
  });
  root.addEventListener('change', function (e) { 
    var i = e.target;
    if (i.name === 'method') { method = i.value; totals(); }
    else if (i.name === 'home') {
      var u = $('mc-unit'); u.required = i.value === 'apt'; u.closest('.mc-f').hidden = !u.required;
      $('mc-home-e').textContent = ''; root.querySelectorAll('[name=home]').forEach(function (x) { x.classList.remove('bad'); }); if (u.required) u.focus();
    } else if (i.form && i.form.id === 'mc-form') check(i);
  });
  root.addEventListener('input', function (e) { if (e.target.classList.contains('bad') && e.target.type !== 'radio') check(e.target); });
  root.addEventListener('submit', function (e) { e.preventDefault(); pay(); });
  document.addEventListener('keydown', function (e) {
    if (!$('mc-back').classList.contains('show')) return;
    if (e.key === 'Escape') close();
    if (e.key === 'Tab') {
      var f = Array.from($('mc-panel').querySelectorAll('button:not([disabled]),input:not([disabled]),a[href],iframe'));
      if (e.shiftKey && (document.activeElement === f[0] || document.activeElement === $('mc-panel'))) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  });
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-sku],[data-cart],[data-order]');
    if (!a || root.contains(a)) return;
    e.preventDefault();
    if (a.hasAttribute('data-order')) return $('boxes').scrollIntoView({ behavior: 'smooth' });
    if (!store || !store.ready) return open('One moment', '<p class="mc-note">The shop is not available right now. Please try again in a few minutes or write to us on Instagram @mariascookies.shop.</p>');
    if (a.dataset.sku) choose(a.dataset.sku); else showCart();
  });
  function load() {
    return fetch(API, { headers: { Authorization: 'Bearer ' + KEY } }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (d) { store = d; tidy(); }).catch(function () {});
  }
  load();
})();
