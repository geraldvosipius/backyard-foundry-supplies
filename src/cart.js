// Backyard Foundry Supplies cart. No dependencies. The cart is kept in this browser only
// ({ sku: quantity } in localStorage). Checkout goes to the shop's checkout service when one is
// configured, and otherwise opens an email with the order.
(function () {
  var KEY = 'bfs-cart';
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function save(c) { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch (e) {} updateCount(c); }
  function count(c) { var n = 0; for (var k in c) n += c[k]; return n; }
  function updateCount(c) {
    var n = count(c || load());
    document.querySelectorAll('[data-cart-count]').forEach(function (el) { el.textContent = n; el.hidden = n === 0; });
  }
  function money(n, cur) { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur || 'USD' }).format(n); }
  function lineTotal(item, q) {
    if (!item.multi) return q * item.price;
    return Math.floor(q / item.multi.qty) * item.multi.price + (q % item.multi.qty) * item.price;
  }

  // Product pages: pick a size from the dropdown, choose a quantity, Add to cart.
  function chosen(form) { return form.sku ? form.sku.options[form.sku.selectedIndex] : null; }
  function syncPicker(form) {
    var opt = chosen(form);
    if (!opt) return;
    var max = Number(opt.dataset.max) || 0;
    form.dataset.max = max;
    form.qty.max = max;
    if (Number(form.qty.value) > max && max > 0) form.qty.value = max;
    var d = form.querySelector('.size-details');
    if (d) d.textContent = opt.dataset.details || '';
    form.querySelector('button[type=submit]').disabled = opt.disabled || max <= 0;
    var msg = form.querySelector('.added');
    if (msg) msg.textContent = '';
  }
  function initAdd() {
    document.querySelectorAll('form.add-to-cart').forEach(function (form) {
      if (form.sku) {
        form.sku.addEventListener('change', function () {
          syncPicker(form);
          var opt = chosen(form);
          if (opt && window.history && history.replaceState && /^\?|^$/.test(location.search) && location.protocol !== 'file:') history.replaceState(null, '', location.pathname + '?size=' + opt.dataset.slug);
        });
      }
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var opt = chosen(form);
        var sku = opt ? opt.value : form.dataset.sku, max = Number(form.dataset.max) || 999;
        var q = Math.max(1, Math.floor(Number(form.qty.value) || 1));
        var c = load();
        var next = Math.min(max, (c[sku] || 0) + q);
        var added = next - (c[sku] || 0);
        c[sku] = next; save(c);
        var msg = form.querySelector('.added');
        var name = opt ? opt.textContent.split(' · ')[0] + ': ' : '';
        if (msg) msg.textContent = added > 0 ? name + 'added ' + added + '. ' + next + ' of this size in your cart.' : 'All ' + max + ' in stock are already in your cart.';
      });
    });
    // ?size=… picks that size in the dropdown.
    if (location.search) highlight(location.search);
  }
  function highlight(query) {
    var m = (query || '').match(/[?&]size=([^&]+)/);
    if (!m) return;
    var slug = decodeURIComponent(m[1]);
    document.querySelectorAll('form.size-picker').forEach(function (form) {
      for (var i = 0; i < form.sku.options.length; i++) {
        var o = form.sku.options[i];
        if (o.dataset.slug === slug && !o.closest('[hidden]')) { form.sku.selectedIndex = i; syncPicker(form); form.scrollIntoView({ block: 'center' }); }
      }
    });
  }
  window.bfsHighlightSize = highlight;

  // Cart page.
  function initCart() {
    var root = document.getElementById('cart');
    if (!root) return;
    var data = {};
    try { data = JSON.parse(document.getElementById('cart-data').textContent); } catch (e) {}
    var cur = root.dataset.currency;
    function render() {
      var c = load(), skus = Object.keys(c).filter(function (s) { return data[s] && c[s] > 0; });
      if (!skus.length) { root.innerHTML = '<p>Your cart is empty.</p><p><a class="button" href="' + (document.querySelector('.brand') || {}).getAttribute('href') + '">Browse products</a></p>'; return; }
      var total = 0, full = 0, pieces = 0, rows = skus.map(function (s) {
        var it = data[s], q = c[s], t = lineTotal(it, q); total += t; full += q * it.price; pieces += q;
        var live = window.bfsLiveStock && window.bfsLiveStock[s], cap = typeof live === 'number' ? live : it.stock;
        var saved = q * it.price - t;
        return '<li class="cart-item"><div class="cart-item-name"><a href="' + it.url + '">' + it.name + ', ' + it.size + '</a><br><span class="meta">' + money(it.price, cur) + ' each' + (it.multi ? ' · ' + it.multi.qty + ' for ' + money(it.multi.price, cur) : '') + '</span></div>' +
          '<label class="cart-item-qty">Qty <input type="number" min="0" max="' + (cap == null ? 999 : cap) + '" value="' + q + '" data-sku="' + s + '" aria-label="Quantity of ' + it.name + ', ' + it.size + '"></label>' +
          '<div class="cart-item-total"><strong>' + money(t, cur) + '</strong>' + (saved > 0.004 ? '<br><span class="meta">You save ' + money(saved, cur) + '</span>' : '') + (cap != null && q > cap ? '<br><strong class="warn">Only ' + cap + ' left</strong>' : '') + '</div>' +
          '<button type="button" class="link cart-item-remove" data-remove="' + s + '">Remove</button></li>';
      }).join('');
      var later = root.dataset.checkout ? 'Calculated at checkout' : 'Added when we reply with your total';
      var savedAll = full - total;
      root.innerHTML = '<h2 class="visually-hidden">Items in your cart</h2><ul class="cart-items">' + rows + '</ul>' +
        '<div class="cart-summary"><h2>Order summary</h2><dl>' +
        '<div><dt>Items (' + pieces + ' piece' + (pieces === 1 ? '' : 's') + ')</dt><dd>' + money(full, cur) + '</dd></div>' +
        (savedAll > 0.004 ? '<div><dt>10-pack savings</dt><dd>−' + money(savedAll, cur) + '</dd></div>' : '') +
        '<div class="later"><dt>Shipping</dt><dd>' + later + '</dd></div>' +
        '<div class="later"><dt>Sales tax</dt><dd>' + later + '</dd></div>' +
        '<div class="grand"><dt>Total before shipping and tax</dt><dd>' + money(total, cur) + '</dd></div>' +
        '</dl>' +
        '<p class="buttons"><button type="button" class="button" id="checkout">' + (root.dataset.checkout ? 'Check out' : 'Send this order by email') + '</button></p><p class="small" id="checkout-msg" role="status"></p></div>';
      root.querySelectorAll('input[data-sku]').forEach(function (inp) {
        inp.addEventListener('change', function () {
          var c2 = load(), max = Number(inp.max) || 999, q = Math.max(0, Math.min(max, Math.floor(Number(inp.value) || 0)));
          if (q === 0) delete c2[inp.dataset.sku]; else c2[inp.dataset.sku] = q;
          save(c2); render();
        });
      });
      root.querySelectorAll('[data-remove]').forEach(function (b) { b.addEventListener('click', function () { var c2 = load(); delete c2[b.dataset.remove]; save(c2); render(); }); });
      document.getElementById('checkout').addEventListener('click', function () { checkout(skus, c, total); });
    }
    function checkout(skus, c, total) {
      var msg = document.getElementById('checkout-msg');
      if (root.dataset.checkout) {
        msg.textContent = 'Opening secure checkout…';
        fetch(root.dataset.checkout, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: skus.map(function (s) { return { sku: s, qty: c[s] }; }) }) })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (res) { if (res.ok && res.j.url) location.href = res.j.url; else fallback(res.j.error); })
          .catch(function () { fallback(); });
        return;
      }
      emailOrder(skus, c, total);
    }
    // If card checkout can't go ahead, say why and offer to send the order by email instead.
    function fallback(why) {
      var msg = document.getElementById('checkout-msg');
      msg.textContent = (why || 'Checkout is unavailable right now.') + ' ';
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'link'; b.textContent = 'Send this order by email instead';
      b.addEventListener('click', function () { var c = load(); var skus = Object.keys(c).filter(function (s) { return data[s] && c[s] > 0; }); var t = 0; skus.forEach(function (s) { t += lineTotal(data[s], c[s]); }); emailOrder(skus, c, t); });
      msg.appendChild(b);
    }
    function emailOrder(skus, c, total) {
      var msg = document.getElementById('checkout-msg');
      var lines = skus.map(function (s) { var it = data[s]; return c[s] + ' × ' + it.name + ', ' + it.size + ' (SKU ' + s + ') = ' + money(lineTotal(it, c[s]), cur); });
      var body = 'Hello,\n\nI would like to order:\n\n' + lines.join('\n') + '\n\nSubtotal: ' + money(total, cur) + '\n\nShip to:\n\n\nThank you.';
      location.href = 'mailto:' + root.dataset.email + '?subject=' + encodeURIComponent('Order: ' + skus.length + ' item' + (skus.length > 1 ? 's' : '')) + '&body=' + encodeURIComponent(body);
      msg.textContent = 'Your email app should open with the order filled in. We will reply with a total including shipping.';
    }
    render();
    window.addEventListener('bfs-cart-refresh', render);
  }

  // Live stock from the shop service, when one is set up. Updates the counts on product pages and
  // the limits in the cart, so nobody adds more than is on the shelf right now.
  function liveStock(then) {
    var meta = document.querySelector('meta[name="shop-api"]');
    if (!meta || !window.fetch) return then && then();
    fetch(meta.content.replace(/\/$/, '') + '/stock').then(function (r) { return r.ok ? r.json() : null; }).then(function (live) {
      if (!live) return;
      window.bfsLiveStock = live;
      var stockRe = /\d+ in stock|[Oo]ut of stock/;
      document.querySelectorAll('form.size-picker').forEach(function (form) {
        for (var i = 0; i < form.sku.options.length; i++) {
          var o = form.sku.options[i], n = live[o.value];
          if (typeof n !== 'number') continue;
          var word = n > 0 ? n + ' in stock' : 'out of stock';
          o.dataset.max = n;
          if (stockRe.test(o.textContent)) o.textContent = o.textContent.replace(stockRe, word);
          else if (n <= 0) o.textContent += ' · out of stock';
          if (o.dataset.details) o.dataset.details = o.dataset.details.replace(stockRe, n > 0 ? word : 'Out of stock');
          if (n <= 0) o.disabled = true;
        }
        if (chosen(form) && chosen(form).disabled) {
          for (var j = 0; j < form.sku.options.length; j++) if (!form.sku.options[j].disabled) { form.sku.selectedIndex = j; break; }
        }
        syncPicker(form);
      });
      if (then) then();
    }).catch(function () {});
  }

  // Thank-you page: the order went through, so the cart starts fresh.
  function initDone() { var el = document.getElementById('order-done'); if (el && !el.closest('[hidden]')) save({}); }

  function init() { initDone(); updateCount(); initAdd(); initCart(); liveStock(function () { dispatchEvent(new Event('bfs-cart-refresh')); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.addEventListener('storage', function () { updateCount(); });
})();
