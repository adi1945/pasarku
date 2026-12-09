// Pasarku: prototipe marketplace. Node 22.5+ (memakai node:sqlite bawaan, tanpa dependensi).
// Pembayaran dan ongkir masih SIMULASI.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const DB_FILE = process.env.DB_FILE || path.join(process.env.DATA_DIR || __dirname, 'pasarku.db');
const PUB = path.join(__dirname, 'public');
const COMMISSION = 0.03; // 3% dari nilai barang (asumsi awal)
const SERVICE_FEE = 1000;
const SHIPPING = 15000;
const RETURN_DAYS = 7;
const AUTO_CONFIRM_DAYS = Number(process.env.AUTO_CONFIRM_DAYS || 7);
const DAY = 864e5;

// Payment gateway (Midtrans Snap). Tanpa kunci => mode simulasi (hanya di luar produksi).
const MT_SERVER_KEY = process.env.MIDTRANS_SERVER_KEY || '';
const MT_CLIENT_KEY = process.env.MIDTRANS_CLIENT_KEY || '';
const MT_PROD = process.env.MIDTRANS_ENV === 'production';
const MT_SNAP_BASE = process.env.MIDTRANS_SNAP_URL || (MT_PROD ? 'https://app.midtrans.com' : 'https://app.sandbox.midtrans.com');
const MT_API_BASE = process.env.MIDTRANS_API_URL || (MT_PROD ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com');
const GATEWAY = MT_SERVER_KEY && MT_CLIENT_KEY ? 'midtrans' : null;
// DEMO_MODE=1: demo publik dengan semua simulasi (pembayaran, ongkir, OTP). Jangan dipakai untuk uang sungguhan.
const DEMO = process.env.DEMO_MODE === '1';
const SIM_OK = !GATEWAY && (process.env.NODE_ENV !== 'production' || DEMO || process.env.ALLOW_SIMULATED_PAYMENT === '1');

// OTP nomor HP (Twilio Verify). Tanpa kunci => mode uji: kode dicetak di log server dan dikirim di respons (HANYA di luar produksi).
const TW_USER = process.env.TWILIO_API_KEY_SID || process.env.TWILIO_ACCOUNT_SID || '';
const TW_PASS = process.env.TWILIO_API_KEY_SECRET || process.env.TWILIO_AUTH_TOKEN || '';
const TW_VERIFY = process.env.TWILIO_VERIFY_SERVICE_SID || '';
const TW_BASE = process.env.TWILIO_VERIFY_URL || 'https://verify.twilio.com';
const OTP_CHANNEL = process.env.OTP_CHANNEL === 'whatsapp' ? 'whatsapp' : 'sms';
const OTP_MODE = TW_USER && TW_PASS && TW_VERIFY ? 'twilio' : null;
const OTP_DEV_OK = !OTP_MODE && (process.env.NODE_ENV !== 'production' || DEMO);

// Ongkir kurir (Biteship Rates API). Tanpa kunci => estimasi simulasi (hanya di luar produksi).
const BS_KEY = process.env.BITESHIP_API_KEY || '';
const BS_BASE = process.env.BITESHIP_URL || 'https://api.biteship.com';
const BS_COURIERS = process.env.BITESHIP_COURIERS || 'jne,sicepat,anteraja,jnt';
const SHIP_MODE = BS_KEY ? 'biteship' : null;
const SHIP_SIM_OK = !SHIP_MODE && (process.env.NODE_ENV !== 'production' || DEMO || process.env.ALLOW_SIMULATED_SHIPPING === '1');

// ---------- database ----------
const db = new DatabaseSync(DB_FILE);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pw TEXT NOT NULL, phone TEXT DEFAULT '', phone_verified INTEGER NOT NULL DEFAULT 0, address TEXT, role TEXT NOT NULL DEFAULT 'user',
  store_name TEXT, store_status TEXT, store_ktp TEXT, store_bank TEXT, store_at TEXT, store_postal TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), at INTEGER NOT NULL, step_up INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY, seller_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, price INTEGER NOT NULL, stock INTEGER NOT NULL,
  category TEXT NOT NULL, desc TEXT DEFAULT '', image TEXT, weight INTEGER NOT NULL DEFAULT 500, hidden INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_products_seller ON products(seller_id);
CREATE TABLE IF NOT EXISTS cart(user_id TEXT NOT NULL REFERENCES users(id), product_id TEXT NOT NULL REFERENCES products(id), qty INTEGER NOT NULL, PRIMARY KEY(user_id, product_id));
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, buyer_id TEXT NOT NULL REFERENCES users(id), seller_id TEXT NOT NULL REFERENCES users(id), items TEXT NOT NULL,
  subtotal INTEGER NOT NULL, shipping INTEGER NOT NULL, fee INTEGER NOT NULL, discount INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL, voucher TEXT,
  status TEXT NOT NULL, address TEXT, payment TEXT, shipment TEXT, dispute TEXT, ret TEXT, refund INTEGER NOT NULL DEFAULT 0, history TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders(buyer_id); CREATE INDEX IF NOT EXISTS idx_orders_seller ON orders(seller_id); CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE TABLE IF NOT EXISTS ledger(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), order_id TEXT, type TEXT NOT NULL, amount INTEGER NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger(user_id);
CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(id), user_id TEXT NOT NULL REFERENCES users(id), rating INTEGER NOT NULL, text TEXT, anon INTEGER DEFAULT 0, at TEXT NOT NULL, UNIQUE(product_id, user_id));
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, from_id TEXT NOT NULL, to_id TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_msg_to ON messages(to_id, read);
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT, link TEXT, kind TEXT, read INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read);
CREATE TABLE IF NOT EXISTS vouchers(code TEXT PRIMARY KEY, kind TEXT NOT NULL, value INTEGER NOT NULL, min_spend INTEGER NOT NULL DEFAULT 0, max_discount INTEGER, quota INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, expires TEXT, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS voucher_uses(code TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY(code, user_id));
CREATE TABLE IF NOT EXISTS otp(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, phone TEXT NOT NULL, purpose TEXT NOT NULL, code_hash TEXT, salt TEXT, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_otp_user ON otp(user_id, at); CREATE INDEX IF NOT EXISTS idx_otp_phone ON otp(phone, at);
`);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);
const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

const hasCol = (t, c) => all(`PRAGMA table_info(${t})`).some((x) => x.name === c); // migrasi untuk database lama
if (!hasCol('products', 'weight')) db.exec('ALTER TABLE products ADD COLUMN weight INTEGER NOT NULL DEFAULT 500');
if (!hasCol('users', 'store_postal')) db.exec('ALTER TABLE users ADD COLUMN store_postal TEXT');
if (!hasCol('users', 'phone_verified')) db.exec('ALTER TABLE users ADD COLUMN phone_verified INTEGER NOT NULL DEFAULT 0');
if (!hasCol('sessions', 'step_up')) db.exec('ALTER TABLE sessions ADD COLUMN step_up INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_verified ON users(phone) WHERE phone_verified=1'); // satu nomor terverifikasi hanya untuk satu akun

// ---------- util ----------
const uid = () => crypto.randomBytes(5).toString('hex');
const hashPw = (pw, salt = crypto.randomBytes(8).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const checkPw = (pw, h) => { const [s, x] = h.split(':'); return crypto.timingSafeEqual(Buffer.from(hashPw(pw, s)), Buffer.from(s + ':' + x)); };
const fail = (status, msg) => Object.assign(new Error(msg), { status });
const now = () => new Date().toISOString();
const js = (v) => (v == null ? null : JSON.stringify(v));
const J = (s) => (s ? JSON.parse(s) : null);
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const int = (v) => Math.max(0, Math.floor(Number(v) || 0));

// ---------- seed ----------
function seed() {
  let phoneSeq = 0;
  const mk = (name, email, pw, role, store) => {
    const id = uid();
    run('INSERT INTO users(id,name,email,pw,phone,phone_verified,role,store_name,store_status) VALUES(?,?,?,?,?,1,?,?,?)', id, name, email, hashPw(pw), '+62812000000' + ++phoneSeq, role, store, store ? 'approved' : null); // nomor demo sudah terverifikasi
    return id;
  };
  const seller = mk('Pemilik Toko Contoh', 'seller@pasarku.test', 'seller123', 'user', 'Toko Contoh');
  run("UPDATE users SET store_postal='12440' WHERE id=?", seller);
  mk('Pembeli Contoh', 'buyer@pasarku.test', 'buyer123', 'user', null);
  mk('Admin Pasarku', 'admin@pasarku.test', 'admin123', 'admin', null);
  [['Helm Half Face Hitam', 185000, 20, 'Otomotif'], ['Sarung Tangan Riding', 95000, 35, 'Otomotif'], ['Oli Mesin 1 Liter', 68000, 50, 'Otomotif'],
    ['Gamis Polos Premium', 210000, 15, 'Fashion'], ['Kerudung Instan', 45000, 60, 'Fashion'], ['Keripik Singkong 250g', 18000, 100, 'Kuliner'],
    ['Kopi Bubuk Lokal 200g', 52000, 40, 'Kuliner'], ['Tas Anyaman Rotan', 135000, 12, 'Kriya']].forEach(([n, p, s, c]) =>
    run('INSERT INTO products(id,seller_id,name,price,stock,category,desc,created_at) VALUES(?,?,?,?,?,?,?,?)', uid(), seller, n, p, s, c, 'Deskripsi ' + n + '. Produk contoh untuk demo.', now()));
  run("INSERT INTO vouchers(code,kind,value,min_spend,max_discount,quota,expires) VALUES('HEMAT10','percent',10,50000,20000,1000,NULL)");
  run("INSERT INTO vouchers(code,kind,value,min_spend,max_discount,quota,expires) VALUES('GRATISONGKIR','fixed',15000,100000,NULL,1000,NULL)");
}
if (!get('SELECT 1 x FROM users LIMIT 1')) {
  if (process.env.SEED_DEMO === '0') { // produksi: tanpa akun/produk demo, hanya satu admin dari environment
    const { ADMIN_EMAIL: email, ADMIN_PASSWORD: pw } = process.env;
    if (!email || !pw || pw.length < 12) { console.error('Set ADMIN_EMAIL dan ADMIN_PASSWORD (min. 12 karakter) untuk database baru.'); process.exit(1); }
    run("INSERT INTO users(id,name,email,pw,role) VALUES(?,?,?,?,'admin')", uid(), 'Admin', email.toLowerCase(), hashPw(pw));
  } else seed();
}

// ---------- model ----------
const userOut = (u) => u && ({ id: u.id, name: u.name, email: u.email, phone: u.phone, phoneVerified: !!u.phone_verified, address: J(u.address), role: u.role, store: u.store_name ? { name: u.store_name, status: u.store_status, ktp: u.store_ktp, bank: u.store_bank, postal: u.store_postal } : null });
const userById = (id) => get('SELECT * FROM users WHERE id=?', id);
const displayName = (u) => (u?.store_status === 'approved' ? u.store_name : u?.name) || '-';
const PSEL = `SELECT p.id, p.seller_id, p.name, p.price, p.stock, p.category, p.desc, p.weight, p.hidden, p.created_at, (p.image IS NOT NULL) image, u.store_name, u.store_status, (SELECT ROUND(AVG(rating),1) FROM reviews WHERE product_id=p.id) r_avg, (SELECT COUNT(*) FROM reviews WHERE product_id=p.id) r_count FROM products p JOIN users u ON u.id=p.seller_id`;
const productOut = (p) => p && ({ id: p.id, sellerId: p.seller_id, name: p.name, price: p.price, stock: p.stock, category: p.category, desc: p.desc, weight: p.weight, hidden: !!p.hidden, createdAt: p.created_at, image: !!p.image, store: p.store_name || '-', rating: { avg: p.r_avg, count: p.r_count } });
const orderOut = (r) => r && ({ id: r.id, buyerId: r.buyer_id, sellerId: r.seller_id, items: J(r.items), subtotal: r.subtotal, shipping: r.shipping, fee: r.fee, discount: r.discount, total: r.total, voucher: r.voucher,
  status: r.status, address: J(r.address), payment: J(r.payment), shipment: J(r.shipment), dispute: J(r.dispute), returnReq: J(r.ret), refund: r.refund, history: J(r.history), createdAt: r.created_at });
const orderView = (o) => ({ ...o, store: displayName(userById(o.sellerId)), buyerName: userById(o.buyerId)?.name });
const getOrder = (id) => orderOut(get('SELECT * FROM orders WHERE id=?', id));
const saveOrder = (o) => run('UPDATE orders SET status=?,payment=?,shipment=?,dispute=?,ret=?,refund=?,history=? WHERE id=?', o.status, js(o.payment), js(o.shipment), js(o.dispute), js(o.returnReq), o.refund || 0, js(o.history), o.id);
const setStatus = (o, s, extra = {}) => { o.status = s; o.history.push({ s, at: now(), ...extra }); };

// ---------- notifikasi ----------
function notify(userId, title, body, link, kind) {
  if (kind === 'chat') { // gabungkan chat dari pengirim yang sama selama belum dibaca
    const ex = get('SELECT id FROM notifications WHERE user_id=? AND link=? AND read=0 AND kind=?', userId, link, kind);
    if (ex) return run('UPDATE notifications SET body=?, at=? WHERE id=?', body, now(), ex.id);
  }
  run('INSERT INTO notifications(user_id,title,body,link,kind,at) VALUES(?,?,?,?,?,?)', userId, title, body || '', link || '', kind || '', now());
}
const notifyAdmins = (t, b, l) => all("SELECT id FROM users WHERE role='admin'").forEach((a) => notify(a.id, t, b, l));
// Refund uang sungguhan belum otomatis: admin diminta mengembalikannya lewat dashboard payment gateway.
const refundNote = (o, amt) => { if (o.payment?.provider === 'midtrans' && amt > 0) notifyAdmins('Refund ke pembeli perlu dilakukan', 'Pesanan #' + o.id + ': kembalikan Rp' + amt.toLocaleString('id-ID') + ' ke pembeli lewat dashboard Midtrans.', '#/admin?tab=disputes'); };

// ---------- saldo ----------
const balance = (id) => get('SELECT COALESCE(SUM(amount),0) v FROM ledger WHERE user_id=?', id).v;
const held = (id) => get("SELECT COALESCE(SUM(subtotal),0) v FROM orders WHERE seller_id=? AND status IN ('dibayar','dikirim','sengketa')", id).v;
const ledgerAdd = (userId, orderId, type, amount) => run('INSERT INTO ledger(id,user_id,order_id,type,amount,at) VALUES(?,?,?,?,?,?)', uid(), userId, orderId, type, amount, now());
function credit(o, refund = 0) {
  const net = o.subtotal - refund;
  if (net <= 0) return;
  ledgerAdd(o.sellerId, o.id, 'penjualan', net);
  ledgerAdd(o.sellerId, o.id, 'komisi', -Math.round(net * COMMISSION));
}
const restock = (o) => o.items.forEach((i) => run('UPDATE products SET stock=stock+? WHERE id=?', i.qty, i.productId));
function cancelUnpaid(o) { restock(o); setStatus(o, 'dibatalkan', { note: 'otomatis' }); saveOrder(o); notify(o.buyerId, 'Pesanan dibatalkan', '#' + o.id + ' dibatalkan karena belum dibayar.', '#/orders'); }
function completeOrder(o, note) { credit(o); setStatus(o, 'selesai', note ? { note } : {}); saveOrder(o); notify(o.sellerId, 'Dana masuk saldo', 'Pesanan #' + o.id + ' selesai. Dana diteruskan ke saldo Anda.', '#/seller?tab=balance'); }
function sweep() { // pembatalan otomatis (24 jam), konfirmasi otomatis, dan pembersihan data kedaluwarsa
  run('DELETE FROM otp WHERE at<?', Date.now() - 2 * DAY); run('DELETE FROM sessions WHERE at<?', Date.now() - 30 * DAY);
  all("SELECT * FROM orders WHERE status='menunggu_bayar' AND created_at < ?", new Date(Date.now() - DAY).toISOString()).forEach((r) => tx(() => cancelUnpaid(orderOut(r))));
  all("SELECT * FROM orders WHERE status='dikirim'").map(orderOut).forEach((o) => {
    const at = [...o.history].reverse().find((h) => h.s === 'dikirim')?.at;
    if (at && Date.now() - Date.parse(at) > AUTO_CONFIRM_DAYS * DAY) tx(() => completeOrder(o, 'dikonfirmasi otomatis'));
  });
}

// ---------- voucher ----------
function voucherDiscount(code, userId, subtotal) {
  const v = get('SELECT * FROM vouchers WHERE code=?', str(code, 30).toUpperCase());
  if (!v || !v.active) throw fail(400, 'Kode voucher tidak valid');
  if (v.expires && v.expires < now()) throw fail(400, 'Voucher sudah kedaluwarsa');
  if (v.used >= v.quota) throw fail(400, 'Kuota voucher habis');
  if (get('SELECT 1 x FROM voucher_uses WHERE code=? AND user_id=?', v.code, userId)) throw fail(400, 'Voucher sudah pernah Anda pakai');
  if (subtotal < v.min_spend) throw fail(400, 'Minimal belanja ' + v.min_spend.toLocaleString('id-ID') + ' untuk voucher ini');
  let d = v.kind === 'percent' ? Math.round((subtotal * v.value) / 100) : v.value;
  if (v.max_discount) d = Math.min(d, v.max_discount);
  return { code: v.code, discount: Math.min(d, subtotal) };
}

// ---------- router ----------
const routes = [];
const route = (m, p, fn) => routes.push({ m, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });
const routeAsync = (m, p, fn) => { route(m, p, fn); routes[routes.length - 1].async = true; }; // handler async mengatur transaksi DB sendiri
const need = (c) => { if (!c.user) throw fail(401, 'Silakan masuk dulu'); return c.user; };
const needAdmin = (c) => { if (need(c).role !== 'admin') throw fail(403, 'Khusus admin'); };
const needSeller = (c) => { const u = need(c); if (u.store_status !== 'approved') throw fail(403, 'Toko belum terverifikasi'); return u; };

route('GET', '/api/health', () => ({ ok: true }));

// auth (dengan pembatas percobaan login)
const attempts = new Map();
function limited(key) {
  const t = Date.now(), list = (attempts.get(key) || []).filter((x) => t - x < 10 * 60 * 1000);
  attempts.set(key, list);
  return list.length >= 10 ? (() => { throw fail(429, 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.'); })() : list;
}
function session(u) {
  const token = crypto.randomBytes(24).toString('hex');
  run('INSERT INTO sessions(token,user_id,at) VALUES(?,?,?)', token, u.id, Date.now());
  return { token, user: userOut(u) };
}
route('POST', '/api/register', (c) => {
  const name = str(c.body.name, 80), email = str(c.body.email, 120).toLowerCase(), pw = String(c.body.password || '');
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) throw fail(400, 'Nama dan email wajib valid');
  if (pw.length < 8) throw fail(400, 'Kata sandi minimal 8 karakter');
  if (get('SELECT 1 x FROM users WHERE email=?', email)) throw fail(409, 'Email sudah terdaftar');
  const id = uid();
  run('INSERT INTO users(id,name,email,pw,phone) VALUES(?,?,?,?,?)', id, name, email, hashPw(pw), str(c.body.phone, 20));
  return session(userById(id));
});
route('POST', '/api/login', (c) => {
  const email = str(c.body.email, 120).toLowerCase(), key = c.ip + '|' + email, list = limited(key);
  const u = get('SELECT * FROM users WHERE email=?', email);
  if (!u || !checkPw(String(c.body.password || ''), u.pw)) { list.push(Date.now()); throw fail(401, 'Email atau kata sandi salah'); }
  attempts.delete(key);
  return session(u);
});
route('GET', '/api/me', (c) => userOut(need(c)));
route('POST', '/api/me', (c) => {
  const u = need(c), a = c.body.address;
  if (a) run('UPDATE users SET address=? WHERE id=?', js({ name: str(a.name, 80), phone: str(a.phone, 20), text: str(a.text, 300), postal: str(a.postal, 5) }), u.id);
  if (c.body.name) run('UPDATE users SET name=? WHERE id=?', str(c.body.name, 80), u.id);
  return userOut(userById(u.id));
});
route('GET', '/api/counts', (c) => {
  if (!c.user) return { cart: 0, notifs: 0, chats: 0 };
  return { cart: get('SELECT COALESCE(SUM(qty),0) v FROM cart WHERE user_id=?', c.user.id).v, notifs: get('SELECT COUNT(*) v FROM notifications WHERE user_id=? AND read=0', c.user.id).v, chats: get('SELECT COUNT(*) v FROM messages WHERE to_id=? AND read=0', c.user.id).v };
});

// katalog
route('GET', '/api/products', (c) => {
  const w = ["p.hidden=0", "p.stock>0", "u.store_status='approved'"], a = [];
  const q = str(c.query.q), cat = str(c.query.category), min = int(c.query.min), max = int(c.query.max);
  if (q) { w.push('(LOWER(p.name) LIKE ? OR LOWER(u.store_name) LIKE ?)'); a.push('%' + q.toLowerCase() + '%', '%' + q.toLowerCase() + '%'); }
  if (cat) { w.push('p.category=?'); a.push(cat); }
  if (min) { w.push('p.price>=?'); a.push(min); }
  if (max) { w.push('p.price<=?'); a.push(max); }
  const order = { murah: 'p.price ASC', mahal: 'p.price DESC' }[c.query.sort] || 'p.created_at DESC';
  return { categories: all("SELECT DISTINCT category v FROM products WHERE hidden=0 ORDER BY 1").map((r) => r.v), items: all(`${PSEL} WHERE ${w.join(' AND ')} ORDER BY ${order} LIMIT 200`, ...a).map(productOut) };
});
route('GET', '/api/products/:id', (c) => {
  const p = get(`${PSEL} WHERE p.id=?`, c.params.id);
  if (!p || p.hidden) throw fail(404, 'Produk tidak ditemukan');
  const reviews = all('SELECT r.*, u.name uname FROM reviews r JOIN users u ON u.id=r.user_id WHERE product_id=? ORDER BY at DESC', p.id)
    .map((r) => ({ id: r.id, rating: r.rating, text: r.text, at: r.at, userName: r.anon ? 'Anonim' : r.uname }));
  return { ...productOut(p), reviews };
});
route('GET', '/api/products/:id/image', (c) => {
  const p = get('SELECT image FROM products WHERE id=?', c.params.id);
  const m = p?.image && /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(p.image);
  if (!m) throw fail(404, 'Tidak ada foto');
  return { raw: Buffer.from(m[2], 'base64'), type: m[1] };
});
route('POST', '/api/products/:id/reviews', (c) => {
  const u = need(c), p = get('SELECT id FROM products WHERE id=?', c.params.id);
  if (!p) throw fail(404, 'Produk tidak ditemukan');
  const ok = all("SELECT items FROM orders WHERE buyer_id=? AND status='selesai'", u.id).some((o) => J(o.items).some((i) => i.productId === p.id));
  if (!ok) throw fail(403, 'Ulasan hanya untuk pembeli yang pesanannya selesai');
  if (get('SELECT 1 x FROM reviews WHERE product_id=? AND user_id=?', p.id, u.id)) throw fail(409, 'Anda sudah mengulas produk ini');
  run('INSERT INTO reviews(id,product_id,user_id,rating,text,anon,at) VALUES(?,?,?,?,?,?,?)', uid(), p.id, u.id, Math.min(5, Math.max(1, int(c.body.rating))), str(c.body.text, 500), c.body.anon ? 1 : 0, now());
  return { ok: true };
});

// keranjang, voucher, checkout
const cartView = (u) => all(`SELECT c.qty, ${PSEL.slice(7)} JOIN cart c ON c.product_id=p.id WHERE c.user_id=? AND p.hidden=0 ORDER BY c.rowid`, u.id)
  .map((r) => ({ productId: r.id, qty: r.qty, product: productOut(r) }));
const cartSubtotal = (u) => cartView(u).reduce((s, i) => s + i.qty * i.product.price, 0);
route('GET', '/api/cart', (c) => cartView(need(c)));
route('POST', '/api/cart', (c) => {
  const u = need(c), p = get('SELECT * FROM products WHERE id=? AND hidden=0', str(c.body.productId, 20));
  if (!p) throw fail(404, 'Produk tidak ditemukan');
  if (p.seller_id === u.id) throw fail(400, 'Tidak bisa membeli produk toko sendiri');
  const qty = Math.max(1, int(c.body.qty) || 1), cur = get('SELECT qty FROM cart WHERE user_id=? AND product_id=?', u.id, p.id)?.qty || 0;
  if (cur + qty > p.stock) throw fail(400, 'Stok tidak cukup');
  run('INSERT INTO cart(user_id,product_id,qty) VALUES(?,?,?) ON CONFLICT(user_id,product_id) DO UPDATE SET qty=excluded.qty', u.id, p.id, cur + qty);
  return cartView(u);
});
route('POST', '/api/cart/set', (c) => {
  const u = need(c), p = get('SELECT * FROM products WHERE id=?', str(c.body.productId, 20)), qty = int(c.body.qty);
  if (!p) throw fail(404, 'Produk tidak ditemukan');
  if (qty > p.stock) throw fail(400, 'Stok tidak cukup');
  if (qty > 0) run('INSERT INTO cart(user_id,product_id,qty) VALUES(?,?,?) ON CONFLICT(user_id,product_id) DO UPDATE SET qty=excluded.qty', u.id, p.id, qty);
  else run('DELETE FROM cart WHERE user_id=? AND product_id=?', u.id, p.id);
  return cartView(u);
});
route('GET', '/api/vouchers', () => all("SELECT code,kind,value,min_spend,max_discount FROM vouchers WHERE active=1 AND used<quota AND (expires IS NULL OR expires>?)", now()));
route('POST', '/api/vouchers/check', (c) => { const u = need(c); return voucherDiscount(c.body.code, u.id, cartSubtotal(u)); });
// ---- ongkir kurir ----
const SIM_SERVICES = [['jne', 'reg', 'JNE Reguler (simulasi)', 8000, 3000, '2 - 3 hari'], ['sicepat', 'reg', 'SiCepat Reguler (simulasi)', 9000, 3500, '2 - 4 hari'], ['jnt', 'ez', 'J&T EZ (simulasi)', 8500, 3000, '2 - 3 hari']];
const quoteCache = new Map();
async function quote(sellerId, dest, items) { // tarif per toko; items = [{ name, price, qty, weight(gram) }]
  const origin = userById(sellerId)?.store_postal || '';
  if (!/^\d{5}$/.test(dest)) throw fail(400, 'Kode pos tujuan harus 5 digit');
  if (!/^\d{5}$/.test(origin)) throw fail(400, 'Toko ini belum mengisi kode pos asal');
  if (!SHIP_MODE) {
    if (!SHIP_SIM_OK) throw fail(503, 'Ongkir belum dikonfigurasi. Hubungi admin.');
    const kg = Math.max(1, Math.ceil(items.reduce((s, i) => s + i.weight * i.qty, 0) / 1000));
    return SIM_SERVICES.map(([courier, service, name, base, per, etd]) => ({ code: courier + ':' + service, courier, service, name, price: base + per * (kg - 1), etd }));
  }
  const key = origin + '|' + dest + '|' + JSON.stringify(items.map((i) => [i.name, i.price, i.qty, i.weight])), hit = quoteCache.get(key);
  if (hit && Date.now() - hit.at < 300000) return hit.options;
  let r;
  try {
    r = await fetch(BS_BASE + '/v1/rates/couriers', { method: 'POST', headers: { Authorization: BS_KEY, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ origin_postal_code: Number(origin), destination_postal_code: Number(dest), couriers: BS_COURIERS, items: items.map((i) => ({ name: i.name.slice(0, 100), value: i.price, weight: i.weight, quantity: i.qty })) }) });
  } catch (e) { console.error('Biteship tidak terjangkau:', e.message); throw fail(502, 'Tidak bisa menghubungi layanan ongkir. Coba lagi.'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.success === false) { console.error('Biteship menolak:', r.status, JSON.stringify(d).slice(0, 300)); throw fail(400, 'Ongkir tidak tersedia untuk rute ini. Periksa kode pos tujuan.'); }
  const options = (d.pricing || []).filter((p) => Number.isFinite(p.price) && p.courier_code && p.courier_service_code)
    .map((p) => ({ code: p.courier_code + ':' + p.courier_service_code, courier: p.courier_code, service: p.courier_service_code, name: String(p.courier_name + ' ' + p.courier_service_name).trim(), price: Math.round(p.price), etd: p.duration || '' }))
    .sort((a, b) => a.price - b.price);
  if (!options.length) throw fail(400, 'Tidak ada kurir yang melayani rute ini.');
  if (quoteCache.size > 500) quoteCache.clear();
  quoteCache.set(key, { at: Date.now(), options });
  return options;
}
function cartBySeller(u) {
  const by = {};
  for (const l of cartView(u)) { const p = get('SELECT * FROM products WHERE id=?', l.productId); (by[p.seller_id] ||= []).push({ productId: p.id, name: p.name, price: p.price, qty: l.qty, weight: p.weight }); }
  return by;
}
routeAsync('POST', '/api/shipping/rates', async (c) => { // pilihan kurir per toko untuk keranjang ini
  const u = need(c), dest = str(c.body.postal, 5);
  return Promise.all(Object.entries(cartBySeller(u)).map(async ([sellerId, items]) => {
    const base = { sellerId, store: displayName(userById(sellerId)), weight: items.reduce((s, i) => s + i.weight * i.qty, 0) };
    try { return { ...base, options: await quote(sellerId, dest, items) }; } catch (e) { if (!e.status) throw e; return { ...base, error: e.message }; }
  }));
});
routeAsync('POST', '/api/checkout', async (c) => {
  const u = need(c), a = c.body.address;
  if (!a || !str(a.name) || !str(a.phone) || !str(a.text)) throw fail(400, 'Alamat pengiriman belum lengkap');
  const addr = { name: str(a.name, 80), phone: str(a.phone, 20), text: str(a.text, 300), postal: str(a.postal, 5) };
  if (!/^\d{5}$/.test(addr.postal)) throw fail(400, 'Kode pos (5 digit) wajib diisi');
  const by = cartBySeller(u);
  if (!Object.keys(by).length) throw fail(400, 'Keranjang kosong');
  const picks = c.body.shipping || {}, chosen = {};
  for (const [sellerId, items] of Object.entries(by)) { // tarif dihitung ulang di server, harga dari klien tidak dipercaya
    const opt = (await quote(sellerId, addr.postal, items)).find((x) => x.code === picks[sellerId]);
    if (!opt) throw fail(400, 'Pilih kurir untuk ' + displayName(userById(sellerId)));
    chosen[sellerId] = opt;
  }
  return tx(() => {
    run('UPDATE users SET address=? WHERE id=?', js(addr), u.id);
    const bySeller = cartBySeller(u);
    if (JSON.stringify(bySeller) !== JSON.stringify(by)) throw fail(409, 'Keranjang berubah. Hitung ulang ongkir lalu coba lagi.');
    for (const items of Object.values(bySeller)) for (const i of items) if (i.qty > get('SELECT stock FROM products WHERE id=?', i.productId).stock) throw fail(400, 'Stok ' + i.name + ' tidak cukup');
    const subs = Object.values(bySeller).map((its) => its.reduce((s, i) => s + i.price * i.qty, 0)), allSub = subs.reduce((x, y) => x + y, 0);
    let v = null, left = 0;
    if (c.body.voucher) { v = voucherDiscount(c.body.voucher, u.id, allSub); left = v.discount; }
    const entries = Object.entries(bySeller), created = [];
    entries.forEach(([sellerId, items], idx) => {
      items.forEach((i) => run('UPDATE products SET stock=stock-? WHERE id=?', i.qty, i.productId));
      const subtotal = subs[idx], disc = v ? (idx === entries.length - 1 ? left : Math.floor((v.discount * subtotal) / allSub)) : 0, ship = chosen[sellerId];
      left -= disc;
      const o = { id: uid().toUpperCase(), buyerId: u.id, sellerId, items: items.map(({ productId, name, price, qty }) => ({ productId, name, price, qty })), subtotal, shipping: ship.price, fee: SERVICE_FEE, discount: disc, total: subtotal + ship.price + SERVICE_FEE - disc, voucher: v?.code || null, status: 'menunggu_bayar', address: addr, shipment: { courier: ship.courier, service: ship.service, name: ship.name, price: ship.price, etd: ship.etd }, history: [{ s: 'menunggu_bayar', at: now() }], createdAt: now() };
      run('INSERT INTO orders(id,buyer_id,seller_id,items,subtotal,shipping,fee,discount,total,voucher,status,address,shipment,history,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', o.id, o.buyerId, o.sellerId, js(o.items), o.subtotal, o.shipping, o.fee, o.discount, o.total, o.voucher, o.status, js(o.address), js(o.shipment), js(o.history), o.createdAt);
      created.push(o);
    });
    if (v) { run('UPDATE vouchers SET used=used+1 WHERE code=?', v.code); run('INSERT INTO voucher_uses(code,user_id) VALUES(?,?)', v.code, u.id); }
    run('DELETE FROM cart WHERE user_id=?', u.id);
    return created;
  });
});

// pesanan
function mine(c, id, as) {
  const u = need(c), o = getOrder(id);
  if (!o || (as === 'buyer' ? o.buyerId : o.sellerId) !== u.id) throw fail(404, 'Pesanan tidak ditemukan');
  return o;
}
const completedAt = (o) => [...o.history].reverse().find((h) => h.s === 'selesai')?.at;
route('GET', '/api/orders', (c) => {
  const u = need(c), col = c.query.as === 'seller' ? 'seller_id' : 'buyer_id';
  return all(`SELECT * FROM orders WHERE ${col}=? ORDER BY created_at DESC LIMIT 200`, u.id).map(orderOut).map((o) => ({ ...orderView(o), canReturn: o.status === 'selesai' && !o.returnReq && !o.refund && completedAt(o) && Date.now() - Date.parse(completedAt(o)) < RETURN_DAYS * DAY }));
});
// ---- pembayaran: Midtrans Snap (atau simulasi di luar produksi) ----
route('GET', '/api/config', () => ({ demo: DEMO, otp: OTP_MODE || (OTP_DEV_OK ? 'uji' : 'nonaktif'), otpChannel: OTP_MODE ? OTP_CHANNEL : null, shipping: SHIP_MODE || (SHIP_SIM_OK ? 'simulasi' : 'nonaktif'), gateway: GATEWAY || (SIM_OK ? 'simulasi' : 'nonaktif'), clientKey: GATEWAY ? MT_CLIENT_KEY : null, snapJs: GATEWAY ? MT_SNAP_BASE + '/snap/snap.js' : null }));
function markPaid(o, payment) {
  o.payment = payment; setStatus(o, 'dibayar'); saveOrder(o);
  notify(o.sellerId, 'Pesanan baru dibayar', 'Pesanan #' + o.id + ' siap diproses.', '#/seller?tab=orders');
}
async function mt(url, opts = {}) {
  try {
    const r = await fetch(url, { ...opts, headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(MT_SERVER_KEY + ':').toString('base64') }, signal: AbortSignal.timeout(10000) });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  } catch (e) { console.error('Midtrans tidak terjangkau:', e.message); throw fail(502, 'Tidak bisa menghubungi payment gateway. Coba lagi.'); }
}
const FAILED = ['deny', 'cancel', 'expire', 'failure'];
function applyPayment(d) { // dari webhook atau cek status; idempoten per pesanan
  const mid = str(d.order_id, 60), oid = mid.slice(0, mid.lastIndexOf('-')), o = oid && getOrder(oid);
  if (!o || o.payment?.provider !== 'midtrans') throw fail(404, 'Pesanan tidak dikenal');
  if (Number(d.gross_amount) !== o.total) throw fail(400, 'Nominal tidak sesuai');
  const paid = String(d.status_code) === '200' && (d.transaction_status === 'settlement' || (d.transaction_status === 'capture' && d.fraud_status === 'accept'));
  if (paid) {
    if (o.status === 'menunggu_bayar') markPaid(o, { ...o.payment, ref: mid, method: str(d.payment_type, 30), transactionId: str(d.transaction_id, 60), paidAt: now(), lastStatus: d.transaction_status });
    else if (o.status === 'dibatalkan' && !o.payment.lateNotified) { // uang masuk setelah pesanan batal: perlu refund manual
      o.payment.lateNotified = true; saveOrder(o);
      notifyAdmins('Pembayaran masuk untuk pesanan dibatalkan', 'Pesanan #' + o.id + ' (' + o.total.toLocaleString('id-ID') + '). Refund lewat dashboard Midtrans.', '#/admin?tab=disputes');
    }
  } else if (o.status === 'menunggu_bayar' && mid === o.payment.ref) { o.payment.lastStatus = str(d.transaction_status, 20); saveOrder(o); }
  return orderView(getOrder(o.id));
}
async function checkMidtrans(o) { // tanya status tiap percobaan pembayaran, dari yang terbaru
  for (let n = o.payment.attempt || 1; n >= 1; n--) {
    const r = await mt(`${MT_API_BASE}/v2/${encodeURIComponent(o.id + '-' + n)}/status`);
    if (r.status === 200) { tx(() => applyPayment(r.data)); if (getOrder(o.id).status !== 'menunggu_bayar') return; }
  }
}
routeAsync('POST', '/api/orders/:id/pay', async (c) => {
  const o = mine(c, c.params.id, 'buyer');
  if (o.status !== 'menunggu_bayar') throw fail(400, 'Pesanan tidak menunggu pembayaran');
  if (!GATEWAY) {
    if (!SIM_OK) throw fail(503, 'Pembayaran belum dikonfigurasi. Hubungi admin.');
    return tx(() => { markPaid(o, { method: str(c.body.method, 30) || 'VA', ref: 'SIM-' + uid(), at: now() }); return orderView(o); });
  }
  let p = o.payment;
  const reusable = p?.provider === 'midtrans' && p.token && !FAILED.includes(p.lastStatus) && Date.now() - Date.parse(p.at) < 20 * 3600e3;
  if (!reusable) {
    const attempt = (p?.attempt || 0) + 1, ref = o.id + '-' + attempt, buyer = userById(o.buyerId);
    const r = await mt(MT_SNAP_BASE + '/snap/v1/transactions', { method: 'POST', body: JSON.stringify({ transaction_details: { order_id: ref, gross_amount: o.total }, customer_details: { first_name: buyer.name.slice(0, 50), email: buyer.email, ...(buyer.phone ? { phone: buyer.phone } : {}) } }) });
    if (r.status !== 201 || !r.data.token) { console.error('Midtrans menolak:', r.status, JSON.stringify(r.data).slice(0, 300)); throw fail(502, 'Gagal membuat pembayaran. Coba lagi.'); }
    p = { provider: 'midtrans', attempt, ref, token: r.data.token, redirectUrl: r.data.redirect_url, at: now() };
    tx(() => { const cur = getOrder(o.id); if (cur.status === 'menunggu_bayar') { cur.payment = p; saveOrder(cur); } });
  }
  return { gateway: 'midtrans', token: p.token, redirectUrl: p.redirectUrl };
});
routeAsync('POST', '/api/orders/:id/pay/sync', async (c) => { // dipanggil setelah popup Snap, karena webhook bisa terlambat
  const o = mine(c, c.params.id, 'buyer');
  if (GATEWAY && o.status === 'menunggu_bayar' && o.payment?.provider === 'midtrans') await checkMidtrans(o);
  return orderView(getOrder(o.id));
});
route('POST', '/api/payments/midtrans/notify', (c) => { // webhook: URL ini diisi di dashboard Midtrans
  if (!GATEWAY) throw fail(503, 'Gateway tidak aktif');
  const d = c.body, sig = crypto.createHash('sha512').update(String(d.order_id) + String(d.status_code) + String(d.gross_amount) + MT_SERVER_KEY).digest('hex');
  const given = Buffer.from(String(d.signature_key || '')), want = Buffer.from(sig);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw fail(403, 'Tanda tangan tidak valid');
  try { applyPayment(d); } catch (e) { if (e.status !== 404) throw e; } // pesanan tidak dikenal: abaikan agar tidak diulang terus
  return { ok: true };
});
route('POST', '/api/orders/:id/cancel', (c) => {
  const o = mine(c, c.params.id, 'buyer');
  if (o.status !== 'menunggu_bayar') throw fail(400, 'Hanya pesanan belum bayar yang bisa dibatalkan');
  restock(o); setStatus(o, 'dibatalkan'); saveOrder(o); return orderView(o);
});
route('POST', '/api/orders/:id/ship', (c) => {
  const o = mine(c, c.params.id, 'seller');
  if (o.status !== 'dibayar') throw fail(400, 'Pesanan belum dibayar');
  let resi = str(c.body.resi, 40).toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (SHIP_MODE && resi.length < 6) throw fail(400, 'Nomor resi dari kurir wajib diisi (min. 6 karakter)');
  if (!SHIP_MODE) resi = resi || 'PSK' + uid().toUpperCase(); // simulasi: resi dibuat otomatis
  o.shipment = { ...(o.shipment || { courier: str(c.body.courier, 20) || 'jne' }), resi };
  setStatus(o, 'dikirim'); saveOrder(o);
  notify(o.buyerId, 'Pesanan dikirim', '#' + o.id + ' dikirim via ' + (o.shipment.name || o.shipment.courier) + ', resi ' + resi + '.', '#/orders');
  return orderView(o);
});
route('POST', '/api/orders/:id/confirm', (c) => {
  const o = mine(c, c.params.id, 'buyer');
  if (o.status !== 'dikirim') throw fail(400, 'Pesanan belum dikirim');
  completeOrder(o); return orderView(o);
});
route('POST', '/api/orders/:id/dispute', (c) => {
  const o = mine(c, c.params.id, 'buyer'), reason = str(c.body.reason, 300);
  if (o.status !== 'dikirim') throw fail(400, 'Komplain hanya untuk pesanan yang sedang dikirim');
  if (!reason) throw fail(400, 'Alasan komplain wajib diisi');
  o.dispute = { reason, at: now() }; setStatus(o, 'sengketa'); saveOrder(o);
  notify(o.sellerId, 'Komplain pembeli', 'Pesanan #' + o.id + ' dikomplain. Admin akan menengahi.', '#/seller?tab=orders');
  notifyAdmins('Sengketa baru', 'Pesanan #' + o.id + ': ' + reason, '#/admin?tab=disputes');
  return orderView(o);
});
// retur (pesanan selesai, maksimal 7 hari)
route('POST', '/api/orders/:id/return', (c) => {
  const o = mine(c, c.params.id, 'buyer'), reason = str(c.body.reason, 300);
  if (o.status !== 'selesai' || o.returnReq || o.refund) throw fail(400, 'Pesanan ini tidak bisa diretur');
  if (!completedAt(o) || Date.now() - Date.parse(completedAt(o)) > RETURN_DAYS * DAY) throw fail(400, 'Batas retur ' + RETURN_DAYS + ' hari sudah lewat');
  if (!reason) throw fail(400, 'Alasan retur wajib diisi');
  o.returnReq = { status: 'diminta', reason, at: now() }; saveOrder(o);
  notify(o.sellerId, 'Permintaan retur', 'Pesanan #' + o.id + ': ' + reason, '#/seller?tab=orders');
  return orderView(o);
});
route('POST', '/api/orders/:id/return/decide', (c) => {
  const o = mine(c, c.params.id, 'seller');
  if (o.returnReq?.status !== 'diminta') throw fail(400, 'Tidak ada permintaan retur');
  if (c.body.approve) {
    ledgerAdd(o.sellerId, o.id, 'retur', -o.subtotal); ledgerAdd(o.sellerId, o.id, 'komisi dikembalikan', Math.round(o.subtotal * COMMISSION));
    restock(o); o.refund = o.subtotal; o.returnReq = { ...o.returnReq, status: 'selesai', decidedAt: now() }; refundNote(o, o.subtotal);
    notify(o.buyerId, 'Retur disetujui', 'Refund ' + o.subtotal.toLocaleString('id-ID') + ' untuk pesanan #' + o.id + ' diproses.', '#/orders');
  } else {
    o.returnReq = { ...o.returnReq, status: 'ditolak', note: str(c.body.note, 200), decidedAt: now() };
    notify(o.buyerId, 'Retur ditolak', 'Retur pesanan #' + o.id + ' ditolak penjual.' + (o.returnReq.note ? ' Alasan: ' + o.returnReq.note : ''), '#/orders');
  }
  saveOrder(o); return orderView(o);
});

// chat
const chatName = (id) => displayName(userById(id));
route('GET', '/api/chats', (c) => {
  const u = need(c);
  return all(`SELECT CASE WHEN from_id=? THEN to_id ELSE from_id END other, MAX(id) lastId, SUM(CASE WHEN to_id=? AND read=0 THEN 1 ELSE 0 END) unread FROM messages WHERE from_id=? OR to_id=? GROUP BY other ORDER BY lastId DESC`, u.id, u.id, u.id, u.id)
    .map((r) => ({ userId: r.other, name: chatName(r.other), unread: r.unread, last: get('SELECT text, at FROM messages WHERE id=?', r.lastId) }));
});
route('GET', '/api/chats/:id', (c) => {
  const u = need(c), other = userById(c.params.id);
  if (!other) throw fail(404, 'Pengguna tidak ditemukan');
  run('UPDATE messages SET read=1 WHERE to_id=? AND from_id=?', u.id, other.id);
  run("UPDATE notifications SET read=1 WHERE user_id=? AND kind='chat' AND link=?", u.id, '#/chat/' + other.id);
  return { name: chatName(other.id), messages: all('SELECT id, from_id fromId, text, at FROM messages WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?) ORDER BY id LIMIT 300', u.id, other.id, other.id, u.id) };
});
route('POST', '/api/chats/:id', (c) => {
  const u = need(c), other = userById(c.params.id), text = str(c.body.text, 1000);
  if (!other || other.id === u.id) throw fail(400, 'Penerima tidak valid');
  if (!text) throw fail(400, 'Pesan kosong');
  run('INSERT INTO messages(from_id,to_id,text,at) VALUES(?,?,?,?)', u.id, other.id, text, now());
  notify(other.id, 'Pesan baru dari ' + chatName(u.id), text.slice(0, 80), '#/chat/' + u.id, 'chat');
  return { ok: true };
});

// notifikasi
route('GET', '/api/notifications', (c) => all('SELECT id,title,body,link,read,at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100', need(c).id));
route('POST', '/api/notifications/read', (c) => { run('UPDATE notifications SET read=1 WHERE user_id=?', need(c).id); return { ok: true }; });

// OTP nomor HP: verifikasi nomor (verify_phone) dan konfirmasi penarikan dana (withdraw)
function normPhone(v) { // 08xx / 628xx / +628xx -> +628xx (nomor seluler Indonesia)
  let s = String(v || '').replace(/[\s().-]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('0')) s = '62' + s.slice(1);
  s = '+' + s;
  return /^\+628\d{8,11}$/.test(s) ? s : null;
}
const maskPhone = (p) => p.slice(0, 5) + '*'.repeat(Math.max(0, p.length - 8)) + p.slice(-3);
const hashCode = (code, salt) => crypto.createHash('sha256').update(salt + ':' + code).digest('hex');
async function twilio(path, params) {
  try {
    const r = await fetch(`${TW_BASE}/v2/Services/${TW_VERIFY}/${path}`, { method: 'POST', signal: AbortSignal.timeout(10000), body: new URLSearchParams(params),
      headers: { Authorization: 'Basic ' + Buffer.from(TW_USER + ':' + TW_PASS).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' } });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  } catch (e) { console.error('Twilio tidak terjangkau:', e.message); throw fail(502, 'Tidak bisa menghubungi layanan OTP. Coba lagi.'); }
}
routeAsync('POST', '/api/otp/send', async (c) => {
  const u = need(c), purpose = c.body.purpose;
  if (!['verify_phone', 'withdraw'].includes(purpose)) throw fail(400, 'Tujuan OTP tidak valid');
  if (!OTP_MODE && !OTP_DEV_OK) throw fail(503, 'Verifikasi OTP belum dikonfigurasi. Hubungi admin.');
  let phone;
  if (purpose === 'verify_phone') {
    phone = normPhone(c.body.phone);
    if (!phone) throw fail(400, 'Nomor HP tidak valid. Contoh: 081234567890');
    if (get('SELECT 1 x FROM users WHERE phone=? AND phone_verified=1 AND id<>?', phone, u.id)) throw fail(409, 'Nomor ini sudah terdaftar di akun lain');
  } else {
    if (!u.phone_verified) throw fail(400, 'Verifikasi nomor HP Anda dulu di halaman Akun');
    phone = u.phone;
  }
  const t = Date.now(), last = get('SELECT at FROM otp WHERE user_id=? ORDER BY id DESC LIMIT 1', u.id);
  if (last && t - last.at < 30000) throw fail(429, 'Tunggu 30 detik sebelum meminta kode lagi');
  if (get('SELECT COUNT(*) n FROM otp WHERE user_id=? AND at>?', u.id, t - 3600e3).n >= 5) throw fail(429, 'Terlalu banyak permintaan kode. Coba lagi dalam 1 jam.');
  if (get('SELECT COUNT(*) n FROM otp WHERE phone=? AND at>?', phone, t - 3600e3).n >= 5) throw fail(429, 'Terlalu banyak kode dikirim ke nomor ini. Coba lagi nanti.'); // cegah spam ke nomor orang lain
  let code = null;
  if (OTP_MODE) {
    const r = await twilio('Verifications', { To: phone, Channel: OTP_CHANNEL });
    if (r.status === 429) throw fail(429, 'Terlalu banyak permintaan kode. Coba lagi beberapa menit lagi.');
    if (r.status < 200 || r.status > 299) { console.error('Twilio menolak:', r.status, JSON.stringify(r.data).slice(0, 300)); throw fail(502, 'Gagal mengirim kode. Pastikan nomor benar lalu coba lagi.'); }
  } else { code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); console.log(`[OTP uji] ${phone}: ${code}`); }
  const salt = uid();
  tx(() => {
    run('UPDATE otp SET used=1 WHERE user_id=? AND used=0', u.id); // kode lama tidak berlaku lagi
    run('INSERT INTO otp(user_id,phone,purpose,code_hash,salt,expires,at) VALUES(?,?,?,?,?,?,?)', u.id, phone, purpose, code ? hashCode(code, salt) : null, salt, t + 10 * 60e3, t);
  });
  return { ok: true, channel: OTP_MODE ? OTP_CHANNEL : 'uji', phone: maskPhone(phone), ...(code ? { devCode: code } : {}) };
});
routeAsync('POST', '/api/otp/verify', async (c) => {
  const u = need(c), purpose = c.body.purpose, code = String(c.body.code || '').trim();
  if (!/^\d{4,10}$/.test(code)) throw fail(400, 'Kode harus berupa angka');
  const row = get('SELECT * FROM otp WHERE user_id=? AND purpose=? AND used=0 ORDER BY id DESC LIMIT 1', u.id, purpose);
  if (!row || row.expires < Date.now()) throw fail(400, 'Kode kedaluwarsa atau belum diminta. Minta kode baru.');
  if (row.attempts >= 5) throw fail(429, 'Terlalu banyak percobaan. Minta kode baru.');
  run('UPDATE otp SET attempts=attempts+1 WHERE id=?', row.id); // dihitung sebelum dicek agar permintaan paralel tidak melewati batas
  let ok = false;
  if (OTP_MODE) {
    const r = await twilio('VerificationCheck', { To: row.phone, Code: code });
    if (r.status === 404) { run('UPDATE otp SET used=1 WHERE id=?', row.id); throw fail(400, 'Kode kedaluwarsa. Minta kode baru.'); } // Twilio menghapus verifikasi yang kedaluwarsa/sudah dipakai
    if (r.status === 429) throw fail(429, 'Terlalu banyak percobaan. Minta kode baru.');
    if (r.status < 200 || r.status > 299) { console.error('Twilio cek gagal:', r.status, JSON.stringify(r.data).slice(0, 300)); throw fail(502, 'Gagal memeriksa kode. Coba lagi.'); }
    ok = r.data.status === 'approved';
  } else ok = !!row.code_hash && crypto.timingSafeEqual(Buffer.from(hashCode(code, row.salt)), Buffer.from(row.code_hash));
  if (!ok) throw fail(400, 'Kode salah. Sisa percobaan: ' + Math.max(0, 4 - row.attempts));
  return tx(() => {
    run('UPDATE otp SET used=1 WHERE id=?', row.id);
    if (purpose === 'verify_phone') {
      if (get('SELECT 1 x FROM users WHERE phone=? AND phone_verified=1 AND id<>?', row.phone, u.id)) throw fail(409, 'Nomor ini sudah terdaftar di akun lain');
      run('UPDATE users SET phone=?, phone_verified=1 WHERE id=?', row.phone, u.id);
    } else run('UPDATE sessions SET step_up=? WHERE token=?', Date.now() + 10 * 60e3, c.token); // izin penarikan berlaku 10 menit, sekali pakai
    return { ok: true, user: userOut(userById(u.id)) };
  });
});

// penjual
route('POST', '/api/seller/open', (c) => {
  const u = need(c), name = str(c.body.storeName, 60);
  if (!name) throw fail(400, 'Nama toko wajib diisi');
  if (u.store_name) throw fail(409, 'Anda sudah mengajukan toko');
  if (!u.phone_verified) throw fail(403, 'Verifikasi nomor HP dulu di halaman Akun sebelum membuka toko');
  const postal = str(c.body.postal, 5);
  if (!/^\d{5}$/.test(postal)) throw fail(400, 'Kode pos toko (5 digit) wajib diisi untuk ongkir');
  run("UPDATE users SET store_name=?, store_status='pending', store_ktp=?, store_bank=?, store_at=?, store_postal=? WHERE id=?", name, str(c.body.ktp, 30), str(c.body.bank, 80), now(), postal, u.id);
  notifyAdmins('Pengajuan toko baru', name, '#/admin?tab=stores');
  return userOut(userById(u.id));
});
route('GET', '/api/seller/summary', (c) => {
  const u = need(c);
  if (!u.store_name) throw fail(403, 'Belum punya toko');
  return { store: userOut(u).store, stepUp: get('SELECT step_up v FROM sessions WHERE token=?', c.token)?.v || 0, available: balance(u.id), held: held(u.id), ledger: all('SELECT id,order_id orderId,type,amount,at FROM ledger WHERE user_id=? ORDER BY at DESC, rowid DESC LIMIT 30', u.id) };
});
route('POST', '/api/seller/settings', (c) => { // kode pos asal pengiriman toko
  const u = need(c), postal = str(c.body.postal, 5);
  if (!u.store_name) throw fail(403, 'Belum punya toko');
  if (!/^\d{5}$/.test(postal)) throw fail(400, 'Kode pos harus 5 digit');
  run('UPDATE users SET store_postal=? WHERE id=?', postal, u.id);
  return userOut(userById(u.id));
});
route('GET', '/api/seller/products', (c) => all(`${PSEL} WHERE p.seller_id=? ORDER BY p.created_at DESC`, needSeller(c).id).map(productOut));
route('POST', '/api/seller/products', (c) => {
  const u = needSeller(c), name = str(c.body.name, 100), price = int(c.body.price);
  if (!name || price < 100) throw fail(400, 'Nama dan harga (min. Rp100) wajib diisi');
  let image = null;
  if (c.body.image) {
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(c.body.image) || c.body.image.length > 600000) throw fail(400, 'Foto tidak valid atau terlalu besar');
    image = c.body.image;
  }
  const id = uid();
  const weight = Math.min(50000, Math.max(1, int(c.body.weight) || 500)); // gram
  run('INSERT INTO products(id,seller_id,name,price,stock,category,desc,image,weight,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)', id, u.id, name, price, int(c.body.stock), str(c.body.category, 30) || 'Lainnya', str(c.body.desc, 1000), image, weight, now());
  return productOut(get(`${PSEL} WHERE p.id=?`, id));
});
route('POST', '/api/seller/withdraw', (c) => {
  const u = needSeller(c), amt = int(c.body.amount);
  if (!u.phone_verified || (get('SELECT step_up v FROM sessions WHERE token=?', c.token)?.v || 0) < Date.now()) throw fail(403, 'Verifikasi OTP dulu untuk menarik dana');
  run('UPDATE sessions SET step_up=0 WHERE token=?', c.token); // satu OTP untuk satu penarikan (dibatalkan otomatis bila penarikan gagal)
  if (amt < 10000) throw fail(400, 'Minimal penarikan Rp10.000');
  if (amt > balance(u.id)) throw fail(400, 'Saldo tidak cukup');
  ledgerAdd(u.id, null, 'penarikan', -amt);
  return { available: balance(u.id) };
});

// admin
route('GET', '/api/admin/overview', (c) => {
  needAdmin(c);
  return {
    stores: all('SELECT id userId, name owner, email, store_name name, store_status status, store_ktp ktp, store_bank bank FROM users WHERE store_name IS NOT NULL ORDER BY store_at DESC'),
    disputes: all("SELECT * FROM orders WHERE status='sengketa'").map(orderOut).map(orderView),
    products: all(`${PSEL} ORDER BY p.created_at DESC LIMIT 300`).map(productOut),
    vouchers: all('SELECT * FROM vouchers ORDER BY code'),
  };
});
route('POST', '/api/admin/stores/:id', (c) => {
  needAdmin(c); const u = userById(c.params.id);
  if (!u?.store_name) throw fail(404, 'Toko tidak ditemukan');
  if (!['approved', 'rejected'].includes(c.body.status)) throw fail(400, 'Status tidak valid');
  run('UPDATE users SET store_status=? WHERE id=?', c.body.status, u.id);
  notify(u.id, c.body.status === 'approved' ? 'Toko disetujui' : 'Toko ditolak', c.body.status === 'approved' ? 'Anda sudah bisa menambah produk.' : 'Pengajuan toko ditolak. Hubungi admin.', '#/account');
  return { ok: true };
});
route('POST', '/api/admin/products/:id/hide', (c) => {
  needAdmin(c);
  if (!get('SELECT 1 x FROM products WHERE id=?', c.params.id)) throw fail(404, 'Produk tidak ditemukan');
  run('UPDATE products SET hidden=? WHERE id=?', c.body.hidden ? 1 : 0, c.params.id); return { ok: true };
});
route('POST', '/api/admin/vouchers', (c) => {
  needAdmin(c);
  const code = str(c.body.code, 30).toUpperCase().replace(/[^A-Z0-9]/g, ''), kind = c.body.kind === 'fixed' ? 'fixed' : 'percent', value = int(c.body.value);
  if (code.length < 3 || value < 1 || (kind === 'percent' && value > 100)) throw fail(400, 'Kode (min. 3 huruf/angka) dan nilai wajib valid');
  if (get('SELECT 1 x FROM vouchers WHERE code=?', code)) throw fail(409, 'Kode sudah ada');
  run('INSERT INTO vouchers(code,kind,value,min_spend,max_discount,quota,expires) VALUES(?,?,?,?,?,?,?)', code, kind, value, int(c.body.min), int(c.body.max) || null, int(c.body.quota) || 100, c.body.expires ? new Date(c.body.expires).toISOString() : null);
  return { ok: true };
});
route('POST', '/api/admin/vouchers/:code/toggle', (c) => { needAdmin(c); run('UPDATE vouchers SET active=1-active WHERE code=?', c.params.code); return { ok: true }; });
route('POST', '/api/admin/disputes/:id', (c) => { // action: refund | partial | release
  needAdmin(c); const o = getOrder(c.params.id);
  if (!o || o.status !== 'sengketa') throw fail(404, 'Sengketa tidak ditemukan');
  const a = c.body.action;
  if (a === 'refund') { restock(o); o.refund = o.subtotal; setStatus(o, 'refund'); saveOrder(o); refundNote(o, o.subtotal); }
  else if (a === 'partial') {
    const amt = int(c.body.amount);
    if (amt <= 0 || amt >= o.subtotal) throw fail(400, 'Nominal refund harus di antara 0 dan nilai barang');
    o.refund = amt; credit(o, amt); setStatus(o, 'selesai', { note: 'refund sebagian' }); saveOrder(o); refundNote(o, amt);
  } else if (a === 'release') completeOrder(o, 'dana dilepas ke penjual');
  else throw fail(400, 'Aksi tidak valid');
  const msg = 'Sengketa pesanan #' + o.id + ' selesai: ' + { refund: 'refund penuh', partial: 'refund sebagian', release: 'dana dilepas ke penjual' }[a] + '.';
  notify(o.buyerId, 'Sengketa diputuskan', msg, '#/orders'); notify(o.sellerId, 'Sengketa diputuskan', msg, '#/seller?tab=orders');
  return orderView(o);
});

// ---------- server ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline' https://*.midtrans.com; script-src 'self' https://*.midtrans.com; connect-src 'self' https://*.midtrans.com; frame-src https://*.midtrans.com" };
function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = path.join(PUB, path.normalize(p));
  if (!file.startsWith(PUB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, HEADERS); return res.end('Not found'); }
  res.writeHead(200, { ...HEADERS, 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res);
  const send = (code, data) => { res.writeHead(code, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
  let raw = '', big = false;
  req.on('data', (d) => { raw += d; if (raw.length > 1.5e6) { big = true; req.destroy(); } });
  req.on('end', async () => {
    try {
      if (big) throw fail(413, 'Data terlalu besar');
      const r = routes.find((x) => x.m === req.method && x.re.test(url.pathname));
      if (!r) throw fail(404, 'Endpoint tidak ada');
      const tok = (req.headers.authorization || '').replace('Bearer ', '');
      const user = tok ? get('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.at>?', tok, Date.now() - 30 * DAY) : null;
      const ip = process.env.TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress : req.socket.remoteAddress;
      const ctx = { ip, query: Object.fromEntries(url.searchParams), params: url.pathname.match(r.re).groups || {}, body: raw ? JSON.parse(raw) : {}, user, token: tok };
      const out = r.async ? await r.fn(ctx) : req.method === 'GET' ? r.fn(ctx) : tx(() => r.fn(ctx));
      if (out?.raw) { res.writeHead(200, { ...HEADERS, 'Content-Type': out.type, 'Cache-Control': 'public, max-age=300' }); return res.end(out.raw); }
      send(200, out);
    } catch (e) {
      const known = e.status || e instanceof SyntaxError;
      send(e.status || (e instanceof SyntaxError ? 400 : 500), { error: e.status ? e.message : e instanceof SyntaxError ? 'JSON tidak valid' : 'Kesalahan server' });
      if (!known) console.error(e);
    }
  });
});
if (require.main === module) {
  const reconcile = async () => { // cadangan webhook: tanya status pesanan yang masih menunggu bayar
    if (!GATEWAY) return;
    for (const r of all("SELECT * FROM orders WHERE status='menunggu_bayar' AND payment LIKE '%midtrans%' ORDER BY created_at DESC LIMIT 20")) await checkMidtrans(orderOut(r)).catch(() => {});
  };
  sweep(); setInterval(() => { sweep(); reconcile(); }, 60000).unref();
  server.listen(PORT, () => console.log('Pasarku jalan di http://localhost:' + PORT + ' (database: ' + DB_FILE + ')'));
}
module.exports = server;
module.exports.sweep = sweep;
module.exports.gateway = GATEWAY;
