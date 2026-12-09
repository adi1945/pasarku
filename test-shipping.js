// Uji integrasi ongkir terhadap Biteship TIRUAN (tanpa kunci/akun sungguhan).
const os = require('os'), path = require('path'), http = require('http'), assert = require('assert');

const KEY = 'biteship_test.fake-key';
const fake = { calls: [] };
const bs = http.createServer((req, res) => {
  let raw = ''; req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const send = (c, d) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (req.headers.authorization !== KEY) return send(401, { success: false, code: 40101001, error: 'Authorization failed' });
    if (req.method !== 'POST' || req.url !== '/v1/rates/couriers') return send(404, {});
    const b = JSON.parse(raw); fake.calls.push(b);
    if (b.destination_postal_code === 99999) return send(400, { success: false, code: 40001001, error: 'Failed due to invalid or not available postal code.' });
    send(200, { success: true, object: 'courier_pricing', code: 20001007, pricing: [
      { courier_code: 'jne', courier_name: 'JNE', courier_service_code: 'reg', courier_service_name: 'Reguler', price: 18000, duration: '2 - 3 days' },
      { courier_code: 'sicepat', courier_name: 'SiCepat', courier_service_code: 'halu', courier_service_name: 'Halu', price: 15000, duration: '3 - 4 days' },
      { courier_code: 'rusak', courier_name: 'Tanpa harga', courier_service_code: 'x' }, // entri tak lengkap harus dibuang
    ] });
  });
});

bs.listen(0, () => {
  Object.assign(process.env, { DB_FILE: path.join(os.tmpdir(), 'pasarku-ship-' + Date.now() + '.db'), BITESHIP_API_KEY: KEY, BITESHIP_URL: 'http://localhost:' + bs.address().port });
  const server = require('./server');
  server.listen(0, async () => {
    const api = 'http://localhost:' + server.address().port + '/api';
    const call = async (p, body, tok, expect = 200) => {
      const r = await fetch(api + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const d = await r.json();
      assert.strictEqual(r.status, expect, p + ' -> ' + r.status + ' ' + JSON.stringify(d));
      return d;
    };
    try {
      const login = async (e, p) => (await call('/login', { email: e, password: p })).token;
      const buyer = await login('buyer@pasarku.test', 'buyer123'), seller = await login('seller@pasarku.test', 'seller123');
      const { items } = await call('/products?q=kopi'); const prod = items[0];
      assert.strictEqual((await call('/config')).shipping, 'biteship');
      await call('/cart', { productId: prod.id, qty: 2 }, buyer);

      // tarif: format permintaan ke Biteship, urutan, entri rusak dibuang
      const g = (await call('/shipping/rates', { postal: '12240' }, buyer))[0];
      assert.deepStrictEqual(g.options.map((o) => o.code), ['sicepat:halu', 'jne:reg']);
      assert.strictEqual(g.weight, 1000);
      const sent = fake.calls[0];
      assert.strictEqual(sent.origin_postal_code, 12440); assert.strictEqual(sent.destination_postal_code, 12240);
      assert.strictEqual(typeof sent.couriers, 'string');
      assert.deepStrictEqual(sent.items.map((i) => [i.value, i.weight, i.quantity]), [[prod.price, 500, 2]]);
      await call('/shipping/rates', { postal: '12240' }, buyer);
      assert.strictEqual(fake.calls.length, 1, 'tarif yang sama diambil dari cache');
      assert.ok((await call('/shipping/rates', { postal: '99999' }, buyer))[0].error, 'rute tidak tersedia ditampilkan sebagai error toko');
      assert.ok((await call('/shipping/rates', { postal: '12' }, buyer))[0].error, 'kode pos salah');
      await call('/shipping/rates', {}, null, 401);

      // checkout memakai harga dari server
      const addr = { name: 'A', phone: '08', text: 'Jl. Uji', postal: '12240' };
      await call('/checkout', { address: addr, shipping: { [g.sellerId]: 'jne:reg', harga: 1 } }, buyer, 200).then(async (r) => {
        const o = r[0];
        assert.strictEqual(o.shipping, 18000); assert.strictEqual(o.shipment.name, 'JNE Reguler');
        assert.strictEqual(o.total, prod.price * 2 + 18000 + 1000);
        await call(`/orders/${o.id}/pay`, {}, buyer);
        await call(`/orders/${o.id}/ship`, {}, seller, 400); // resi dari kurir wajib
        await call(`/orders/${o.id}/ship`, { resi: 'x1' }, seller, 400);
        const shipped = await call(`/orders/${o.id}/ship`, { resi: 'cgk-123456' }, seller);
        assert.strictEqual(shipped.shipment.resi, 'CGK-123456'); assert.strictEqual(shipped.shipment.courier, 'jne');
      });

      // kode pos asal toko
      await call('/seller/settings', { postal: '12' }, seller, 400);
      await call('/seller/settings', { postal: '40111' }, seller);
      await call('/cart', { productId: prod.id, qty: 1 }, buyer);
      await call('/shipping/rates', { postal: '12240' }, buyer);
      assert.strictEqual(fake.calls.at(-1).origin_postal_code, 40111);
      console.log('UJI ONGKIR LULUS');
      process.exit(0);
    } catch (e) { console.error('GAGAL:', e.message); process.exit(1); }
  });
});
