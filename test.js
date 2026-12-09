// Uji alur utama: `npm test` (memakai database sementara).
const os = require('os'), path = require('path'), assert = require('assert');
process.env.DB_FILE = path.join(os.tmpdir(), 'pasarku-test-' + Date.now() + '.db');
const server = require('./server');

server.listen(0, async () => {
  const base = 'http://localhost:' + server.address().port + '/api';
  const call = async (p, body, tok, expect = 200) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const d = await r.json();
    assert.strictEqual(r.status, expect, p + ' -> ' + r.status + ' ' + JSON.stringify(d));
    return d;
  };
  const addr = { name: 'A', phone: '08', text: 'Jl. Contoh 1', postal: '12440' };
  const otp = async (tok, purpose, phone) => { // mode uji: kode ikut di respons
    const r = await call('/otp/send', { purpose, phone }, tok);
    assert.ok(r.devCode, 'kode uji tersedia');
    return call('/otp/verify', { purpose, code: r.devCode }, tok);
  };
  const checkout = async (tok, extra = {}) => { // pilih kurir termurah di tiap toko, lalu checkout
    const rates = await call('/shipping/rates', { postal: addr.postal }, tok);
    return call('/checkout', { address: addr, shipping: Object.fromEntries(rates.map((g) => [g.sellerId, g.options[0].code])), ...extra }, tok);
  };
  try {
    const b = await call('/login', { email: 'buyer@pasarku.test', password: 'buyer123' });
    const s = await call('/login', { email: 'seller@pasarku.test', password: 'seller123' });
    const buyer = b.token, seller = s.token, admin = (await call('/login', { email: 'admin@pasarku.test', password: 'admin123' })).token;
    await call('/login', { email: 'buyer@pasarku.test', password: 'salah' }, null, 401);

    // belanja + escrow
    const { items } = await call('/products?q=helm');
    assert.ok(items.length >= 1, 'pencarian helm');
    const prod = items[0];
    await call('/cart', { productId: prod.id, qty: 2 }, buyer);
    await call('/checkout', { address: addr }, buyer, 400); // tanpa memilih kurir
    await call('/checkout', { address: addr, shipping: { [s.user.id]: 'jne:murahbanget' } }, buyer, 400); // kurir fiktif
    await call('/checkout', { address: { ...addr, postal: '12' }, shipping: {} }, buyer, 400);
    const [o1] = await checkout(buyer);
    assert.strictEqual(o1.total, prod.price * 2 + o1.shipping + 1000);
    assert.ok(o1.shipping >= 8000 && o1.shipment.courier, 'ongkir dan kurir tersimpan');
    await call(`/orders/${o1.id}/ship`, {}, seller, 400);
    await call(`/orders/${o1.id}/pay`, { method: 'QRIS' }, buyer);
    assert.strictEqual((await call('/seller/summary', null, seller)).held, prod.price * 2, 'dana ditahan');
    await call(`/orders/${o1.id}/ship`, { courier: 'JNE' }, seller);
    await call(`/orders/${o1.id}/confirm`, {}, buyer);
    const sum2 = await call('/seller/summary', null, seller);
    const S = prod.price * 2;
    assert.strictEqual(sum2.available, S - Math.round(S * 0.03), 'saldo setelah komisi 3%');
    assert.strictEqual(sum2.held, 0);
    await call('/seller/withdraw', { amount: 10000 }, seller, 403); // wajib OTP
    await otp(seller, 'withdraw');
    await call('/seller/withdraw', { amount: 10000 }, seller);
    await call('/seller/withdraw', { amount: 10000 }, seller, 403); // OTP hanya sekali pakai
    await call(`/products/${prod.id}/reviews`, { rating: 5, text: 'Bagus' }, buyer);
    await call(`/products/${prod.id}/reviews`, { rating: 5, text: 'Lagi' }, buyer, 409);

    // notifikasi + chat
    assert.ok((await call('/notifications', null, seller)).length >= 1, 'notifikasi penjual');
    await call(`/chats/${s.user.id}`, { text: 'Halo, stok masih ada?' }, buyer);
    await call(`/chats/${s.user.id}`, { text: 'Bisa kirim hari ini?' }, buyer);
    assert.strictEqual((await call('/counts', null, seller)).chats, 2);
    assert.strictEqual((await call('/chats', null, seller))[0].unread, 2);
    assert.strictEqual((await call(`/chats/${b.user.id}`, null, seller)).messages.length, 2);
    assert.strictEqual((await call('/counts', null, seller)).chats, 0, 'chat dibaca');
    await call(`/chats/${b.user.id}`, { text: 'Ada, bisa.' }, seller);
    await call(`/chats/${b.user.id}`, { text: 'x' }, buyer, 400); // kirim ke diri sendiri
    await call('/notifications/read', {}, seller);
    assert.strictEqual((await call('/counts', null, seller)).notifs, 0);

    // retur setelah pesanan selesai
    const mine = (await call('/orders', null, buyer)).find((o) => o.id === o1.id);
    assert.ok(mine.canReturn, 'bisa retur');
    await call(`/orders/${o1.id}/return`, { reason: 'Ukuran tidak cocok' }, buyer);
    await call(`/orders/${o1.id}/return`, { reason: 'lagi' }, buyer, 400);
    await call(`/orders/${o1.id}/return/decide`, { approve: true }, buyer, 404);
    const r1 = await call(`/orders/${o1.id}/return/decide`, { approve: true }, seller);
    assert.strictEqual(r1.returnReq.status, 'selesai');
    assert.strictEqual((await call('/seller/summary', null, seller)).available, -10000, 'saldo setelah retur (komisi dikembalikan)');

    // voucher + sengketa refund sebagian
    await call('/vouchers/check', { code: 'ngawur' }, buyer, 400);
    await call('/cart', { productId: prod.id, qty: 1 }, buyer);
    assert.strictEqual((await call('/vouchers/check', { code: 'hemat10' }, buyer)).discount, Math.min(20000, Math.round(prod.price * 0.1)));
    const [o2] = await checkout(buyer, { voucher: 'HEMAT10' });
    assert.strictEqual(o2.discount, Math.min(20000, Math.round(prod.price * 0.1)));
    assert.strictEqual(o2.total, prod.price + o2.shipping + 1000 - o2.discount);
    await call('/cart', { productId: prod.id, qty: 1 }, buyer);
    await call('/vouchers/check', { code: 'HEMAT10' }, buyer, 400); // sekali per pengguna
    await call(`/orders/${o2.id}/pay`, {}, buyer);
    await call(`/orders/${o2.id}/ship`, {}, seller);
    await call(`/orders/${o2.id}/dispute`, { reason: 'Barang lecet' }, buyer);
    assert.ok((await call('/notifications', null, admin)).some((n) => n.title === 'Sengketa baru'), 'admin diberi tahu');
    await call(`/admin/disputes/${o2.id}`, { action: 'partial', amount: 50000 }, buyer, 403);
    assert.strictEqual((await call(`/admin/disputes/${o2.id}`, { action: 'partial', amount: 50000 }, admin)).status, 'selesai');

    // voucher admin
    await call('/admin/vouchers', { code: 'baru5', kind: 'fixed', value: 5000, quota: 5 }, admin);
    await call('/admin/vouchers', { code: 'baru5', kind: 'fixed', value: 5000 }, admin, 409);
    await call('/admin/vouchers', { code: 'baru5', kind: 'fixed', value: 5000 }, buyer, 403);

    // verifikasi toko + foto produk
    const nu = await call('/register', { name: 'Baru', email: 'baru@x.test', password: 'password1' });
    await call('/seller/open', { storeName: 'Toko Baru', postal: '40111' }, nu.token, 403); // HP belum terverifikasi
    assert.strictEqual((await otp(nu.token, 'verify_phone', '0812-3456-7890')).user.phone, '+6281234567890');
    await call('/seller/open', { storeName: 'Toko Baru' }, nu.token, 400); // kode pos asal wajib
    await call('/seller/open', { storeName: 'Toko Baru', postal: '40111' }, nu.token);
    await call('/seller/products', { name: 'X', price: 5000, stock: 1 }, nu.token, 403);
    await call(`/admin/stores/${nu.user.id}`, { status: 'approved' }, admin);
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const np = await call('/seller/products', { name: 'X', price: 5000, stock: 1, image: png }, nu.token);
    assert.strictEqual(np.image, true);
    const img = await fetch(base + '/products/' + np.id + '/image');
    assert.strictEqual(img.headers.get('content-type'), 'image/png');
    await call('/seller/products', { name: 'Y', price: 5000, stock: 1, image: 'data:text/html;base64,AAAA' }, nu.token, 400);
    console.log('SEMUA UJI LULUS');
    process.exit(0);
  } catch (e) { console.error('GAGAL:', e.message); process.exit(1); }
});
