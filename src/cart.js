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

  // Product pages: "Add to cart" on each size.
  function initAdd() {
    document.querySelectorAll('form.add-to-cart').forEach(function (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var sku = form.dataset.sku, max = Number(form.dataset.max) || 999;
        var q = Math.max(1, Math.floor(Number(form.qty.value) || 1));
        var c = load();
        var next = Math.min(max, (c[sku] || 0) + q);
        var added = next - (c[sku] || 0);
        c[sku] = next; save(c);
        var msg = form.querySelector('.added');
        if (msg) msg.textContent = added > 0 ? 'Added ' + added + '. ' + next + ' in cart.' : 'All ' + max + ' in stock are already in your cart.';
      });
    });
    // ?size=… highlights that size.
    if (location.search) highlight(location.search);
  }
  function highlight(query) {
    var m = (query || '').match(/[?&]size=([^&]+)/);
    document.querySelectorAll('.size-option.chosen').forEach(function (el) { el.classList.remove('chosen'); });
    if (m) {
      var el = document.getElementById('size-' + decodeURIComponent(m[1]));
      if (el) { el.classList.add('chosen'); el.scrollIntoView({ block: 'center' }); }
    }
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
      var total = 0, rows = skus.map(function (s) {
        var it = data[s], q = c[s], t = lineTotal(it, q); total += t;
        var saved = q * it.price - t;
        return '<tr><th scope="row"><a href="' + it.url + '">' + it.name + ', ' + it.size + '</a><br><span class="meta">' + money(it.price, cur) + ' each' + (it.multi ? ' · ' + it.multi.qty + ' for ' + money(it.multi.price, cur) : '') + '</span></th>' +
          '<td><input type="number" min="0" max="' + (it.stock || 999) + '" value="' + q + '" data-sku="' + s + '" aria-label="Quantity of ' + it.name + ', ' + it.size + '"></td>' +
          '<td>' + money(t, cur) + (saved > 0.004 ? '<br><span class="meta">You save ' + money(saved, cur) + '</span>' : '') + '</td>' +
          '<td><button type="button" class="link" data-remove="' + s + '">Remove</button></td></tr>';
      }).join('');
      root.innerHTML = '<div class="table-wrap"><table><caption>Items in your cart</caption><thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Price</th><th scope="col"><span class="visually-hidden">Remove</span></th></tr></thead><tbody>' + rows +
        '</tbody><tfoot><tr><th scope="row">Subtotal</th><td></td><td><strong>' + money(total, cur) + '</strong></td><td></td></tr></tfoot></table></div>' +
        '<p class="small">Shipping and any sales tax are added at checkout.</p>' +
        '<p class="buttons"><button type="button" class="button" id="checkout">' + (root.dataset.checkout ? 'Check out' : 'Send this order by email') + '</button></p><p class="small" id="checkout-msg" role="status"></p>';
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
          .then(function (res) { if (res.ok && res.j.url) location.href = res.j.url; else msg.textContent = res.j.error || 'Checkout is unavailable right now. Please email us your order.'; })
          .catch(function () { msg.textContent = 'Checkout is unavailable right now. Please email us your order.'; });
        return;
      }
      var lines = skus.map(function (s) { var it = data[s]; return c[s] + ' × ' + it.name + ', ' + it.size + ' (SKU ' + s + ') = ' + money(lineTotal(it, c[s]), cur); });
      var body = 'Hello,\n\nI would like to order:\n\n' + lines.join('\n') + '\n\nSubtotal: ' + money(total, cur) + '\n\nShip to:\n\n\nThank you.';
      location.href = 'mailto:' + root.dataset.email + '?subject=' + encodeURIComponent('Order: ' + skus.length + ' item' + (skus.length > 1 ? 's' : '')) + '&body=' + encodeURIComponent(body);
      msg.textContent = 'Your email app should open with the order filled in. We will reply with a total including shipping.';
    }
    render();
    window.addEventListener('bfs-cart-refresh', render);
  }

  function init() { updateCount(); initAdd(); initCart(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.addEventListener('storage', function () { updateCount(); });
})();
