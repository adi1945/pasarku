// Uji integrasi payment gateway terhadap Midtrans TIRUAN (tanpa kunci/akun sungguhan).
const os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto'), assert = require('assert');

const SERVER_KEY = 'SB-Mid-server-TEST', CLIENT_KEY = 'SB-Mid-client-TEST';
const fake = { snapCalls: [], statuses: {} };
const mid = http.createServer((req, res) => {
  let raw = ''; req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const send = (c, d) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    const auth = req.headers.authorization === 'Basic ' + Buffer.from(SERVER_KEY + ':').toString('base64');
    if (!auth) return send(401, { status_message: 'unauthorized' });
    if (req.method === 'POST' && req.url === '/snap/v1/transactions') {
      const b = JSON.parse(raw); fake.snapCalls.push(b);
      return send(201, { token: 'tok-' + b.transaction_details.order_id, redirect_url: 'https://fake/redirect/' + b.transaction_details.order_id });
    }
    const m = /^\/v2\/(.+)\/status$/.exec(req.url);
    if (req.method === 'GET' && m) { const s = fake.statuses[decodeURIComponent(m[1])]; return s ? send(200, s) : send(404, { status_code: '404', status_message: "Transaction doesn't exist." }); }
    send(404, {});
  });
});

mid.listen(0, () => {
  const base = 'http://localhost:' + mid.address().port;
  Object.assign(process.env, { DB_FILE: path.join(os.tmpdir(), 'pasarku-gw-' + Date.now() + '.db'), MIDTRANS_SERVER_KEY: SERVER_KEY, MIDTRANS_CLIENT_KEY: CLIENT_KEY, MIDTRANS_SNAP_URL: base, MIDTRANS_API_URL: base });
  const server = require('./server');
  server.listen(0, async () => {
    const api = 'http://localhost:' + server.address().port + '/api';
    const call = async (p, body, tok, expect = 200) => {
      const r = await fetch(api + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const d = await r.json();
      assert.strictEqual(r.status, expect, p + ' -> ' + r.status + ' ' + JSON.stringify(d));
      return d;
    };
    const sign = (d) => ({ ...d, signature_key: crypto.createHash('sha512').update(d.order_id + d.status_code + d.gross_amount + SERVER_KEY).digest('hex') });
    const hook = (d, expect = 200) => call('/payments/midtrans/notify', d, null, expect);
    const note = (o) => ({ order_id: o, status_code: '200', gross_amount: '', transaction_status: 'settlement', fraud_status: 'accept', payment_type: 'bank_transfer', transaction_id: 'trx-' + o });
    const addr = { name: 'A', phone: '08', text: 'Jl. Contoh 1', postal: '12440' };
    try {
      const login = async (e, p) => (await call('/login', { email: e, password: p })).token;
      const buyer = await login('buyer@pasarku.test', 'buyer123'), seller = await login('seller@pasarku.test', 'seller123'), admin = await login('admin@pasarku.test', 'admin123');
      const { items } = await call('/products?q=kopi'); const prod = items[0];
      const newOrder = async () => {
        await call('/cart', { productId: prod.id, qty: 1 }, buyer);
        const rates = await call('/shipping/rates', { postal: addr.postal }, buyer);
        return (await call('/checkout', { address: addr, shipping: Object.fromEntries(rates.map((g) => [g.sellerId, g.options[0].code])) }, buyer))[0];
      };
      const status = async (id) => (await call('/orders', null, buyer)).find((o) => o.id === id).status;
      const gross = (o) => o.total.toFixed(2);

      const cfg = await call('/config');
      assert.deepStrictEqual([cfg.gateway, cfg.clientKey, cfg.snapJs.endsWith('/snap/snap.js')], ['midtrans', CLIENT_KEY, true]);

      // 1. buat transaksi Snap
      const o1 = await newOrder();
      const p1 = await call(`/orders/${o1.id}/pay`, {}, buyer);
      assert.strictEqual(p1.token, 'tok-' + o1.id + '-1');
      assert.strictEqual(fake.snapCalls[0].transaction_details.order_id, o1.id + '-1');
      assert.strictEqual(fake.snapCalls[0].transaction_details.gross_amount, o1.total);
      assert.strictEqual((await call(`/orders/${o1.id}/pay`, {}, buyer)).token, p1.token, 'token dipakai ulang');
      assert.strictEqual(fake.snapCalls.length, 1);
      assert.strictEqual(await status(o1.id), 'menunggu_bayar', 'belum dibayar sebelum ada konfirmasi gateway');

      // 2. webhook: tanda tangan, nominal, pending, settlement, ulang
      await hook({ ...note(o1.id + '-1'), gross_amount: gross(o1), signature_key: 'palsu' }, 403);
      await hook(sign({ ...note('TIDAKADA-1'), gross_amount: '1000.00' })); // tidak dikenal: diabaikan
      await hook(sign({ ...note(o1.id + '-1'), gross_amount: '1.00' }), 400); // nominal salah
      await hook(sign({ ...note(o1.id + '-1'), gross_amount: gross(o1), transaction_status: 'pending', status_code: '201' }));
      assert.strictEqual(await status(o1.id), 'menunggu_bayar');
      await hook(sign({ ...note(o1.id + '-1'), gross_amount: gross(o1), transaction_status: 'capture', fraud_status: 'challenge' }));
      assert.strictEqual(await status(o1.id), 'menunggu_bayar', 'capture challenge belum dihitung lunas');
      await hook(sign({ ...note(o1.id + '-1'), gross_amount: gross(o1) }));
      assert.strictEqual(await status(o1.id), 'dibayar');
      await hook(sign({ ...note(o1.id + '-1'), gross_amount: gross(o1) })); // webhook diulang
      const paidNotifs = (await call('/notifications', null, seller)).filter((n) => n.title === 'Pesanan baru dibayar');
      assert.strictEqual(paidNotifs.length, 1, 'idempoten: notifikasi tidak ganda');
      const held = (await call('/seller/summary', null, seller)).held;
      assert.strictEqual(held, o1.subtotal);

      // 3. cek status manual (tanpa webhook)
      const o2 = await newOrder();
      await call(`/orders/${o2.id}/pay`, {}, buyer);
      assert.strictEqual((await call(`/orders/${o2.id}/pay/sync`, {}, buyer)).status, 'menunggu_bayar', 'gateway belum punya transaksi (404)');
      fake.statuses[o2.id + '-1'] = { ...note(o2.id + '-1'), gross_amount: gross(o2) };
      assert.strictEqual((await call(`/orders/${o2.id}/pay/sync`, {}, buyer)).status, 'dibayar');
      await call(`/orders/${o2.id}/pay/sync`, {}, seller, 404); // hanya pembeli pesanan

      // 4. pembayaran kedaluwarsa -> percobaan baru
      const o3 = await newOrder();
      await call(`/orders/${o3.id}/pay`, {}, buyer);
      await hook(sign({ ...note(o3.id + '-1'), gross_amount: gross(o3), transaction_status: 'expire', status_code: '407' }));
      const p3 = await call(`/orders/${o3.id}/pay`, {}, buyer);
      assert.strictEqual(p3.token, 'tok-' + o3.id + '-2', 'percobaan kedua setelah expire');

      // 5. uang masuk setelah pesanan dibatalkan -> admin diberi tahu sekali
      const o4 = await newOrder();
      await call(`/orders/${o4.id}/pay`, {}, buyer);
      await call(`/orders/${o4.id}/cancel`, {}, buyer);
      await hook(sign({ ...note(o4.id + '-1'), gross_amount: gross(o4) }));
      await hook(sign({ ...note(o4.id + '-1'), gross_amount: gross(o4) }));
      assert.strictEqual(await status(o4.id), 'dibatalkan');
      assert.strictEqual((await call('/notifications', null, admin)).filter((n) => n.title.startsWith('Pembayaran masuk untuk pesanan dibatalkan')).length, 1);

      // 6. refund dari pembayaran gateway meminta admin melakukan refund manual
      await call(`/orders/${o1.id}/ship`, {}, seller);
      await call(`/orders/${o1.id}/dispute`, { reason: 'Rusak' }, buyer);
      await call(`/admin/disputes/${o1.id}`, { action: 'refund' }, admin);
      assert.ok((await call('/notifications', null, admin)).some((n) => n.title === 'Refund ke pembeli perlu dilakukan'));

      console.log('UJI GATEWAY LULUS');
      process.exit(0);
    } catch (e) { console.error('GAGAL:', e.message); process.exit(1); }
  });
});
