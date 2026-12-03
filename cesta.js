/* Vitality Life Balance — cesta multiproducto.
   Junta varios productos en UN solo permalink de Shopify
   (https://tienda…/cart/ID1:Q1,ID2:Q2) para que el cliente haga un pedido y un envío.
   - No pide nada a la tienda: nombre, variante, precio y foto se leen de la página.
   - No calcula precios: el total lo muestra el pago de Shopify.
   - Con la cesta vacía no cambia nada: ni se ve, ni altera ninguna URL de compra.
   - La URL final siempre pasa por window.vlbCart (attribution.js) para conservar la atribución.
   Se carga con defer justo después de /attribution.js. */
(function () {
  'use strict';
  if (window.__vlbCesta) return;
  window.__vlbCesta = true;

  var KEY = 'vlb_cesta';
  var TTL = 7 * 24 * 3600 * 1000;           // la cesta caduca a los 7 días
  var AFTER_CHECKOUT = 3600 * 1000;         // 1 h después de ir al pago se da por cerrada
  var MAX_LINES = 20;
  var MAX_QTY = 20;
  var CART_HOST = 'tienda.vitalitylifebalance.com/cart/';
  var CART_BASE = 'https://' + CART_HOST;
  var CART_RE = /^(https:\/\/tienda\.vitalitylifebalance\.com\/cart\/)([^?#]*)(.*)$/;
  var ID_RE = /^\d{1,20}$/;
  var IMG_RE = /^\/(?!\/)[A-Za-z0-9._~%\/-]{1,200}$/;
  var LOCALES = { en: 1, fr: 1, de: 1, pt: 1 };

  var TEXT = {
    es: {
      add: 'Añadir a la cesta', added: 'Añadido a la cesta', title: 'Tu cesta',
      open: 'Abrir la cesta ({n} artículos)', close: 'Cerrar la cesta',
      checkout: 'Finalizar compra', keep: 'Seguir comprando', remove: 'Quitar',
      inc: 'Una unidad más de {name}', dec: 'Una unidad menos de {name}', qty: 'Cantidad',
      note: 'El total lo verás en el pago seguro. Un solo pedido, un solo envío.',
      liveAdd: '{name} añadido a la cesta. {n} artículos.', liveRemove: '{name} quitado de la cesta.',
      liveQty: '{name}: {q} unidades.', unavailable: 'Esta combinación no está disponible.',
      full: 'La cesta está llena. Finaliza la compra o quita algún artículo.'
    },
    en: {
      add: 'Add to cart', added: 'Added to cart', title: 'Your cart',
      open: 'Open cart ({n} items)', close: 'Close cart',
      checkout: 'Checkout', keep: 'Keep shopping', remove: 'Remove',
      inc: 'One more {name}', dec: 'One less {name}', qty: 'Quantity',
      note: "You'll see the total at secure checkout. One order, one delivery.",
      liveAdd: '{name} added to cart. {n} items.', liveRemove: '{name} removed from cart.',
      liveQty: '{name}: {q} units.', unavailable: 'This combination is not available.',
      full: 'Your cart is full. Check out or remove an item.'
    },
    fr: {
      add: 'Ajouter au panier', added: 'Ajouté au panier', title: 'Votre panier',
      open: 'Ouvrir le panier ({n} articles)', close: 'Fermer le panier',
      checkout: 'Passer commande', keep: 'Continuer mes achats', remove: 'Retirer',
      inc: 'Un {name} de plus', dec: 'Un {name} de moins', qty: 'Quantité',
      note: 'Le total s’affiche au paiement sécurisé. Une seule commande, un seul envoi.',
      liveAdd: '{name} ajouté au panier. {n} articles.', liveRemove: '{name} retiré du panier.',
      liveQty: '{name} : {q} unités.', unavailable: 'Cette combinaison n’est pas disponible.',
      full: 'Votre panier est plein. Passez commande ou retirez un article.'
    },
    de: {
      add: 'In den Warenkorb', added: 'Im Warenkorb', title: 'Dein Warenkorb',
      open: 'Warenkorb öffnen ({n} Artikel)', close: 'Warenkorb schließen',
      checkout: 'Zur Kasse', keep: 'Weiter einkaufen', remove: 'Entfernen',
      inc: '{name}: ein Stück mehr', dec: '{name}: ein Stück weniger', qty: 'Menge',
      note: 'Den Gesamtbetrag siehst du an der sicheren Kasse. Eine Bestellung, eine Lieferung.',
      liveAdd: '{name} liegt im Warenkorb. {n} Artikel.', liveRemove: '{name} entfernt.',
      liveQty: '{name}: {q} Stück.', unavailable: 'Diese Kombination ist nicht verfügbar.',
      full: 'Dein Warenkorb ist voll. Geh zur Kasse oder entferne einen Artikel.'
    },
    pt: {
      add: 'Adicionar ao carrinho', added: 'Adicionado ao carrinho', title: 'O teu carrinho',
      open: 'Abrir o carrinho ({n} artigos)', close: 'Fechar o carrinho',
      checkout: 'Finalizar compra', keep: 'Continuar a comprar', remove: 'Remover',
      inc: 'Mais uma unidade de {name}', dec: 'Menos uma unidade de {name}', qty: 'Quantidade',
      note: 'Vês o total no pagamento seguro. Uma só encomenda, um só envio.',
      liveAdd: '{name} adicionado ao carrinho. {n} artigos.', liveRemove: '{name} removido do carrinho.',
      liveQty: '{name}: {q} unidades.', unavailable: 'Esta combinação não está disponível.',
      full: 'O carrinho está cheio. Finaliza a compra ou remove um artigo.'
    }
  };

  var lang = String(document.documentElement.getAttribute('lang') || 'es').slice(0, 2).toLowerCase();
  if (!TEXT[lang]) lang = 'es';
  var T = TEXT[lang];

  function t(key, vars) {
    return T[key].replace(/\{(\w+)\}/g, function (_, k) { return vars && vars[k] != null ? vars[k] : ''; });
  }

  function clip(v, max) {
    return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
  }

  /* ---------- Estado (localStorage, validado al leer) ---------- */

  function emptyState() { return { items: [], t: Date.now(), co: 0 }; }

  function cleanItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = String(raw.id);
    var q = Number(raw.q);
    if (!ID_RE.test(id) || !(q % 1 === 0) || q < 1 || q > MAX_QTY) return null;
    var img = typeof raw.img === 'string' && IMG_RE.test(raw.img) ? raw.img : '';
    return { id: id, q: q, n: clip(raw.n, 80), v: clip(raw.v, 120), p: clip(raw.p, 30), img: img };
  }

  function load() {
    var data;
    try { data = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { data = null; }
    if (!data || typeof data !== 'object' || !Array.isArray(data.items)) return emptyState();
    var now = Date.now();
    var stamp = Number(data.t), co = Number(data.co) || 0;
    if (!isFinite(stamp) || now - stamp > TTL || (co > 0 && now - co > AFTER_CHECKOUT)) {
      try { localStorage.removeItem(KEY); } catch (e) {}
      return emptyState();
    }
    var seen = {}, items = [];
    for (var i = 0; i < data.items.length && items.length < MAX_LINES; i++) {
      var it = cleanItem(data.items[i]);
      if (it && !seen[it.id]) { seen[it.id] = 1; items.push(it); }
    }
    return { items: items, t: stamp, co: co };
  }

  function save(state) {
    try {
      if (!state.items.length) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {}
  }

  var state = load();

  function count() {
    var n = 0;
    for (var i = 0; i < state.items.length; i++) n += state.items[i].q;
    return n;
  }

  function findIndex(id) {
    for (var i = 0; i < state.items.length; i++) if (state.items[i].id === id) return i;
    return -1;
  }

  /* Toda edición devuelve un estado nuevo; una edición «reabre» la cesta tras volver del pago. */
  function commit(items) {
    state = { items: items, t: Date.now(), co: 0 };
    save(state);
    render();
  }

  function markCheckout() {
    if (!state.items.length) return;
    state = { items: state.items, t: state.t, co: Date.now() };
    save(state);
  }

  /* ---------- URLs del pago ---------- */

  function parseItems(path) {
    var out = [];
    String(path).split(',').forEach(function (part) {
      var m = /^(\d{1,20}):(\d{1,3})$/.exec(part);
      if (m) out.push({ id: m[1], q: Math.max(1, Math.min(MAX_QTY, parseInt(m[2], 10))) });
    });
    return out;
  }

  /* Cesta + lo que pide la URL; si un id ya está, se queda la cantidad mayor (no se duplica). */
  function mergedPath(path) {
    var extra = parseItems(path);
    var list = state.items.map(function (it) { return { id: it.id, q: it.q }; });
    extra.forEach(function (it) {
      var hit = null;
      for (var i = 0; i < list.length; i++) if (list[i].id === it.id) hit = list[i];
      if (hit) hit.q = Math.max(hit.q, it.q);
      else list.push({ id: it.id, q: it.q });
    });
    return list.map(function (it) { return it.id + ':' + it.q; }).join(',');
  }

  var originalCart = typeof window.vlbCart === 'function' ? window.vlbCart : function (u) { return u; };

  /* goCheckout, tarjetas de portada y packs llaman a vlbCart: con cesta, se le suma la cesta. */
  window.vlbCart = function (url) {
    state = load();
    if (!state.items.length || typeof url !== 'string') return originalCart(url);
    var m = CART_RE.exec(url);
    if (!m) return originalCart(url);
    markCheckout();
    return originalCart(m[1] + mergedPath(m[2]) + m[3]);
  };

  /* Enlaces <a href=".../cart/…">: se reescriben en el clic (captura), conservando la query
     que ya puso attribution.js. data-vlbc-path guarda la ruta original para no acumular. */
  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest && ev.target.closest('a[href*="' + CART_HOST + '"]');
    if (!a) return;
    if (a === ui.go) { markCheckout(); return; }
    var m = CART_RE.exec(a.href);
    if (!m) return;
    if (a.dataset.vlbcPath == null) a.dataset.vlbcPath = m[2];
    state = load();
    var path = state.items.length ? mergedPath(a.dataset.vlbcPath) : a.dataset.vlbcPath;
    if (path !== m[2]) a.setAttribute('href', m[1] + path + m[3]);
    markCheckout();
  }, true);

  function checkoutUrl() {
    var path = state.items.map(function (it) { return it.id + ':' + it.q; }).join(',');
    return CART_BASE + path + (LOCALES[lang] ? '?locale=' + lang : '');
  }

  /* ---------- Lectura del producto de la página ---------- */

  function sameSitePath(src) {
    try {
      var u = new URL(src, location.href);
      return u.origin === location.origin && IMG_RE.test(u.pathname) ? u.pathname : '';
    } catch (e) { return ''; }
  }

  function readProduct(buy) {
    var id = '';
    if (buy.id === 'buyBtn' && buy.dataset.variantId) id = buy.dataset.variantId;
    else {
      var m = /\/cart\/(\d{1,20}):/.exec(buy.getAttribute('href') || '');
      if (m) id = m[1];
    }
    if (!ID_RE.test(id)) return null;
    var h1 = document.querySelector('.product-title') || document.querySelector('h1');
    var name = '';
    if (h1) {
      var copy = h1.cloneNode(true);
      var sub = copy.querySelectorAll('.vt-h1-sub');
      for (var i = 0; i < sub.length; i++) sub[i].remove();
      name = copy.textContent;
    }
    var labels = document.querySelectorAll('.product-info .variant-label');
    var parts = [];
    for (var j = 0; j < labels.length; j++) parts.push(clip(labels[j].textContent, 40));
    var tag = document.getElementById('productTag');
    var variant = parts.length ? parts.join(' · ') : '';
    if (!variant && tag && buy.id === 'buyBtn') variant = tag.textContent;
    var priceEl = document.getElementById('priceDisplay') || document.querySelector('.price-block .price');
    var thumb = document.querySelector('.gallery-thumb img');
    var main = document.getElementById('mainImg');
    var img = (thumb && sameSitePath(thumb.getAttribute('src'))) || (main && sameSitePath(main.getAttribute('src'))) || '';
    return { id: id, n: clip(name, 80), v: clip(variant, 120), p: clip(priceEl ? priceEl.textContent : '', 30), img: img };
  }

  function isUnavailable(buy) {
    return buy.style.pointerEvents === 'none' || buy.getAttribute('aria-disabled') === 'true';
  }

  /* ---------- Estilos ---------- */

  var CSS = [
    '.vlbc-sr{position:absolute!important;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
    '.vlbc-add{position:relative;display:flex;align-items:center;justify-content:center;gap:.6rem;width:100%;min-height:48px;margin-top:.6rem;padding:.9rem 2rem;background:rgba(34,211,238,.06);color:#22D3EE;font-family:inherit;font-size:.85rem;font-weight:600;letter-spacing:.08em;text-transform:uppercase;border:1px solid rgba(34,211,238,.45);border-radius:4px;-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);transition:background .25s,border-color .25s,transform .25s}',
    '.vlbc-add:hover{background:rgba(34,211,238,.12);border-color:rgba(34,211,238,.8);transform:translateY(-2px)}',
    '.vlbc-add svg{width:18px;height:18px;flex:0 0 auto}',
    '.vlbc-add.is-done{background:rgba(34,211,238,.16);border-color:#22D3EE}',
    '.vlbc-add[aria-disabled="true"]{opacity:.4;transform:none}',
    '.vlbc-add:focus-visible,.vlbc-btn:focus-visible,.vlbc-panel button:focus-visible{outline:2px solid #22D3EE;outline-offset:3px}',
    '.vlbc-navwrap{display:contents}',
    '.vlbc-navwrap.is-on{display:flex;align-items:center;gap:.6rem}',
    '.vlbc-btn{position:relative;display:none;align-items:center;justify-content:center;width:44px;height:44px;flex:0 0 44px;padding:0;border-radius:50%;border:1px solid rgba(34,211,238,.45);background:rgba(10,12,16,.72);color:#22D3EE;-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);transition:border-color .25s,background .25s}',
    '.vlbc-btn.is-on{display:inline-flex}',
    '.vlbc-btn:hover{border-color:#22D3EE;background:rgba(34,211,238,.12)}',
    '.vlbc-btn svg{width:20px;height:20px}',
    '.vlbc-btn .vlbc-badge{position:absolute;top:-5px;right:-5px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;background:#22D3EE;color:#04080a;font:700 .7rem/20px "Space Grotesk",Inter,system-ui,sans-serif;text-align:center}',
    '.vlbc-btn.is-bump .vlbc-badge{animation:vlbcBump .5s ease}',
    '@keyframes vlbcBump{0%{transform:scale(1)}40%{transform:scale(1.35)}100%{transform:scale(1)}}',
    '.vlbc-float{position:fixed;right:1rem;z-index:9980;box-shadow:0 6px 18px rgba(0,0,0,.4)}',
    '.vlbc-overlay[hidden],.vlbc-panel[hidden]{display:none!important}',
    '.vlbc-overlay{position:fixed;inset:0;z-index:99993;background:rgba(0,0,0,.66);opacity:0;transition:opacity .3s}',
    '.vlbc-overlay.is-open{opacity:1}',
    '.vlbc-panel{position:fixed;top:0;right:0;bottom:0;z-index:99994;display:flex;flex-direction:column;width:min(420px,100vw);background:linear-gradient(180deg,#0C1117 0%,#0A0A0A 100%);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px);border-left:1px solid rgba(34,211,238,.25);color:#E0EAF0;font-family:Inter,system-ui,sans-serif;box-shadow:-20px 0 60px rgba(0,0,0,.5);transform:translateX(100%);transition:transform .35s cubic-bezier(.2,.8,.2,1);overscroll-behavior:contain}',
    '.vlbc-panel.is-open{transform:none}',
    '.vlbc-head{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:1.1rem 1.25rem;border-bottom:1px solid rgba(255,255,255,.08)}',
    '.vlbc-head h2{margin:0;font-family:"Cormorant Garamond",Georgia,serif;font-size:1.7rem;font-weight:400;color:#E0EAF0;letter-spacing:.01em}',
    '.vlbc-x{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;border:1px solid rgba(255,255,255,.14);border-radius:50%;background:transparent;color:#E0EAF0}',
    '.vlbc-x:hover{border-color:#22D3EE;color:#22D3EE}',
    '.vlbc-x svg{width:18px;height:18px}',
    '.vlbc-list{flex:1 1 auto;overflow-y:auto;margin:0;padding:.5rem 1.25rem;list-style:none}',
    '.vlbc-item{display:flex;gap:.9rem;padding:1rem 0;border-bottom:1px solid rgba(255,255,255,.07)}',
    '.vlbc-thumb{flex:0 0 68px;width:68px;height:68px;border-radius:6px;overflow:hidden;background:rgba(34,211,238,.06);border:1px solid rgba(255,255,255,.08)}',
    '.vlbc-thumb img{display:block;width:100%;height:100%;object-fit:cover}',
    '.vlbc-info{flex:1 1 auto;min-width:0}',
    '.vlbc-name{margin:0;font-size:.95rem;font-weight:600;line-height:1.3;color:#E0EAF0;overflow-wrap:anywhere}',
    '.vlbc-var{margin:.2rem 0 0;font-size:.78rem;line-height:1.4;color:#A7B6C2;overflow-wrap:anywhere}',
    '.vlbc-price{margin:.3rem 0 0;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:.85rem;color:#22D3EE}',
    '.vlbc-row{display:flex;align-items:center;justify-content:space-between;gap:.5rem;margin-top:.55rem}',
    '.vlbc-qty{display:inline-flex;align-items:center;border:1px solid rgba(255,255,255,.14);border-radius:999px}',
    '.vlbc-qty button{width:44px;height:44px;padding:0;border:0;background:transparent;color:#E0EAF0;font-size:1.15rem;line-height:1;border-radius:50%}',
    '.vlbc-qty button:hover:not(:disabled){color:#22D3EE}',
    '.vlbc-qty button:disabled{opacity:.35}',
    '.vlbc-qty output{min-width:1.6rem;text-align:center;font-family:"JetBrains Mono",ui-monospace,monospace;font-size:.9rem;color:#E0EAF0}',
    '.vlbc-remove{min-height:44px;padding:0 .4rem;border:0;background:transparent;color:#A7B6C2;font-family:inherit;font-size:.8rem;text-decoration:underline;text-underline-offset:3px}',
    '.vlbc-remove:hover{color:#22D3EE}',
    '.vlbc-foot{padding:1rem 1.25rem calc(1.1rem + env(safe-area-inset-bottom));border-top:1px solid rgba(255,255,255,.08);background:rgba(10,10,10,.6)}',
    '.vlbc-note{margin:0 0 .9rem;font-size:.8rem;line-height:1.5;color:#A7B6C2}',
    '.vlbc-go{display:flex;align-items:center;justify-content:center;width:100%;min-height:52px;padding:1rem;border:0;border-radius:4px;background:linear-gradient(135deg,#22D3EE 0%,#00B4D8 50%,#0077B6 100%);color:#04080a;font-family:inherit;font-size:.9rem;font-weight:700;letter-spacing:.12em;text-transform:uppercase;text-decoration:none;box-shadow:0 0 30px rgba(34,211,238,.35);transition:filter .25s,transform .25s}',
    '.vlbc-go:hover{filter:brightness(1.1);transform:translateY(-2px)}',
    '.vlbc-keep{display:flex;align-items:center;justify-content:center;width:100%;min-height:46px;margin-top:.6rem;border:1px solid rgba(34,211,238,.35);border-radius:4px;background:transparent;color:#22D3EE;font-family:inherit;font-size:.82rem;font-weight:500;letter-spacing:.08em;text-transform:uppercase}',
    '.vlbc-keep:hover{background:rgba(34,211,238,.08)}',
    '@media (max-width:768px){',
    '.vlbc-panel{top:auto;left:0;width:100%;max-height:88vh;max-height:88dvh;border-left:0;border-top:1px solid rgba(34,211,238,.3);border-radius:18px 18px 0 0;transform:translateY(100%);box-shadow:0 -20px 60px rgba(0,0,0,.5)}',
    '.vlbc-panel.is-open{transform:none}',
    '.vlbc-navwrap.is-on{gap:.45rem}',
    '}',
    '@media (prefers-reduced-motion:reduce){.vlbc-add,.vlbc-btn,.vlbc-overlay,.vlbc-panel,.vlbc-go{transition:none}.vlbc-btn.is-bump .vlbc-badge{animation:none}.vlbc-add:hover,.vlbc-go:hover{transform:none}}'
  ].join('\n');

  var ICON_BAG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 8h14l-1.2 11.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8L5 8z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/></svg>';
  var ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  /* ---------- Construcción de la interfaz ---------- */

  var ui = {};

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function announce(msg) {
    if (!ui.live) return;
    ui.live.textContent = '';
    window.setTimeout(function () { ui.live.textContent = msg; }, 60);
  }

  function buildIcon() {
    var btn = el('button', 'vlbc-btn');
    btn.type = 'button';
    btn.innerHTML = ICON_BAG;
    var badge = el('span', 'vlbc-badge', '0');
    badge.setAttribute('aria-hidden', 'true');
    btn.appendChild(badge);
    btn.addEventListener('click', function () { openPanel(btn); });
    ui.badge = badge;
    ui.icon = btn;

    var cta = document.querySelector('nav .nav-cta');
    if (cta && cta.parentNode) {
      /* display:contents mientras está vacía: el nav queda exactamente igual. */
      var wrap = el('span', 'vlbc-navwrap');
      cta.parentNode.insertBefore(wrap, cta);
      wrap.appendChild(btn);
      wrap.appendChild(cta);
      ui.wrap = wrap;
    } else {
      btn.className += ' vlbc-float';
      document.body.appendChild(btn);
      ui.floating = true;
    }
  }

  function placeFloating() {
    if (!ui.floating) return;
    var nav = document.querySelector('nav');
    var r = nav ? nav.getBoundingClientRect() : null;
    var top = r && r.bottom > 0 && getComputedStyle(nav).position === 'fixed' ? r.bottom + 12 : 16;
    ui.icon.style.top = Math.round(top) + 'px';
  }

  function buildPanel() {
    var overlay = el('div', 'vlbc-overlay');
    overlay.hidden = true;
    overlay.addEventListener('click', closePanel);

    var panel = el('div', 'vlbc-panel');
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'vlbcTitle');

    var head = el('div', 'vlbc-head');
    var h = el('h2', null, T.title);
    h.id = 'vlbcTitle';
    var x = el('button', 'vlbc-x');
    x.type = 'button';
    x.setAttribute('aria-label', T.close);
    x.innerHTML = ICON_X;
    x.addEventListener('click', closePanel);
    head.appendChild(h);
    head.appendChild(x);

    var list = el('ul', 'vlbc-list');
    var foot = el('div', 'vlbc-foot');
    foot.appendChild(el('p', 'vlbc-note', T.note));
    /* Enlace real: attribution.js lo decora en el clic y consent.js emite begin_checkout. */
    var go = el('a', 'vlbc-go', T.checkout);
    go.href = checkoutUrl();
    var keep = el('button', 'vlbc-keep', T.keep);
    keep.type = 'button';
    keep.addEventListener('click', closePanel);
    foot.appendChild(go);
    foot.appendChild(keep);

    panel.appendChild(head);
    panel.appendChild(list);
    panel.appendChild(foot);
    panel.addEventListener('keydown', trapKeys);

    document.body.appendChild(overlay);
    document.body.appendChild(panel);
    ui.overlay = overlay;
    ui.panel = panel;
    ui.list = list;
    ui.closeBtn = x;
    ui.go = go;
  }

  function buildAddButton() {
    var buy = document.querySelector('.product-info .btn-buy') || document.querySelector('.btn-buy');
    if (!buy || !document.getElementById('mainImg') || !readProduct(buy)) return;
    var btn = el('button', 'vlbc-add');
    btn.type = 'button';
    btn.innerHTML = ICON_BAG;
    var label = el('span', null, T.add);
    btn.appendChild(label);
    btn.addEventListener('click', function () { addFromPage(buy, btn, label); });
    buy.parentNode.insertBefore(btn, buy.nextSibling);
    ui.add = btn;

    var sync = function () { btn.setAttribute('aria-disabled', isUnavailable(buy) ? 'true' : 'false'); };
    sync();
    if ('MutationObserver' in window) new MutationObserver(sync).observe(buy, { attributes: true, attributeFilter: ['style', 'aria-disabled'] });
  }

  function addFromPage(buy, btn, label) {
    if (isUnavailable(buy)) { announce(T.unavailable); return; }
    var p = readProduct(buy);
    if (!p) return;
    state = load();
    var idx = findIndex(p.id);
    var items;
    if (idx >= 0) {
      items = state.items.map(function (it, i) {
        return i === idx ? { id: it.id, q: Math.min(MAX_QTY, it.q + 1), n: it.n, v: it.v, p: it.p, img: it.img } : it;
      });
    } else if (state.items.length >= MAX_LINES) {
      announce(T.full);
      return;
    } else {
      items = state.items.concat([{ id: p.id, q: 1, n: p.n, v: p.v, p: p.p, img: p.img }]);
    }
    commit(items);
    label.textContent = T.added;
    btn.classList.add('is-done');
    window.clearTimeout(btn._vlbcT);
    btn._vlbcT = window.setTimeout(function () { label.textContent = T.add; btn.classList.remove('is-done'); }, 1800);
    if (ui.icon) {
      ui.icon.classList.remove('is-bump');
      void ui.icon.offsetWidth;
      ui.icon.classList.add('is-bump');
    }
    announce(t('liveAdd', { name: p.n, n: count() }));
  }

  /* ---------- Pintado ---------- */

  function renderItem(it, i) {
    var li = el('li', 'vlbc-item');
    var thumb = el('div', 'vlbc-thumb');
    if (it.img) {
      var img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = it.img;
      thumb.appendChild(img);
    }
    var info = el('div', 'vlbc-info');
    info.appendChild(el('p', 'vlbc-name', it.n || it.id));
    if (it.v) info.appendChild(el('p', 'vlbc-var', it.v));
    if (it.p) info.appendChild(el('p', 'vlbc-price', it.p));

    var row = el('div', 'vlbc-row');
    var qty = el('div', 'vlbc-qty');
    qty.setAttribute('role', 'group');
    qty.setAttribute('aria-label', T.qty + ' · ' + (it.n || it.id));
    var dec = el('button', null, '−');
    dec.type = 'button';
    dec.setAttribute('aria-label', t('dec', { name: it.n || it.id }));
    dec.disabled = it.q <= 1;
    dec.dataset.vlbcAct = 'dec';
    dec.dataset.vlbcIdx = i;
    var out = el('output', null, String(it.q));
    var inc = el('button', null, '+');
    inc.type = 'button';
    inc.setAttribute('aria-label', t('inc', { name: it.n || it.id }));
    inc.disabled = it.q >= MAX_QTY;
    inc.dataset.vlbcAct = 'inc';
    inc.dataset.vlbcIdx = i;
    qty.appendChild(dec);
    qty.appendChild(out);
    qty.appendChild(inc);
    var rm = el('button', 'vlbc-remove', T.remove);
    rm.type = 'button';
    rm.setAttribute('aria-label', T.remove + ': ' + (it.n || it.id));
    rm.dataset.vlbcAct = 'rm';
    rm.dataset.vlbcIdx = i;
    row.appendChild(qty);
    row.appendChild(rm);
    info.appendChild(row);

    li.appendChild(thumb);
    li.appendChild(info);
    return li;
  }

  function render() {
    var n = count();
    if (ui.icon) {
      var on = n > 0;
      ui.icon.classList.toggle('is-on', on);
      if (ui.wrap) ui.wrap.classList.toggle('is-on', on);
      ui.badge.textContent = n > 99 ? '99+' : String(n);
      ui.icon.setAttribute('aria-label', t('open', { n: n }));
      if (on) placeFloating();
    }
    if (!ui.list) return;
    ui.go.setAttribute('href', checkoutUrl());
    ui.list.textContent = '';
    state.items.forEach(function (it, i) { ui.list.appendChild(renderItem(it, i)); });
    if (!n && isOpen()) closePanel();
  }

  function onListClick(ev) {
    var b = ev.target.closest && ev.target.closest('button[data-vlbc-act]');
    if (!b) return;
    var idx = Number(b.dataset.vlbcIdx), act = b.dataset.vlbcAct;
    state = load();
    var it = state.items[idx];
    if (!it) { render(); return; }
    var items;
    if (act === 'rm') {
      items = state.items.filter(function (_, i) { return i !== idx; });
      announce(t('liveRemove', { name: it.n }));
    } else {
      var q = Math.max(1, Math.min(MAX_QTY, it.q + (act === 'inc' ? 1 : -1)));
      items = state.items.map(function (x, i) {
        return i === idx ? { id: x.id, q: q, n: x.n, v: x.v, p: x.p, img: x.img } : x;
      });
      announce(t('liveQty', { name: it.n, q: q }));
    }
    commit(items);
    restoreListFocus(idx, act);
  }

  /* Tras repintar, el foco vuelve al control equivalente (o al siguiente artículo). */
  function restoreListFocus(idx, act) {
    if (!isOpen()) return;
    var items = ui.list.children;
    var target = null;
    if (act !== 'rm' && items[idx]) {
      target = items[idx].querySelector('[data-vlbc-act="' + act + '"]');
      if (target && target.disabled) target = items[idx].querySelector('[data-vlbc-act="' + (act === 'inc' ? 'dec' : 'inc') + '"]');
    } else if (items.length) {
      var li = items[Math.min(idx, items.length - 1)];
      target = li.querySelector('[data-vlbc-act="rm"]');
    }
    (target || ui.closeBtn).focus();
  }

  /* ---------- Panel ---------- */

  var lastFocus = null;
  var prevOverflow = '';

  function isOpen() { return !!ui.panel && !ui.panel.hidden; }

  function openPanel(opener) {
    if (!ui.panel || isOpen() || !count()) return;
    lastFocus = opener || document.activeElement;
    render();
    ui.overlay.hidden = false;
    ui.panel.hidden = false;
    prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    void ui.panel.offsetWidth;
    ui.overlay.classList.add('is-open');
    ui.panel.classList.add('is-open');
    ui.closeBtn.focus();
  }

  function closePanel() {
    if (!isOpen()) return;
    ui.overlay.classList.remove('is-open');
    ui.panel.classList.remove('is-open');
    ui.overlay.hidden = true;
    ui.panel.hidden = true;
    document.documentElement.style.overflow = prevOverflow;
    var back = lastFocus;
    if (!back || !document.contains(back) || back.offsetParent === null) back = ui.add || null;
    if (back && back.focus) back.focus();
    lastFocus = null;
  }

  function focusables() {
    return Array.prototype.filter.call(
      ui.panel.querySelectorAll('button, [href], [tabindex]:not([tabindex="-1"])'),
      function (n) { return !n.disabled && n.offsetParent !== null; }
    );
  }

  function trapKeys(ev) {
    if (ev.key === 'Escape') { ev.preventDefault(); closePanel(); return; }
    if (ev.key !== 'Tab') return;
    var f = focusables();
    if (!f.length) return;
    /* Se mueve el foco a mano: Safari, por defecto, salta botones y enlaces con Tab. */
    ev.preventDefault();
    var pos = f.indexOf(document.activeElement);
    var next = ev.shiftKey ? (pos <= 0 ? f.length - 1 : pos - 1) : (pos + 1) % f.length;
    f[next].focus();
  }

  /* ---------- Arranque ---------- */

  function init() {
    var style = el('style');
    style.id = 'vlbcStyle';
    style.textContent = CSS;
    document.head.appendChild(style);

    ui.live = el('div', 'vlbc-sr');
    ui.live.setAttribute('aria-live', 'polite');
    ui.live.setAttribute('role', 'status');
    document.body.appendChild(ui.live);

    buildIcon();
    buildPanel();
    ui.list.addEventListener('click', onListClick);
    buildAddButton();
    render();

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && isOpen()) closePanel();
    });
    window.addEventListener('storage', function (ev) {
      if (ev.key === KEY || ev.key === null) { state = load(); render(); }
    });
    /* Vuelta con «atrás» desde el pago (bfcache): se revisa la caducidad de 1 h. */
    window.addEventListener('pageshow', function () { state = load(); render(); });
    if (ui.floating) {
      window.addEventListener('resize', placeFloating);
      window.addEventListener('scroll', placeFloating, { passive: true });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
