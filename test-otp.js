// Uji OTP nomor HP terhadap Twilio Verify TIRUAN (tanpa akun sungguhan).
const os = require('os'), path = require('path'), http = require('http'), assert = require('assert');

const SID = 'ACtest', TOKEN = 'token-test', SERVICE = 'VAtest', CODE = '246810';
const fake = { sends: [], checks: [], pending: new Map(), send429: false, expireAll: false };
const tw = http.createServer((req, res) => {
  let raw = ''; req.on('data', (d) => (raw += d));
  req.on('end', () => {
    const send = (c, d) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (req.headers.authorization !== 'Basic ' + Buffer.from(SID + ':' + TOKEN).toString('base64')) return send(401, { code: 20003, message: 'Authenticate' });
    if (req.headers['content-type'] !== 'application/x-www-form-urlencoded') return send(400, { message: 'form-encoded wajib' });
    const p = Object.fromEntries(new URLSearchParams(raw));
    if (req.method === 'POST' && req.url === `/v2/Services/${SERVICE}/Verifications`) {
      fake.sends.push(p);
      if (fake.send429) return send(429, { code: 60203, message: 'Max send attempts reached' });
      fake.pending.set(p.To, CODE);
      return send(201, { sid: 'VE1', status: 'pending', to: p.To, channel: p.Channel, valid: false });
    }
    if (req.method === 'POST' && req.url === `/v2/Services/${SERVICE}/VerificationCheck`) {
      fake.checks.push(p);
      if (fake.expireAll || !fake.pending.has(p.To)) return send(404, { code: 20404, message: 'not found' });
      if (p.Code === fake.pending.get(p.To)) { fake.pending.delete(p.To); return send(200, { status: 'approved', valid: true }); }
      return send(200, { status: 'pending', valid: false });
    }
    send(404, {});
  });
});

tw.listen(0, () => {
  Object.assign(process.env, { DB_FILE: path.join(os.tmpdir(), 'pasarku-otp-' + Date.now() + '.db'), TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: TOKEN, TWILIO_VERIFY_SERVICE_SID: SERVICE, TWILIO_VERIFY_URL: 'http://localhost:' + tw.address().port });
  const server = require('./server');
  server.listen(0, async () => {
    const api = 'http://localhost:' + server.address().port + '/api';
    const call = async (p, body, tok, expect = 200) => {
      const r = await fetch(api + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const d = await r.json();
      assert.strictEqual(r.status, expect, p + ' -> ' + r.status + ' ' + JSON.stringify(d));
      return d;
    };
    const reg = async (n) => (await call('/register', { name: 'U' + n, email: `u${n}@x.test`, password: 'password1' })).token;
    const verify = (tok, code, purpose = 'verify_phone', expect = 200) => call('/otp/verify', { purpose, code }, tok, expect);
    try {
      const cfg = await call('/config');
      assert.deepStrictEqual([cfg.otp, cfg.otpChannel], ['twilio', 'sms']);
      const a = await reg(1);

      // kirim kode
      await call('/otp/send', { purpose: 'verify_phone', phone: '12345' }, a, 400);
      await call('/otp/send', { purpose: 'lain', phone: '081234567890' }, a, 400);
      await call('/otp/send', { purpose: 'verify_phone', phone: '081234567890' }, null, 401);
      const s1 = await call('/otp/send', { purpose: 'verify_phone', phone: '0812-3456-7890' }, a);
      assert.strictEqual(fake.sends.at(-1).To, '+6281234567890'); assert.strictEqual(fake.sends.at(-1).Channel, 'sms');
      assert.ok(!('devCode' in s1), 'kode tidak pernah dikirim ke klien saat memakai provider');
      assert.ok(s1.phone.includes('*') && !s1.phone.includes('1234567'), 'nomor disamarkan');
      await call('/otp/send', { purpose: 'verify_phone', phone: '081234567890' }, a, 429); // jeda 30 detik

      // cek kode: salah, benar
      await verify(a, 'abc', 'verify_phone', 400);
      const bad = await verify(a, '111111', 'verify_phone', 400);
      assert.ok(bad.error.includes('Kode salah'));
      const ok = await verify(a, CODE);
      assert.strictEqual(ok.user.phoneVerified, true); assert.strictEqual(ok.user.phone, '+6281234567890');
      await verify(a, CODE, 'verify_phone', 400); // kode sudah dipakai
      assert.strictEqual(fake.checks[0].To, '+6281234567890');

      // satu nomor terverifikasi hanya untuk satu akun
      const b = await reg(2);
      await call('/otp/send', { purpose: 'verify_phone', phone: '081234567890' }, b, 409);

      // penarikan butuh nomor terverifikasi
      await call('/otp/send', { purpose: 'withdraw' }, b, 400);
      const sl = (await call('/login', { email: 'seller@pasarku.test', password: 'seller123' })).token;
      await call('/seller/withdraw', { amount: 10000 }, sl, 403);
      await call('/otp/send', { purpose: 'withdraw' }, sl);
      await verify(sl, CODE, 'withdraw', 200);
      assert.ok((await call('/seller/summary', null, sl)).stepUp > Date.now(), 'izin penarikan aktif');

      // batas percobaan: 5 salah lalu terkunci tanpa memanggil Twilio lagi
      const c = await reg(3);
      await call('/otp/send', { purpose: 'verify_phone', phone: '081200001111' }, c);
      for (let i = 0; i < 5; i++) await verify(c, '000000', 'verify_phone', 400);
      const before = fake.checks.length;
      await verify(c, CODE, 'verify_phone', 429);
      assert.strictEqual(fake.checks.length, before, 'terkunci lokal');

      // kode kedaluwarsa menurut Twilio (404) -> minta ulang
      const d = await reg(4);
      await call('/otp/send', { purpose: 'verify_phone', phone: '081200002222' }, d);
      fake.expireAll = true;
      assert.ok((await verify(d, CODE, 'verify_phone', 400)).error.includes('kedaluwarsa'));
      fake.expireAll = false;
      assert.ok((await verify(d, CODE, 'verify_phone', 400)).error.includes('kedaluwarsa atau belum diminta'));

      // Twilio membatasi pengiriman (429)
      const e = await reg(5);
      fake.send429 = true;
      await call('/otp/send', { purpose: 'verify_phone', phone: '081200003333' }, e, 429);
      fake.send429 = false;

      // batas per nomor: 5 kiriman per jam walau dari akun berbeda
      for (let i = 0; i < 5; i++) await call('/otp/send', { purpose: 'verify_phone', phone: '081299990000' }, await reg(10 + i));
      await call('/otp/send', { purpose: 'verify_phone', phone: '081299990000' }, await reg(20), 429);

      console.log('UJI OTP LULUS');
      process.exit(0);
    } catch (e) { console.error('GAGAL:', e.message); process.exit(1); }
  });
});
