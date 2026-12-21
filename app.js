// Maria's Cookies cart and checkout. Prices, stock and totals are always re-checked on the server.
(function () {
  var API = 'https://umprnellfgpuaviemmzx.supabase.co/functions/v1/checkout';
  // Public key: it only identifies the project, it gives no access to orders.
  var KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVtcHJuZWxsZmdwdWF2aWVtbXp4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTczNDAyNjMsImV4cCI6MjExMjkxNjI2M30.C6uRwiW0WjsDdzLkpzr5w1s_ti_p07ejERjJFg9HjBQ';
  // Pickup stays hidden until the state confirms in writing that it is allowed.
  var PICKUP_OPEN = false;
  // The public page sells online only once real payments are on; until then orders come in by chat.
  function shopOpen() { return /prueba/.test(location.pathname) || store.environment === 'production'; }
  var store = null, cart = [], card = null, gpay = null, apay = null, payReq = null, orderId = null, busy = false, method = null;
  try { method = localStorage.getItem('mc-method'); } catch (e) {}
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
      return i && product(i.sku) && (store.pickup || product(i.sku).ships) && i.qty > 0 && (i.flavors || []).every(function (f) { return flavor(f.id); });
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
    '<div class="mc-head"><button class="mc-x" id="mc-back-btn" type="button" data-act="back" aria-label="Back" hidden>&larr;</button><h3 id="mc-title"></h3><button class="mc-x" type="button" data-act="close" aria-label="Close">&times;</button></div>' +
    '<div class="mc-body" id="mc-body"></div></div></div>';
  document.body.appendChild(root);
  var bar = document.createElement('div');
  bar.className = 'mb-bar'; bar.id = 'mb-bar'; document.body.appendChild(bar);

  // Views live in a small stack tied to the browser history, so the phone's back button steps back instead of leaving the page.
  var lastFocus = null, stack = [], done = false;
  var views = {};
  function draw(title, html) {
    if (!$('mc-back').classList.contains('show')) lastFocus = document.activeElement;
    $('mc-title').textContent = title; $('mc-body').innerHTML = html; $('mc-body').scrollTop = 0;
    $('mc-back-btn').hidden = stack.length < 2 || done;
    $('mc-back').classList.add('show'); document.body.style.overflow = 'hidden'; $('mc-panel').focus();
  }
  function dropCard() { [card, gpay, apay].forEach(function (c) { if (c) { try { c.destroy(); } catch (e) {} } }); card = gpay = apay = null; }
  function hide() {
    dropCard(); stack = []; done = false; $('mc-back').classList.remove('show'); document.body.style.overflow = '';
    if (lastFocus) lastFocus.focus({ preventScroll: true });
    drawMenu();
  }
  function render() { dropCard(); if (!stack.length) return hide(); views[stack[stack.length - 1]](); }
  function go(v) { stack.push(v); history.pushState({ mc: stack.length }, ''); render(); }
  function back() { if (!busy && stack.length) history.back(); }
  function close() { if (!busy && stack.length) history.go(-stack.length); }
  window.addEventListener('popstate', function (e) {
    var d = e.state && e.state.mc || 0;
    if (busy) return history.pushState({ mc: stack.length }, '');
    if (done) { hide(); if (d) history.go(-d); return; }
    if (d >= stack.length) { if (d > stack.length) history.go(-d); return; }
    stack.length = d; render();
  });
  if (history.state && history.state.mc) history.replaceState(null, '');

  // ---- weekly menu: pick a box, tap the cookies ----
  var box = { sku: null, n: {} }, gift = { on: false, msg: '' }, policyOk = false, form = { state: 'FL' };
  try { box = JSON.parse(localStorage.getItem('mc-box')) || box; } catch (e) {}
  function sum(n) { return Object.keys(n).reduce(function (a, k) { return a + n[k]; }, 0); }
  function canBuy(p) { return method === 'pickup' || p.ships; }
  function price(p) { return method === 'pickup' && p.pickup_price_cents || p.price_cents; }
  function hour(h) { return (h % 12 || 12) + (h < 12 ? ' AM' : ' PM'); }
  function slot(h) { return hour(h) + ' to ' + hour(h + 1); }
  function place() { return store.pickup && store.pickup.address || 'St. Cloud, FL'; }
  function setMethod(m) { method = m; try { localStorage.setItem('mc-method', m); } catch (e) {} }
  function day(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); }
  function where() { return store.states.length > 1 ? 'anywhere in the U.S. and Puerto Rico' : 'anywhere in Florida'; }
  function boxes() { return store.products.filter(function (p) { return p.has_flavors && (store.pickup ? p.cookies > 1 || method === 'pickup' : p.ships); }); }
  // Small orders are arranged by chat with Maria.
  var PHONE = '13213102575', few = 6;
  function chatLinks(text) {
    var HELLO = "Hi! I'd love a Christmas box of " + few + ' ($' + localTotal(few) / 100 + '), and to meet you in St. Cloud or Lake Nona. Which flavors do you have, and when can we meet?';
    HELLO = text || HELLO;
    return '<a class="mc-go chat" target="_blank" rel="noopener" href="https://wa.me/' + PHONE + '?text=' + encodeURIComponent(HELLO) + '">WhatsApp</a><a class="mc-go chat alt" href="sms:+' + PHONE + '?&body=' + encodeURIComponent(HELLO) + '">Text us</a>';
  }
  // Single cookies (pickup only) have no box to fill: any number goes.
  function room(p) { return p && p.cookies > 1 ? p.cookies : 24; }
  function tidyBox() {
    if (!store.pickup) method = 'usps'; else if (method !== 'usps') method = 'pickup';
    var p = box.sku && product(box.sku);
    if (!p || !canBuy(p)) { var ok = boxes().filter(canBuy); box.sku = (ok.find(function (b) { return b.sku === 'box6'; }) || ok[0] || boxes()[0]).sku; }
    var free = room(product(box.sku)), n = {};
    Object.keys(box.n || {}).forEach(function (k) {
      if (!flavor(+k)) return;
      var q = Math.max(0, Math.min(box.n[k], left(+k), free)); if (q) { n[k] = q; free -= q; }
    });
    box.n = n;
    try { localStorage.setItem('mc-box', JSON.stringify(box)); } catch (e) {}
  }
  // ---- screens: Order, My orders, Questions ----
  var TABS = ['order', 'my-orders', 'questions'];
  function tab(t) { location.hash = t; }
  function showTab() {
    var t = location.hash.slice(1); if (TABS.indexOf(t) < 0) t = 'order';
    TABS.forEach(function (x) { $('v-' + x).hidden = x !== t; });
    document.querySelectorAll('[data-tab]').forEach(function (a) { if (a.dataset.tab === t) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    if (t === 'my-orders') drawOrders();
    window.scrollTo(0, 0); drawBar();
  }
  window.addEventListener('hashchange', showTab);

  // ---- orders placed on this phone ----
  function orders() { try { return JSON.parse(localStorage.getItem('mc-orders')) || []; } catch (e) { return []; } }
  function remember(d) {
    var o = orders().filter(function (x) { return x.number !== d.number; });
    o.unshift({ number: d.number, total: d.total, ship: d.shipDate, receipt: d.receiptUrl, test: store.environment !== 'production',
      items: cart.map(function (i) { return i.qty + ' x ' + product(i.sku).name + ': ' + i.flavors.map(function (f) { return f.count + ' ' + flavor(f.id).name; }).join(', '); }) });
    try { localStorage.setItem('mc-orders', JSON.stringify(o.slice(0, 20))); } catch (e) {}
  }
  function drawOrders() {
    var o = orders();
    $('mc-orders').innerHTML = o.length ? '<p class="lead">Orders placed on this phone.</p>' + o.map(function (x) {
      var link = /^https:\/\/([a-z]+\.)?squareup(sandbox)?\.com\//.test(x.receipt || '') ? '<a target="_blank" rel="noopener" href="' + esc(x.receipt) + '">View receipt</a>' : '';
      return '<article class="ord"><div><h3>Order #' + esc(x.number) + '</h3><b>' + usd(x.total) + '</b></div>' + (x.items || []).map(function (i) { return '<p>' + esc(i) + '</p>'; }).join('') +
        (x.ship ? '<p><b>Ship date: ' + day(x.ship) + '</b></p>' : '') + (x.test ? '<p><em>Test order</em></p>' : '') + link + '</article>';
    }).join('') + '<a class="mc-go" href="#chat" data-chat>Ask about an order</a>'
      : '<div class="mb-oven"><h3>Your first box is waiting</h3><p>When you order, your receipt and ship date will be right here.</p></div><a class="mc-go" href="#order">Choose a box</a>';
  }

  // ---- order screen: one row per box ----
  var cat = 'meet';
  function pic(n) {
    var s = ''; for (var i = 0; i < n; i++) s += '<i></i>';
    return '<span class="pk p' + n + '" aria-hidden="true">' + s + '</span>';
  }
  function row(n, name, line, cost, act, label) {
    return '<article class="it">' + pic(n) + '<div><h3>' + name + '</h3><p>' + line + '</p><b>' + cost + '</b></div><button type="button" ' + act + ' aria-label="' + label + ' ' + name + '">' + label + '</button></article>';
  }
  function flavorRow(f, pick) {
    var l = left(f.id), q = pick ? box.n[f.id] || 0 : 0, out = l <= 0;
    return '<article class="it fl' + (q ? ' on' : '') + (out ? ' out' : '') + '"><span class="ph"><img src="' + esc(f.photo || '/logo.jpg') + '" alt="' + (f.photo ? esc(f.name) + ' cookie' : '') + '"></span><div><h3>' + esc(f.name) + '</h3>' +
      (out ? '<em>Sold out</em>' : l <= 6 ? '<em>Only ' + l + ' left</em>' : '') + (f.description ? '<p>' + esc(f.description) + '</p>' : '') +
      (f.ingredients || f.allergens ? '<details data-id="' + f.id + '"><summary>Ingredients</summary>' + esc(f.ingredients) + (f.allergens ? '<strong>CONTAINS: ' + esc(f.allergens) + '</strong>' : '') + '</details>' : '') + '</div>' +
      (pick && !out ? '<span class="mc-step"><button type="button" data-do="less" data-id="' + f.id + '" aria-label="Remove one ' + esc(f.name) + '"' + (q ? '' : ' disabled') + '>&minus;</button><i>' + q + '</i><button type="button" data-do="more" data-id="' + f.id + '" aria-label="Add one ' + esc(f.name) + '"' + (q >= l ? ' disabled' : '') + '>+</button></span>' : '') + '</article>';
  }
  // Redraws a list and keeps the ingredient notes that were open.
  function put(el, html) {
    var open = Array.from(el.querySelectorAll('details[open]')).map(function (d) { return d.dataset.id; });
    el.innerHTML = html;
    open.forEach(function (id) { var d = el.querySelector('details[data-id="' + id + '"]'); if (d) d.open = true; });
  }
  function drawMenu() {
    if (!store || !store.ready) { $('mc-menu').innerHTML = '<p class="lead">The shop is taking a short break. Please come back in a few minutes or write to us on Instagram @mariascookies.shop.</p>'; return; }
    document.querySelectorAll('[data-cart]').forEach(function (c) { c.style.visibility = shopOpen() ? '' : 'hidden'; });
    document.body.classList.toggle('shop-open', shopOpen());
    tidyBox();
    var mail = cat === 'boxes';
    put($('mc-menu'), '<div class="cats" role="group" aria-label="How you get them">' + [['meet', 'Meet us near you'], ['boxes', 'Boxes by mail']].map(function (c) {
      return '<button type="button" data-do="cat" data-id="' + c[0] + '" aria-pressed="' + (cat === c[0]) + '">' + c[1] + '</button>';
    }).join('') + '</div>' + (shopOpen() ? '' : '<div class="mb-oven"><h3>A fresh batch is in the oven</h3><p>This week\'s flavors are coming out soon. Choose how many you want and write to us to save yours.</p></div>') + (mail ? '<p class="mc-tip" style="margin:0 0 12px">Next shipping day: <b>' + day(store.shipDate) + '</b>. The post office is busy this week, so your box may arrive after Christmas. Need it sooner? Meet us in St. Cloud or Lake Nona.</p>' + boxes().map(function (b) {
      return row(b.cookies, 'Box of ' + b.cookies, 'Choose your ' + b.cookies + ' cookies. ' + (b.ship_included ? 'Free shipping.' : '$' + store.uspsFee / 100 + ' USPS shipping.'), '$' + b.price_cents / 100, 'data-do="build" data-sku="' + b.sku + '"', shopOpen() ? 'Build' : 'Order');
    }).join('') : [3, 6, 12].map(function (n) {
      return row(n, 'Box of ' + n, 'Tied with a red ribbon, ready to give.', '$' + localTotal(n) / 100, 'data-do="meet" data-id="' + n + '"', 'Order');
    }).join('')) + (shopOpen() && store.flavors.length ? '<h2 class="serif">This week\'s flavors</h2>' + store.flavors.map(function (f) { return flavorRow(f); }).join('') : ''));
    var w = document.querySelector('[data-where]'); if (w) w.textContent = where();
    drawBar();
  }
  function drawBar() {
    var items = store && shopOpen() ? cart.reduce(function (a, i) { return a + i.qty; }, 0) : 0, on = !!items && !stack.length;
    if (on) bar.innerHTML = '<button class="mc-go" type="button" data-do="cart">View cart &middot; ' + items + (items > 1 ? ' boxes' : ' box') + ' &middot; $' + subtotal() / 100 + '</button>';
    bar.classList.toggle('show', on); document.body.classList.toggle('has-bar', on);
  }

  // ---- build your box ----
  views.build = function () {
    draw('Your box of ' + product(box.sku).cookies, '<div id="bd-list"></div><p class="mc-note c">Our home kitchen uses wheat, milk, eggs, soy and hazelnuts (tree nuts).</p><div class="mc-foot" id="bd-foot"></div>');
    drawBuild();
  };
  function drawBuild() {
    tidyBox();
    var p = product(box.sku), n = sum(box.n), full = n === p.cookies, dots = '';
    for (var i = 0; i < p.cookies; i++) dots += '<i' + (i < n ? ' class="f"' : '') + '></i>';
    put($('bd-list'), store.flavors.map(function (f) { return flavorRow(f, true); }).join(''));
    $('bd-foot').innerHTML = '<div class="mb-top"><span aria-live="polite">' + (full ? 'Your box is ready' : n + ' of ' + p.cookies + ' cookies') + '</span>' + (full ? '' : '<button type="button" data-do="fill">Fill it for me</button>') + '</div><div class="mb-dots" aria-hidden="true">' + dots + '</div>' +
      '<button class="mc-go' + (full ? '' : ' wait') + '" type="button" data-do="add">' + (full ? 'Add to cart &middot; $' + price(p) / 100 : p.cookies - n + ' more to go') + '</button>';
  }
  var mail = null;
  function nudge() { var f = $('bd-foot'); f.classList.remove('nudge'); void f.offsetWidth; f.classList.add('nudge'); }
  // Fills what is missing, spread evenly over the flavors in stock.
  function fill() {
    var need = product(box.sku).cookies - sum(box.n);
    while (need > 0) {
      var f = store.flavors.filter(function (x) { return left(x.id) > (box.n[x.id] || 0); }).sort(function (a, b) { return (box.n[a.id] || 0) - (box.n[b.id] || 0); })[0];
      if (!f) break;
      box.n[f.id] = (box.n[f.id] || 0) + 1; need--;
    }
  }
  function key(i) { return i.sku + '|' + i.flavors.map(function (f) { return f.id + ':' + f.count; }).sort().join(); }
  function add(line) {
    var same = cart.find(function (i) { return key(i) === key(line); });
    if (same) same.qty += line.qty; else cart.push(line);
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-do]'); if (!b || !store) return;
    var a = b.dataset.do, id = b.dataset.id, size = box.sku && product(box.sku) ? product(box.sku).cookies : 0;
    if (a === 'cart') return go('cart');
    if (a === 'meet') { few = +id; return go('chat'); }
    if (a === 'cat') { cat = id; drawMenu(); return document.querySelector('.cats [data-id="' + id + '"]').focus({ preventScroll: true }); }
    if (a === 'build') {
      if (!shopOpen()) { mail = b.dataset.sku; return go('mail'); }
      box.sku = b.dataset.sku; return go('build');
    }
    if (a === 'more') { if (sum(box.n) >= size) return nudge(); box.n[id] = (box.n[id] || 0) + 1; }
    else if (a === 'less') { if (!--box.n[id]) delete box.n[id]; }
    else if (a === 'fill') fill();
    else if (a === 'add') {
      if (sum(box.n) !== size) return nudge();
      add({ sku: box.sku, qty: 1, flavors: Object.keys(box.n).map(function (k) { return { id: +k, count: box.n[k] }; }) });
      box.n = {}; save(); tidyBox();
      // The cart takes the place of the builder, so "back" returns to the order screen.
      stack[stack.length - 1] = 'cart'; return render();
    }
    drawBuild();
    // Redrawing replaces the button; keep keyboard focus on the same control.
    var same = document.querySelector('#mc-body [data-do="' + a + '"]' + (id ? '[data-id="' + id + '"]' : '') + ':not(:disabled)') || document.querySelector('#mc-body ' + (id ? '[data-do="' + (a === 'more' ? 'less' : 'more') + '"][data-id="' + id + '"]' : '[data-do="add"]'));
    if (same) same.focus({ preventScroll: true });
  });

  // ---- cart ----
  function subtotal() { return cart.reduce(function (a, i) { return a + price(product(i.sku)) * i.qty; }, 0); }
  function hasFree() { return cart.some(function (i) { return product(i.sku).ship_included; }); }
  function giftFee() { return gift.on ? store.giftFee : 0; }
  function fee() { return method === 'pickup' || hasFree() ? 0 : store.uspsFee; }
  function total() { return subtotal() + fee() + giftFee(); }
  // A box of 3 in the cart can only be picked up.
  function canShip() { return cart.every(function (i) { return product(i.sku).ships; }); }
  function pickMethod() { method = store.pickup && (method !== 'usps' || !canShip()) ? 'pickup' : 'usps'; }
  function opt(v, t, s, ok) { return '<label class="mc-opt"><input type="radio" name="method" value="' + v + '"' + (method === v ? ' checked' : '') + (ok ? '' : ' disabled') + '><span><b>' + t + '</b><small>' + s + '</small></span></label>'; }
  views.cart = function () {
    if (!cart.length) return draw('Your cart', '<p class="mc-note">Your cart is empty. Let\'s fix that.</p><button class="mc-go" type="button" data-act="close">Choose a box</button>');
    pickMethod();
    draw('Your cart', cart.map(function (i, x) {
      var p = product(i.sku);
      return '<div class="mc-row"><span><b>' + esc(p.name) + '</b><small>' + i.flavors.map(function (f) { return f.count + ' ' + esc(flavor(f.id).name); }).join(', ') + '</small><em>' + usd(price(p) * i.qty) + '</em></span>' +
        '<span class="mc-step"><button type="button" data-act="minus" data-x="' + x + '" aria-label="Remove one">&minus;</button><i>' + i.qty + '</i><button type="button" data-act="plus" data-x="' + x + '" aria-label="Add one"' + (canAdd(i) ? '' : ' disabled') + '>+</button></span></div>';
    }).join('') + '<button class="mc-alt" type="button" data-act="close">Add more cookies</button>' +
      (store.pickup ? '<div style="margin-top:6px">' + opt('pickup', 'Pick up in St. Cloud', 'Free. You choose the day and time.', true) + opt('usps', 'Ship by USPS', canShip() ? 'Ships ' + day(store.shipDate) + ', ' + where() : 'For boxes of 6 and 12', canShip()) + '</div>' : '') +
      (method === 'usps' && !hasFree() ? '<p class="mc-tip">The box of 12 ships free.</p>' : '') +
      '<div class="mc-gift"><label><input type="checkbox" id="mc-gift"' + (gift.on ? ' checked' : '') + '><span><b>Make it a gift &middot; ' + usd(store.giftFee) + '</b><small>Gift packaging and a card with your message. One per order.</small></span></label>' +
      '<textarea id="mc-giftmsg" maxlength="200" aria-label="Gift message" placeholder="Write your message"' + (gift.on ? '' : ' hidden') + '>' + esc(gift.msg) + '</textarea></div>' +
      (method === 'usps' && !store.pickup ? '<div class="mc-ship"><span>Ships by USPS</span><b>' + day(store.shipDate) + '</b></div>' : '') +
      '<div id="mc-total"></div>' +
      '<label class="mc-check" id="mc-polbox"><input type="checkbox" id="mc-policy"' + (policyOk ? ' checked' : '') + '><span>I agree to the <button class="mc-link" type="button" data-act="policy">' + (store.pickup ? 'Shipping and Pickup Policy' : 'Shipping Policy') + '</button></span></label>' +
      '<p class="mc-err" id="mc-err" role="alert"></p><button class="mc-go" type="button" data-act="checkout">Checkout</button>');
    totals();
  };

  // Local price: the biggest boxes that fit, then single cookies.
  function localTotal(n) {
    return [['box12', 12], ['box6', 6], ['box3', 3], ['stuffed', 1]].reduce(function (sum, x) {
      var p = product(x[0]); if (!p) return sum;
      var k = Math.floor(n / x[1]); n -= k * x[1];
      return sum + k * (p.pickup_price_cents || p.price_cents);
    }, 0);
  }
  views.chat = function () {
    draw('Meet us near you', '<p class="mc-tip" style="margin:0 0 16px"><b>No shipping to pay.</b> Write to us, we agree on a day and a meeting point in St. Cloud or Lake Nona, and you come get your cookies.</p><p class="mc-note">Which box would you like?</p><div class="mc-few" role="radiogroup" aria-label="Box size" style="grid-template-columns:repeat(3,1fr)">' + [3, 6, 12].map(function (n) { return '<button type="button" role="radio" aria-checked="' + (n === few) + '" data-act="few" data-x="' + n + '">' + n + '</button>'; }).join('') + '</div>' +
      '<div class="mc-sum s"><span>Meet up in St. Cloud or Lake Nona</span><span>Free</span></div><div class="mc-sum"><span>Total</span><b>' + usd(localTotal(few)) + '</b></div>' +
      '<div class="mc-chat">' + chatLinks() + '</div><p class="mc-note c">We will answer with the flavors, the time and the meeting point.</p>');
  };

  views.mail = function () {
    var p = product(mail), f = p.ship_included ? 0 : store.uspsFee;
    draw('Box of ' + p.cookies + ' by mail', '<p class="mc-note">We ship by USPS ' + where() + '. Write to us, choose your flavors and we will send you a secure payment link.</p><div class="mc-sum s"><span>Box of ' + p.cookies + '</span><span>' + usd(p.price_cents) + '</span></div><div class="mc-sum s"><span>USPS shipping</span><span>' + (f ? usd(f) : 'Free') + '</span></div><div class="mc-sum"><span>Total</span><b>' + usd(p.price_cents + f) + '</b></div><div class="mc-chat">' +
      chatLinks("Hi! I'd love a box of " + p.cookies + ' cookies shipped to me in Florida. Which flavors do you have this week?') + '</div>');
  };

  // ---- shipping policy ----
  views.policy = function () {
    draw('Our policy', '<div class="mc-pol"><p>Short and clear. By placing an order, you agree to this.</p>' + [
      store.pickup ? ['Picking up', 'Pickup is by appointment in St. Cloud, every day from ' + (store.pickup ? hour(store.pickup.from) + ' to ' + hour(store.pickup.to) : '9 AM to 7 PM') + '. Choose your day and time at checkout and bring your order number. If you are running late or need another time, write to us that same day.'] : ['Meeting us near you', 'Write to us by WhatsApp or text, (321) 310-2575, and we will agree on a day, a time and a meeting point in St. Cloud or Lake Nona, where you come get your cookies. You pay before we meet. It has no shipping fee, and home delivery is by USPS only.'],
      ['When boxes ship', 'Boxes leave Monday to Thursday, on the first shipping day after your order. ' + (shopOpen() ? 'Your cart shows' : 'We will tell you') + ' the exact date. We pause on postal holidays.'],
      ['Where we ship', 'Boxes of 6 and 12 travel by USPS ' + where() + '. Shipping is ' + usd(store.uspsFee) + ' per order, and it is free with a box of 12.'],
      ['Your address', 'We print the label exactly as you type it, so please check it twice. If a box comes back because of a wrong or incomplete address, we can send it again with a new shipping fee.'],
      ['Delays', 'Once USPS has your box, its arrival depends on them. Weather and holidays can add days. If you need it for a special date, order early.'],
      ['Lost or damaged boxes', 'Write to us within 48 hours of the delivery date with your order number, and a photo if the box arrived damaged. We will open a claim with USPS and follow it with you until there is an answer.'],
      ['Keeping them fresh', 'Every cookie is sealed. They keep up to 7 days at room temperature and up to 1 month in the freezer.'],
      ['Allergens', 'Each flavor lists its ingredients. Our home kitchen uses wheat, milk, eggs, soy and hazelnuts (tree nuts), so any cookie may contain traces of them.'],
      ['Questions', 'mariascookies.shop@gmail.com or @mariascookies.shop on Instagram.']
    ].map(function (x) { return '<h4>' + x[0] + '</h4><p>' + esc(x[1]) + '</p>'; }).join('') + '</div><button class="mc-go" style="margin-top:22px" type="button" data-act="' + (stack.length > 1 ? 'agree' : 'close') + '">' + (stack.length > 1 ? 'I agree' : 'Got it') + '</button>');
  };

  // ---- checkout ----
  var NAMES = {AL:'Alabama',AK:'Alaska',AZ:'Arizona',AR:'Arkansas',CA:'California',CO:'Colorado',CT:'Connecticut',DE:'Delaware',DC:'District of Columbia',FL:'Florida',GA:'Georgia',HI:'Hawaii',ID:'Idaho',IL:'Illinois',IN:'Indiana',IA:'Iowa',KS:'Kansas',KY:'Kentucky',LA:'Louisiana',ME:'Maine',MD:'Maryland',MA:'Massachusetts',MI:'Michigan',MN:'Minnesota',MS:'Mississippi',MO:'Missouri',MT:'Montana',NE:'Nebraska',NV:'Nevada',NH:'New Hampshire',NJ:'New Jersey',NM:'New Mexico',NY:'New York',NC:'North Carolina',ND:'North Dakota',OH:'Ohio',OK:'Oklahoma',OR:'Oregon',PA:'Pennsylvania',PR:'Puerto Rico',RI:'Rhode Island',SC:'South Carolina',SD:'South Dakota',TN:'Tennessee',TX:'Texas',UT:'Utah',VT:'Vermont',VA:'Virginia',WA:'Washington',WV:'West Virginia',WI:'Wisconsin',WY:'Wyoming'};
  function field(id, label, auto, extra) {
    extra = extra || {};
    return '<label class="mc-f' + (extra.half ? ' half' : '') + '"' + (extra.hide ? ' hidden' : '') + '><span>' + label + (extra.opt ? '' : ' <i aria-hidden="true">*</i>') + '</span><input id="mc-' + id + '" name="' + id + '" autocomplete="' + auto + '" value="' + esc(form[id] || '') + '" ' + (extra.attr || '') + (extra.opt || extra.hide ? '' : ' required') + '><small class="mc-fe" id="mc-' + id + '-e"></small></label>';
  }
  views.checkout = function () {
    pickMethod();
    var apt = form.home === 'apt', pick = method === 'pickup', P = store.pickup;
    function sel(id, label, list, name) { return '<label class="mc-f half"><span>' + label + ' <i aria-hidden="true">*</i></span><select id="mc-' + id + '" name="' + id + '" required><option value="">Choose</option>' + list.map(function (v) { return '<option value="' + v + '"' + (String(form[id]) === String(v) ? ' selected' : '') + '>' + name(v) + '</option>'; }).join('') + '</select><small class="mc-fe" id="mc-' + id + '-e"></small></label>'; }
    var hours = []; if (P) for (var h = P.from; h < P.to; h++) hours.push(h);
    if (store.states.indexOf(form.state) < 0) form.state = store.states[0];
    draw('Checkout', '<form id="mc-form" novalidate><div id="mc-fields">' +
      (pick ? '<div class="mc-tip" style="margin:0 0 14px"><b>Pick up in St. Cloud</b><br>' + (P.address ? esc(P.address) : 'You get the exact address with your order.') + '</div>' : '') +
      '<p class="mc-note" style="margin:0"><i class="mc-star">*</i> Required</p><div class="mc-grid">' + field('name', 'Full name', 'name') + field('email', 'Email', 'email', { attr: 'type="email" inputmode="email"' }) +
      '<label class="mc-check" style="grid-column:1/-1;margin:0"><input type="checkbox" id="mc-marketing"' + (form.marketing ? ' checked' : '') + '><span>Email me new flavors and offers</span></label>' +
      field('phone', 'Phone', 'tel', { attr: 'type="tel"' }) +
      (pick ? sel('pickday', 'Day', P.days, day) + sel('picktime', 'Time', hours, slot) : field('address', 'Street address', 'address-line1') + '<fieldset class="mc-home"><legend>Is it a house or an apartment? <i aria-hidden="true">*</i></legend><label><input type="radio" name="home" value="house" required' + (form.home === 'house' ? ' checked' : '') + '> House</label><label><input type="radio" name="home" value="apt" required' + (apt ? ' checked' : '') + '> Apartment or unit</label><small class="mc-fe" id="mc-home-e"></small></fieldset>' +
      (apt ? field('unit', 'Apt or unit number', 'address-line2') : field('unit', 'Apt or unit number', 'address-line2', { hide: 1 })) + field('city', 'City', 'address-level2') +
      '<label class="mc-f half"><span>State <i aria-hidden="true">*</i></span><select id="mc-state" name="state" autocomplete="address-level1">' + store.states.map(function (s) { return '<option value="' + s + '"' + (form.state === s ? ' selected' : '') + '>' + NAMES[s] + '</option>'; }).join('') + '</select><small class="mc-fe" id="mc-state-e"></small></label>' + field('zip', 'ZIP code', 'postal-code', { half: 1, attr: 'inputmode="numeric" maxlength="10"' })) +
      field('notes', 'Notes for us (optional)', 'off', { opt: 1, attr: 'maxlength="500"' }) + '</div></div>' +
      '<div id="mc-total"></div><p class="mc-err" id="mc-err" role="alert"></p>' +
      '<div class="mc-wallets"><button id="mc-apple" type="button" aria-label="Pay with Apple Pay" hidden></button><div id="mc-google" hidden></div></div><div class="mc-or" id="mc-or" hidden>or pay with card</div>' +
      '<b class="mc-lab">Card</b><div id="mc-card"></div>' +
      '<button class="mc-go" id="mc-pay" type="submit" disabled>Loading secure payment…</button><p class="mc-note c">Secure payment by Square' + (store.environment === 'sandbox' ? ' · <b>TEST MODE: no real charges</b>' : '') + '</p></form>');
    totals(); orderId = orderId || uuid(); loadPay();
  };
  function totals() {
    $('mc-total').innerHTML = '<div class="mc-sum s"><span>Subtotal</span><span>' + usd(subtotal()) + '</span></div>' + (gift.on ? '<div class="mc-sum s"><span>Gift packaging</span><span>' + usd(giftFee()) + '</span></div>' : '') +
      '<div class="mc-sum s"><span>' + (method === 'usps' ? 'USPS shipping' + (stack[stack.length - 1] === 'checkout' ? ' · ' + day(store.shipDate) : '') : 'Pickup in St. Cloud') + '</span><span>' + (fee() ? usd(fee()) : 'Free') + '</span></div><div class="mc-sum"><span>Total</span><b>' + usd(total()) + '</b></div>';
    if (card && !busy && $('mc-pay')) $('mc-pay').textContent = 'Pay ' + usd(total());
    if (payReq) payReq.update({ total: { amount: (total() / 100).toFixed(2), label: "Maria's Cookies" } });
  }
  var sdk = null;
  function loadSdk() {
    return sdk || (sdk = new Promise(function (ok, no) {
      var s = document.createElement('script');
      s.src = store.environment === 'production' ? 'https://web.squarecdn.com/v1/square.js' : 'https://sandbox.web.squarecdn.com/v1/square.js';
      s.onload = ok; s.onerror = function () { sdk = null; no(new Error('sdk')); }; document.head.appendChild(s);
    }));
  }
  async function loadPay() {
    var boxEl = $('mc-card');
    payReq = null;
    try {
      await loadSdk();
      var sq = window.Square.payments(store.appId, store.locationId), c = await sq.card();
      if (!boxEl.isConnected) return c.destroy();
      await c.attach(boxEl);
      if (!boxEl.isConnected) return c.destroy();
      card = c; $('mc-pay').disabled = false; totals();
    } catch (e) {
      if (!boxEl.isConnected) return;
      $('mc-err').textContent = 'The secure card form could not load. Please refresh the page and try again.';
      $('mc-pay').textContent = 'Payment unavailable';
      return;
    }
    // Each wallet shows only on devices that have it; the card always stays.
    payReq = sq.paymentRequest({ countryCode: 'US', currencyCode: 'USD', total: { amount: (total() / 100).toFixed(2), label: "Maria's Cookies" } });
    try {
      var a = await sq.applePay(payReq);
      if (!boxEl.isConnected) return; 
      apay = a; $('mc-apple').hidden = false; $('mc-or').hidden = false;
      $('mc-apple').addEventListener('click', function () { pay(apay); });
    } catch (e) {}
    try {
      var g = await sq.googlePay(payReq);
      if (!boxEl.isConnected) return g.destroy();
      $('mc-google').hidden = false;
      await g.attach('#mc-google', { buttonColor: 'black', buttonSizeMode: 'fill', buttonType: 'long' });
      gpay = g; $('mc-or').hidden = false;
      $('mc-google').addEventListener('click', function (e) { e.preventDefault(); pay(gpay); });
    } catch (e) { if ($('mc-google')) $('mc-google').hidden = true; }
  }
  function fail(msg, stop) {
    busy = false; $('mc-fields').inert = false;
    $('mc-err').textContent = msg; $('mc-pay').disabled = !!stop; totals();
    $('mc-err').scrollIntoView({ block: 'center' });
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
    else if (id === 'zip' && !/^\d{5}(-\d{4})?$/.test(v)) m = 'Enter a 5-digit ZIP code';
    e.textContent = m; i.classList.toggle('bad', !!m); i.setAttribute('aria-invalid', !!m); i.setAttribute('aria-describedby', e.id);
    return !m;
  }
  async function pay(how) {
    if (busy || !how) return;
    var first = null;
    Array.from($('mc-form').querySelectorAll('input[name],select[name]')).forEach(function (i) { if (!check(i) && !first) first = i; });
    if (first) { $('mc-err').textContent = 'Please fill in the fields marked in red.'; first.focus(); return first.scrollIntoView({ block: 'center' }); }
    var c = {}; ['name', 'email', 'phone', 'address', 'unit', 'city', 'state', 'zip', 'notes'].forEach(function (k) { c[k] = $('mc-' + k) ? $('mc-' + k).value.trim() : ''; });
    if ($('mc-unit') && !$('mc-unit').required) c.unit = '';
    var pday = $('mc-pickday') ? $('mc-pickday').value : undefined, phour = $('mc-picktime') ? +$('mc-picktime').value : undefined;
    var sumNow = total(), names = c.name.split(/\s+/), t;
    busy = true; $('mc-fields').inert = true; $('mc-err').textContent = ''; $('mc-pay').disabled = true; $('mc-pay').textContent = 'Processing…';
    try {
      // Wallets must open right on the tap, so nothing async runs before this line.
      t = await (how === card ? how.tokenize({ amount: (sumNow / 100).toFixed(2), currencyCode: 'USD', intent: 'CHARGE', customerInitiated: true, sellerKeyedIn: false,
        billingContact: { givenName: names[0], familyName: names.slice(1).join(' ') || undefined, email: c.email, phone: c.phone, countryCode: 'US' } }) : how.tokenize());
    } catch (e) { return fail(how === card ? 'Please check your card details.' : 'That payment did not open. Please try again or use a card.'); }
    if (t.status === 'Cancel') return fail('');
    if (t.status !== 'OK') return fail(how === card ? 'Please check your card details.' : 'That payment did not go through. Please try again or use a card.');
    var r, d;
    try {
      r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
        body: JSON.stringify({ orderId: orderId, sourceId: t.token, method: method, customer: c, expectedTotal: sumNow, items: cart, gift: gift.on, giftMessage: gift.on ? gift.msg : '', marketing: !!form.marketing, policy: policyOk, pickupDate: pday, pickupHour: phour }) });
      d = await r.json();
    } catch (e) {
      // Same orderId is kept on purpose: trying again can never charge twice.
      return fail('We lost the connection. Please press Pay again; you will not be charged twice.');
    }
    if (d.ok) {
      remember(d); busy = false; done = true; cart = []; save(); orderId = null; gift = { on: false, msg: '' }; policyOk = false; dropCard(); load();
      var link = /^https:\/\/([a-z]+\.)?squareup(sandbox)?\.com\//.test(d.receiptUrl || '') ? '<a class="mc-alt" target="_blank" rel="noopener" href="' + esc(d.receiptUrl) + '">View receipt</a>' : '';
      return draw('Thank you!', '<div class="mc-ok"><img src="/logo.jpg" alt=""><p class="serif">Order #' + esc(d.number) + ' is in.</p><p class="mc-note c">You paid ' + usd(d.total) + '.' + (d.shipDate ? ' Your cookies ship <b>' + day(d.shipDate) + '</b>.' : d.pickupDate ? ' Pick them up <b>' + day(d.pickupDate) + ', ' + slot(d.pickupHour) + '</b>, ' + esc(place()) + '.' : '') + ' We\'ll be in touch at ' + esc(c.email) + ' or ' + esc(c.phone) + '.</p>' + link + '<button class="mc-go" type="button" data-act="close">Done</button></div>');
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
    var a = b.dataset.act, x = +b.dataset.x;
    if (b.closest('label')) e.preventDefault();
    if (a === 'close') close();
    else if (a === 'back') back();
    else if (a === 'few') { few = x; views.chat(); root.querySelector('.mc-few [aria-checked=true]').focus(); }
    else if (a === 'policy') go('policy');
    else if (a === 'agree') { policyOk = true; back(); }
    else if (a === 'plus') { if (canAdd(cart[x])) cart[x].qty++; save(); views.cart(); }
    else if (a === 'minus') { if (--cart[x].qty < 1) cart.splice(x, 1); save(); views.cart(); }
    else if (a === 'checkout') {
      if (!policyOk) { $('mc-polbox').classList.add('bad'); $('mc-err').textContent = 'Please accept the policy to continue.'; return $('mc-policy').focus(); }
      go('checkout');
    }
  });
  root.addEventListener('change', function (e) {
    var i = e.target;
    if (i.id === 'mc-gift') { gift.on = i.checked; $('mc-giftmsg').hidden = !gift.on; totals(); if (gift.on) $('mc-giftmsg').focus(); }
    else if (i.id === 'mc-policy') { policyOk = i.checked; $('mc-polbox').classList.remove('bad'); $('mc-err').textContent = ''; }
    else if (i.id === 'mc-marketing') form.marketing = i.checked;
    else if (i.name === 'method') { setMethod(i.value); views.cart(); }
    else if (i.name === 'home') {
      form.home = i.value;
      var u = $('mc-unit'); u.required = i.value === 'apt'; u.closest('.mc-f').hidden = !u.required;
      $('mc-home-e').textContent = ''; root.querySelectorAll('[name=home]').forEach(function (x) { x.classList.remove('bad'); }); if (u.required) u.focus();
    } else if (i.form && i.form.id === 'mc-form') { form[i.name] = i.value; check(i); if (!$('mc-form').querySelector('.bad')) $('mc-err').textContent = ''; }
  });
  root.addEventListener('input', function (e) {
    var i = e.target;
    if (i.id === 'mc-giftmsg') gift.msg = i.value;
    else if (i.form && i.name && i.type !== 'radio') form[i.name] = i.value;
    if (i.classList.contains('bad') && i.type !== 'radio') check(i);
  });
  root.addEventListener('submit', function (e) { e.preventDefault(); pay(card); });
  document.addEventListener('keydown', function (e) {
    if (!$('mc-back').classList.contains('show')) return;
    if (e.key === 'Escape') back();
    if (e.key === 'Tab') {
      var f = Array.from($('mc-panel').querySelectorAll('button:not([disabled]):not([hidden]),input:not([disabled]),select,textarea:not([hidden]),a[href],iframe'));
      if (e.shiftKey && (document.activeElement === f[0] || document.activeElement === $('mc-panel'))) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  });
  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-cart],[data-policy],[data-chat]');
    if (!a) return;
    e.preventDefault();
    if (!store || !store.ready) return tab('order');
    go(a.hasAttribute('data-policy') ? 'policy' : a.hasAttribute('data-chat') ? 'chat' : 'cart');
  });
  function load() {
    return fetch(API, { headers: { Authorization: 'Bearer ' + KEY } }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (d) { if (!PICKUP_OPEN) d.pickup = null; store = d; try { localStorage.setItem('mc-store', JSON.stringify(d)); } catch (e) {} tidy(); }).catch(function () {}).then(function () { if (!stack.length) drawMenu(); });
  }
  // Show the last known menu at once; the fresh one replaces it a moment later, and the server re-checks everything when paying.
  try { store = JSON.parse(localStorage.getItem('mc-store')); if (store) { if (!PICKUP_OPEN) store.pickup = null; tidy(); drawMenu(); } } catch (e) { store = null; }
  showTab();
  load();
})();
