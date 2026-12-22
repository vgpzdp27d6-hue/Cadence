// Cadence — UN SEUL fichier pour tout : Whoop & Withings (login, callback, sync), synchro, calendrier et notifications
// À placer sur GitHub sous le nom : api/[...path].js

function kvCreds() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
  const tok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  return { url: url.replace(/\/+$/, ""), tok };
}
async function kvCmd(cmd) {
  const { url, tok } = kvCreds();
  if (!url || !tok) throw new Error("stockage non configuré");
  const r = await fetch(url, { method: "POST", headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
  const j = await r.json();
  return j.result;
}
function cleanCode(c) { return String(c || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 24); }
async function syncPush(req, res) {
  res.setHeader("Content-Type", "application/json");
  try {
    const b = await readBody(req); const code = cleanCode(b.code);
    if (code.length < 6) { res.statusCode = 400; return res.end(JSON.stringify({ error: "code invalide" })); }
    if (typeof b.blob !== "string") { res.statusCode = 400; return res.end(JSON.stringify({ error: "blob manquant" })); }
    await kvCmd(["SET", "cadence:sync:" + code, b.blob]);
    res.statusCode = 200; res.end(JSON.stringify({ ok: true }));
  } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: String((e && e.message) || e) })); }
}
async function syncPull(req, res, url) {
  res.setHeader("Content-Type", "application/json");
  try {
    let code = cleanCode(url.searchParams.get("code"));
    if (!code) { const b = await readBody(req); code = cleanCode(b.code); }
    if (code.length < 6) { res.statusCode = 400; return res.end(JSON.stringify({ error: "code invalide" })); }
    const val = await kvCmd(["GET", "cadence:sync:" + code]);
    res.statusCode = 200; res.end(JSON.stringify({ blob: val || null }));
  } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: String((e && e.message) || e) })); }
}

function readBody(req) {
  return new Promise(function (resolve) {
    var d = "";
    req.on("data", function (c) { d += c; });
    req.on("end", function () { try { resolve(JSON.parse(d || "{}")); } catch (e) { resolve({}); } });
  });
}

async function whoopLogin(req, res, host) {
  const redirect = "https://" + host + "/api/whoop-callback";
  const p = new URLSearchParams({
    response_type: "code",
    client_id: process.env.WHOOP_CLIENT_ID || "",
    redirect_uri: redirect,
    scope: "offline read:recovery read:sleep read:cycles read:profile",
    state: "cadence01"
  });
  res.statusCode = 302;
  res.setHeader("Location", "https://api.prod.whoop.com/oauth/oauth2/auth?" + p.toString());
  res.end();
}

async function whoopCallback(req, res, host, url) {
  try {
    const code = url.searchParams.get("code");
    if (!code) {
      const q = (url.search || "").replace(/^\?/, "") || "(rien recu)";
      res.statusCode = 302; res.setHeader("Location", "https://" + host + "/?error=whoop&detail=" + encodeURIComponent("WHOOP a renvoye: " + q)); res.end(); return;
    }
    const redirect = "https://" + host + "/api/whoop-callback";
    const body = new URLSearchParams({
      grant_type: "authorization_code", code: code, redirect_uri: redirect,
      client_id: process.env.WHOOP_CLIENT_ID, client_secret: process.env.WHOOP_CLIENT_SECRET
    });
    const r = await fetch("https://api.prod.whoop.com/oauth/oauth2/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body
    });
    const tok = await r.json();
    if (!tok.refresh_token) {
      const d = encodeURIComponent(((tok.error || "") + " " + (tok.error_description || JSON.stringify(tok))).slice(0, 160));
      res.statusCode = 302; res.setHeader("Location", "https://" + host + "/?error=whoop&detail=" + d); res.end(); return;
    }
    res.statusCode = 302;
    res.setHeader("Location", "https://" + host + "/#whoop=" + encodeURIComponent(tok.refresh_token));
    res.end();
  } catch (e) {
    res.statusCode = 302; res.setHeader("Location", "https://" + host + "/?error=whoop&detail=" + encodeURIComponent(String((e && e.message) || e))); res.end();
  }
}

async function whoopSync(req, res, host, url) {
  res.setHeader("Content-Type", "application/json");
  try {
    let refresh = url.searchParams.get("refresh");
    if (!refresh) { const b = await readBody(req); refresh = b.refresh; }
    if (!refresh) { res.statusCode = 400; return res.end(JSON.stringify({ error: "missing refresh" })); }
    const tb = new URLSearchParams({
      grant_type: "refresh_token", refresh_token: refresh,
      client_id: process.env.WHOOP_CLIENT_ID, client_secret: process.env.WHOOP_CLIENT_SECRET, scope: "offline"
    });
    const tr = await fetch("https://api.prod.whoop.com/oauth/oauth2/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: tb
    });
    const tok = await tr.json();
    if (!tok.access_token) { res.statusCode = 401; return res.end(JSON.stringify({ error: "refresh failed", detail: tok })); }
    const H = { Authorization: "Bearer " + tok.access_token };
    const daily = {};
    const recR = await fetch("https://api.prod.whoop.com/developer/v2/recovery?limit=25", { headers: H });
    const rec = await recR.json();
    (rec.records || []).forEach(function (x) {
      const d = (x.created_at || "").slice(0, 10); const s = x.score || {}; if (!d) return;
      const o = Object.assign({}, daily[d]);
      if (s.recovery_score != null) o.recovery = Math.round(s.recovery_score);
      if (s.hrv_rmssd_milli != null) o.hrv = Math.round(s.hrv_rmssd_milli);
      if (s.resting_heart_rate != null) o.rhr = Math.round(s.resting_heart_rate);
      daily[d] = o;
    });
    const slR = await fetch("https://api.prod.whoop.com/developer/v2/activity/sleep?limit=25", { headers: H });
    const sl = await slR.json();
    (sl.records || []).forEach(function (x) {
      const d = ((x.end || x.start) || "").slice(0, 10); const s = x.score || {}; if (!d) return;
      const ss = s.stage_summary || {}; const inBed = ss.total_in_bed_time_milli; const awake = ss.total_awake_time_milli || 0;
      const o = Object.assign({}, daily[d]);
      if (s.sleep_performance_percentage != null) o.sleepPerf = Math.round(s.sleep_performance_percentage);
      if (inBed != null) o.sleepH = +(((inBed - awake) / 3600000)).toFixed(1);
      daily[d] = o;
    });
    res.statusCode = 200;
    res.end(JSON.stringify({ daily: daily, refresh: tok.refresh_token || refresh, count: Object.keys(daily).length }));
  } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: String((e && e.message) || e) })); }
}

async function withingsLogin(req, res, host) {
  const redirect = "https://" + host + "/api/withings-callback";
  const p = new URLSearchParams({
    response_type: "code", client_id: process.env.WITHINGS_CLIENT_ID || "",
    scope: "user.metrics", redirect_uri: redirect, state: "cadence01"
  });
  res.statusCode = 302;
  res.setHeader("Location", "https://account.withings.com/oauth2_user/authorize2?" + p.toString());
  res.end();
}

async function withingsCallback(req, res, host, url) {
  try {
    const code = url.searchParams.get("code");
    if (!code) throw new Error("no code");
    const redirect = "https://" + host + "/api/withings-callback";
    const body = new URLSearchParams({
      action: "requesttoken", grant_type: "authorization_code",
      client_id: process.env.WITHINGS_CLIENT_ID, client_secret: process.env.WITHINGS_CLIENT_SECRET,
      code: code, redirect_uri: redirect
    });
    const r = await fetch("https://wbsapi.withings.net/v2/oauth2", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body
    });
    const j = await r.json();
    const rt = j.body && j.body.refresh_token;
    if (!rt) {
      const d = encodeURIComponent((("status " + j.status + " ") + (j.error || JSON.stringify(j))).slice(0, 160));
      res.statusCode = 302; res.setHeader("Location", "https://" + host + "/?error=withings&detail=" + d); res.end(); return;
    }
    res.statusCode = 302;
    res.setHeader("Location", "https://" + host + "/#withings=" + encodeURIComponent(rt));
    res.end();
  } catch (e) {
    res.statusCode = 302; res.setHeader("Location", "https://" + host + "/?error=withings&detail=" + encodeURIComponent(String((e && e.message) || e))); res.end();
  }
}

async function withingsSync(req, res, host, url) {
  res.setHeader("Content-Type", "application/json");
  try {
    let refresh = url.searchParams.get("refresh");
    if (!refresh) { const b = await readBody(req); refresh = b.refresh; }
    if (!refresh) { res.statusCode = 400; return res.end(JSON.stringify({ error: "missing refresh" })); }
    const tb = new URLSearchParams({
      action: "requesttoken", grant_type: "refresh_token",
      client_id: process.env.WITHINGS_CLIENT_ID, client_secret: process.env.WITHINGS_CLIENT_SECRET, refresh_token: refresh
    });
    const tr = await fetch("https://wbsapi.withings.net/v2/oauth2", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: tb
    });
    const tj = await tr.json();
    const at = tj.body && tj.body.access_token;
    const newRefresh = (tj.body && tj.body.refresh_token) || refresh;
    if (!at) { res.statusCode = 401; return res.end(JSON.stringify({ error: "refresh failed", detail: tj })); }
    const start = Math.floor(Date.now() / 1000) - 120 * 86400;
    const mb = new URLSearchParams({ action: "getmeas", meastypes: "1,6", category: "1", startdate: String(start) });
    const mr = await fetch("https://wbsapi.withings.net/measure", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Bearer " + at }, body: mb
    });
    const mj = await mr.json();
    const daily = {};
    const grps = (mj.body && mj.body.measuregrps) || [];
    grps.forEach(function (g) {
      const d = new Date(g.date * 1000).toISOString().slice(0, 10);
      (g.measures || []).forEach(function (m) {
        const real = m.value * Math.pow(10, m.unit);
        const o = Object.assign({}, daily[d]);
        if (m.type === 1) o.weight = +real.toFixed(1);
        if (m.type === 6) o.fat = +real.toFixed(1);
        daily[d] = o;
      });
    });
    res.statusCode = 200;
    res.end(JSON.stringify({ daily: daily, refresh: newRefresh, count: Object.keys(daily).length }));
  } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ error: String((e && e.message) || e) })); }
}

/* ================= Calendrier Apple (lien « Calendrier public » iCloud, ou tout flux ICS) ================= */
// Le navigateur ne peut pas lire iCloud directement (CORS) : le serveur récupère le flux et le renvoie tel quel,
// allégé des vieux événements. Garde-fous : http(s) uniquement, ports standards, pas d'adresse IP ni d'hôte local,
// redirections vérifiées une à une, taille limitée, et la réponse doit être un calendrier (BEGIN:VCALENDAR).
function calHostRefused(h) {
  h = String(h || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h || h === "localhost" || /\.(localhost|local|internal|lan|home|arpa)$/.test(h)) return true;
  if (/^[\d.]+$/.test(h) || h.indexOf(":") !== -1) return true;
  return h.indexOf(".") === -1;
}
function icsTrim(text) {
  const minDay = new Date(Date.now() - 62 * 864e5).toISOString().slice(0, 10).replace(/-/g, "");
  return text.replace(/BEGIN:VEVENT[\s\S]*?END:VEVENT\r?\n?/g, function (blk) {
    if (/\n(RRULE|RDATE)[:;]/.test(blk)) return blk;
    const m = /\nDTEND[^:\r\n]*:(\d{8})/.exec(blk) || /\nDTSTART[^:\r\n]*:(\d{8})/.exec(blk);
    return !m || m[1] >= minDay ? blk : "";
  });
}
async function readCapped(r, max) {
  const len = +(r.headers.get("content-length") || 0);
  if (len > max) return null;
  if (!r.body || !r.body.getReader) { const t = await r.text(); return t.length > max ? null : t; }
  const reader = r.body.getReader(); const chunks = []; let n = 0;
  for (;;) {
    const x = await reader.read();
    if (x.done) break;
    n += x.value.length;
    if (n > max) { try { await reader.cancel(); } catch (e) { } return null; }
    chunks.push(Buffer.from(x.value));
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function calendarIcs(req, res, url) {
  res.setHeader("Cache-Control", "no-store");
  const fail = function (code, msg) { res.statusCode = code; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ error: msg })); };
  try {
    let target = String(url.searchParams.get("url") || "").trim();
    if (!target) { const b = await readBody(req); target = String(b.url || "").trim(); }
    if (!target) return fail(400, "lien manquant");
    target = target.replace(/^webcals?:\/\//i, "https://");
    for (let hop = 0; hop < 5; hop++) {
      let u;
      try { u = new URL(target); } catch (e) { return fail(400, "lien invalide"); }
      if (u.protocol !== "https:" && u.protocol !== "http:") return fail(400, "lien non pris en charge (webcal://, https://)");
      if (u.username || u.password || calHostRefused(u.hostname) || (u.port && u.port !== "443" && u.port !== "80")) return fail(400, "adresse refusée");
      const r = await fetch(u.toString(), { redirect: "manual", headers: { "User-Agent": "Cadence/1.0 (calendrier)", Accept: "text/calendar, text/plain, */*" }, signal: AbortSignal.timeout(12000) });
      const loc = r.headers.get("location");
      if (r.status >= 300 && r.status < 400 && loc) { target = new URL(loc, u).toString(); continue; }
      if (!r.ok) return fail(502, "le calendrier a répondu " + r.status + (r.status === 404 || r.status === 403 ? " : vérifie que le calendrier est toujours « public » et que le lien est complet" : ""));
      const text = await readCapped(r, 8 * 1024 * 1024);
      if (text == null) return fail(413, "calendrier trop volumineux");
      if (text.indexOf("BEGIN:VCALENDAR") === -1) return fail(422, "ce lien ne renvoie pas un calendrier (ICS)");
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/calendar; charset=utf-8");
      return res.end(icsTrim(text));
    }
    return fail(508, "trop de redirections");
  } catch (e) { return fail(502, "calendrier injoignable : " + String((e && e.message) || e).slice(0, 140)); }
}

/* ================= Notifications push (rappels du calendrier) ================= */
// Web Push standard (RFC 8291 / 8292) sans dépendance. Les clés VAPID sont créées une fois et rangées dans le
// même stockage que la synchro (ou lues dans VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY si tu préfères les fixer).
// Chaque appareil envoie ses prochains rappels ; /api/push-tick (à appeler toutes les 5 min par un cron)
// envoie ceux qui sont dus.
const crypto = require("crypto");
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
const b64u = function (buf) { return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const unb64u = function (s) { return Buffer.from(String(s || "").replace(/-/g, "+").replace(/_/g, "/"), "base64"); };
const pad32 = function (b) { return b.length >= 32 ? b.subarray(b.length - 32) : Buffer.concat([Buffer.alloc(32 - b.length), b]); };
function cleanDev(c) { return String(c || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 40); }
async function vapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) return { pub: process.env.VAPID_PUBLIC_KEY.trim(), priv: process.env.VAPID_PRIVATE_KEY.trim() };
  const cur = await kvCmd(["GET", "cadence:push:vapid"]);
  if (cur) return JSON.parse(cur);
  const ecdh = crypto.createECDH("prime256v1"); ecdh.generateKeys();
  await kvCmd(["SET", "cadence:push:vapid", JSON.stringify({ pub: b64u(ecdh.getPublicKey()), priv: b64u(pad32(ecdh.getPrivateKey())) }), "NX"]);
  return JSON.parse(await kvCmd(["GET", "cadence:push:vapid"]));
}
function vapidAuth(endpoint, keys, subject) {
  const enc = function (o) { return b64u(Buffer.from(JSON.stringify(o))); };
  const unsigned = enc({ typ: "JWT", alg: "ES256" }) + "." + enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject });
  const pub = unb64u(keys.pub);
  const key = crypto.createPrivateKey({ key: { kty: "EC", crv: "P-256", d: b64u(pad32(unb64u(keys.priv))), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: "jwk" });
  const sig = crypto.sign("sha256", Buffer.from(unsigned), { key: key, dsaEncoding: "ieee-p1363" });
  return "vapid t=" + unsigned + "." + b64u(sig) + ", k=" + keys.pub;
}
function encryptPush(sub, text) {
  const hmac = function (k, d) { return crypto.createHmac("sha256", k).update(d).digest(); };
  const uaPub = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  const ecdh = crypto.createECDH("prime256v1"); ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const ikm = hmac(hmac(auth, ecdh.computeSecret(uaPub)), Buffer.concat([Buffer.from("WebPush: info\0"), uaPub, asPub, Buffer.from([1])]));
  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01", "latin1")).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01", "latin1")).subarray(0, 12);
  const c = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ct = Buffer.concat([c.update(Buffer.concat([Buffer.from(text, "utf8"), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096, 0);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, ct]);
}
async function sendPush(sub, data, keys, subject, ttl) {
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: { Authorization: vapidAuth(sub.endpoint, keys, subject), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(Math.max(60, Math.round(ttl || 3600))), Urgency: "high" },
    body: encryptPush(sub, JSON.stringify(data)),
    signal: AbortSignal.timeout(10000),
  });
  return r.status;
}
function pushSubject(host) { return process.env.VAPID_SUBJECT || ("https://" + String(host || "cadence.app").replace(/[^a-zA-Z0-9.:-]/g, "")); }
function okSub(sub) {
  try {
    if (!sub || typeof sub.endpoint !== "string" || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return false;
    const u = new URL(sub.endpoint);
    if (u.protocol !== "https:" || !PUSH_HOSTS.some(function (re) { return re.test(u.hostname); })) return false;
    return unb64u(sub.keys.p256dh).length === 65 && unb64u(sub.keys.auth).length >= 16;
  } catch (e) { return false; }
}
function cleanRem(r) {
  if (!r || typeof r.id !== "string" || !isFinite(r.at) || +r.at <= 0) return null;
  const at = +r.at;
  return { id: r.id.slice(0, 120), at: at, until: isFinite(r.until) && +r.until > at ? Math.min(+r.until, at + 12 * 3600e3) : at + 30 * 60e3, title: String(r.title || "Cadence").slice(0, 90), body: String(r.body || "").slice(0, 300) };
}
function jsonOut(res, code, obj) { res.statusCode = code; res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store"); res.end(JSON.stringify(obj)); }
async function pushKey(req, res) {
  try { const k = await vapidKeys(); jsonOut(res, 200, { key: k.pub }); }
  catch (e) { jsonOut(res, 500, { error: String((e && e.message) || e) }); }
}
async function pushSubscribe(req, res) {
  try {
    const b = await readBody(req); const dev = cleanDev(b.device);
    if (dev.length < 12) return jsonOut(res, 400, { error: "appareil invalide" });
    const key = "cadence:push:dev:" + dev;
    const cur = JSON.parse((await kvCmd(["GET", key])) || "null") || {};
    let sub = cur.sub || null;
    if (b.sub) {
      if (!okSub(b.sub)) return jsonOut(res, 400, { error: "abonnement push invalide" });
      sub = { endpoint: b.sub.endpoint, keys: { p256dh: b.sub.keys.p256dh, auth: b.sub.keys.auth } };
    }
    if (!sub) return jsonOut(res, 404, { error: "aucun abonnement pour cet appareil" });
    const now = Date.now();
    const sent = {};
    Object.keys(cur.sent || {}).forEach(function (id) { if (now - cur.sent[id] < 4 * 864e5) sent[id] = cur.sent[id]; });
    const src = Array.isArray(b.rem) ? b.rem : (cur.rem || []);
    const rem = src.slice(0, 400).map(cleanRem).filter(function (r) { return r && !sent[r.id] && r.until > now; }).sort(function (x, y) { return x.at - y.at; }).slice(0, 250);
    await kvCmd(["SET", key, JSON.stringify({ sub: sub, rem: rem, sent: sent, at: now })]);
    await kvCmd(["SADD", "cadence:push:devs", dev]);
    const last = +(await kvCmd(["GET", "cadence:push:lasttick"])) || 0;
    jsonOut(res, 200, { ok: true, count: rem.length, lastTick: last });
  } catch (e) { jsonOut(res, 500, { error: String((e && e.message) || e) }); }
}
async function pushUnsubscribe(req, res) {
  try {
    const b = await readBody(req); const dev = cleanDev(b.device);
    if (dev.length < 12) return jsonOut(res, 400, { error: "appareil invalide" });
    await kvCmd(["DEL", "cadence:push:dev:" + dev]);
    await kvCmd(["SREM", "cadence:push:devs", dev]);
    jsonOut(res, 200, { ok: true });
  } catch (e) { jsonOut(res, 500, { error: String((e && e.message) || e) }); }
}
async function pushTest(req, res, host) {
  try {
    const b = await readBody(req); const dev = cleanDev(b.device);
    const raw = dev.length >= 12 ? await kvCmd(["GET", "cadence:push:dev:" + dev]) : null;
    if (!raw) return jsonOut(res, 404, { error: "appareil inconnu : réactive les notifications" });
    const rec = JSON.parse(raw);
    const st = await sendPush(rec.sub, { title: "Cadence", body: "Les notifications fonctionnent ✓ Tes rappels d'agenda arriveront ici.", tag: "cadence-test", url: "./?page=agenda" }, await vapidKeys(), pushSubject(host), 600);
    if (st === 404 || st === 410) { await kvCmd(["DEL", "cadence:push:dev:" + dev]); await kvCmd(["SREM", "cadence:push:devs", dev]); }
    jsonOut(res, 200, { ok: st >= 200 && st < 300, status: st });
  } catch (e) { jsonOut(res, 500, { error: String((e && e.message) || e) }); }
}
async function pushTick(req, res, host) {
  try {
    const now = Date.now();
    await kvCmd(["SET", "cadence:push:lasttick", String(now)]);
    const devs = (await kvCmd(["SMEMBERS", "cadence:push:devs"])) || [];
    let keys = null, sent = 0, failed = 0;
    for (const dev of devs.slice(0, 40)) {
      const key = "cadence:push:dev:" + dev;
      const raw = await kvCmd(["GET", key]);
      if (!raw) { await kvCmd(["SREM", "cadence:push:devs", dev]); continue; }
      let rec; try { rec = JSON.parse(raw); } catch (e) { continue; }
      rec.sent = rec.sent || {};
      const due = (rec.rem || []).filter(function (r) { return r.at <= now + 45e3 && now <= r.until && !rec.sent[r.id]; });
      if (!due.length) continue;
      keys = keys || await vapidKeys();
      let gone = false;
      for (const r of due.slice(0, 8)) {
        let st = 0;
        try { st = await sendPush(rec.sub, { title: r.title, body: r.body, tag: r.id, url: "./?page=agenda" }, keys, pushSubject(host), (r.until - now) / 1000); } catch (e) { st = 0; }
        if (st === 404 || st === 410) { gone = true; break; }
        if (st >= 200 && st < 300) { rec.sent[r.id] = now; sent++; } else failed++;
      }
      if (gone) { await kvCmd(["DEL", key]); await kvCmd(["SREM", "cadence:push:devs", dev]); continue; }
      rec.rem = (rec.rem || []).filter(function (r) { return !rec.sent[r.id] && r.until >= now; });
      await kvCmd(["SET", key, JSON.stringify(rec)]);
    }
    jsonOut(res, 200, { ok: true, devices: devs.length, sent: sent, failed: failed });
  } catch (e) { jsonOut(res, 500, { error: String((e && e.message) || e) }); }
}

module.exports = async function (req, res) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const url = new URL(req.url, "https://" + host);
  const path = url.searchParams.get("action") || url.pathname.replace(/^\/api\//, "").replace(/\/+$/, "");
  if (path === "whoop-login") return whoopLogin(req, res, host);
  if (path === "whoop-callback") return whoopCallback(req, res, host, url);
  if (path === "whoop-sync") return whoopSync(req, res, host, url);
  if (path === "withings-login") return withingsLogin(req, res, host);
  if (path === "withings-callback") return withingsCallback(req, res, host, url);
  if (path === "withings-sync") return withingsSync(req, res, host, url);
  if (path === "sync-push") return syncPush(req, res);
  if (path === "sync-pull") return syncPull(req, res, url);
  if (path === "calendar-ics") return calendarIcs(req, res, url);
  if (path === "push-key") return pushKey(req, res);
  if (path === "push-subscribe") return pushSubscribe(req, res);
  if (path === "push-unsubscribe") return pushUnsubscribe(req, res);
  if (path === "push-test") return pushTest(req, res, host);
  if (path === "push-tick") return pushTick(req, res, host);
  res.statusCode = 404; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ error: "route inconnue: " + path }));
};
