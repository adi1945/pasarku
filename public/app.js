// Pasarku: antarmuka web (vanilla JS, hash router).
const $ = (s) => document.querySelector(s);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rp = (n) => 'Rp' + Number(n).toLocaleString('id-ID');
const when = (t) => new Date(t).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
const STATUS = { menunggu_bayar: ['Menunggu pembayaran', 'warn'], dibayar: ['Dibayar, dana ditahan', 'ok'], dikirim: ['Dikirim', 'ok'], selesai: ['Selesai', 'ok'], sengketa: ['Sengketa', 'warn'], refund: ['Dikembalikan', ''], dibatalkan: ['Dibatalkan', ''] };
const RET = { diminta: ['Retur diminta', 'warn'], ditolak: ['Retur ditolak', ''], selesai: ['Retur selesai, dana dikembalikan', 'ok'] };
const badge = (s) => `<span class="status ${STATUS[s]?.[1] || ''}">${esc(STATUS[s]?.[0] || s)}</span>`;
const storeBadge = (s) => `<span class="status ${s === 'approved' ? 'ok' : 'warn'}">${s === 'approved' ? 'Terverifikasi' : s === 'pending' ? 'Menunggu verifikasi' : 'Ditolak'}</span>`;
let token = localStorage.getItem('token') || '';
let me = null;
let timers = [];
let config = { gateway: 'simulasi' }; // dari /api/config: 'midtrans' | 'simulasi' | 'nonaktif'
function loadSnap() { // memuat snap.js Midtrans sekali saja
  if (window.snap) return Promise.resolve();
  return new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = config.snapJs; s.dataset.clientKey = config.clientKey;
    s.onload = ok; s.onerror = () => no(new Error('Gagal memuat halaman pembayaran'));
    document.head.appendChild(s);
  });
}
async function afterSnap(id, msg) { await api(`/orders/${id}/pay/sync`, {}).catch(() => {}); if (msg) toast(msg); render(); }
let photo = ''; // foto produk yang dipilih penjual (data URL)

// gambar produk: foto asli kalau ada, kalau tidak tile berwarna dari kategori
const hue = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
function pic(p, cls = '') {
  const h = hue(p.category);
  const inner = p.image ? `<img src="/api/products/${p.id}/image" alt="${esc(p.name)}" loading="lazy">` : esc((p.category || '?')[0].toUpperCase());
  return `<div class="ph ${cls}" style="background:linear-gradient(135deg,hsl(${h} 45% 38%),hsl(${(h + 40) % 360} 55% 52%))">${inner}</div>`;
}

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3000); }
async function api(path, body, method) {
  const r = await fetch('/api' + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Terjadi kesalahan');
  return d;
}
async function loadMe() { me = token ? await api('/me').catch(() => { token = ''; localStorage.removeItem('token'); return null; }) : null; }
async function counts() {
  const c = me ? await api('/counts').catch(() => ({})) : {};
  [['#cartCount', c.cart], ['#chatCount', c.chats], ['#notifCount', c.notifs]].forEach(([s, n]) => { const b = $(s); b.hidden = !n; b.textContent = n || ''; });
}
const needLogin = () => `<div class="box"><b>Silakan masuk dulu</b><p class="mute">Masuk atau daftar untuk melanjutkan.</p><a class="btn" href="#/account">Masuk / Daftar</a></div>`;
const initial = (n) => esc((n || '?')[0].toUpperCase());

// ---------- OTP nomor HP ----------
let otp = { purpose: null, phone: '', masked: '', dev: '' }; // status pengiriman kode yang sedang berjalan
function otpBox(purpose, title, needPhone) {
  const sent = otp.purpose === purpose, off = config.otp === 'nonaktif';
  const note = off ? '<p class="error">Verifikasi OTP belum tersedia. Hubungi admin.</p>'
    : config.otp === 'uji' ? '<p class="note">Mode uji: kode tidak dikirim lewat SMS, tetapi ditampilkan di bawah setelah Anda menekan Kirim kode.</p>'
    : `<p class="mute">Kode dikirim lewat ${config.otpChannel === 'whatsapp' ? 'WhatsApp' : 'SMS'}.</p>`;
  return `<div class="box" data-otp="${purpose}"><b>${esc(title)}</b>${note}
  ${needPhone ? `<label for="otpPhone-${purpose}">Nomor HP</label><input id="otpPhone-${purpose}" inputmode="tel" placeholder="08xxxxxxxxxx" value="${esc(otp.phone)}" autocomplete="tel">` : ''}
  <div class="row" style="margin-top:10px"><button type="button" class="btn alt" data-act="otpsend" data-purpose="${purpose}" ${off ? 'disabled' : ''}>${sent ? 'Kirim ulang kode' : 'Kirim kode'}</button></div>
  ${sent ? `<p class="note">Kode dikirim ke ${esc(otp.masked)}. Berlaku 10 menit.${config.otp === 'uji' && otp.dev ? ` <b>Kode uji: ${esc(otp.dev)}</b>` : ''}</p>
  <label for="otpCode-${purpose}">Kode OTP</label><div class="row"><input id="otpCode-${purpose}" inputmode="numeric" maxlength="10" autocomplete="one-time-code" placeholder="6 digit" style="flex:1;min-width:120px"><button type="button" class="btn" data-act="otpverify" data-purpose="${purpose}">Verifikasi</button></div>` : ''}</div>`;
}

// ---------- views ----------
const views = {};
views.home = async (q) => {
  const d = await api('/products?' + new URLSearchParams(q));
  $('#q').value = q.q || '';
  const chip = (label, val) => `<button class="chip ${(q.category || '') === val ? 'on' : ''}" data-act="cat" data-v="${esc(val)}">${esc(label)}</button>`;
  const vouchers = !q.q && !q.category ? await api('/vouchers').catch(() => []) : [];
  const hero = !q.q && !q.category ? `<section class="hero"><h1>Belanja aman, dana ditahan sampai barang diterima</h1><p>Produk dari toko terverifikasi. Retur 7 hari setelah pesanan selesai.</p>${vouchers.map((v) => `<span class="vch">${esc(v.code)}: ${v.kind === 'percent' ? v.value + '%' : rp(v.value)}${v.min_spend ? ' (min. ' + rp(v.min_spend) + ')' : ''}</span>`).join('')}</section>` : '';
  return `${hero}<h1>${q.q ? 'Hasil untuk "' + esc(q.q) + '"' : 'Terlaris minggu ini'}</h1>
  <div class="chips">${chip('Semua', '')}${d.categories.map((c) => chip(c, c)).join('')}</div>
  <form class="filters" data-form="filter">
    <select name="sort" aria-label="Urutkan"><option value="">Terbaru</option><option value="murah" ${q.sort === 'murah' ? 'selected' : ''}>Termurah</option><option value="mahal" ${q.sort === 'mahal' ? 'selected' : ''}>Termahal</option></select>
    <input name="min" type="number" min="0" placeholder="Harga min" value="${esc(q.min || '')}" aria-label="Harga minimum">
    <input name="max" type="number" min="0" placeholder="Harga maks" value="${esc(q.max || '')}" aria-label="Harga maksimum">
    <button class="btn alt">Terapkan</button>
  </form>
  <p class="mute">${d.items.length} produk ditemukan</p>
  <div class="grid">${d.items.map((p) => `<a class="card" href="#/p/${p.id}">${pic(p)}<div class="b"><div class="nm">${esc(p.name)}</div><div class="price">${rp(p.price)}</div><div class="mute">${esc(p.store)}${p.rating.avg ? ' · ★ ' + p.rating.avg : ''}</div></div></a>`).join('') || '<p class="empty">Tidak ada produk.</p>'}</div>`;
};

views.product = async (id) => {
  const p = await api('/products/' + id);
  const rev = p.reviews.map((r) => `<div class="box"><b>${'★'.repeat(r.rating)}</b> <span class="mute">${esc(r.userName)} · ${when(r.at)}</span><div>${esc(r.text)}</div></div>`).join('') || '<p class="mute">Belum ada ulasan.</p>';
  return `<a href="#/">&larr; Kembali</a>${pic(p, 'wide')}
  <div class="price" style="font-size:26px">${rp(p.price)}</div>
  <h1 style="margin-top:4px">${esc(p.name)}</h1>
  <div class="mute">${p.rating.avg ? '★ ' + p.rating.avg + ' (' + p.rating.count + ' ulasan)' : 'Belum ada rating'} · Stok ${p.stock} · ${esc(p.category)}</div>
  <div class="box row between" style="margin-top:12px"><div>Toko: <b>${esc(p.store)}</b> <span class="status ok">Terverifikasi</span></div><a class="btn alt" href="#/chat/${p.sellerId}">Chat penjual</a></div>
  <p>${esc(p.desc)}</p>
  <div class="row"><label style="margin:0">Jumlah <input id="qty" type="number" min="1" max="${p.stock}" value="1" style="width:90px"></label>
  <button class="btn alt" data-act="addcart" data-id="${p.id}">+ Keranjang</button>
  <button class="btn" data-act="buynow" data-id="${p.id}">Beli sekarang</button></div>
  <h2>Ulasan pembeli</h2>${rev}
  ${me ? `<form class="box" data-form="review" data-id="${p.id}"><b>Tulis ulasan</b> <span class="mute">(untuk pesanan yang sudah selesai)</span>
  <label>Rating <select name="rating"><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select></label>
  <label>Ulasan <textarea name="text" rows="3"></textarea></label><label class="row" style="font-weight:400"><input type="checkbox" name="anon"> Tampilkan sebagai anonim</label><button class="btn" style="margin-top:8px">Kirim ulasan</button></form>` : ''}`;
};

views.cart = async () => {
  if (!me) return needLogin();
  const items = await api('/cart');
  if (!items.length) return '<h1>Keranjang</h1><p class="empty">Keranjang kosong.<br><a href="#/">Mulai belanja</a></p>';
  const total = items.reduce((s, i) => s + i.qty * i.product.price, 0);
  return `<h1>Keranjang</h1>${items.map((i) => `<div class="box row">${pic(i.product, 'sm')}
    <div style="flex:1;min-width:140px"><div>${esc(i.product.name)}</div><div class="mute">${esc(i.product.store)}</div><div class="price">${rp(i.product.price)}</div></div>
    <div class="row"><button class="btn gray" data-act="qty" data-id="${i.productId}" data-q="${i.qty - 1}" aria-label="Kurangi">&minus;</button><b>${i.qty}</b><button class="btn gray" data-act="qty" data-id="${i.productId}" data-q="${i.qty + 1}" aria-label="Tambah">+</button></div></div>`).join('')}
  <div class="box sum"><div class="t"><span>Subtotal</span><span>${rp(total)}</span></div><div class="mute">Ongkir, biaya layanan, dan voucher dihitung di checkout.</div></div>
  <a class="btn" href="#/checkout">Checkout</a>`;
};

let voucher = null; // { code, discount }
let rates = null;   // { postal, groups: [{ sellerId, store, weight, options | error }] }
let picks = {};     // sellerId -> kode kurir terpilih
let draft = {};     // isian alamat yang belum disimpan, supaya tidak hilang saat halaman digambar ulang
async function fetchRates(postal) {
  const groups = await api('/shipping/rates', { postal });
  picks = Object.fromEntries(groups.filter((g) => g.options).map((g) => [g.sellerId, g.options.some((o) => o.code === picks[g.sellerId]) ? picks[g.sellerId] : g.options[0].code]));
  rates = { postal, groups };
}
views.checkout = async () => {
  if (!me) return needLogin();
  const items = await api('/cart');
  if (!items.length) return '<h1>Checkout</h1><p class="empty">Keranjang kosong.</p>';
  const a = { name: me.name, phone: me.phone, ...(me.address || {}), ...draft };
  if (!rates && /^\d{5}$/.test(a.postal || '')) await fetchRates(a.postal).catch(() => {});
  const bySeller = {};
  items.forEach((i) => (bySeller[i.product.sellerId] ||= []).push(i));
  let grand = 0, ready = !!rates;
  const html = Object.entries(bySeller).map(([sid, its]) => {
    const sub = its.reduce((s, i) => s + i.qty * i.product.price, 0), g = rates?.groups.find((x) => x.sellerId === sid), opt = g?.options?.find((o) => o.code === picks[sid]);
    if (!opt) ready = false;
    const tot = sub + (opt?.price || 0) + 1000; grand += tot;
    const ship = !rates ? '<p class="mute">Isi kode pos lalu tekan Hitung ongkir.</p>' : g?.error ? `<p class="error">${esc(g.error)}</p>`
      : `<div role="radiogroup" aria-label="Pilih kurir">${g.options.map((o) => `<label class="opt"><input type="radio" name="ship-${sid}" value="${esc(o.code)}" data-ship="${sid}" ${o.code === picks[sid] ? 'checked' : ''}><span style="flex:1">${esc(o.name)}${o.etd ? ' <span class="mute">· ' + esc(o.etd) + '</span>' : ''}</span><b>${rp(o.price)}</b></label>`).join('')}</div>`;
    return `<div class="box"><b>${esc(its[0].product.store)}</b>${its.map((i) => `<div class="row between"><span>${esc(i.product.name)} x${i.qty}</span><span>${rp(i.qty * i.product.price)}</span></div>`).join('')}
    <h2 style="font-size:14px;margin:12px 0 4px">Pengiriman</h2>${ship}
    <div class="sum"><div><span class="mute">Ongkir${opt ? ' (' + esc(opt.name) + ')' : ''}</span><span>${opt ? rp(opt.price) : '-'}</span></div><div><span class="mute">Biaya layanan</span><span>${rp(1000)}</span></div><div class="mute"><span>Total toko</span><span>${opt ? rp(tot) : '-'}</span></div></div></div>`;
  }).join('');
  const disc = voucher?.discount || 0;
  return `<h1>Checkout</h1>
  <form data-form="checkout"><div class="box"><b>Alamat pengiriman</b>
  <label>Nama penerima<input name="name" required value="${esc(a.name || '')}"></label>
  <label>Nomor HP<input name="phone" required value="${esc(a.phone || '')}"></label>
  <label>Alamat lengkap<textarea name="text" rows="3" required>${esc(a.text || '')}</textarea></label>
  <label for="postal">Kode pos</label><div class="row"><input id="postal" name="postal" inputmode="numeric" maxlength="5" pattern="\\d{5}" required placeholder="5 digit" value="${esc(a.postal || '')}" style="flex:1;min-width:120px"><button type="button" class="btn alt" data-act="rates">Hitung ongkir</button></div>
  ${config.shipping === 'simulasi' ? '<p class="note">Tarif kurir masih simulasi (belum terhubung ke kurir sungguhan).</p>' : ''}</div>
  ${html}
  <div class="box"><b>Voucher</b><div class="row" style="margin-top:8px"><input id="vcode" placeholder="Masukkan kode" value="${esc(voucher?.code || '')}" style="flex:1;text-transform:uppercase" aria-label="Kode voucher"><button type="button" class="btn alt" data-act="voucher">Pakai</button></div>
  ${voucher ? `<div class="note">Voucher ${esc(voucher.code)} dipakai: hemat ${rp(disc)}</div>` : ''}</div>
  <div class="box sum">${disc ? `<div><span>Diskon voucher</span><span>&minus; ${rp(disc)}</span></div>` : ''}<div class="t"><span>Total bayar</span><span>${rp(grand - disc)}</span></div></div>
  <p class="note">Pembayaran dilakukan di langkah berikutnya. Dana ditahan aman sampai pesanan Anda terima.</p>
  <button class="btn" ${ready ? '' : 'disabled'}>Buat pesanan</button>${ready ? '' : '<span class="mute"> Hitung ongkir dan pilih kurir dulu.</span>'}</form>`;
};

function orderCard(o, as) {
  const items = o.items.map((i) => `${esc(i.name)} x${i.qty}`).join(', ');
  let act = '';
  const rq = o.returnReq;
  if (as === 'buyer') {
    if (o.status === 'menunggu_bayar') {
      if (config.gateway === 'midtrans') act = `<button class="btn" data-act="pay" data-id="${o.id}">Bayar</button> <button class="btn alt" data-act="sync" data-id="${o.id}">Cek status pembayaran</button> <button class="btn gray" data-act="cancel" data-id="${o.id}">Batalkan</button>`;
      else if (config.gateway === 'simulasi') act = `<select data-pay="${o.id}" style="width:auto" aria-label="Metode bayar"><option value="Virtual account">Virtual account</option><option value="QRIS">QRIS / e-wallet</option><option value="Kartu">Kartu</option></select> <button class="btn" data-act="pay" data-id="${o.id}">Bayar (simulasi)</button> <button class="btn gray" data-act="cancel" data-id="${o.id}">Batalkan</button>`;
      else act = `<span class="mute">Pembayaran belum tersedia.</span> <button class="btn gray" data-act="cancel" data-id="${o.id}">Batalkan</button>`;
    }
    if (o.status === 'dikirim') act = `<button class="btn" data-act="confirm" data-id="${o.id}">Pesanan diterima</button> <button class="btn danger" data-act="dispute" data-id="${o.id}">Ajukan komplain</button>`;
    if (o.status === 'selesai') act = `<a class="btn alt" href="#/p/${o.items[0].productId}">Beri ulasan</a>${o.canReturn ? ` <button class="btn gray" data-act="return" data-id="${o.id}">Ajukan retur</button>` : ''}`;
    act += ` <a class="btn gray" href="#/chat/${o.sellerId}">Chat penjual</a>`;
  } else {
    if (o.status === 'dibayar') act = `${config.shipping === 'biteship' ? `<input data-resi="${o.id}" placeholder="No. resi dari kurir" aria-label="Nomor resi" style="width:200px" maxlength="40">` : ''}<button class="btn" data-act="ship" data-id="${o.id}">Proses dan kirim</button>`;
    if (rq?.status === 'diminta') act = `<button class="btn" data-act="decide" data-id="${o.id}" data-ok="1">Setujui retur</button> <button class="btn danger" data-act="decide" data-id="${o.id}" data-ok="0">Tolak retur</button>`;
    act += ` <a class="btn gray" href="#/chat/${o.buyerId}">Chat pembeli</a>`;
  }
  return `<div class="box"><div class="row between"><b>#${o.id}</b><span>${badge(o.status)}${rq ? ' ' + `<span class="status ${RET[rq.status][1]}">${RET[rq.status][0]}</span>` : ''}</span></div>
  <div class="mute">${as === 'buyer' ? esc(o.store) : 'Pembeli: ' + esc(o.buyerName)} · ${when(o.createdAt)}</div>
  <div>${items}</div><div class="price">${as === 'buyer' ? rp(o.total) : rp(o.subtotal) + ' <span class="mute">(nilai barang)</span>'}${o.discount && as === 'buyer' ? ` <span class="mute">(voucher ${esc(o.voucher)} &minus;${rp(o.discount)})</span>` : ''}</div>
  ${o.shipment ? `<div class="mute">Kurir: ${esc(o.shipment.name || o.shipment.courier)}${o.shipment.etd ? ' · estimasi ' + esc(o.shipment.etd) : ''}${o.shipment.resi ? ' · Resi ' + esc(o.shipment.resi) : ''}</div>` : ''}
  ${o.dispute ? `<div class="mute">Komplain: ${esc(o.dispute.reason)}</div>` : ''}${rq ? `<div class="mute">Retur: ${esc(rq.reason)}${rq.note ? ' · Catatan penjual: ' + esc(rq.note) : ''}</div>` : ''}
  ${o.status === 'dibayar' && as === 'buyer' ? '<div class="note">Dana ditahan platform sampai Anda konfirmasi terima.</div>' : ''}
  <div class="row" style="margin-top:8px">${act}</div></div>`;
}
views.orders = async () => {
  if (!me) return needLogin();
  const list = await api('/orders');
  return `<h1>Pesanan saya</h1>${list.map((o) => orderCard(o, 'buyer')).join('') || '<p class="empty">Belum ada pesanan.</p>'}`;
};

views.notifications = async () => {
  if (!me) return needLogin();
  const list = await api('/notifications');
  setTimeout(() => api('/notifications/read', {}).then(counts).catch(() => {}), 1500);
  return `<h1>Notifikasi</h1><div class="box" style="padding:0;overflow:hidden">${list.map((n) => `<a class="notif ${n.read ? '' : 'new'}" href="${esc(n.link || '#/notifications')}"><div style="flex:1"><b>${esc(n.title)}</b><div class="mute" style="font-size:13px">${esc(n.body)}</div><div class="mute">${when(n.at)}</div></div>${n.read ? '' : '<span class="dot"></span>'}</a>`).join('') || '<p class="empty">Belum ada notifikasi.</p>'}</div>`;
};

views.chat = async (_q, other) => {
  if (!me) return needLogin();
  if (!other) {
    const list = await api('/chats');
    return `<h1>Chat</h1><div class="box chatlist" style="padding:0;overflow:hidden">${list.map((c) => `<a href="#/chat/${c.userId}"><span class="av">${initial(c.name)}</span><div style="flex:1;min-width:0"><b>${esc(c.name)}</b><div class="mute" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(c.last.text)}</div></div>${c.unread ? `<span class="badge" style="position:static">${c.unread}</span>` : ''}</a>`).join('') || '<p class="empty">Belum ada percakapan. Buka halaman produk lalu tekan Chat penjual.</p>'}</div>`;
  }
  const d = await api('/chats/' + other);
  timers.push(setInterval(async () => { const box = $('#chatbox'); if (!box) return; const x = await api('/chats/' + other).catch(() => null); if (x) { const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40; box.innerHTML = msgs(x.messages); if (atEnd) box.scrollTop = box.scrollHeight; counts(); } }, 4000));
  setTimeout(() => { const b = $('#chatbox'); if (b) b.scrollTop = b.scrollHeight; }, 0);
  return `<a href="#/chat">&larr; Semua chat</a><h1 style="margin-top:8px">${esc(d.name)}</h1>
  <div id="chatbox" class="chatbox" aria-live="polite">${msgs(d.messages)}</div>
  <form class="row" style="margin-top:10px;flex-wrap:nowrap" data-form="chat" data-id="${other}"><input name="text" required maxlength="1000" placeholder="Tulis pesan" aria-label="Tulis pesan" autocomplete="off"><button class="btn">Kirim</button></form>
  <p class="mute">Untuk keamanan, bertransaksi dan membayar hanya lewat Pasarku.</p>`;
};
const msgs = (list) => list.map((m) => `<div class="msg ${m.fromId === me.id ? 'me' : ''}">${esc(m.text)}<small>${when(m.at)}</small></div>`).join('') || '<p class="empty">Mulai percakapan.</p>';

views.account = async () => {
  if (!me) {
    return `<h1>Masuk atau daftar</h1>
    <div class="box"><button class="btn gray" style="width:100%" data-act="google">Lanjut dengan Google</button><p class="mute">Login Google belum aktif (perlu Client ID). Untuk sekarang pakai email.</p></div>
    <div class="tabs"><button class="chip on" data-act="authtab" data-v="login">Masuk</button><button class="chip" data-act="authtab" data-v="register">Daftar</button></div>
    <form class="box" data-form="login" id="loginForm"><label>Email<input name="email" type="email" required autocomplete="username"></label><label>Kata sandi<input name="password" type="password" required autocomplete="current-password"></label><div class="error" id="authErr"></div><button class="btn" style="margin-top:10px">Masuk</button>
    <p class="mute">Akun demo: buyer@pasarku.test / buyer123 · seller@pasarku.test / seller123 · admin@pasarku.test / admin123</p></form>
    <form class="box" data-form="register" id="registerForm" hidden><label>Nama lengkap<input name="name" required></label><label>Email<input name="email" type="email" required></label><label>Nomor HP<input name="phone"></label><label>Kata sandi (min. 8)<input name="password" type="password" minlength="8" required autocomplete="new-password"></label><div class="error" id="authErr2"></div><button class="btn" style="margin-top:10px">Daftar</button></form>`;
  }
  const a = me.address || {};
  const phoneBox = me.phoneVerified ? `<div class="box row between"><div><b>Nomor HP</b><div class="mute">${esc(me.phone)}</div></div><span class="status ok">Terverifikasi</span></div>` : otpBox('verify_phone', 'Verifikasi nomor HP', true);
  const storeBox = !me.store ? (!me.phoneVerified ? '<p class="mute">Verifikasi nomor HP dulu untuk mulai berjualan.</p>' : `<h2>Mulai berjualan</h2><form class="box" data-form="openstore"><label>Nama toko<input name="storeName" required></label><label>Kode pos toko (asal pengiriman)<input name="postal" inputmode="numeric" maxlength="5" pattern="\\d{5}" required></label><label>Nomor KTP (demo)<input name="ktp"></label><label>Rekening bank (demo)<input name="bank" placeholder="Bank, nomor, nama pemilik"></label><button class="btn" style="margin-top:10px">Ajukan toko</button></form>`)
    : `<div class="box"><b>${esc(me.store.name)}</b> ${storeBadge(me.store.status)}${me.store.status === 'approved' ? '<div style="margin-top:10px"><a class="btn" href="#/seller">Buka dasbor penjual</a></div>' : '<p class="mute">Toko menunggu verifikasi admin.</p>'}</div>`;
  return `<h1>Akun saya</h1><div class="box row"><span class="av">${initial(me.name)}</span><div><b>${esc(me.name)}</b><div class="mute">${esc(me.email)}</div></div></div>
  ${phoneBox}
  <form class="box" data-form="profile"><b>Alamat pengiriman</b><label>Nama penerima<input name="aname" value="${esc(a.name || '')}"></label><label>Nomor HP<input name="aphone" value="${esc(a.phone || '')}"></label><label>Alamat lengkap<textarea name="atext" rows="3">${esc(a.text || '')}</textarea></label><label>Kode pos<input name="apostal" inputmode="numeric" maxlength="5" pattern="\\d{5}" value="${esc(a.postal || '')}"></label><button class="btn" style="margin-top:10px">Simpan alamat</button></form>
  ${storeBox}${me.role === 'admin' ? '<p><a class="btn orange" href="#/admin">Panel admin</a></p>' : ''}
  <button class="btn gray" data-act="logout">Keluar</button>`;
};

const tabLinks = (base, cur, list) => `<div class="tabs">${list.map(([k, l]) => `<a class="chip ${cur === k ? 'on' : ''}" href="#/${base}?tab=${k}">${l}</a>`).join('')}</div>`;
views.seller = async (q) => {
  if (!me) return needLogin();
  const tab = q.tab || 'orders';
  const s = await api('/seller/summary').catch((e) => ({ err: e.message }));
  if (s.err) return `<p class="error">${esc(s.err)}</p>`;
  let body = '';
  if (tab === 'orders') { const o = await api('/orders?as=seller'); body = o.map((x) => orderCard(x, 'seller')).join('') || '<p class="empty">Belum ada pesanan masuk.</p>'; }
  if (tab === 'products') {
    const ps = await api('/seller/products'); photo = '';
    body = `<form class="box" data-form="addproduct"><b>Tambah produk</b><label>Nama<input name="name" required></label><div class="row"><label style="flex:1">Harga (Rp)<input name="price" type="number" min="100" required></label><label style="flex:1">Stok<input name="stock" type="number" min="0" required></label><label style="flex:1">Berat (gram)<input name="weight" type="number" min="1" max="50000" value="500" required></label></div><label>Kategori<input name="category" placeholder="Otomotif, Fashion, Kuliner..."></label><label>Deskripsi<textarea name="desc" rows="3"></textarea></label>
    <label for="photoIn">Foto produk (opsional)</label><input id="photoIn" type="file" accept="image/jpeg,image/png,image/webp" data-photo><img id="photoPrev" class="preview" alt="" hidden><button class="btn" style="margin-top:10px">Terbitkan</button></form>
    <table><thead><tr><th>Produk</th><th>Harga</th><th>Stok</th><th>Status</th></tr></thead><tbody>${ps.map((p) => `<tr><td>${esc(p.name)}</td><td>${rp(p.price)}</td><td>${p.stock}</td><td>${p.hidden ? 'Diturunkan admin' : 'Tayang'}</td></tr>`).join('')}</tbody></table>`;
  }
  if (tab === 'settings') body = `<form class="box" data-form="sellersettings"><b>Pengiriman</b><p class="mute">Kode pos tempat barang dijemput kurir. Dipakai untuk menghitung ongkir pembeli.</p><label for="sp">Kode pos asal</label><input id="sp" name="postal" inputmode="numeric" maxlength="5" pattern="\\d{5}" required value="${esc(s.store.postal || '')}"><button class="btn" style="margin-top:10px">Simpan</button></form>`;
  const verified = s.stepUp > Date.now();
  if (tab === 'balance') body = `${verified ? `<p class="note">Verifikasi OTP aktif sampai ${new Date(s.stepUp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}. Berlaku untuk satu penarikan.</p>` : otpBox('withdraw', 'Verifikasi OTP untuk menarik dana', false)}
    <form class="box row" data-form="withdraw"><label style="margin:0;flex:1">Tarik dana (Rp)<input name="amount" type="number" min="10000" required></label><button class="btn" ${verified ? '' : 'disabled'}>Tarik dana</button></form>
    <table><thead><tr><th>Waktu</th><th>Keterangan</th><th>Jumlah</th></tr></thead><tbody>${s.ledger.map((l) => `<tr><td>${when(l.at)}</td><td>${esc(l.type)}${l.orderId ? ' #' + esc(l.orderId) : ''}</td><td>${l.amount < 0 ? '&minus; ' : '+ '}${rp(Math.abs(l.amount))}</td></tr>`).join('') || '<tr><td colspan="3">Belum ada mutasi.</td></tr>'}</tbody></table>`;
  return `<h1>${esc(s.store.name)}</h1><div class="stats"><div class="stat"><span class="mute">Saldo tersedia</span><b>${rp(s.available)}</b></div><div class="stat"><span class="mute">Dana ditahan</span><b>${rp(s.held)}</b></div></div>${tabLinks('seller', tab, [['orders', 'Pesanan'], ['products', 'Produk'], ['balance', 'Saldo'], ['settings', 'Pengaturan']])}${body}`;
};

views.admin = async (q) => {
  if (!me || me.role !== 'admin') return '<p>Khusus admin.</p>';
  const d = await api('/admin/overview'), tab = q.tab || 'disputes';
  let body = '';
  if (tab === 'disputes') body = d.disputes.map((o) => `<div class="box"><b>#${o.id}</b> ${badge(o.status)}<div>${o.items.map((i) => esc(i.name) + ' x' + i.qty).join(', ')}</div><div class="mute">${esc(o.buyerName)} vs ${esc(o.store)} · dana ditahan ${rp(o.subtotal)}</div><div>Alasan: ${esc(o.dispute.reason)}</div>
    <div class="row" style="margin-top:8px"><button class="btn" data-act="resolve" data-id="${o.id}" data-a="refund">Refund penuh</button><button class="btn alt" data-act="resolve" data-id="${o.id}" data-a="partial">Refund sebagian</button><button class="btn gray" data-act="resolve" data-id="${o.id}" data-a="release">Lepas dana ke penjual</button></div></div>`).join('') || '<p class="empty">Tidak ada sengketa.</p>';
  if (tab === 'stores') body = d.stores.map((s) => `<div class="box row between"><div><b>${esc(s.name)}</b> ${storeBadge(s.status)}<div class="mute">${esc(s.owner)} · ${esc(s.email)} · KTP ${esc(s.ktp || '-')} · ${esc(s.bank || '-')}</div></div>
    <div class="row"><button class="btn" data-act="store" data-id="${s.userId}" data-s="approved">Setujui</button><button class="btn gray" data-act="store" data-id="${s.userId}" data-s="rejected">Tolak</button></div></div>`).join('') || '<p class="empty">Belum ada pengajuan.</p>';
  if (tab === 'products') body = `<table><thead><tr><th>Produk</th><th>Toko</th><th>Harga</th><th>Aksi</th></tr></thead><tbody>${d.products.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.store)}</td><td>${rp(p.price)}</td><td><button class="btn gray" data-act="hide" data-id="${p.id}" data-h="${p.hidden ? 0 : 1}">${p.hidden ? 'Tayangkan' : 'Turunkan'}</button></td></tr>`).join('')}</tbody></table>`;
  if (tab === 'vouchers') body = `<form class="box" data-form="addvoucher"><b>Buat voucher</b><div class="row"><label style="flex:1">Kode<input name="code" required maxlength="30"></label><label style="flex:1">Jenis<select name="kind"><option value="percent">Persen (%)</option><option value="fixed">Nominal (Rp)</option></select></label></div>
    <div class="row"><label style="flex:1">Nilai<input name="value" type="number" min="1" required></label><label style="flex:1">Min. belanja<input name="min" type="number" min="0"></label><label style="flex:1">Maks. diskon<input name="max" type="number" min="0"></label><label style="flex:1">Kuota<input name="quota" type="number" min="1" value="100"></label></div>
    <label>Kedaluwarsa (opsional)<input name="expires" type="date"></label><button class="btn" style="margin-top:10px">Buat voucher</button></form>
    <table><thead><tr><th>Kode</th><th>Nilai</th><th>Terpakai</th><th>Status</th><th></th></tr></thead><tbody>${d.vouchers.map((v) => `<tr><td><b>${esc(v.code)}</b></td><td>${v.kind === 'percent' ? v.value + '%' : rp(v.value)}${v.min_spend ? '<br><span class="mute">min. ' + rp(v.min_spend) + '</span>' : ''}</td><td>${v.used}/${v.quota}</td><td>${v.active ? 'Aktif' : 'Nonaktif'}</td><td><button class="btn gray" data-act="vtoggle" data-id="${esc(v.code)}">${v.active ? 'Nonaktifkan' : 'Aktifkan'}</button></td></tr>`).join('')}</tbody></table>`;
  return `<h1>Panel admin</h1>${tabLinks('admin', tab, [['disputes', 'Sengketa'], ['stores', 'Verifikasi toko'], ['products', 'Moderasi produk'], ['vouchers', 'Voucher']])}${body}`;
};

// ---------- router ----------
async function render() {
  timers.forEach(clearInterval); timers = [];
  const [path, qs] = (location.hash.slice(1) || '/').split('?');
  const q = Object.fromEntries(new URLSearchParams(qs || ''));
  const seg = path.split('/')[1] || '';
  document.querySelectorAll('.bottom a').forEach((a) => a.classList.toggle('on', a.dataset.nav === seg));
  try {
    let html;
    if (path === '/') html = await views.home(q);
    else if (path.startsWith('/p/')) html = await views.product(path.slice(3));
    else if (path.startsWith('/chat')) html = await views.chat(q, path.split('/')[2]);
    else if (views[seg]) html = await views[seg](q);
    else html = '<p class="empty">Halaman tidak ditemukan.</p>';
    view.innerHTML = html;
  } catch (e) { view.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
  window.scrollTo(0, 0);
  counts();
}
const go = (h) => { if (location.hash === h) render(); else location.hash = h; };
window.addEventListener('hashchange', render);
$('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); go('#/?q=' + encodeURIComponent($('#q').value)); });
setInterval(() => { if (me) counts(); }, 15000);

// ---------- aksi ----------
const hq = () => Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || ''));
async function run(fn) { try { await fn(); } catch (e) { toast(e.message); } }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const { act, id, v } = b.dataset;
  run(async () => {
    if (act === 'cat') { const q = hq(); if (v) q.category = v; else delete q.category; go('#/?' + new URLSearchParams(q)); }
    else if (act === 'addcart' || act === 'buynow') {
      if (!me) { go('#/account'); return toast('Masuk dulu'); }
      await api('/cart', { productId: id, qty: +$('#qty').value || 1 });
      if (act === 'buynow') go('#/checkout'); else { toast('Ditambahkan ke keranjang'); counts(); }
    }
    else if (act === 'qty') { await api('/cart/set', { productId: id, qty: +b.dataset.q }); voucher = null; rates = null; render(); }
    else if (act === 'rates') {
      const postal = $('#postal').value.trim();
      if (!/^\d{5}$/.test(postal)) return toast('Kode pos harus 5 digit');
      draft.postal = postal; await fetchRates(postal); render();
    }
    else if (act === 'voucher') { const code = $('#vcode').value.trim(); if (!code) return; try { voucher = await api('/vouchers/check', { code }); toast('Voucher dipakai'); } catch (err) { voucher = null; toast(err.message); } render(); }
    else if (act === 'pay') {
      const r = await api(`/orders/${id}/pay`, { method: document.querySelector(`[data-pay="${id}"]`)?.value });
      if (r.gateway === 'midtrans') {
        await loadSnap();
        window.snap.pay(r.token, {
          onSuccess: () => afterSnap(id, 'Pembayaran diterima. Dana ditahan sampai pesanan Anda terima.'),
          onPending: () => afterSnap(id, 'Menunggu pembayaran Anda. Selesaikan sesuai instruksi, lalu tekan Cek status pembayaran.'),
          onError: () => afterSnap(id, 'Pembayaran gagal. Silakan coba lagi.'),
          onClose: () => afterSnap(id, 'Pembayaran belum selesai.'),
        });
      } else { toast('Pembayaran berhasil (simulasi). Dana ditahan.'); render(); }
    }
    else if (act === 'sync') { await afterSnap(id); const o = (await api('/orders')).find((x) => x.id === id); toast(o?.status === 'dibayar' ? 'Pembayaran sudah diterima' : 'Pembayaran belum diterima'); }
    else if (act === 'cancel') { await api(`/orders/${id}/cancel`, {}); render(); }
    else if (act === 'confirm') { await api(`/orders/${id}/confirm`, {}); toast('Terima kasih! Dana diteruskan ke penjual.'); render(); }
    else if (act === 'dispute') { const reason = prompt('Alasan komplain:'); if (reason) { await api(`/orders/${id}/dispute`, { reason }); render(); } }
    else if (act === 'return') { const reason = prompt('Alasan retur:'); if (reason) { await api(`/orders/${id}/return`, { reason }); toast('Permintaan retur dikirim ke penjual'); render(); } }
    else if (act === 'decide') { const ok = b.dataset.ok === '1', note = ok ? '' : prompt('Alasan menolak (opsional):') || ''; await api(`/orders/${id}/return/decide`, { approve: ok, note }); toast(ok ? 'Retur disetujui, refund diproses' : 'Retur ditolak'); render(); }
    else if (act === 'ship') { await api(`/orders/${id}/ship`, { resi: document.querySelector(`[data-resi="${id}"]`)?.value }); toast('Pesanan dikirim'); render(); }
    else if (act === 'resolve') {
      const body = { action: b.dataset.a };
      if (body.action === 'partial') { body.amount = +prompt('Nominal refund ke pembeli (Rp):'); if (!body.amount) return; }
      await api('/admin/disputes/' + id, body); toast('Sengketa diselesaikan'); render();
    }
    else if (act === 'store') { await api('/admin/stores/' + id, { status: b.dataset.s }); render(); }
    else if (act === 'hide') { await api(`/admin/products/${id}/hide`, { hidden: b.dataset.h === '1' }); render(); }
    else if (act === 'vtoggle') { await api(`/admin/vouchers/${id}/toggle`, {}); render(); }
    else if (act === 'otpsend') {
      const purpose = b.dataset.purpose, ph = $('#otpPhone-' + purpose);
      const r = await api('/otp/send', { purpose, phone: ph?.value });
      otp = { purpose, phone: ph?.value || '', masked: r.phone, dev: r.devCode || '' };
      toast('Kode dikirim'); render();
    }
    else if (act === 'otpverify') {
      const purpose = b.dataset.purpose, code = $('#otpCode-' + purpose).value.trim();
      const r = await api('/otp/verify', { purpose, code });
      otp = { purpose: null, phone: '', masked: '', dev: '' };
      if (purpose === 'verify_phone') { me = r.user; toast('Nomor HP terverifikasi'); } else toast('Terverifikasi. Anda bisa menarik dana sekarang.');
      render();
    }
    else if (act === 'logout') { token = ''; localStorage.removeItem('token'); me = null; voucher = null; go('#/'); render(); }
    else if (act === 'google') toast('Login Google belum diaktifkan: butuh Client ID (lihat README).');
    else if (act === 'authtab') {
      $('#loginForm').hidden = v !== 'login'; $('#registerForm').hidden = v !== 'register';
      document.querySelectorAll('[data-act=authtab]').forEach((x) => x.classList.toggle('on', x.dataset.v === v));
    }
  });
});

// pilihan kurir dan isian alamat checkout
document.addEventListener('change', (e) => { const r = e.target.closest('[data-ship]'); if (r) { picks[r.dataset.ship] = r.value; render(); } });
document.addEventListener('input', (e) => { const f = e.target.closest('[data-form=checkout]'); if (f && e.target.name) draft[e.target.name] = e.target.value; });

// perkecil foto produk di browser sebelum diunggah (maks. 640 px, JPEG)
document.addEventListener('change', (e) => {
  const inp = e.target.closest('[data-photo]'); if (!inp || !inp.files[0]) return;
  const img = new Image(), url = URL.createObjectURL(inp.files[0]);
  img.onload = () => {
    const k = Math.min(1, 640 / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    photo = c.toDataURL('image/jpeg', 0.8); URL.revokeObjectURL(url);
    const pv = $('#photoPrev'); pv.src = photo; pv.hidden = false;
  };
  img.onerror = () => { photo = ''; toast('Foto tidak bisa dibaca'); };
  img.src = url;
});

document.addEventListener('submit', (e) => {
  const f = e.target.closest('[data-form]'); if (!f) return;
  e.preventDefault();
  const d = Object.fromEntries(new FormData(f)); const name = f.dataset.form;
  run(async () => {
    if (name === 'filter') { const q = hq(); ['sort', 'min', 'max'].forEach((k) => (d[k] ? (q[k] = d[k]) : delete q[k])); go('#/?' + new URLSearchParams(q)); }
    else if (name === 'login' || name === 'register') {
      try { const r = await api('/' + name, d); token = r.token; localStorage.setItem('token', token); await loadMe(); if (name === 'register') toast('Akun dibuat. Verifikasi nomor HP agar bisa berjualan dan menarik dana.'); go(name === 'register' ? '#/account' : '#/'); render(); }
      catch (err) { $(name === 'login' ? '#authErr' : '#authErr2').textContent = err.message; }
    }
    else if (name === 'checkout') {
      if (d.postal !== rates?.postal) return toast('Kode pos berubah. Tekan Hitung ongkir dulu.');
      await api('/checkout', { address: d, voucher: voucher?.code, shipping: picks });
      voucher = null; rates = null; picks = {}; draft = {}; await loadMe(); toast('Pesanan dibuat. Silakan bayar.'); go('#/orders');
    }
    else if (name === 'profile') { me = await api('/me', { address: { name: d.aname, phone: d.aphone, text: d.atext, postal: d.apostal } }); rates = null; toast('Alamat disimpan'); }
    else if (name === 'sellersettings') { me = await api('/seller/settings', { postal: d.postal }); toast('Kode pos toko disimpan'); render(); }
    else if (name === 'openstore') { me = await api('/seller/open', d); toast('Pengajuan dikirim. Menunggu verifikasi admin.'); render(); }
    else if (name === 'addproduct') { await api('/seller/products', { ...d, image: photo || undefined }); photo = ''; toast('Produk diterbitkan'); render(); }
    else if (name === 'withdraw') { await api('/seller/withdraw', { amount: +d.amount }); toast('Penarikan diproses (simulasi)'); render(); }
    else if (name === 'review') { await api(`/products/${f.dataset.id}/reviews`, { rating: +d.rating, text: d.text, anon: !!d.anon }); toast('Terima kasih atas ulasan Anda'); render(); }
    else if (name === 'chat') { await api('/chats/' + f.dataset.id, { text: d.text }); render(); }
    else if (name === 'addvoucher') { await api('/admin/vouchers', d); toast('Voucher dibuat'); render(); }
  });
});

api('/config').then((c) => {
  config = c;
  if (c.demo) { const d = document.createElement('div'); d.className = 'demo-banner'; d.textContent = 'MODE DEMO: pembayaran, ongkir, dan OTP hanya simulasi. Jangan masukkan data pribadi atau uang sungguhan. Data direset berkala.'; document.body.prepend(d); }
}).catch(() => {}).then(loadMe).then(render);
