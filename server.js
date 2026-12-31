// CRM Creando Sueños — servidor. Sin dependencias: Node 22+ (node:sqlite).
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const PORT = +process.env.PORT || 3000, DATA = process.env.DATA_DIR || './data';
const ENV_URL = (process.env.EVO_URL || '').replace(/\/$/, ''), ENV_KEY = process.env.EVO_KEY || '';
const ADMIN = (process.env.ADMIN_EMAIL || '').toLowerCase(), SELF = process.env.SELF_URL || 'http://crm:' + PORT, PUB = (process.env.PUBLIC_URL || 'https://vertice.creandosuenosstudio.com').replace(/\/+$/, '');
fs.mkdirSync(DATA, { recursive: true });
const MEDIA = path.join(DATA, 'media'); fs.mkdirSync(MEDIA, { recursive: true });
const DOCS = path.join(DATA, 'docs'); fs.mkdirSync(DOCS, { recursive: true });
const DOC_TYPES = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'application/msword': 'doc' }, DOC_MIME = Object.fromEntries(Object.entries(DOC_TYPES).map(([m, e]) => [e, m]));
const EXT = { 'audio/ogg': 'ogg', 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/aac': 'aac', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'application/pdf': 'pdf', 'image/gif': 'gif', 'video/quicktime': 'mov', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'text/plain': 'txt', 'text/csv': 'csv', 'application/zip': 'zip', 'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx' };
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
function saveMedia(b64, mime) { const buf = Buffer.from(String(b64).replace(/^data:[^,]*,/, ''), 'base64'); if (!buf.length || buf.length > 200e6) return ''; const base = String(mime || '').split(';')[0].trim(); const name = crypto.randomBytes(10).toString('hex') + '.' + (EXT[base] || 'bin'); fs.writeFileSync(path.join(MEDIA, name), buf); return name; }
const db = new DatabaseSync(path.join(DATA, 'crm.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS docs(coll TEXT, id TEXT, data TEXT, PRIMARY KEY(coll,id));
CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY, name TEXT, role TEXT, salt TEXT, hash TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, email TEXT, exp INTEGER);
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);`);
const COLLS = ['funnels', 'leads', 'replies', 'rules', 'settings', 'boards'];
let version = Date.now();
const q = (s, ...a) => db.prepare(s).all(...a), run = (s, ...a) => db.prepare(s).run(...a);
const getDoc = (c, id) => { const r = q('SELECT data FROM docs WHERE coll=? AND id=?', c, id)[0]; return r ? JSON.parse(r.data) : null; };
db.exec('CREATE TABLE IF NOT EXISTS moves(at INTEGER, lead TEXT, f0 TEXT, c0 TEXT, f1 TEXT, c1 TEXT); CREATE INDEX IF NOT EXISTS moves_at ON moves(at);');
/* cada cambio de embudo o columna de un lead queda anotado con su fecha: de ahí sale el tablero de ventas */
const noteMove = (id, d) => { try { if (!d || d.gid) return; const p = q("SELECT json_extract(data,'$.funnel') f, json_extract(data,'$.column') c FROM docs WHERE coll='leads' AND id=?", id)[0]; if (!p || p.f !== d.funnel || p.c !== d.column) run('INSERT INTO moves(at,lead,f0,c0,f1,c1) VALUES(?,?,?,?,?,?)', Date.now(), id, p ? p.f || '' : '', p ? p.c || '' : '', d.funnel || '', d.column || ''); } catch {} };
const setDoc = (c, id, d) => { if (c === 'leads') noteMove(id, d); run('INSERT INTO docs(coll,id,data) VALUES(?,?,?) ON CONFLICT(coll,id) DO UPDATE SET data=excluded.data', c, id, JSON.stringify(d)); version++; };
const delDoc = (c, id) => { run('DELETE FROM docs WHERE coll=? AND id=?', c, id); version++; };
const all = c => q('SELECT id,data FROM docs WHERE coll=?', c).map(r => ({ id: r.id, data: JSON.parse(r.data) }));
const newId = () => crypto.randomBytes(8).toString('hex');
const meta = k => (q('SELECT v FROM meta WHERE k=?', k)[0] || {}).v;
if (!meta('secret')) run('INSERT INTO meta VALUES(?,?)', 'secret', crypto.randomBytes(18).toString('hex'));
const SECRET = meta('secret');
const setMeta = (k, v) => run('INSERT INTO meta VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v);
const MAIL_API = process.env.MAIL_API || 'https://api.brevo.com/v3/smtp/email';
const mailReady = () => !!(meta('mailKey') && meta('mailFrom'));
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
async function sendMail(to, subject, html, o) {
  o = o || {};
  if (!mailReady()) throw new Error('El correo no está conectado');
  const r = await fetch(MAIL_API, { method: 'POST', headers: { 'api-key': meta('mailKey'), 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ sender: { name: o.from || meta('mailName') || 'Vértice · Creando Sueños', email: meta('mailFrom') }, to: [{ email: to }], subject, ...(o.headers ? { headers: o.headers } : {}), ...(o.tag ? { tags: [o.tag] } : {}), htmlContent: '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#12243a;max-width:520px"><div style="background:#081423;border-radius:12px;padding:18px;text-align:center;margin-bottom:18px"><img src="' + esc(PUB) + '/logo.png" alt="Creando Sueños Studio" width="180" style="max-width:180px;height:auto;border:0;color:#ffffff;font-size:18px">' + (o.brand ? '' : '<div style="color:#22D3FF;font-size:20px;font-weight:bold;letter-spacing:1px;margin-top:8px">Vértice</div>') + '</div>' + html + '</div>' }), signal: AbortSignal.timeout(15000) });
  if (!r.ok) { let m = ''; try { m = (await r.json()).message || ''; } catch {} throw new Error('Brevo rechazó el correo' + (m ? ': ' + String(m).slice(0, 160) : ' (' + r.status + ')')); }
}
const codeBox = c => '<p style="font-size:28px;letter-spacing:6px;font-weight:bold;margin:16px 0">' + esc(c) + '</p>';
const inviteMail = (u, code) => sendMail(u.email, 'Tu acceso a Vértice, la plataforma de Creando Sueños', '<p>Hola ' + esc(u.name || '') + ',</p><p>Te dieron acceso a Vértice, la plataforma de Creando Sueños. Para entrar la primera vez:</p><ol><li>Abre <a href="' + esc(PUB) + '">' + esc(PUB) + '</a></li><li>Escribe este correo (' + esc(u.email) + ') y pulsa Entrar.</li><li>Escribe este código de ingreso y crea tu contraseña:</li></ol>' + codeBox(code) + '<p>Si no esperabas este correo, puedes ignorarlo.</p>');
/* Google Calendar (solo lectura, con cuenta de servicio) */
const G_TOKEN = process.env.G_TOKEN_URL || 'https://oauth2.googleapis.com/token', G_API = process.env.G_CAL_API || 'https://www.googleapis.com/calendar/v3';
const calKey = () => { try { const k = JSON.parse(meta('gcalKey') || ''); return k && k.client_email && k.private_key ? k : null; } catch { return null; } };
let gTok = { t: '', exp: 0, who: '' };
let gDrv = { t: '', exp: 0 };
async function gDriveToken() {
  const k = calKey(); if (!k) throw new Error('La cuenta de Google no está conectada en Vértice');
  if (gDrv.t && gDrv.exp > Date.now() + 60000) return gDrv.t;
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const input = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(input).sign(k.private_key, 'base64url');
  const r = await fetch(G_TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + input + '.' + sig, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({})); if (!r.ok || !j.access_token) throw new Error('Google rechazó la clave' + (j.error_description ? ': ' + String(j.error_description).slice(0, 120) : ''));
  gDrv = { t: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }; return gDrv.t;
}
async function gToken() {
  const k = calKey(); if (!k) throw new Error('Google Calendar no está conectado');
  if (gTok.t && gTok.exp > Date.now() + 60000 && gTok.who === k.client_email) return gTok.t;
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const input = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/calendar.events', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  let sig; try { sig = crypto.createSign('RSA-SHA256').update(input).sign(k.private_key, 'base64url'); } catch { throw new Error('La clave de Google no es válida'); }
  const r = await fetch(G_TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + input + '.' + sig, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({})); if (!r.ok || !j.access_token) throw new Error('Google rechazó la clave' + (j.error_description ? ': ' + String(j.error_description).slice(0, 120) : ''));
  gTok = { t: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000, who: k.client_email }; return gTok.t;
}
const calCache = new Map();
/* un evento creado en varios calendarios lleva el mismo grupo en todos, para poder borrarlos juntos */
const vtGrp = e => String((((e || {}).extendedProperties || {}).private || {}).vtGrupo || ''), okGrp = g => /^[a-z0-9]{8,40}$/.test(String(g || ''));
async function calEvents(id, from, to) {
  const key = id + '|' + from + '|' + to, hit = calCache.get(key); if (hit && hit.at > Date.now() - 60000) return hit.ev;
  const t = await gToken(), out = []; let page = '';
  for (let i = 0; i < 4; i++) {
    const r = await fetch(G_API + '/calendars/' + encodeURIComponent(id) + '/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=' + encodeURIComponent(new Date(from).toISOString()) + '&timeMax=' + encodeURIComponent(new Date(to).toISOString()) + (page ? '&pageToken=' + encodeURIComponent(page) : ''), { headers: { authorization: 'Bearer ' + t }, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 404 ? 'Este calendario todavía no está compartido con Vértice' : r.status === 403 ? 'Google no dio permiso para leer este calendario' : 'Google respondió ' + r.status);
    for (const e of j.items || []) { if (e.status === 'cancelled') continue; out.push({ id: e.id, title: String(e.summary || '(Sin título)').slice(0, 200), start: (e.start && (e.start.dateTime || e.start.date)) || '', end: (e.end && (e.end.dateTime || e.end.date)) || '', allDay: !!(e.start && e.start.date), where: String(e.location || '').slice(0, 200), desc: String(e.description || '').slice(0, 4000), descLong: String(e.description || '').length > 4000, rec: !!e.recurringEventId, color: /^([1-9]|1[01])$/.test(String(e.colorId || '')) ? String(e.colorId) : '', meet: e.hangoutLink || '', link: e.htmlLink || '', grp: vtGrp(e) }); }
    page = j.nextPageToken || ''; if (!page) break;
  }
  if (calCache.size > 200) calCache.clear(); calCache.set(key, { at: Date.now(), ev: out }); return out;
}
const evoUrl = () => (meta('evoUrl') || ENV_URL).replace(/\/$/, ''), evoKey = () => meta('evoKey') || ENV_KEY;
if (!meta('seeded')) {
  const s = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8'));
  for (const id in s.funnels) setDoc('funnels', id, { ...s.funnels[id], columns: s.funnels[id].columns.map(([i, n]) => ({ id: i, name: n })) });
  s.replies.forEach((n, i) => setDoc('replies', 'r' + (i + 1), { name: n, text: '', order: i + 1 }));
  s.rules.forEach((r, i) => setDoc('rules', 'k' + (i + 1), { when: r[0], reply: r[1], move: r[2], on: true, order: i + 1 }));
  setDoc('settings', 'main', { instance: '', autoLead: false, autoSend: false, autoFunnel: 'ventas', autoColumn: 'primer' });
  run('INSERT INTO meta VALUES(?,?)', 'seeded', '1');
}
try { run('ALTER TABLE users ADD COLUMN perms TEXT'); } catch {}
try { run('ALTER TABLE users ADD COLUMN fin TEXT'); } catch {}
try { run('ALTER TABLE users ADD COLUMN code TEXT'); } catch {}
try { run('ALTER TABLE users ADD COLUMN forgot INTEGER'); } catch {}
const newCode = () => String(crypto.randomInt(100000, 1000000));
for (const c of ['rcode TEXT', 'rexp INTEGER', 'rtries INTEGER', 'cal TEXT', 'funnels TEXT', 'main TEXT', 'nov INTEGER']) { try { run('ALTER TABLE users ADD COLUMN ' + c); } catch {} }
/* novedades: el equipo que ya estaba el 30 dic 2026 parte de 0 (ve todas las que tenga acumuladas); quien entre después queda en NULL y arranca solo con la última */
if (!meta('novIni')) { run('UPDATE users SET nov=0 WHERE nov IS NULL AND hash IS NOT NULL'); setMeta('novIni', '1'); }
const SECTIONS = ['resumen', 'embudos', 'chat', 'tareas', 'calendario', 'recordatorios', 'respuestas', 'finanzas', 'copiloto', 'email', 'ventas', 'terceros'], DEF_PERMS = ['resumen', 'embudos', 'chat', 'tareas', 'calendario'];
const permsOf = u => u.role === 'admin' ? [...SECTIONS, 'whatsapp', 'equipo'] : (() => { try { const a = JSON.parse(u.perms); return Array.isArray(a) ? a.filter(x => SECTIONS.includes(x)) : DEF_PERMS; } catch { return DEF_PERMS; } })();
if (ADMIN && !q('SELECT 1 FROM users WHERE email=?', ADMIN)[0]) run('INSERT INTO users(email,name,role) VALUES(?,?,?)', ADMIN, 'Administrador', 'admin');
/* tiempo del equipo en Vértice, por persona y día (hora Colombia). Solo cuenta tiempo y horas: nunca qué escribe ni qué mira.
   t0/t1: primer y último movimiento (clic, tecla, desplazamiento) · act: segundos usándola · abi: segundos con la página abierta, aunque esté en otra pestaña. Lo ven solo Juanpa y Valentina (famOk) y de ellos no se guarda nada */
db.exec('CREATE TABLE IF NOT EXISTS uso(email TEXT, day TEXT, t0 INTEGER, t1 INTEGER, act INTEGER DEFAULT 0, abi INTEGER DEFAULT 0, PRIMARY KEY(email,day))');
/* apagado hasta que Juanpa o Valentina lo prendan en Progreso, después de contarle al equipo: apagado no guarda nada */
const usoOn = () => meta('usoOn') === '1';
const usoDay = t => new Date(t - 5 * 36e5).toISOString().slice(0, 10), usoMem = new Map();
/* entre dos señales se suma el tiempo real, con tope: varias pestañas o equipos no lo duplican y un computador apagado no suma */
function usoTick(email, mov) {
  try {
    if (!usoOn() || famOk(email)) return; const now = Date.now(), day = usoDay(now), m = usoMem.get(email) || { o: 0, a: 0, w: 0, ab: 0, ac: 0, day }; usoMem.set(email, m);
    const put = (d, abi, act) => run('INSERT INTO uso(email,day,abi,act) VALUES(?,?,?,?) ON CONFLICT(email,day) DO UPDATE SET abi=abi+excluded.abi,act=act+excluded.act', email, d, Math.round(abi), Math.round(act));
    if (m.day !== day) { if (m.ab || m.ac) put(m.day, m.ab / 1000, m.ac / 1000); Object.assign(m, { o: 0, a: 0, ab: 0, ac: 0, w: 0, day }); }
    if (m.o && now - m.o < 150e3) m.ab += now - m.o; m.o = now;
    if (mov) { if (m.a && now - m.a < 330e3) m.ac += now - m.a; m.a = now; }
    if (mov || now - m.w > 60e3) { put(day, m.ab / 1000, m.ac / 1000); m.ab = m.ac = 0; m.w = now; if (mov) run('UPDATE uso SET t0=COALESCE(t0,?),t1=? WHERE email=? AND day=?', now, now, email, day); }
  } catch (e) { console.error('uso', e.message); }
}
setInterval(() => { try { run('DELETE FROM uso WHERE day<?', usoDay(Date.now() - 60 * 864e5)); } catch {} }, 12 * 36e5);
const METAS = ['espirituales', 'personales', 'profesionales', 'economicas', 'familiares'];
const settings = () => getDoc('settings', 'main') || {};

/* ---------- acceso ---------- */
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');
const FIN_PARTS = ['dashboard', 'registro', 'movimientos', 'presupuesto', 'clientes', 'reportes'];
const finOf = u => { if (u.role === 'admin') return [...FIN_PARTS]; try { const a = JSON.parse(u.fin); return Array.isArray(a) ? FIN_PARTS.filter(x => a.includes(x)) : []; } catch { return []; } };
/* Presupuesto familia: solo Juanpa (usuario principal) y Valentina, por correo. Se fija una única vez y no se puede dar desde Equipo, ni siquiera a otro administrador */
if (meta('finFam') == null || meta('finFam') === '') { const v = q("SELECT email,name FROM users WHERE role='admin' AND email<>?", ADMIN || '').filter(x => /^valen/i.test(String(x.name || '').trim())); if (v.length === 1) setMeta('finFam', JSON.stringify([v[0].email])); }
const famOk = email => { if (!email) return false; if (email === ADMIN) return true; try { return JSON.parse(meta('finFam') || '[]').includes(email); } catch { return false; } };
const funnelsOf = u => { if (u.role === 'admin') return null; try { const a = JSON.parse(u.funnels); return Array.isArray(a) ? a.map(String) : null; } catch { return null; } };
const calOf = u => { const cals = (getDoc('settings', 'main') || {}).calendars || []; if (u.cal === 'none') return ''; if (u.cal && cals.some(c => c.id === u.cal)) return u.cal; const n = String(u.name || '').trim().toLowerCase().split(/\s+/)[0]; const m = n && cals.find(c => String(c.name || '').toLowerCase().split(/\s+/)[0] === n); return m ? m.id : ''; };
const fOk = (me, fid) => !me.funnels || me.funnels.includes(String(fid));
function userOf(req) {
  const m = /(?:^|; )sid=([a-f0-9]+)/.exec(req.headers.cookie || ''); if (!m) return null;
  const s = q('SELECT email,exp FROM sessions WHERE token=?', m[1])[0]; if (!s || s.exp < Date.now()) return null;
  const u = q('SELECT email,name,role,perms,cal,funnels,fin,main,nov FROM users WHERE email=?', s.email)[0]; if (!u) return null; u.perms = permsOf(u); u.fin = finOf(u); if (famOk(u.email)) u.fin.push('familia', 'deudas'); u.funnels = funnelsOf(u); u.cal = calOf(u); return u;
}
const tries = new Map();
function limited(ip) { const now = Date.now(), t = (tries.get(ip) || []).filter(x => now - x < 600000); t.push(now); tries.set(ip, t); return t.length > 20; }

/* ---------- WhatsApp (Evolution API) ---------- */
async function evo(method, p, body, ms) {
  if (!evoUrl() || !evoKey()) throw new Error('Falta configurar la conexión de WhatsApp');
  const r = await fetch(evoUrl() + p, { method, headers: { apikey: evoKey(), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(ms || 20000) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 200) }; }
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'La clave de la conexión no es correcta' : 'WhatsApp respondió ' + r.status);
  return j;
}
const digits = s => String(s || '').replace(/\D/g, '');
const target = l => !l ? '' : /@g\.us$/.test(String(l.gid || '')) ? l.gid : (digits(l.phone) || (/@lid$/.test(String(l.lid || '')) ? l.lid : ''));
const samePhone = (a, b) => { a = digits(a); b = digits(b); return a.length >= 8 && b.length >= 8 && a.slice(-10) === b.slice(-10); };
async function instances() {
  const list = await evo('GET', '/instance/fetchInstances');
  return (Array.isArray(list) ? list : []).map(i => ({ name: i.name || i.instanceName, state: i.connectionStatus || i.state || 'close', number: digits((i.ownerJid || '').split('@')[0]), profile: i.profileName || '' }));
}
async function setHook(name) {
  const url = SELF + '/hook/' + SECRET, events = ['MESSAGES_UPSERT', 'MESSAGES_UPDATE'], p = '/webhook/set/' + encodeURIComponent(name);
  const tries = [{ webhook: { enabled: true, url, byEvents: false, base64: true, events } }, { webhook: { enabled: true, url, webhookByEvents: false, webhookBase64: true, events } }, { enabled: true, url, webhookByEvents: false, webhookBase64: true, events }, { enabled: true, url, webhook_by_events: false, webhook_base64: true, events }];
  let last; for (const body of tries) { try { await evo('POST', p, body); return; } catch (e) { last = e; } } throw last;
}
async function sendText(phone, text, quoted) {
  const inst = settings().instance; if (!inst) throw new Error('Elige primero el número de WhatsApp en la pantalla WhatsApp por QR');
  return await evo('POST', '/message/sendText/' + encodeURIComponent(inst), { number: /@(g\.us|lid)$/.test(String(phone)) ? String(phone) : digits(phone), text, linkPreview: false, ...(quoted ? { quoted } : {}) });
}
/* tras esperar a WhatsApp se vuelve a leer el lead: así no se pisa lo que cambió mientras tanto (un mensaje del cliente, una nota, un cambio de columna) */
function sentLog(id, before, entry) {
  const cur = getDoc('leads', id); if (!cur) return; if (before.lid && !cur.lid) cur.lid = before.lid;
  if (entry.rj && /@lid$/.test(entry.rj) && !cur.gid) cur.lid = entry.rj;
  const had = new Set((before.log || []).map(e => e.wid).filter(Boolean)), nuevos = (cur.log || []).filter(e => e.from === 'lead' && e.wid && !had.has(e.wid)).length;
  addLog(id, cur, entry); if (nuevos) { cur.unread = nuevos; setDoc('leads', id, cur); }
}
/* un mensaje que llega tarde (recuperado) va en su lugar por hora, no al final, y no cuenta como sin leer si ya se respondió después */
function lateLog(id, lead, entry) {
  const L = lead.log || []; if (!entry.wid || entry.wid === 'x' || !L.some(e => e.from !== 'note' && e.at > entry.at + 60e3) || L.some(e => e.wid === entry.wid)) return false;
  let i = L.length; while (i > 0 && (L[i - 1].at || 0) > entry.at) i--; lead.log = [...L.slice(0, i), entry, ...L.slice(i)].slice(-200);
  if (entry.from === 'lead' && !L.slice(i).some(e => e.from === 'me')) { lead.unread = (lead.unread || 0) + 1; lead.um = false; lead.updatedAt = Date.now(); }
  setDoc('leads', id, lead); return true;
}
function addLog(id, lead, entry) { if (entry.wid && entry.wid !== 'x') SEEN.add(entry.wid); if (lateLog(id, lead, entry)) return; const same = entry.from === 'me' && entry.wid && entry.wid !== 'x' && (lead.log || []).find(e => e.wid === entry.wid); if (same) Object.assign(same, entry, { at: same.at, st: Math.max(same.st || 0, entry.st || 0) }); else lead.log = [...(lead.log || []), entry].slice(-200); if (entry.from === 'lead') { lead.unread = (lead.um ? 0 : (lead.unread || 0)) + 1; lead.um = false; } else if (entry.from === 'me') { lead.unread = 0; lead.um = false; } lead.last = entry.text.slice(0, 80); lead.updatedAt = Date.now(); setDoc('leads', id, lead); }
const HOOKDBG = [], SEEN = new Set();
try { for (const l of all('leads')) if (l.data.gid && (l.data.tags || []).includes('Grupo')) { l.data.tags = l.data.tags.filter(t => t !== 'Grupo'); setDoc('leads', l.id, l.data); } } catch {}
try { if (getDoc('funnels', 'grupos')) { const st0 = getDoc('settings', 'main') || {}; for (const l of all('leads')) if (l.data.funnel === 'grupos') { l.data.funnel = st0.autoFunnel || 'ventas'; l.data.column = st0.autoColumn || 'primer'; setDoc('leads', l.id, l.data); } delDoc('funnels', 'grupos'); } } catch {}
const mergeLogs = (a, b) => { const seen = new Set(), out = []; for (const e of [...(a || []), ...(b || [])].sort((x, y) => (x.at || 0) - (y.at || 0))) { const key = e.wid ? 'w' + e.wid : 'x' + e.at + e.from + e.text; if (seen.has(key)) continue; seen.add(key); out.push(e); } return out.slice(-200); };
function mergeLead(fromId, intoId) { const a = getDoc('leads', fromId), b = getDoc('leads', intoId); if (!a || !b || fromId === intoId) return false; b.log = mergeLogs(a.log, b.log); if (a.lid && !b.lid) b.lid = a.lid; b.unread = (b.unread || 0) + (a.unread || 0); const last = b.log[b.log.length - 1]; if (last && last.from !== 'note') b.last = String(last.text || '').slice(0, 80); b.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0, Date.now()); if (!b.artId && (a.artId || !b.payDay)) { if (a.artId) b.artId = a.artId; if (a.payDay) b.payDay = a.payDay; } if (a.cobros && a.cobros.length) { const ya = new Set((b.cobros || []).map(x => x.id)); b.cobros = [...(b.cobros || []), ...a.cobros.filter(x => !ya.has(x.id))]; } if ((a.etq || []).length) b.etq = etqFix([...(b.etq || []), ...a.etq], intoId); { const sp = (a.sched || []).filter(s => !s.done); if (sp.length) b.sched = [...(b.sched || []), ...sp]; } setDoc('leads', intoId, b); { const fa = getDoc('cop_fichas', fromId); if (fa && !getDoc('cop_fichas', intoId)) putFicha(intoId, fa); } delDoc('leads', fromId); return true; }
async function nameGroup(id, gid) { try { const inst = settings().instance; const r = await evo('GET', '/group/findGroupInfos/' + encodeURIComponent(inst) + '?groupJid=' + encodeURIComponent(gid)); const nm = String((r && r.subject) || '').trim().slice(0, 80); const l = getDoc('leads', id); if (nm && l && (l.name === 'Grupo de WhatsApp' || !l.name)) { l.name = nm; setDoc('leads', id, l); } } catch {} }
const dbg = (why, d) => { const k = (d && d.key) || {}, t = x => { x = String(x || ''); return x ? x.replace(/^[^@]*/, n => n.length + 'c') : ''; }; HOOKDBG.push({ at: Date.now(), why, fromMe: !!k.fromMe, rj: t(k.remoteJid), alt: t(k.remoteJidAlt), spn: t(k.senderPn), part: t(k.participant), keyKeys: Object.keys(k).join(','), dKeys: Object.keys(d || {}).join(','), msgKeys: Object.keys((d && d.message) || {}).join(','), type: (d && d.messageType) || '' }); if (HOOKDBG.length > 40) HOOKDBG.shift(); };
const msgText = m => m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || (m.imageMessage ? '[Imagen] ' + (m.imageMessage.caption || '') : m.audioMessage ? '[Audio]' : m.videoMessage ? '[Video] ' + (m.videoMessage.caption || '') : m.documentMessage ? '[Documento] ' + (m.documentMessage.caption || '') : m.stickerMessage ? '[Sticker]' : m.locationMessage || m.liveLocationMessage ? '[Ubicación]' : m.contactMessage || m.contactsArrayMessage ? '[Contacto] ' + ((m.contactMessage && m.contactMessage.displayName) || '') : m.pollCreationMessage || m.pollCreationMessageV3 ? '[Encuesta] ' + ((m.pollCreationMessage || m.pollCreationMessageV3).name || '') : (m.buttonsResponseMessage && m.buttonsResponseMessage.selectedDisplayText) || (m.listResponseMessage && m.listResponseMessage.title) || (m.templateButtonReplyMessage && m.templateButtonReplyMessage.selectedDisplayText) || '');
/* responder a un mensaje puntual (la flechita de WhatsApp) */
function quoteOf(lead, w) { w = String(w || ''); if (!w || w === 'x') return null; const e = ((lead && lead.log) || []).find(x => x.wid === w && x.from !== 'note'); if (!e) return null; const q = { wid: w, text: String(e.text || '').slice(0, 160), me: e.from === 'me' }; if (e.who) q.who = e.who; if (e.kind) q.kind = e.kind; return { quoted: { key: { id: w } }, q }; }
const FWD_GAP = +process.env.FWD_GAP || 700;
const quoteSent = (r, w) => !(r && r.message) || JSON.stringify(r).includes(w);
function unwrap(m) { for (let i = 0; i < 4 && m; i++) { const w = m.ephemeralMessage || m.viewOnceMessage || m.viewOnceMessageV2 || m.viewOnceMessageV2Extension || m.documentWithCaptionMessage || m.associatedChildMessage || m.editedMessage; if (w && w.message) m = w.message; else break; } return m || {}; }
/* chulos de WhatsApp: 1 enviado, 2 entregado, 3 leído */
const ACK = { SERVER_ACK: 1, DELIVERY_ACK: 2, READ: 3, PLAYED: 3 }, ACKN = { 2: 1, 3: 2, 4: 3, 5: 3 };
function onAck(data) {
  for (const d of (Array.isArray(data) ? data : [data])) {
    if (!d) continue; const u = d.update || {}, k = d.key || {};
    const wid = String(d.keyId || k.id || d.messageId || ''), raw = d.status != null ? d.status : u.status, n = ACK[String(raw).toUpperCase()] || ACKN[raw] || 0;
    if (!wid || wid === 'x' || !n) continue; if (d.fromMe === false || k.fromMe === false) continue;
    const jid = String(d.remoteJid || k.remoteJid || ''), ph = /@s\.whatsapp\.net$/.test(jid) ? jid.split('@')[0] : '';
    const has = l => (l.data.log || []).some(e => e.wid === wid);
    const L = all('leads'); let hit = L.find(l => (jid && (l.data.gid === jid || l.data.lid === jid) || (ph && !l.data.gid && samePhone(l.data.phone, ph))) && has(l)) || L.find(has); if (!hit) continue;
    const lead = getDoc('leads', hit.id), e = lead && (lead.log || []).find(x => x.wid === wid); if (!e || e.from !== 'me' || (e.st || 0) >= n) continue;
    e.st = n; setDoc('leads', hit.id, lead);
  }
}
/* reacciones: e.rx = [{ k: quién, e: emoji, me, who }]; una por persona, vacía = la quitó */
const REACT = /^(?=.{1,24}$)(?=.*[\p{Extended_Pictographic}\p{Regional_Indicator}])[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f]+$/u;
function setRx(e, k, emoji, who) { const L = (e.rx || []).filter(x => x.k !== k); if (emoji) L.push({ k, e: emoji, ...(k === 'me' ? { me: true } : {}), ...(who ? { who } : {}) }); if (L.length) e.rx = L; else delete e.rx; }
function onReact(d, r) {
  const wid = String((r.key && r.key.id) || ''), emoji = String(r.text || ''), k = d.key || {}; if (!wid || (emoji && !REACT.test(emoji))) return;
  const jids = [k.remoteJid, k.remoteJidAlt, k.senderPn].filter(Boolean).map(String), has = l => (l.data.log || []).some(e => e.wid === wid), L = all('leads').filter(has);
  const hit = L.find(l => jids.some(j => l.data.gid === j || l.data.lid === j || (/@s\.whatsapp\.net$/.test(j) && !l.data.gid && samePhone(l.data.phone, j.split('@')[0])))) || (L.length === 1 ? L[0] : null); if (!hit) return;
  const e = hit.data.log.find(x => x.wid === wid), grp = /@g\.us$/.test(k.remoteJid || ''); if (e.from === 'note' || e.del) return;
  setRx(e, k.fromMe ? 'me' : grp ? 'p' + String(k.participant || k.participantAlt || k.participantPn || '').split('@')[0].split(':')[0] : 'lead', emoji, k.fromMe ? '' : String(d.pushName || '').slice(0, 40)); setDoc('leads', hit.id, hit.data);
}
function onHook(body) {
  const st = settings(); if (!st.instance || body.instance !== st.instance) return;
  if (/messages[._]update/i.test(body.event || '')) return onAck(body.data);
  if (!/messages[._]upsert/i.test(body.event || '')) return;
  const list = Array.isArray(body.data) ? body.data : [body.data];
  const PN = /@s\.whatsapp\.net$/, LID = /@lid$/;
  for (const d of list) {
    const k = (d && d.key) || {}; const isGroup = /@g\.us$/.test(k.remoteJid || ''); if (k.id) SEEN.add(k.id);
    const cands = [k.remoteJidAlt, k.senderPn, k.remoteJid, k.participantPn, k.participantAlt, d && d.remoteJidAlt, d && d.senderPn];
    let jid = isGroup ? k.remoteJid : cands.find(x => PN.test(x || ''));
    const lid = !isGroup && cands.find(x => LID.test(x || ''));
    if (!isGroup && jid && lid) { try { const mp = JSON.parse(meta('lidMap') || '{}'); if (mp[lid] !== jid) { mp[lid] = jid; setMeta('lidMap', JSON.stringify(mp)); } } catch {} }
    if (!jid && lid) { try { jid = JSON.parse(meta('lidMap') || '{}')[lid]; } catch {} }
    const m = unwrap(d && d.message); const mm = m.audioMessage || m.imageMessage || m.videoMessage || m.documentMessage || m.stickerMessage;
    const kind = m.audioMessage ? 'audio' : m.imageMessage || m.stickerMessage ? 'image' : m.videoMessage ? 'video' : m.documentMessage ? 'doc' : '';
    if (m.reactionMessage) { try { onReact(d, m.reactionMessage); } catch {} continue; }
    const text = msgText(m);
    if (!text) { if (!m.reactionMessage && !m.protocolMessage) dbg('sin-texto', d); continue; }
    let hit, newGroup = false;
    if (isGroup) {
      hit = all('leads').find(l => l.data.gid === jid);
      if (!hit) { if (!st.autoGroups) continue; hit = { id: newId(), data: { name: 'Grupo de WhatsApp', gid: jid, phone: '', place: '', funnel: st.autoFunnel, column: st.autoColumn, tags: [], note: '', log: [], sched: [] } }; newGroup = true; }
    }
    else {
      if (!jid && lid) { hit = all('leads').find(l => l.data.lid === lid); if (!hit) { dbg('lid-sin-numero', d); if (!st.autoLead || k.fromMe) continue; hit = { id: newId(), data: { name: String(d.pushName || 'Contacto sin número').slice(0, 60), phone: '', lid, place: '', funnel: st.autoFunnel, column: st.autoColumn, tags: [], note: 'WhatsApp no entregó el número de este contacto.', log: [], sched: [] } }; } }
      else if (!jid) { dbg('sin-jid', d); continue; }
      else {
        const phone = jid.split('@')[0]; hit = all('leads').find(l => !l.data.gid && samePhone(l.data.phone, phone));
        if (!hit) { if (!st.autoLead) continue; hit = { id: newId(), data: { name: (!k.fromMe && d.pushName) || '+' + phone, phone: '+' + phone, place: '', funnel: st.autoFunnel, column: st.autoColumn, tags: [], note: '', log: [], sched: [] } }; }
        if (lid && hit.data.lid !== lid) hit.data.lid = lid;
        if (lid) { const orphan = all('leads').find(l => l.id !== hit.id && l.data.lid === lid && !digits(l.data.phone) && !l.data.gid); if (orphan && getDoc('leads', hit.id)) { setDoc('leads', hit.id, hit.data); mergeLead(orphan.id, hit.id); hit = { id: hit.id, data: getDoc('leads', hit.id) }; } else if (orphan) { orphan.data.phone = '+' + phone; if (/^Contacto sin número$/.test(orphan.data.name || '')) orphan.data.name = '+' + phone; hit = orphan; } }
      }
    }
    const log = hit.data.log || []; if (log.some(e => e.wid && e.wid === k.id)) continue;
    if (k.fromMe) { const twin = log.slice(-6).find(e => e.from === 'me' && !e.wid && Date.now() - e.at < 60000 && (kind ? e.kind === kind : e.text === text)); if (twin) { twin.wid = k.id || 'x'; if (!twin.st) twin.st = 1; setDoc('leads', hit.id, hit.data); continue; } }
    const entry = { from: k.fromMe ? 'me' : 'lead', text: text.trim(), at: (+d.messageTimestamp || Date.now() / 1000) * 1000, wid: k.id || '' }; if (k.fromMe) entry.st = 1; if (k.remoteJid) entry.rj = String(k.remoteJid);
    if (isGroup && !k.fromMe) entry.who = String(d.pushName || '').slice(0, 40) || ('+' + digits(String(k.participantPn || k.participantAlt || k.participant || '').split('@')[0]).slice(-10));
    { const ci = (m.extendedTextMessage && m.extendedTextMessage.contextInfo) || (mm && mm.contextInfo) || (d && d.contextInfo); if (ci && ci.stanzaId && ci.quotedMessage) { const o = log.find(e => e.wid === ci.stanzaId), qt = o ? String(o.text || '') : String(msgText(unwrap(ci.quotedMessage)) || '').trim(); if (o || qt) { entry.q = { wid: String(ci.stanzaId), text: qt.slice(0, 160) }; if (o) { entry.q.me = o.from === 'me'; if (o.who) entry.q.who = o.who; if (o.kind) entry.q.kind = o.kind; } } } }
    if (kind) { entry.kind = kind; const b64 = m.base64 || d.base64 || (d.message && d.message.base64) || (mm && mm.base64); if (b64) { try { entry.media = saveMedia(b64, mm && mm.mimetype); } catch {} } if (m.documentMessage && m.documentMessage.fileName) entry.file = String(m.documentMessage.fileName).slice(0, 120); }
    addLog(hit.id, hit.data, entry);
    if (!k.fromMe && !isGroup) { try { reservaMatch(hit.id, entry.text); } catch {} try { reservaMove(hit.id, entry.text, entry.at); } catch {} }
    if (newGroup) nameGroup(hit.id, jid);
    if (picDue(hit.data)) fetchPic(hit.id);
  }
}
const FIN_URL = process.env.FIN_URL || 'https://creandosuenosstudio-code.github.io/finanzas/finanzas_CS_compartida.html'; let finCache = { html: '', at: 0 };
const FIN_CSS = `
:root{color-scheme:dark;--bg:#040A13;--surface:#0C1C2E;--surface2:#10263C;--border:#18365A;--accent:#1E86D6;--accent2:#22D3FF;--text:#EAF3FB;--muted:#93AEC6;--card-radius:14px}
html{background:#040A13}
body{background:transparent!important}
header{background:none!important;border-bottom:0!important;padding:0 0 4px!important;gap:12px;flex-wrap:wrap}
header .logo{display:none!important}
header nav{flex-wrap:wrap;gap:8px!important}
header nav button{min-height:40px;padding:0 16px!important;border-radius:22px!important;border:1px solid #1D4468!important;background:#0C1C2E!important;color:#C3D8EA!important;font-weight:600!important;font-size:.88rem!important}
header nav button:hover{border-color:#22D3FF!important;color:#fff!important}
header nav button.active{background:linear-gradient(135deg,#22D3FF,#4C8DFF)!important;border-color:transparent!important;color:#021824!important;box-shadow:0 0 22px rgba(34,211,255,.32)}
main{max-width:none!important;margin:0!important;padding:18px 2px 40px!important}
.section-header h2{font-weight:600!important;font-size:1.25rem!important}
.btn-primary{background:linear-gradient(135deg,#22D3FF,#4C8DFF)!important;color:#021824!important;box-shadow:0 0 22px rgba(34,211,255,.25)}
.loading-overlay{background:rgba(4,10,19,.88)!important}
.kpi,.card{box-shadow:0 2px 14px rgba(0,0,0,.3)}
input:focus,select:focus,textarea:focus{border-color:#22D3FF!important;box-shadow:0 0 0 2px rgba(34,211,255,.25)}
html,body{overflow-x:hidden}
.refresh-btn{min-height:38px;padding:0 14px;border-radius:12px;border:1px solid #18365A;background:rgba(12,28,46,.8);color:#93E2FF;font-weight:600;font-family:Inter,sans-serif;font-size:.85rem;cursor:pointer}.refresh-btn:hover{border-color:#22D3FF}
header .header-right{margin-left:auto}
::-webkit-scrollbar-corner{background:transparent}
::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-thumb{background:#18365A;border-radius:6px}::-webkit-scrollbar-track{background:transparent}
`;
const fin = require('./fin.js')({ db, q, run, meta, setMeta, DATA });
/* día de pago en la ficha del lead: si está enlazado con un artista de Finanzas (artId), es el mismo dato en los dos lados.
   Al guardar artistas se pasa el día a la ficha, y un artista nuevo se enlaza solo si hay un único chat con su mismo número o correo */
function paySync(auto) { try {
  if (!fin.local()) return; const A = fin.artistas(), by = new Map(A.map(c => [String(c.id), c])), L = all('leads'), used = new Set();
  for (const { id, data } of L) if (data.artId) { used.add(data.artId); const c = by.get(data.artId); if (c && (data.payDay || 0) !== fin.diaVale(c.diaPago)) { const d = getDoc('leads', id); d.payDay = fin.diaVale(c.diaPago); setDoc('leads', id, d); } }
  if (!auto) return;
  for (const c of A) { const dia = fin.diaVale(c.diaPago); if (!dia || c.estado !== 'activo' || used.has(String(c.id))) continue;
    const tel = String(c.whatsapp || c.whatsappNum || '').replace(/\D/g, ''), em = String(c.correo || '').trim().toLowerCase(), M = L.filter(l => !l.data.gid && !l.data.artId && ((tel.length >= 8 && l.data.phone && samePhone(l.data.phone, tel)) || (em && String(l.data.email || '').toLowerCase() === em)));
    if (M.length === 1) { const d = getDoc('leads', M[0].id); d.artId = String(c.id); d.payDay = dia; setDoc('leads', M[0].id, d); M[0].data.artId = d.artId; } }
} catch (e) { console.error('día de pago', e.message); } }
setTimeout(() => paySync(false), 3000);
/* la app de Finanzas lee y guarda en Vértice en vez de Google */
const finLocal = html => { if (!fin.local()) return html; let n = 0; const out = html.replace(/const SCRIPT_URL = '[^']*';/, () => { n++; return "const SCRIPT_URL = '/api/fin/data';"; }); if (!n) throw new Error('la app de finanzas cambió y no se pudo conectar a Vértice'); return out; };
const finVePres = me => ['presupuesto', 'movimientos', 'reportes', 'dashboard'].some(x => me.fin.includes(x));
/* con qué nombre firma cada persona en Finanzas: siempre el de su usuario de Vértice */
const finWho = me => { const n = String(me.name || '').trim(), first = n.split(/\s+/)[0].toLowerCase(); return ['Juanpa', 'Valen', 'Jhonfer'].find(x => x.toLowerCase() === first) || n.slice(0, 30) || String(me.email || '').split('@')[0].slice(0, 30); };
function finSkin(html, me) {
  const known = finWho(me);
  const ok = me.fin, fam = ok.includes('familia'), no = [...FIN_PARTS, 'familia', 'deudas'].filter(x => !ok.includes(x)), home = ok[0];
  const hide = no.map(x => 'header nav button[onclick*="\'' + x + '\'"],#' + x).join(',');
  const add = '<style id="vertice-skin">' + FIN_CSS + 'header .user-badge{display:none!important}' + (hide ? hide + '{display:none!important}' : '') + (ok.length < 2 ? 'header nav{display:none!important}' : '') + '</style>' + '<script>try{localStorage.setItem("cs_who",' + JSON.stringify(known).replace(/</g, '\\u003c') + ')}catch(e){}</script><script>window.__VERTICE=1;window.__FAMILIA=' + fam + '</script><title>Finanzas · Vértice</title>';
  const js = '<script>(function(){var o=window.showSection;if(typeof o!=="function")return;var ok=' + JSON.stringify(ok) + ',home=' + JSON.stringify(home) + ';' + (ok.includes('presupuesto') ? 'window.gfDesbloqueado=function(){return true};' : '')
    + 'window.showSection=function(id){return o(ok.indexOf(id)<0?home:id)};var go=function(){try{var a=document.querySelector(".section.active");if(!a||ok.indexOf(a.id)<0)o(home)}catch(e){}};go();window.addEventListener("load",go);var ov=document.querySelector(".loading-overlay");if(ov)new MutationObserver(go).observe(ov,{attributes:true});})();</script>';
  let i = html.indexOf('</head>'); if (i < 0) return html; html = html.slice(0, i) + add + html.slice(i);
  i = html.lastIndexOf('</body>'); return i < 0 ? html + js : html.slice(0, i) + js + html.slice(i);
}
/* productividad semanal (lunes a domingo, hora de Colombia) */
const BOG = -5 * 3600e3, WEEK_DAY = 6, WEEK_HOUR = 17;
function weekRange(now = Date.now()) { const d = new Date(now + BOG), dow = (d.getUTCDay() + 6) % 7, from = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow) - BOG; return { from, to: from + 7 * 864e5, key: new Date(from + BOG).toISOString().slice(0, 10) }; }
const weekLevel = p => p == null ? 'Sin tareas' : p >= 90 ? 'Destacado' : p >= 70 ? 'Bueno' : p >= 40 ? 'En progreso' : 'Bajo';
/* el avance solo cuenta las listas de lunes a sábado; próxima semana, comisiones, ideas, etc. no suman */
const isDayList = n => /^(lunes|martes|miercoles|jueves|viernes|sabado)(?![a-z])/.test(String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase());
/* igual que leadWait en public/index.html: lead enviado que nadie ha respondido, o cuyo último mensaje es del lead */
const leadWait = l => { const g = (l.log || []).filter(m => m.from === 'lead' || (m.from === 'me' && !m.auto)), e = g[g.length - 1], t0 = l.assignedAt || 0; return !g.some(m => m.from === 'me' && m.at > t0) || e.from === 'lead'; };
/* igual que chatsOf en public/index.html: burbuja roja en los embudos a cargo (campo resp), sin la columna Equipo ni los leads enviados a alguien */
const chatWait = email => { const F = new Map(all('funnels').filter(f => f.data.resp === email).map(f => [f.id, new Set((f.data.columns || []).filter(c => /^equipo$/i.test(String(c.name || '').trim())).map(c => c.id))])); return F.size ? all('leads').filter(({ data: l }) => l.unread > 0 && !l.assigned && F.has(l.funnel) && !F.get(l.funnel).has(l.column)).length : 0; };
async function weekStats(u, r) {
  const b = all('boards').find(x => x.data.owner === u.email), cards = b ? (b.data.lists || []).filter(l => isDayList(l.name)).flatMap(l => l.cards || []) : [];
  const done = cards.filter(c => c.done).length, pend = cards.filter(c => !c.done).map(c => String(c.text || '').slice(0, 120));
  let citas = null, hechas = null; const cid = calOf(u);
  if (cid && calKey()) { try { const ev = (await calEvents(cid, r.from, r.to)).filter(e => !e.allDay); citas = ev.length; hechas = ev.filter(e => new Date(e.end).getTime() <= Date.now()).length; } catch {} }
  const leads = all('leads').filter(x => x.data.assigned === u.email && leadWait(x.data)).length, chats = chatWait(u.email), tot = cards.length + leads + chats;
  const pct = tot ? Math.round(done / tot * 100) : null;
  return { email: u.email, name: u.name || u.email, total: cards.length, done, leads, chats, pend, citas, hechas, pct, level: weekLevel(pct) };
}
const weekUsers = () => q('SELECT email,name,role,cal FROM users WHERE hash IS NOT NULL');
const weekHist = () => { try { const a = JSON.parse(meta('weekHist') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const weekColor = p => p == null ? '#6b7d90' : p >= 90 ? '#0a8f5a' : p >= 70 ? '#1E86D6' : p >= 40 ? '#b7791f' : '#c0392b';
function weekMailOne(x, r) {
  const d = t => new Date(t + BOG).toISOString().slice(8, 10) + '/' + new Date(t + BOG).toISOString().slice(5, 7);
  return '<p>Hola ' + esc(String(x.name).split(' ')[0]) + ',</p><p>Así te fue en la semana del ' + d(r.from) + ' al ' + d(r.to - 864e5) + ':</p>'
    + (x.pct != null ? '<p style="font-size:30px;font-weight:bold;margin:8px 0;color:' + weekColor(x.pct) + '">' + x.pct + '% · ' + esc(x.level) + '</p><p><b>Tareas:</b> hiciste ' + x.done + ' de ' + x.total + '.</p>' : '<p>Esta semana no tuviste tareas en tu tablero.</p>')
    + (x.leads ? '<p><b>Leads sin responder:</b> ' + x.leads + '.</p>' : '')
    + (x.chats ? '<p><b>Chats sin responder:</b> ' + x.chats + '.</p>' : '')
    + (x.citas != null ? '<p><b>Citas en tu calendario:</b> ' + x.citas + '.</p>' : '')
    + (x.pend.length ? '<p><b>Te faltó:</b></p><ul>' + x.pend.slice(0, 20).map(t => '<li>' + esc(t) + '</li>').join('') + '</ul>' + (x.pend.length > 20 ? '<p>Y ' + (x.pend.length - 20) + ' más.</p>' : '') : (x.total && !x.leads && !x.chats ? '<p>No te quedó nada pendiente. ¡Semana completa!</p>' : ''))
    + '<p><a href="' + esc(PUB) + '">Abrir Vértice</a></p>';
}
function weekMailTeam(rows, r) {
  const d = t => new Date(t + BOG).toISOString().slice(8, 10) + '/' + new Date(t + BOG).toISOString().slice(5, 7), td = 'style="padding:6px 10px;border-bottom:1px solid #d5dde6;text-align:left"';
  return '<p>Resumen del equipo, semana del ' + d(r.from) + ' al ' + d(r.to - 864e5) + ':</p><table style="border-collapse:collapse;font-size:14px"><tr><th ' + td + '>Persona</th><th ' + td + '>Tareas</th><th ' + td + '>Avance</th><th ' + td + '>Citas</th><th ' + td + '>Nivel</th></tr>'
    + rows.map(x => '<tr><td ' + td + '>' + esc(x.name) + '</td><td ' + td + '>' + x.done + ' de ' + x.total + '</td><td ' + td + '>' + (x.pct == null ? '—' : x.pct + '%') + '</td><td ' + td + '>' + (x.citas == null ? '—' : x.citas) + '</td><td ' + td + '><b style="color:' + weekColor(x.pct) + '">' + esc(x.level) + '</b></td></tr>').join('') + '</table><p><a href="' + esc(PUB) + '">Abrir Vértice</a></p>';
}
async function weekReport(onlyTo, noMail) {
  const r = weekRange(), us = weekUsers(), rows = []; for (const u of us) rows.push(await weekStats(u, r));
  rows.sort((a, b) => (b.pct == null ? -1 : b.pct) - (a.pct == null ? -1 : a.pct));
  if (!onlyTo) { const hist = weekHist().filter(h => h.week !== r.key); hist.push({ week: r.key, at: Date.now(), rows: rows.map(x => ({ email: x.email, name: x.name, total: x.total, done: x.done, leads: x.leads, chats: x.chats, pct: x.pct, citas: x.citas, level: x.level, pend: x.pend.slice(0, 20) })) }); setMeta('weekHist', JSON.stringify(hist.slice(-12))); version++; }
  let sent = 0; const fail = [];
  if (noMail) return { sent, fail };
  for (const u of us) { const x = rows.find(y => y.email === u.email), to = onlyTo || u.email; if (onlyTo && u.email !== onlyTo) continue; try { await sendMail(to, 'Tu semana en Vértice: ' + (x.pct == null ? 'sin tareas' : x.pct + '% · ' + x.level), weekMailOne(x, r)); sent++; } catch (e) { fail.push(e.message); } }
  for (const u of us.filter(u => u.role === 'admin')) { if (onlyTo && u.email !== onlyTo) continue; try { await sendMail(u.email, 'Productividad del equipo esta semana', weekMailTeam(rows, r)); sent++; } catch (e) { fail.push(e.message); } }
  return { sent, fail: fail.slice(0, 3) };
}
{ const d = new Date(Date.now() + BOG); if (!meta('weekSent')) setMeta('weekSent', d.getUTCDay() === WEEK_DAY && d.getUTCHours() >= WEEK_HOUR ? weekRange().key : '-'); }
setInterval(() => { try { const d = new Date(Date.now() + BOG), r = weekRange(); if (d.getUTCDay() !== WEEK_DAY || d.getUTCHours() < WEEK_HOUR || meta('weekSent') === r.key) return; setMeta('weekSent', r.key); weekReport(null, true).catch(() => {}); } catch {} }, 60000);
/* recursos: links del equipo con su imagen */
const RES_DEF = [{ id: 'r1', name: 'Song Mission', url: 'https://songmission.com', desc: 'Nuestra app para artistas cristianos.' }, { id: 'r2', name: 'Agenda de ventas', url: 'https://creandosuenosstudio.com/', desc: 'Agenda de las llamadas grupales.' }, { id: 'r3', name: 'Agenda Juanpa', url: 'https://creandosuenosstudio.com/index-juanpa.html', desc: 'Sesiones 1 a 1 con Juanpa.' }, { id: 'r4', name: 'Agenda Catalina', url: 'https://creandosuenosstudio.com/onboarding-catalina.html', desc: 'Onboarding con Catalina.' }];
try { const st = getDoc('settings', 'main'); if (st && !Array.isArray(st.resources)) { st.resources = RES_DEF; setDoc('settings', 'main', st); } } catch {}
const RESDIR = path.join(DATA, 'res'); try { fs.mkdirSync(RESDIR, { recursive: true }); } catch {}
const dns = require('dns').promises, resBusy = new Map(), zlib = require('zlib'), GEO = {};
const privIp = ip => /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) || /^(::1|fc|fd|fe80|::ffff:)/i.test(ip);
async function safeUrl(u) { const x = new URL(u); if (x.protocol !== 'https:' && !process.env.RES_TEST) throw new Error('solo https'); if (process.env.RES_TEST) return x; if (/^[\d.]+$|:/.test(x.hostname) || /(^|\.)(localhost|local|internal|lan)$/i.test(x.hostname)) throw new Error('host no permitido'); const a = await dns.lookup(x.hostname, { all: true }); if (!a.length || a.some(r => privIp(r.address))) throw new Error('host no permitido'); return x; }
async function resThumb(r) {
  const base = path.join(RESDIR, r.id), key = 'v2|' + String(r.img || '') + '|' + r.url; let old = ''; try { old = fs.readFileSync(base + '.src', 'utf8'); } catch {}
  if (fs.existsSync(base + '.up') && fs.existsSync(base + '.img')) return true;
  if (old === key && fs.existsSync(base + '.img')) return true;
  if (old === key && fs.existsSync(base + '.none') && Date.now() - fs.statSync(base + '.none').mtimeMs < 864e5) return false;
  if (resBusy.has(r.id)) return resBusy.get(r.id);
  const job = (async () => {
    try {
      let cand = [];
      if (r.img) cand.push(r.img);
      else { const page = await safeUrl(r.url), pr = await fetch(page, { signal: AbortSignal.timeout(9000), headers: { 'user-agent': 'Mozilla/5.0 (Vertice)', accept: 'text/html' } }); const html = pr.ok ? (await pr.text()).slice(0, 400000) : '', fin = pr.url || page.href;
        const pick = re => { const m = re.exec(html); return m ? m[1] || m[2] : ''; };
        for (const v of [pick(/<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image["']/i), pick(/<meta[^>]+name=["']twitter:image["'][^>]*content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]*name=["']twitter:image["']/i), pick(/<img[^>]+src=["'](?!data:)([^"']+\.(?:jpe?g|png|webp)(?:\?[^"']*)?)["']/i), pick(/<link[^>]+rel=["']apple-touch-icon[^"']*["'][^>]*href=["']([^"']+)["']|<link[^>]+href=["']([^"']+)["'][^>]*rel=["']apple-touch-icon/i), pick(/<link[^>]+rel=["'](?:shortcut )?icon["'][^>]*href=["']([^"']+)["']|<link[^>]+href=["']([^"']+)["'][^>]*rel=["'](?:shortcut )?icon["']/i), '/favicon.ico']) { if (v) { try { cand.push(new URL(v.replace(/&amp;/g, '&'), fin).href); } catch {} } } }
      for (const c of cand.slice(0, 5)) { try { const iu = await safeUrl(c), ir = await fetch(iu, { signal: AbortSignal.timeout(9000), headers: { 'user-agent': 'Mozilla/5.0 (Vertice)' } }), ct = (ir.headers.get('content-type') || '').split(';')[0].trim(); if (!ir.ok || !/^image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon)$/.test(ct)) continue; const buf = Buffer.from(await ir.arrayBuffer()); if (buf.length < 80 || buf.length > 3e6) continue; fs.writeFileSync(base + '.img', buf); fs.writeFileSync(base + '.type', ct); fs.writeFileSync(base + '.src', key); try { fs.unlinkSync(base + '.none'); } catch {} return true; } catch {} }
    } catch {}
    try { fs.writeFileSync(base + '.src', key); fs.writeFileSync(base + '.none', ''); fs.unlinkSync(base + '.img'); } catch {} return false;
  })().finally(() => resBusy.delete(r.id));
  resBusy.set(r.id, job); return job;
}
/* Copiloto Ruta 500: cerebro (metodología, reglas, clases), preguntas con IA y preguntas frecuentes */
const AI_API = process.env.AI_API || 'https://api.anthropic.com/v1/messages', AI_MODEL = process.env.AI_MODEL || 'claude-sonnet-5-5';
const copCfg = () => getDoc('cop_cfg', 'main') || { metodo: '', reglas: '', extra: '', coord: '', est: [], modulos: [] };
const copTxt = (x, n) => String(x == null ? '' : x).slice(0, n);
const copList = (x, n) => (Array.isArray(x) ? x : String(x || '').split('\n')).map(y => String(y).trim()).filter(Boolean).slice(0, 60).map(y => y.slice(0, n));
/* Ficha del artista en el Copiloto: va aparte del lead para no cargarla en cada refresco (por eso no sube "version") */
const FICHA_TXT = { artistico: 200, genero: 200, estacion: 40, horas: 60, redes: 3000, sobre: 60000, meta: 60000, frena: 60000 };
const FICHA_ITEM = { reuniones: { tipo: 60, fecha: 10, link: 1000, texto: 60000 }, plan: { t: 2000, fecha: 10, hecho: 0 }, proceso: { t: 20000, at: 0 } };
const putFicha = (id, d) => run('INSERT INTO docs(coll,id,data) VALUES(?,?,?) ON CONFLICT(coll,id) DO UPDATE SET data=excluded.data', 'cop_fichas', id, JSON.stringify(d));
function fichaOp(id, b, me) {
  const f = getDoc('cop_fichas', id) || {}, txt = (v, n, k) => { v = String(v == null ? '' : v); if (v.length > n) throw new Error('El texto es demasiado largo (máximo ' + n + ' caracteres)'); return v; };
  if (b.op === 'set') { const d = b.data || {}; for (const k in FICHA_TXT) if (d[k] !== undefined) f[k] = txt(d[k], FICHA_TXT[k]); }
  else {
    const k = String(b.k || ''), F = Object.hasOwn(FICHA_ITEM, k) && FICHA_ITEM[k], it = b.item || {}, iid = String(it.id || ''); if (!F || !/^[\w-]{1,40}$/.test(iid)) throw new Error('Dato inválido');
    let L = Array.isArray(f[k]) ? f[k] : [];
    if (b.op === 'del') L = L.filter(x => x.id !== iid);
    else if (b.op === 'item') {
      const cur = L.find(x => x.id === iid), n = cur || { id: iid, at: Date.now(), by: me.email };
      for (const c in F) if (it[c] !== undefined) { if (c === 'hecho') n.hecho = !!it.hecho; else if (c === 'at') { if (!cur && +it.at > 0) n.at = Math.min(+it.at, Date.now()); } else n[c] = txt(it[c], F[c]); }
      if (!cur) { if (L.length >= 300) throw new Error('Ya hay demasiados registros en esta ficha'); L = [...L, n]; }
    } else throw new Error('Operación inválida');
    f[k] = L;
  }
  f.at = Date.now(); f.by = me.email; putFicha(id, f); return f;
}
/* Retención: un caso por solicitud de cancelación. El catálogo de ofertas vive solo en la base de datos, no en este repositorio (es público). No sube "version" */
const RET_TXT = { artista: 200, leadId: 60, fecha: 10, canal: 40, motivo: 80, notas: 20000, oferta1: 60, resp1: 20, oferta2: 60, resp2: 20, resultado: 20, cierre: 10, estado: 40, proximo: 10, accion: 2000, estado30: 40, estado90: 40 };
const RET_BEN = { oferta: 60, beneficio: 500, responsable: 120, limite: 10, entrega: 10, notas: 2000 };
function retOp(b, me, admin) {
  const err = (m, st) => { const e = new Error(m); e.st = st; throw e; };
  if (b.op === 'list') return { casos: all('cop_ret').map(x => ({ ...x.data, id: x.id })), cat: getDoc('cop_cfg', 'ret') };
  if (b.op === 'cat') { if (!admin) err('Solo el administrador', 403); const c = b.cat; if (!c || !Array.isArray(c.ofertas) || !Array.isArray(c.motivos) || JSON.stringify(c).length > 60000) err('Catálogo inválido'); setQuiet('cop_cfg', 'ret', c); return { ok: true }; }
  const id = String(b.id || ''), cur = b.op === 'add' ? null : /^[\w-]{1,60}$/.test(id) && getDoc('cop_ret', id);
  if (b.op !== 'add' && !cur) err('Ese caso ya no existe', 404);
  if (b.op === 'del') { run('DELETE FROM docs WHERE coll=? AND id=?', 'cop_ret', id); return { ok: true }; }
  if (b.op !== 'add' && b.op !== 'save') err('Operación inválida');
  if (cur && cur.at !== b.rev) err('Otra persona cambió este caso. Se cargó la versión más reciente.', 409);
  const d = b.data || {}, n = cur ? { ...cur } : { creado: Date.now(), por: me.email };
  for (const k in RET_TXT) n[k] = copTxt(d[k], RET_TXT[k]).trim();
  if (!n.artista) err('Escribe el nombre del artista.');
  n.tarifa = Math.min(100000, Math.max(0, Number(d.tarifa) || 0));
  n.beneficios = (Array.isArray(d.beneficios) ? d.beneficios : []).slice(0, 40).map(x => { const o = {}; for (const k in RET_BEN) o[k] = copTxt((x || {})[k], RET_BEN[k]).trim(); return o; });
  if (!cur) n.idCaso = 'R ' + String(all('cop_ret').reduce((m, x) => Math.max(m, Number(String(x.data.idCaso || '').replace(/\D/g, '')) || 0), 0) + 1).padStart(3, '0');
  n.at = Math.max(Date.now(), ((cur && cur.at) || 0) + 1); n.by = me.email; const nid = cur ? id : newId(); setQuiet('cop_ret', nid, n); return { ok: true, id: nid, at: n.at, idCaso: n.idCaso, by: n.by, creado: n.creado };
}
/* actualizar Vértice sin entrar a Hostinger: trae la versión nueva de este mismo repositorio; las pantallas cambian al instante y solo se reinicia si cambió el servidor */
const execFile = (cmd, args) => new Promise((ok, ko) => require('child_process').execFile(cmd, args, { cwd: __dirname, timeout: 60000, maxBuffer: 5e6 }, (e, out, er) => e ? ko(new Error(String(er || e.message).trim().slice(0, 300))) : ok(String(out).trim())));
const pageVer = () => { try { return crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'public', 'index.html'))).digest('hex').slice(0, 12); } catch { return ''; } };
let PAGE_VER = pageVer(), updBusy = false;
async function updCheck() {
  await execFile('git', ['fetch', '--depth', '50', 'origin', 'main']); const cur = await execFile('git', ['rev-parse', 'HEAD']), next = await execFile('git', ['rev-parse', 'FETCH_HEAD']); if (cur === next) return { ready: false };
  const files = (await execFile('git', ['diff', '--name-only', 'HEAD', 'FETCH_HEAD'])).split('\n').filter(Boolean), log = (await execFile('git', ['log', '--format=%s', '-20', 'HEAD..FETCH_HEAD'])).split('\n').filter(Boolean);
  return { ready: true, next, log, restart: files.some(f => !f.startsWith('public/')) };
}
async function updApply(next) {
  const c = await updCheck(); if (!c.ready) return c; if (c.next !== next) throw new Error('Salió otra versión más nueva. Vuelve a buscar.');
  if (c.restart) { const t = path.join(require('os').tmpdir(), 'vertice-check.js'); fs.writeFileSync(t, await execFile('git', ['show', 'FETCH_HEAD:server.js'])); await execFile(process.execPath, ['--check', t]).catch(() => { throw new Error('La versión nueva tiene un error y no se instaló. Vértice sigue igual.'); }); }
  await execFile('git', ['reset', '--hard', 'FETCH_HEAD']); PAGE_VER = pageVer(); version++; return c;
}
function copImport(keyHex) {
  const f = path.join(__dirname, 'seed', 'copiloto.enc'); if (!fs.existsSync(f)) throw new Error('No hay archivo para importar');
  const raw = fs.readFileSync(f), key = Buffer.from(String(keyHex), 'hex'); if (key.length !== 32) throw new Error('La llave no es válida');
  const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12)); d.setAuthTag(raw.subarray(12, 28));
  let seed; try { seed = JSON.parse(require('zlib').gunzipSync(Buffer.concat([d.update(raw.subarray(28)), d.final()])).toString('utf8')); } catch { throw new Error('La llave no abre el archivo'); }
  const old = copCfg();
  setDoc('cop_cfg', 'main', { metodo: old.metodo || copTxt(seed.cfg.metodo, 60000), reglas: old.reglas || copTxt(seed.cfg.reglas, 60000), extra: old.extra || copTxt(seed.cfg.extra, 60000), coord: old.coord || copTxt(seed.cfg.coord, 60), est: seed.est || [], modulos: seed.modulos || [], at: Date.now() });
  let nc = 0, nf = 0;
  if (!all('cop_clases').length) for (const c of seed.clases || []) { setDoc('cop_clases', /^[\w-]{1,40}$/.test(c.id) ? c.id : newId(), { estacion: copTxt(c.estacion, 20), modulo: copTxt(c.modulo, 200), titulo: copTxt(c.titulo, 300), profesor: copTxt(c.profesor, 120), orden: Number(c.orden) || 0, resumen: copTxt(c.resumen, 8000), puntos: copList(c.puntos, 1200), pasos: copList(c.pasos, 1200), herramientas: copList(c.herramientas, 200), paraResponder: copTxt(c.paraResponder, 2000) }); nc++; }
  if (!all('cop_faq').length) for (const q0 of seed.faq || []) { setDoc('cop_faq', newId(), { pregunta: copTxt(q0.pregunta, 2000), respuesta: copTxt(q0.respuesta, 6000), at: Date.parse(q0.creado) || Date.now() }); nf++; }
  return { clases: nc, faq: nf };
}
function copRelevant(qs) {
  const est = Object.fromEntries((copCfg().est || []).map(e => [e.id, e.nombre])), pal = [...new Set(String(qs).toLowerCase().match(/[a-zñáéíóúü0-9]{4,}/g) || [])];
  const blocks = all('cop_clases').map(({ data: c }) => { const p = ['[' + (est[c.estacion] || c.estacion) + ' · módulo ' + (c.modulo || '') + ' · clase «' + c.titulo + '»]']; if (c.resumen) p.push(c.resumen); if ((c.puntos || []).length) p.push('Puntos clave: ' + c.puntos.join('; ')); if ((c.pasos || []).length) p.push('Pasos: ' + c.pasos.join('; ')); if (c.paraResponder) p.push('Útil cuando: ' + c.paraResponder); const t = p.join(' '), n = t.toLowerCase(); let sc = pal.filter(w => n.includes(w)).length; if (/Guía de respuestas/.test(c.modulo || '')) sc += 1000; return { t, sc }; }).sort((a, b) => b.sc - a.sc);
  let out = '', tot = 0; for (const b of blocks) { if (tot + b.t.length > 60000) break; out += b.t + '\n'; tot += b.t.length; } return out || '(sin clases relevantes)';
}
async function copAsk(qs, hist) {
  const key = meta('aiKey'); if (!key) throw new Error('La inteligencia artificial todavía no está conectada.');
  const c = copCfg(), conv = (Array.isArray(hist) ? hist : []).slice(-12).map(m => (m.rol === 'tu' ? 'Pregunta' : 'Copiloto') + ': ' + copTxt(m.texto, 3000)).join('\n');
  const prompt = 'Eres el copiloto de Ruta 500, la comunidad de Juanpa (Creando Sueños Studio) para artistas cristianos. Te hacen una pregunta sobre la comunidad, Skool, las clases o la metodología. Responde con la metodología, la biblioteca de clases y la guía del chat interno. Si la respuesta no está en el material, dilo y sugiere decir «déjame averiguo y te confirmo». Lenguaje claro, español latino, tuteo, cálido y de fe. Máximo 200 palabras. Responde solo con el texto de la respuesta, sin títulos ni formato.\n\nMETODOLOGÍA:\n' + c.metodo + '\n\nREGLAS:\n' + c.reglas + '\n\nBIBLIOTECA DE CLASES Y GUÍA DEL CHAT INTERNO:\n' + copRelevant(qs) + '\n\nCRITERIOS EXTRA DE JUANPA:\n' + (String(c.extra || '').trim() || '(ninguno)') + '\n\nCONVERSACIÓN HASTA AHORA:\n' + conv + '\nPregunta: ' + qs;
  const r = await fetch(AI_API, { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: AI_MODEL, max_tokens: 900, messages: [{ role: 'user', content: prompt }] }), signal: AbortSignal.timeout(60000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 ? 'La llave de la inteligencia artificial no es válida.' : r.status === 429 ? 'Se alcanzó el límite de uso por ahora. Intenta en unos minutos.' : r.status === 400 && /credit|billing/i.test(JSON.stringify(j)) ? 'La cuenta de inteligencia artificial no tiene saldo.' : 'La inteligencia artificial respondió ' + r.status);
  const t = ((j.content || []).find(x => x && x.type === 'text') || {}).text || ''; if (!t.trim()) throw new Error('No llegó respuesta. Intenta de nuevo.'); return t.trim();
}
/* ---------- email marketing ---------- */
const setQuiet = (c, id, d) => run('INSERT INTO docs(coll,id,data) VALUES(?,?,?) ON CONFLICT(coll,id) DO UPDATE SET data=excluded.data', c, id, JSON.stringify(d));
const MAIL_RE = /^[^@\s<>"']+@[^@\s<>"']+\.[a-z]{2,}$/i, bajaTok = id => crypto.createHmac('sha256', String(SECRET)).update('baja:' + id).digest('hex').slice(0, 24);
const MAIL_DAILY = () => Math.max(1, Math.min(5000, +meta('mailDaily') || 280));
const mailDay = () => { let d = {}; try { d = JSON.parse(meta('mailDay') || '{}'); } catch {} const k = new Date().toISOString().slice(0, 10); return d.k === k ? d : { k, n: 0 }; };
const mailOutOwn = () => { try { return new Set(JSON.parse(meta('mailOut') || '[]')); } catch { return new Set(); } };
/* correos que no sirven (no existen, bloqueados, rebotan) o que pidieron baja / marcaron spam según Brevo: quedan fuera de las campañas */
const jMeta = k => { try { const o = JSON.parse(meta(k) || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
const mailBad = () => jMeta('mailBad'), BAD_FIJO = ['baja', 'spam'];
const mailOut = () => { const s = mailOutOwn(); for (const e in mailBad()) s.add(e); return s; };
let badBusy = null, badNote = '';
const badSync = () => badBusy || (badBusy = badSync0().catch(e => { badNote = e.message; throw e; }).finally(() => { badBusy = null; }));
async function badSync0() {
  const base = MAIL_API.replace(/\/smtp\/email$/, ''); if (base === MAIL_API || !mailReady()) throw new Error('El correo (Brevo) no está conectado en Vértice');
  const iso = t => new Date(t + BOG).toISOString().slice(0, 10), from = iso(Date.now() - 29 * 864e5), to = iso(Date.now()), P = {};
  /* Brevo limita cuántas consultas acepta: se pide todo junto y, si responde 429, se espera y se reintenta */
  const EV = ['delivered', 'hardBounces', 'softBounces', 'blocked', 'invalid', 'spam', 'unsubscribed'], zz = ms => new Promise(z => setTimeout(z, ms));
  for (let off = 0, tries = 0; off < 100000;) {
    const r = await fetch(base + '/smtp/statistics/events?limit=2500&offset=' + off + '&startDate=' + from + '&endDate=' + to, { headers: { 'api-key': meta('mailKey'), accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    if (r.status === 429 && tries++ < 6) { const w = +r.headers.get('x-sib-ratelimit-reset') || +r.headers.get('retry-after') || 0; badNote = 'Brevo pidió esperar' + (w ? ' ' + w + ' s' : ''); await zz(Math.min(3600, Math.max(w + 2, 15 * tries)) * 1000 / (process.env.CATCH_FAST ? 100 : 1)); continue; }
    if (!r.ok) throw new Error('Brevo respondió ' + r.status + ' al leer los rebotes'); const L = (await r.json()).events || [];
    for (const x of L) { const ev = String(x.event || ''), em = String(x.email || '').trim().toLowerCase(), at = Date.parse(x.date) || 0; if (!EV.includes(ev) || !em || !at) continue; const o = P[em] = P[em] || {}, c = o[ev] = o[ev] || { n: 0, at: 0, why: '' }; c.n++; if (at >= c.at) { c.at = at; c.why = String(x.reason || '').slice(0, 200); } }
    if (L.length < 2500) break; off += 2500; await zz(1500);
  }
  badNote = '';
  const bad = mailBad(), ok = jMeta('mailBadOk'), put = (em, k, c) => { bad[em] = { k, at: c.at, why: c.why, n: c.n }; };
  for (const em in P) { const o = P[em], dl = o.delivered ? o.delivered.at : 0, nuevo = c => c && c.at > dl && c.at > (+ok[em] || 0);
    if (o.spam) put(em, 'spam', o.spam); else if (o.unsubscribed) put(em, 'baja', o.unsubscribed); else if (bad[em] && BAD_FIJO.includes(bad[em].k)) continue;
    else if (nuevo(o.hardBounces)) put(em, 'noexiste', o.hardBounces); else if (nuevo(o.invalid)) put(em, 'noexiste', o.invalid); else if (nuevo(o.blocked)) put(em, 'bloqueado', o.blocked);
    else if (nuevo(o.softBounces) && o.softBounces.n >= 2) put(em, 'rebota', o.softBounces); else if (bad[em] && dl > bad[em].at) delete bad[em]; }
  setMeta('mailBad', JSON.stringify(bad)); setMeta('mailBadAt', String(Date.now())); return bad;
}
setTimeout(() => badSync().catch(() => {}), 45e3); setInterval(() => badSync().catch(() => {}), 6 * 3600e3);
let brevoCache = { at: 0, list: [] };
async function brevoList() {
  if (Date.now() - brevoCache.at < 5 * 60e3) return brevoCache.list;
  const base = MAIL_API.replace(/\/smtp\/email$/, ''), id = +meta('brevoList') || 5, out = []; if (base === MAIL_API || !mailReady()) return [];
  for (let off = 0; off < 20000; off += 500) { const r = await fetch(base + '/contacts/lists/' + id + '/contacts?limit=500&offset=' + off + '&sort=desc', { headers: { 'api-key': meta('mailKey'), accept: 'application/json' }, signal: AbortSignal.timeout(20000) }); if (!r.ok) { let m = ''; try { m = String((await r.json()).message || ''); } catch {} throw new Error('Brevo respondió ' + r.status + ' al leer la lista de contactos' + (m ? ': ' + m.slice(0, 160) : '')); } const j = await r.json(); const c = j.contacts || [];
    for (const x of c) { const em = String(x.email || '').trim().toLowerCase(); if (!MAIL_RE.test(em) || x.emailBlacklisted) continue; out.push({ id: 'e:' + em, email: em, name: String((x.attributes && (x.attributes.NOMBRE || x.attributes.FIRSTNAME)) || '').slice(0, 80) }); } if (c.length < 500) break; }
  brevoCache = { at: Date.now(), list: out }; return out;
}
const cKey = em => crypto.createHash('sha1').update(em).digest('hex').slice(0, 20);
function contactUp(em, name, at) { em = String(em || '').trim().toLowerCase(); if (!MAIL_RE.test(em)) return false; const id = cKey(em), cur = getDoc('contacts', id); setQuiet('contacts', id, { email: em, name: String(name || (cur && cur.name) || '').slice(0, 80), at: (cur && cur.at) || +at || Date.now(), src: 'landing' }); return !cur; }
async function mailAudienceAny(me, a) {
  if (a && Array.isArray(a.funnels) && a.funnels.length) { /* varios embudos en una sola campaña, sin repetir correos */
    const R = { list: [], sin: 0, baja: 0, total: 0, landing: 0 }, seen = new Set();
    for (const f of [...new Set(a.funnels.map(String))].slice(0, 30)) { if (!f || !getDoc('funnels', f)) continue; const x = await mailAudienceAny(me, { funnel: f }); for (const y of x.list) if (!seen.has(y.email)) { seen.add(y.email); R.list.push(y); } for (const k of ['sin', 'baja', 'total', 'landing']) R[k] += x[k] || 0; }
    return R;
  }
  const fidA = String((a && a.funnel) || '');
  if (fidA !== '__landing') {
    /* quien reserva en la landing es un lead de ventas: sus correos van con ese embudo (y con "todos") aunque aún no estén en una ficha */
    const r = mailAudience(me, a), home = (getDoc('settings', 'main') || {}).autoFunnel || 'ventas'; r.landing = 0;
    if (String((a && a.column) || '') || (fidA && fidA !== home) || !fOk(me, home)) return r;
    const out = mailOut(), inLead = new Set(all('leads').map(l => String(l.data.email || '').trim().toLowerCase()).filter(Boolean)), seen = new Set(r.list.map(x => x.email));
    for (const x of all('contacts')) { const em = x.data.email; if (!em || inLead.has(em) || seen.has(em)) continue; r.total++; if (out.has(em)) { r.baja++; continue; } seen.add(em); r.list.push({ id: 'e:' + em, email: em, name: x.data.name || '' }); r.landing++; }
    return r;
  }
  const out = mailOut(), bajaLead = new Set(all('leads').filter(l => l.data.noMail && l.data.email).map(l => String(l.data.email).trim().toLowerCase())), L = all('contacts').map(x => ({ id: 'e:' + x.data.email, email: x.data.email, name: x.data.name || '' })), seen = new Set(), list = []; let baja = 0;
  for (const x of L) { if (out.has(x.email) || bajaLead.has(x.email)) { baja++; continue; } if (seen.has(x.email)) continue; seen.add(x.email); list.push(x); }
  return { list, sin: 0, baja, total: L.length };
}
function mailAudience(me, a) {
  const fid = String((a && a.funnel) || ''), col = String((a && a.column) || ''), seen = new Set(), list = [], outE = mailOut(), L = all('leads'), out = new Set(L.filter(l => l.data.noMail && l.data.email).map(l => String(l.data.email).trim().toLowerCase())); let sin = 0, baja = 0, total = 0;
  for (const l of L) { const d = l.data; if ((d.gid && !String(d.email || '').trim()) || !fOk(me, d.funnel) || (fid && d.funnel !== fid) || (fid && col && d.column !== col)) continue; total++;
    const em = String(d.email || '').trim().toLowerCase(); if (!MAIL_RE.test(em)) { sin++; continue; } if (d.noMail || out.has(em) || outE.has(em)) { baja++; continue; } if (seen.has(em)) continue; seen.add(em); list.push({ id: l.id, email: em, name: String(d.name || '').slice(0, 80) }); }
  return { list, sin, baja, total };
}
function mailHtml(c, r) {
  const first = String(r.name || '').replace(/[^\p{L}\p{N} .'-]/gu, ' ').trim().split(/\s+/)[0] || '', fill = t => String(t).replace(first ? /\{nombre\}/gi : /[ \t]*\{nombre\}/gi, first); /* sin nombre: "Hola," y no "Hola ," */
  const para = esc(fill(c.body)).split(/\n{2,}/).map(p => '<p style="margin:0 0 14px">' + p.replace(/\n/g, '<br>').replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '<a href="$1" style="color:#0b6fc2">$1</a>') + '</p>').join('');
  const btn = c.btnText && /^https:\/\/[^\s"<>]+$/.test(c.btnUrl || '') ? '<p style="margin:22px 0;text-align:center"><a href="' + esc(c.btnUrl) + '" style="display:inline-block;background:#1AA6F0;color:#ffffff;font-weight:bold;text-decoration:none;padding:13px 26px;border-radius:26px">' + esc(fill(c.btnText)) + '</a></p>' : '';
  const out = String(r.id).startsWith('e:') ? PUB + '/baja/e/' + Buffer.from(r.email).toString('base64url') + '/' + bajaTok('e:' + r.email) : PUB + '/baja/' + r.id + '/' + bajaTok(r.id);
  return { html: para + btn + '<p style="margin-top:28px;padding-top:14px;border-top:1px solid #d9e2ec;font-size:12px;color:#6b7c8f">Recibes este correo porque estás en contacto con Creando Sueños Studio. Si no quieres recibir más correos nuestros, <a href="' + esc(out) + '" style="color:#6b7c8f">date de baja aquí</a>.</p>', out, subject: fill(c.subject) };
}
let mailBusy = false; const CSTATS = new Map();
async function mailWorker() {
  if (mailBusy || !mailReady()) return; mailBusy = true;
  try {
    for (const row of all('campaigns')) { let c = row.data;
      if (c.status === 'programada' && c.when <= Date.now()) { const tarde = Date.now() - c.when > 6 * 3600e3; c.status = tarde ? 'pausada' : 'enviando'; c.note = tarde ? 'No salió a su hora porque Vértice estaba apagado. Revisa si todavía sirve y pulsa Continuar.' : ''; setQuiet('campaigns', row.id, c); }
      if (c.status !== 'enviando') continue; let fails = 0, since = 0;
      for (const r of c.list) { if (r.st) continue; const live = getDoc('campaigns', row.id); if (!live || live.status !== 'enviando') break;
        const day = mailDay(); if (day.n >= MAIL_DAILY()) { c.note = 'Se llegó al tope de ' + MAIL_DAILY() + ' correos por día. Sigue sola mañana.'; setQuiet('campaigns', row.id, c); mailBusy = false; return; }
        const isE = String(r.id).startsWith('e:'), lead = isE ? {} : getDoc('leads', r.id); if (!lead || lead.noMail || mailOut().has(r.email) || all('leads').some(x => x.data.noMail && String(x.data.email || '').trim().toLowerCase() === r.email)) { r.st = 'x'; c.skip = (c.skip || 0) + 1; continue; }
        /* si después de programarla la persona pasó a un embudo que no se eligió (por ejemplo, ya es cliente), no se le envía */
        if (Array.isArray(c.funnels) && c.funnels.length && all('leads').some(x => String(x.data.email || '').trim().toLowerCase() === r.email && !c.funnels.includes(x.data.funnel))) { r.st = 'x'; c.skip = (c.skip || 0) + 1; continue; }
        try { const m = mailHtml(c, r); await sendMail(r.email, m.subject, m.html, { brand: true, from: 'Creando Sueños Studio', tag: 'camp-' + row.id, headers: { 'List-Unsubscribe': '<' + m.out + '>' } }); c.tag = 1; r.st = 'ok'; c.sent = (c.sent || 0) + 1; fails = 0; day.n++; setMeta('mailDay', JSON.stringify(day)); }
        catch (e) { r.st = 'err'; c.fail = (c.fail || 0) + 1; c.lastErr = String(e.message).slice(0, 200); if (++fails >= 5) { r.st = ''; c.fail--; c.status = 'pausada'; c.note = 'Se pausó porque Brevo rechazó 5 correos seguidos: ' + c.lastErr; setQuiet('campaigns', row.id, c); mailBusy = false; return; } }
        c.note = ''; if (++since >= 5) { since = 0; const lv = getDoc('campaigns', row.id); if (lv && lv.status !== 'enviando') { c.status = lv.status; c.note = lv.note || ''; setQuiet('campaigns', row.id, c); break; } setQuiet('campaigns', row.id, c); }
        await new Promise(z => setTimeout(z, 1200 + Math.random() * 600));
      }
      const live = getDoc('campaigns', row.id); if (live && live.status !== 'enviando') { c.status = live.status; c.note = live.note || c.note || ''; } else if (c.status === 'enviando' && c.list.every(r => r.st)) { c.status = 'enviada'; c.endAt = Date.now(); }
      setQuiet('campaigns', row.id, c);
    }
  } catch {} finally { mailBusy = false; }
}
setInterval(mailWorker, 60000); setTimeout(mailWorker, 15000);
/* ---------- reservas de la landing: guarda el correo en el lead cuando llega su mensaje de WhatsApp ---------- */
const rNorm = t => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ ]/g, ' ').replace(/\s+/g, ' ').trim();
const reservas = () => { try { const a = JSON.parse(meta('reservas') || '[]'); return Array.isArray(a) ? a.filter(x => x && Date.now() - x.at < 4 * 864e5) : []; } catch { return []; } };
const RES_RE = /hola,?\s+soy\s+(.{2,80}?)\s+y quiero conocer la comunidad ruta 500/i;
function reservaNueva(o) {
  const n = String(o.nombre || '').trim().slice(0, 80), e = String(o.correo || '').trim().toLowerCase().slice(0, 120); if (!n || !MAIL_RE.test(e)) return false;
  try { contactUp(e, n.split(/\s+/)[0], Date.now()); } catch {}
  const L = reservas().filter(x => !(x.e === e && rNorm(x.n) === rNorm(n))); const r = { n, e, i: String(o.inicio || '').slice(0, 40), at: Date.now() }; L.push(r);
  const k = rNorm(n), since = Date.now() - 3 * 3600e3;
  const hit = all('leads').filter(l => !l.data.gid && !l.data.email && (l.data.log || []).some(m => m.from === 'lead' && m.at > since && (RES_RE.exec(m.text || '') || [])[1] && rNorm(RES_RE.exec(m.text)[1]) === k));
  if (hit.length === 1) { const d = getDoc('leads', hit[0].id); d.email = e; setDoc('leads', hit[0].id, d); r.lead = hit[0].id; }
  setMeta('reservas', JSON.stringify(L.slice(-600))); return true;
}
/* reserva de la landing: el lead se mueve solo a la columna del día y la hora (Colombia) que eligió */
const colKey = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
function reservaMove(leadId, text, msgAt) {
  const t = String(text || ''); if (!/reserv/i.test(t)) return false;
  const dm = /(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)/i.exec(t), hm = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?\s*,?\s*hora\s+(?:de\s+)?colombia/i.exec(t); if (!dm || !hm) return false;
  const st = getDoc('settings', 'main') || {}, home = st.autoFunnel || 'ventas', d = getDoc('leads', leadId), f = getDoc('funnels', home); if (!d || !f || d.gid || (d.funnel !== home && d.funnel !== 'rm')) return false;
  const want = colKey(dm[1]) + (+hm[1]) + (+hm[2] ? hm[2] : '') + hm[3].toLowerCase() + 'm', col = (f.columns || []).find(c => colKey(c.name) === want);
  if (!col) { d.log = [...(d.log || []), { from: 'note', text: 'Reservó ' + dm[1] + ' ' + hm[0].replace(/\s*,?\s*hora.*$/i, '') + ' pero no existe una columna con ese horario. Muévelo a mano.', at: Date.now(), by: 'Vértice' }].slice(-200); setDoc('leads', leadId, d); return false; }
  if (d.funnel === home && d.column === col.id) { try { citaNueva(leadId, d, col.id, t, msgAt); } catch {} return true; }
  d.funnel = home; d.column = col.id; d.log = [...(d.log || []), { from: 'note', text: 'Se movió solo a "' + col.name + '" por su reserva.', at: Date.now(), by: 'Vértice' }].slice(-200); setDoc('leads', leadId, d); try { citaNueva(leadId, d, col.id, t, msgAt); } catch {} return true;
}
/* confirmación y recordatorios de la reserva por WhatsApp: tres textos que se turnan y horas que nunca caen exactas */
const CITA_TXT = {
  c: ['Hola, {nombre} 👋 ¿Cómo estás? Tu cupo quedó confirmado para el {dia} a las {hora} hora Colombia{local}. Este es el link de la reunión: {link}. ¡Te esperamos!',
    'Saludos, {nombre} 🙌 Ya quedaste agendado: {dia}, {hora} hora Colombia{local}. Ese día entras por aquí: {link}',
    'Bendiciones, {nombre} ✅ Recibimos tu reserva. Nos vemos el {dia} a las {hora} (hora Colombia){local}. Guarda este link para conectarte: {link}'],
  r3: ['Hola, {nombre} 👋 ¿Cómo vas? Hoy a las {hora} hora Colombia es la sesión en vivo. Aquí te dejo el link para que lo tengas a la mano: {link}',
    'Saludos, {nombre} 🙌 Te recuerdo que hoy nos vemos a las {hora} hora Colombia. Entras por este link: {link}',
    'Bendiciones, {nombre} ✨ Hoy es tu sesión en vivo, a las {hora} hora Colombia. Guarda el link: {link}. ¡Te esperamos!'],
  r30: ['Hola, {nombre} 👋 Ya casi empezamos: en unos minutos arranca la sesión en vivo. Entra por aquí: {link}',
    'Saludos, {nombre} 🚀 Falta muy poco para empezar. Te dejo el link para que te vayas conectando: {link}',
    'Bendiciones, {nombre} 🙌 En un ratico iniciamos la sesión. Conéctate por este link: {link}'] };
const CITA_MES = { enero: 0, febrero: 1, marzo: 2, abril: 3, mayo: 4, junio: 5, julio: 6, agosto: 7, septiembre: 8, setiembre: 8, octubre: 9, noviembre: 10, diciembre: 11 }, CITA_DIA = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const citas = () => { try { const a = JSON.parse(meta('citas') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const hTxt = (h, m) => ((h % 12) || 12) + ':' + String(m).padStart(2, '0') + (h >= 12 ? ' p. m.' : ' a. m.');
function citaParse(t) {
  const hm = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\.?\s*,?\s*hora\s+(?:de\s+)?colombia/i.exec(t), dm = /(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)(?:\s+(\d{1,2})\s+de\s+([a-záéíóú]+))?/i.exec(t); if (!hm || !dm) return null;
  const H = (+hm[1] % 12) + (hm[3].toLowerCase() === 'p' ? 12 : 0), M = +(hm[2] || 0), now = Date.now(), nb = new Date(now + BOG); let at = 0;
  const mo = dm[3] ? CITA_MES[colKey(dm[3])] : undefined;
  if (dm[2] && mo !== undefined) { at = Date.UTC(nb.getUTCFullYear(), mo, +dm[2], H, M) - BOG; if (at < now - 30 * 864e5) at = Date.UTC(nb.getUTCFullYear() + 1, mo, +dm[2], H, M) - BOG; }
  else { const wd = CITA_DIA.indexOf(colKey(dm[1])); let add = (wd - nb.getUTCDay() + 7) % 7; at = Date.UTC(nb.getUTCFullYear(), nb.getUTCMonth(), nb.getUTCDate() + add, H, M) - BOG; if (at < now) at += 7 * 864e5; }
  const lm = /(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?\s*hora\s+de\s+mi\s+pa[ií]s/i.exec(t); let off = 0, local = '';
  if (lm) { const LH = (+lm[1] % 12) + (lm[3].toLowerCase() === 'p' ? 12 : 0); off = (LH * 60 + +lm[2]) - (H * 60 + M); while (off > 14 * 60) off -= 1440; while (off < -12 * 60) off += 1440; if (off) local = ' (' + hTxt(LH, +lm[2]) + ' en tu país)'; }
  return { at, off, local, hour: hTxt(H, M), day: dm[2] && dm[3] ? dm[1].toLowerCase() + ' ' + (+dm[2]) + ' de ' + dm[3].toLowerCase() : dm[1].toLowerCase() };
}
/* hora de envío de un recordatorio: nunca antes de las 7 a. m. ni después de las 9 p. m. en la hora de la persona */
function citaHora(ts, at, off, movible) {
  const loc = new Date(ts + BOG + off * 60e3), h = loc.getUTCHours() + loc.getUTCMinutes() / 60;
  if (h >= 21) return 0; if (h >= 7) return ts; if (!movible) return 0;
  const seven = Date.UTC(loc.getUTCFullYear(), loc.getUTCMonth(), loc.getUTCDate(), 7, Math.floor(Math.random() * 10)) - BOG - off * 60e3; return seven < at - 50 * 60e3 ? seven : 0;
}
function citaNueva(leadId, d, colId, text, msgAt) {
  if (!settings().resAuto) return;
  const c = citaParse(text); if (!c || c.at < Date.now() - 10 * 60e3) return; const now = Date.now(), L = citas(), prev = L.find(x => x.lead === leadId), same = prev && prev.at === c.at && prev.col === colId;
  const nm0 = String(((RES_RE.exec(text) || [])[1]) || d.name || '').replace(/[^\p{L} .'-]/gu, ' ').trim().split(/\s+/)[0] || '', nm = nm0.length > 1 && nm0.length < 25 ? nm0[0].toUpperCase() + (nm0 === nm0.toUpperCase() ? nm0.slice(1).toLowerCase() : nm0.slice(1)) : '';
  const j = { lead: leadId, at: c.at, col: colId, off: c.off, day: c.day, hour: c.hour, local: c.local, name: nm, bk: now, c: now + (CITA_FAST ? 400 : 40000 + Math.random() * 50000) };
  let r3 = c.at - (170 + Math.random() * 15) * 60e3, r30 = c.at - (25 + Math.random() * 8) * 60e3;
  j.r3 = r3 - now > 15 * 60e3 ? citaHora(r3, c.at, c.off, true) : 0; j.r30 = r30 - now > 5 * 60e3 ? citaHora(r30, c.at, c.off, false) : 0; if (j.r3 && j.r3 - now < 15 * 60e3) j.r3 = 0;
  if (msgAt && now - msgAt > 10 * 60e3) j.cS = 'previo';
  if (same) { j.cS = prev.cS; j.r3S = prev.r3S; j.r30S = prev.r30S; j.c = prev.c; j.bk = prev.bk; j.r3 = prev.r3; j.r30 = prev.r30; }
  setMeta('citas', JSON.stringify([...L.filter(x => x.lead !== leadId && x.at + 3600e3 > now), j].slice(-800)));
}
const CITA_FAST = process.env.CITA_FAST === '1';
/* tablero de ventas */
const VDIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
function ventasMap() {
  const st = settings(), home = st.autoFunnel || 'ventas', first = st.autoColumn || 'primer', F = all('funnels'), col = {}, skool = new Set(F.filter(f => /skool/i.test(f.data.name || '')).map(f => f.id)), hf = F.find(f => f.id === home);
  for (const c of (hf && hf.data.columns) || []) { const k = colKey(c.name), m = /^(lunes|martes|miercoles|jueves|viernes|sabado|domingo)(\d{1,2})(am|pm)/.exec(k); col[c.id] = c.id === first ? { s: 'nuevo' } : m ? { s: 'agenda', wd: VDIAS.indexOf(m[1]), h: (+m[2] % 12) + (m[3] === 'pm' ? 12 : 0), name: c.name } : /^noasistio/.test(k) ? { s: 'noasistio' } : /^asistio/.test(k) ? { s: 'asistio' } : /fechadepago|pagaen|paga24/.test(k) ? { s: 'pago' } : { s: 'otro' }; }
  return { home, stage: (f, c) => skool.has(f) ? { s: 'compro' } : f === home ? (col[c] || { s: 'otro' }) : { s: '' } };
}
function ventasSeed() { try { if (q('SELECT 1 FROM moves LIMIT 1')[0]) return; const M = ventasMap(), now = Date.now(); for (const l of all('leads')) { const d = l.data; if (d.gid || d.funnel !== M.home) continue; if (M.stage(d.funnel, d.column).s === 'agenda') run('INSERT INTO moves(at,lead,f0,c0,f1,c1) VALUES(?,?,?,?,?,?)', now, l.id, M.home, '', d.funnel, d.column); } setMeta('movesDesde', String(now)); } catch {} }
setTimeout(ventasSeed, 4000);
function ventasStats(range) {
  const M = ventasMap(), nb = new Date(Date.now() + BOG), iso = d => d.toISOString().slice(0, 10), y = nb.getUTCFullYear(), mo = nb.getUTCMonth(); let from, to = iso(nb);
  if (range === 'pasado') { from = iso(new Date(Date.UTC(y, mo - 1, 1))); to = iso(new Date(Date.UTC(y, mo, 0))); } else if (range === 'mes') from = iso(new Date(Date.UTC(y, mo, 1))); else if (range === 'hoy') from = to; else from = iso(new Date(nb.getTime() - 6 * 864e5));
  const t0 = Date.parse(from + 'T00:00:00Z') - BOG, t1 = Date.parse(to + 'T00:00:00Z') - BOG + 864e5, E = q('SELECT at,lead,f0,c0,f1,c1 FROM moves WHERE at>=? ORDER BY at', t0 - 12 * 864e5), K = ['nuevo', 'agenda', 'asistio', 'noasistio', 'pago', 'compro'], days = {}, tot = {}; for (const k of K) tot[k] = new Set();
  const byLead = new Map(); for (const e of E) { e.st = M.stage(e.f1, e.c1); e.s0 = e.f0 ? M.stage(e.f0, e.c0).s : ''; if (!byLead.has(e.lead)) byLead.set(e.lead, []); byLead.get(e.lead).push(e); }
  for (const e of E) { if (e.at < t0 || e.at >= t1) continue; let k = e.st.s; if (!e.f0 && e.f1 === M.home) k = e.st.s === 'agenda' ? 'agenda' : 'nuevo'; if (k === 'compro' && e.s0 === 'compro') continue; if (k === 'nuevo' && e.f0) continue; if (!K.includes(k)) continue; const day = iso(new Date(e.at + BOG)); days[day] = days[day] || Object.fromEntries(K.map(x => [x, new Set()])); days[day][k].add(e.lead); tot[k].add(e.lead); if (!e.f0 && e.f1 === M.home && k === 'agenda') { days[day].nuevo.add(e.lead); tot.nuevo.add(e.lead); } }
  const ses = new Map();
  for (const [lead, L] of byLead) for (let i = 0; i < L.length; i++) { const e = L[i]; if (e.st.s !== 'agenda') continue; const b = new Date(e.at + BOG - 30 * 60e3); let add = (e.st.wd - b.getUTCDay() + 7) % 7, S = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate() + add, e.st.h) - BOG; if (S < e.at - 30 * 60e3) S += 7 * 864e5;
      const nx = L[i + 1]; if (nx && nx.st.s === 'agenda' && nx.at < S + 3600e3) continue; if (S < t0 || S >= t1 + 3 * 864e5) continue;
      if (!ses.has(S)) ses.set(S, { at: S, name: e.st.name, agendados: 0, asistieron: 0, noasistieron: 0, otros: 0, pendientes: 0, pago: 0, compraron: 0 }); const o = ses.get(S); o.agendados++;
      const rest = L.slice(i + 1), f = rest[0] ? rest[0].st.s : ''; if (!f) o.pendientes++; else if (f === 'noasistio') o.noasistieron++; else if (f === 'asistio' || f === 'pago' || f === 'compro') o.asistieron++; else o.otros++;
      if (rest.some(x => x.st.s === 'pago')) o.pago++; if (rest.some(x => x.st.s === 'compro')) o.compraron++; }
  const dl = Object.keys(days).sort().map(d => ({ date: d, ...Object.fromEntries(K.map(k => [k, days[d][k].size])) }));
  return { from, to, desde: +meta('movesDesde') || (q('SELECT MIN(at) m FROM moves')[0] || {}).m || 0, total: Object.fromEntries(K.map(k => [k, tot[k].size])), days: dl, sesiones: [...ses.values()].sort((a, c) => a.at - c.at) };
}
/* datos del día para la bitácora de presentaciones (la arma una tarea programada de Claude, que solo puede leer un enlace).
   Solo lectura, con enlace secreto y lo mínimo: conteos, nombre de pila, país y columna. Nunca teléfonos, apellidos, notas ni mensajes */
function bitacoraTxt() {
  const M = ventasMap(), S = ventasStats('hoy'), W = ventasStats('7'), now = Date.now(), pila = d => { const w = String(d.name || '').normalize('NFC').replace(/[^\p{L}\s]/gu, ' ').trim().split(/\s+/)[0] || ''; return w.length > 1 ? w.slice(0, 20) : 'Sin nombre'; };
  const quien = d => pila(d) + ' (' + (String(d.country || '').replace(/[^\p{L}\s]/gu, ' ').trim().slice(0, 30) || 'país no identificado') + ')', hoy0 = Math.floor((now + BOG) / 864e5) * 864e5 - BOG, dia = t => new Date(t + BOG).toISOString().slice(0, 10), hora = t => new Date(t + BOG).toISOString().slice(11, 16);
  const F = Object.fromEntries(all('funnels').map(f => [f.id, f.data])), col = (f, c) => (((F[f] || {}).columns || []).find(x => x.id === c) || {}).name || '', L = new Map(all('leads').filter(l => !l.data.gid).map(l => [l.id, l.data]));
  const pago = [...L.values()].filter(d => M.stage(d.funnel, d.column).s === 'pago').map(d => '- ' + quien(d) + ': ' + col(d.funnel, d.column));
  const compras = desde => { const v = new Set(), o = []; for (const e of q('SELECT at,lead,f0,c0,f1,c1 FROM moves WHERE at>=? ORDER BY at', desde)) { const d = L.get(e.lead); if (!d || v.has(e.lead) || M.stage(e.f1, e.c1).s !== 'compro' || (e.f0 && M.stage(e.f0, e.c0).s === 'compro') || M.stage(d.funnel, d.column).s !== 'compro') continue; v.add(e.lead); o.push('- ' + dia(e.at) + ' ' + quien(d) + ': ' + col(d.funnel, d.column)); } return o; };
  const ses = X => X.sesiones.filter(x => x.at < now).map(x => '- ' + dia(x.at) + ' ' + hora(x.at) + ': agendados ' + x.agendados + ', asistieron ' + x.asistieron + ', no asistieron ' + x.noasistieron + ', sin mover todavía ' + x.pendientes + ', otra columna ' + x.otros + ', dan fecha de pago ' + x.pago + ', compraron ' + x.compraron), si = a => a.length ? a.join('\n') : '- Ninguno';
  return ['VÉRTICE · DATOS PARA LA BITÁCORA', 'Generado: ' + dia(now) + ' ' + hora(now) + ' (hora Colombia)', '', 'PRESENTACIONES DE HOY (según las columnas que mueve el equipo)', si(ses(S)), '', 'PASARON HOY A CLIENTES SKOOL', si(compras(hoy0)), '', 'EN «DA FECHA DE PAGO» O «PAGA EN 24H» EN ESTE MOMENTO', si(pago.slice(0, 80)), '', 'PRESENTACIONES DE LOS ÚLTIMOS 7 DÍAS', si(ses(W)), '', 'PASARON A CLIENTES SKOOL EN LOS ÚLTIMOS 7 DÍAS', si(compras(hoy0 - 6 * 864e5)), ''].join('\n');
}
const bitKey = nueva => { let k = meta('bitKey'); if (!k || nueva) { k = crypto.randomBytes(24).toString('hex'); setMeta('bitKey', k); } return k; };
let citaBusy = false, citaNext = 0; const citaLastV = {};
async function citaWorker() {
  if (citaBusy) return; const st = settings(), now = Date.now(); if (!st.resAuto) { if (meta('citas') && meta('citas') !== '[]') setMeta('citas', '[]'); return; } if (!st.instance || !/^https:\/\/\S+$/.test(String(st.resLink || '')) || now < citaNext) return; citaBusy = true;
  try {
    const L = citas(), home = st.autoFunnel || 'ventas'; let ch = false, sent = false;
    for (const j of L) { if (sent) break;
      for (const k of ['c', 'r3', 'r30']) { if (j[k + 'S'] || !j[k] || j[k] > now) continue;
        if (now - j[k] > (k === 'c' ? 15 : 10) * 60e3) { j[k + 'S'] = 'tarde'; ch = true; continue; }
        const lead = getDoc('leads', j.lead); if (!lead || !target(lead) || lead.funnel !== home || lead.column !== j.col) { j.cS = j.r3S = j.r30S = 'cancelado'; ch = true; break; }
        if (k === 'c' && (lead.log || []).some(m => m.from === 'me' && m.at > j.bk - 5000)) { j.cS = 'equipo'; ch = true; continue; }
        let v = Math.floor(Math.random() * 3); if (v === citaLastV[k]) v = (v + 1) % 3; citaLastV[k] = v;
        let text = CITA_TXT[k][v]; if (!j.name) text = text.replace(', {nombre}', ''); text = text.replace('{nombre}', j.name).replace('{dia}', j.day).replace('{hora}', j.hour).replace('{local}', j.local || '').replace('{link}', st.resLink);
        j[k + 'S'] = 'ok'; ch = true; sent = true; setMeta('citas', JSON.stringify(L));
        try { const r = await sendText(target(lead), text); const cur = getDoc('leads', j.lead) || lead, u = cur.unread, um = cur.um; addLog(j.lead, cur, { from: 'me', text, at: Date.now(), auto: true, wid: (r && r.key && r.key.id) || '', st: 1 }); cur.unread = u; cur.um = um; setDoc('leads', j.lead, cur); } catch (e) { j[k + 'S'] = 'error'; }
        citaNext = Date.now() + (CITA_FAST ? 300 : 20000 + Math.random() * 20000); break; } }
    if (ch) { const cur = citas(), byKey = new Map(L.map(x => [x.lead + '|' + x.at, x])); setMeta('citas', JSON.stringify(cur.map(x => { const o = byKey.get(x.lead + '|' + x.at); return o ? { ...x, cS: o.cS, r3S: o.r3S, r30S: o.r30S } : x; }).filter(x => x.at + 3600e3 > Date.now()))); }
  } catch {} citaBusy = false;
}
/* pagos que le tocan a quien cobra cada embudo (campo cobra): cada día se anotan los de ese día y se quedan hasta que esa persona toque «Entendido», aunque no entre a Vértice (vacaciones, domingos). Se olvidan a los 45 días */
const cobPend = () => { try { const a = JSON.parse(meta('cobPend') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
function cobAnota() { try {
  const F = new Set(all('funnels').filter(f => f.data.cobra).map(f => f.id)); if (!F.size) return;
  const hoy = fin.hoyBog(), min = new Date(Date.parse(hoy) - 45 * 864e5).toISOString().slice(0, 10), P = cobPend(), out = P.filter(x => x.fecha >= min), ya = new Set(out.map(x => x.k)), loc = fin.local(), ids = new Set((loc ? fin.artistas() : []).map(c => String(c.id))), art = new Set((loc ? fin.cobrosHoy(hoy) : []).map(x => x.id));
  const add = x => { if (!ya.has(x.k)) { ya.add(x.k); out.push(x); } }, L = all('leads').filter(l => F.has(l.data.funnel));
  for (const { id, data } of L) { const enl = data.artId && ids.has(data.artId);
    if (enl ? art.has(data.artId) : fin.esHoy(fin.diaVale(data.payDay), hoy)) add({ k: id + '|' + hoy, lead: id, fecha: hoy });
    for (const c of data.cobros || []) if (!c.ok && c.fecha === hoy) add({ k: id + '|' + hoy + '|' + c.id, lead: id, fecha: hoy, cob: c.id }); }
  if (out.length !== P.length || out.some((x, i) => x !== P[i])) setMeta('cobPend', JSON.stringify(out));
} catch (e) { console.error('cobros pendientes', e.message); } }
function cobMios(F) { const out = []; for (const x of cobPend()) { if (x.ok) continue; const l = getDoc('leads', x.lead); if (!l || !F.has(l.funnel)) continue;
  const c = x.cob && (l.cobros || []).find(y => y.id === x.cob); if (x.cob ? (!c || c.ok || c.fecha !== x.fecha) : !(l.payDay || l.artId)) continue; /* ya lo pagó, le cambiaron la fecha o le quitaron el día de pago */
  out.push({ k: x.k, lead: x.lead, name: l.name || l.phone || 'Sin nombre', fecha: x.fecha, falta: c ? c.monto || 0 : 0, moneda: c ? c.moneda || 'COP' : '' }); }
  return out.sort((a, b) => a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.name.localeCompare(b.name, 'es')); }
setTimeout(cobAnota, 20000); setInterval(cobAnota, 10 * 60e3);
setInterval(citaWorker, CITA_FAST ? 300 : 10000);
function reservaMatch(leadId, text) {
  const m = RES_RE.exec(String(text || '')); if (!m) return; const k = rNorm(m[1]), L = reservas(), c = L.filter(x => !x.lead && rNorm(x.n) === k).sort((a, b) => b.at - a.at)[0]; if (!c) return;
  const d = getDoc('leads', leadId); if (!d) return; if (!d.email) { d.email = c.e; setDoc('leads', leadId, d); } c.lead = leadId; setMeta('reservas', JSON.stringify(L));
}
/* recordatorio por correo al equipo: 30 minutos antes de cada sesión del calendario de cada persona, al correo con el que entra a Vértice */
const SM_MIN = 30, SM_TICK = +process.env.SM_TICK || 60000, smGet = k => { try { return JSON.parse(meta(k) || '{}') || {}; } catch { return {}; } };
const smHour = t => { const d = new Date(t + BOG), H = d.getUTCHours(); return (H % 12 || 12) + ':' + String(d.getUTCMinutes()).padStart(2, '0') + (H < 12 ? ' a. m.' : ' p. m.'); };
/* lo que está en el calendario pero no es una sesión: rutinas personales y horas bloqueadas */
const SM_SKIP = /\b(almuerzo|gimnasio|gym|lectura|barbero|barberia|festivo|bloquead[oa]s?|ocupad[oa]|no agendar|sin agenda|tiempo con hannah|buen momento para agendar)\b/;
const smIs = e => !e.allDay && !SM_SKIP.test(String(e.title || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
let smBusy = false;
async function smWorker() {
  if (smBusy || !mailReady() || !calKey()) return; smBusy = true;
  try { const now = Date.now(), t0 = Math.floor((now + BOG) / 864e5) * 864e5 - BOG;
    for (const u of q('SELECT email,name,role,cal FROM users')) { const cid = calOf(u); if (!cid) continue;
      let L; try { L = await calEvents(cid, t0, t0 + 2 * 864e5); } catch (e) { console.error('recordatorio de sesión', u.name, e.message); continue; }
      for (const e of L) { const s = Date.parse(e.start), left = s - Date.now(); if (!smIs(e) || !(left > 5 * 60e3 && left <= SM_MIN * 60e3)) continue;
        const key = u.email + '|' + e.id + '|' + s, S = smGet('sesMail'), n = S[key] ? S[key].n : 0; if (S[key] && (S[key].ok || n >= 3)) continue;
        const mark = ok => { const Z = smGet('sesMail'), lim = Date.now() - 3 * 864e5; for (const k in Z) if (Z[k].at < lim) delete Z[k]; Z[key] = { at: Date.now(), n: n + 1, ok }; setMeta('sesMail', JSON.stringify(Z)); };
        const m = Math.round(left / 60e3), title = e.title.replace(/\s+/g, ' ').trim(), nom = String(u.name || '').trim().split(/\s+/)[0]; mark(true);
        try { await sendMail(u.email, 'En ' + m + ' minutos: ' + title + ' (' + smHour(s) + ')', '<p>Hola' + (nom ? ' ' + esc(nom) : '') + ',</p><p>Recuerda que en <strong>' + m + ' minutos</strong> tienes:</p><p style="font-size:18px;font-weight:bold;margin:14px 0 4px">' + esc(title) + '</p><p style="margin:0 0 16px">Hoy a las ' + smHour(s) + ' (hora Colombia)' + (e.where && !/^https?:/i.test(e.where) ? '<br>Lugar: ' + esc(e.where) : '') + '</p>' + (/^https:\/\//.test(e.meet) ? '<p><a href="' + esc(e.meet) + '" style="display:inline-block;background:#0b84d8;color:#ffffff;text-decoration:none;font-weight:bold;padding:11px 20px;border-radius:8px">Entrar a la reunión</a></p>' : '') + '<p><a href="' + esc(PUB) + '/#calendario">Ver mi calendario en Vértice</a></p>', { tag: 'sesion' }); }
        catch (x) { console.error('recordatorio de sesión', u.name, x.message); if (x.name !== 'TimeoutError') mark(false); } } } } catch (e) { console.error('recordatorio de sesión', e.message); }
  smBusy = false;
}
setInterval(smWorker, SM_TICK);
/* las sesiones del calendario de cada persona salen solas como tarjetas en su tablero, en la lista de su día, de hoy al sábado, para marcarlas cuando las dé.
   La tarjeta lleva ev: {id, s, e, t} (evento, inicio, fin y título). Si el evento cambia de hora o de nombre, la tarjeta también; si se borra del calendario, se quita (menos si ya estaba hecha).
   evOff del tablero: sesiones que la persona borró de sus tareas, para no volver a ponerlas */
const evDay = t => Math.floor((t + BOG) / 864e5), EV_DN = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
/* las rutinas con #pausa (lectura, tiempo con Hannah) también van a Tareas para chulearlas, aunque no sean sesiones ni lleven correo */
const evPz = e => !e.allDay && /#pausa\b/i.test(e.desc || ''), evIs = e => (smIs(e) || evPz(e)) && Date.parse(e.end) - Date.parse(e.start) < 10 * 36e5;
function evMerge(board, events, now) {
  const from = evDay(now) * 864e5 - BOG, wk = weekRange(now), lim = wk.from + 6 * 864e5, by = new Map(), off = board.evOff || {}, seen = new Set(); let ch = false;
  for (const e of events) { const s = Date.parse(e.start); if (evIs(e) && s >= from && s < lim) by.set(e.id, { id: e.id, s, e: Date.parse(e.end), t: e.title.replace(/\s+/g, ' ').trim() || '(Sin título)', ...(evPz(e) ? { p: 1 } : {}) }); }
  const lists = (board.lists || []).map(l => ({ ...l, cards: [...(l.cards || [])] })); if (!lists.length) return null;
  const put = c => { const dn = EV_DN[new Date(c.ev.s + BOG).getUTCDay()], L = lists.find(l => isDayList(l.name) && orgName(l.name).startsWith(dn)) || lists[0], later = L.cards.findIndex(x => x.ev && x.ev.s > c.ev.s); let i = later; if (i < 0) { i = 0; L.cards.forEach((x, k) => { if (x.ev) i = k + 1; }); } L.cards.splice(i, 0, c); ch = true; };
  const move = [];
  for (const l of lists) l.cards = l.cards.filter(c => {
    if (!c.ev) return true; const n = by.get(c.ev.id);
    if (n && !seen.has(n.id)) { seen.add(n.id); const o = c.ev; if (o.s === n.s && o.e === n.e && o.t === n.t) return true; ch = true; if (c.text === o.t) c.text = n.t; c.ev = n; if (evDay(o.s) !== evDay(n.s)) { move.push(c); return false; } return true; }
    if (n || (!c.done && (c.ev.s >= from || c.ev.s < wk.from))) { ch = true; return false; } return true; });
  move.forEach(put);
  for (const n of [...by.values()].sort((a, b) => a.s - b.s)) if (!seen.has(n.id) && !off[n.id]) put({ id: newId(), text: n.t, done: false, ev: n });
  return ch ? lists : null;
}
const orgName = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
let evBusy = false;
async function evWorker() {
  if (evBusy || !calKey()) return; evBusy = true;
  try { for (const u of q('SELECT email,name,role,cal,perms FROM users')) { const cid = calOf(u); if (!cid || !permsOf(u).includes('tareas')) continue;
      const now = Date.now(), from = evDay(now) * 864e5 - BOG, lim = weekRange(now).from + 6 * 864e5; let L = [];
      if (lim > from) { try { L = await calEvents(cid, from, lim); } catch (e) { console.error('sesiones en tareas', u.name, e.message); continue; } }
      /* el tablero se lee después de esperar a Google, para no pisar lo que alguien acaba de cambiar */
      const b = all('boards').find(x => x.data.owner === u.email); if (!b) continue; const lists = evMerge(b.data, L, now); if (lists) setDoc('boards', b.id, { ...b.data, lists }); } } catch (e) { console.error('sesiones en tareas', e.message); }
  evBusy = false;
}
setInterval(evWorker, +process.env.EV_TICK || 60000); setTimeout(evWorker, 5000);
/* fotos de perfil de WhatsApp */
const PICS = path.join(DATA, 'pics'); try { fs.mkdirSync(PICS, { recursive: true }); } catch {}
const PIC_HOST = process.env.PIC_HOST || 'whatsapp.net', picBusy = new Set();
/* un contacto que WhatsApp entrega sin número (solo "lid") se une solo al lead que ya existe cuando su foto de perfil es exactamente la misma */
const picHash = buf => buf.length > 2500 ? require('node:crypto').createHash('sha256').update(buf).digest('hex').slice(0, 24) : '';
const lidOnly = d => !!(d && d.lid && !d.gid && !digits(d.phone));
/* un lead que sigue en la columna de entrada y ya tiene su mensaje de reserva: lo ubica en su horario (sin confirmación si el mensaje es viejo) */
function reservaPlace(leadId) {
  const st = settings(), d = getDoc('leads', leadId); if (!d || d.gid || d.funnel !== (st.autoFunnel || 'ventas') || d.column !== (st.autoColumn || 'primer')) return false;
  const m = [...(d.log || [])].reverse().find(x => x.from === 'lead' && /reserv/i.test(x.text || '') && /hora\s+(de\s+)?colombia/i.test(x.text || '')); if (!m) return false;
  const c = citaParse(m.text); if (!c || c.at < Date.now()) return false; return reservaMove(leadId, m.text, m.at);
}
function picMatch(id) {
  const me = getDoc('leads', id); if (!me || !me.ph || me.gid) return false;
  const same = all('leads').filter(l => l.id !== id && l.data.ph === me.ph && !l.data.gid);
  let orphan, keep;
  if (lidOnly(me)) { const c = same.filter(l => digits(l.data.phone)); if (c.length !== 1) return false; orphan = id; keep = c[0]; }
  else if (digits(me.phone)) { if (same.some(l => digits(l.data.phone))) return false; const c = same.filter(l => lidOnly(l.data)); if (c.length !== 1) return false; orphan = c[0].id; keep = { id, data: me }; }
  else return false;
  if (keep.data.lid && keep.data.lid !== (getDoc('leads', orphan) || {}).lid) return false;
  const okM = mergeLead(orphan, keep.id); if (okM) { try { reservaPlace(keep.id); } catch {} } return okM;
}
async function fetchPic(id) {
  if (picBusy.has(id)) return; picBusy.add(id); let ok = false, asked = false, hash = '';
  try {
    const inst = settings().instance, l0 = getDoc('leads', id), num = target(l0); if (!inst || !num) return;
    const r = await evo('POST', '/chat/fetchProfilePictureUrl/' + encodeURIComponent(inst), { number: num }); asked = true;
    const u = String((r && (r.profilePictureUrl || r.profilePicUrl)) || '');
    if (u) { const url = new URL(u); if ((url.protocol === 'https:' || process.env.PIC_HOST) && (url.hostname === PIC_HOST || url.hostname.endsWith('.' + PIC_HOST))) {
      const im = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
      if (im.ok && /^image\/(jpeg|png|webp)/.test(im.headers.get('content-type') || '')) { const buf = Buffer.from(await im.arrayBuffer()); if (buf.length > 100 && buf.length < 3e6) { fs.writeFileSync(path.join(PICS, id + '.img'), buf); fs.writeFileSync(path.join(PICS, id + '.type'), (im.headers.get('content-type') || 'image/jpeg').split(';')[0]); ok = true; hash = picHash(buf); } }
    } }
  } catch {} finally {
    picBusy.delete(id); const l = getDoc('leads', id);
    if (l && asked) { const had = l.pic; l.picAt = Date.now(); if (ok) { l.pic = l.picAt; l.ph = hash; } if (ok || !had) setDoc('leads', id, l); else { l.pic = had; setDoc('leads', id, l); } }
    if (ok && hash) { try { picMatch(id); } catch {} }
  }
}
const picDue = l => !l.picAt || Date.now() - l.picAt > 24 * 3600e3;
/* trae las fotos que faltan de todos los leads, despacio (una cada 4 a 7 s) y primero los más recientes; solo con WhatsApp conectado */
let picRun = false;
async function picSweep() {
  if (picRun) return; picRun = true;
  try {
    const inst = settings().instance; if (!inst) return;
    const me = (await instances().catch(() => [])).find(i => i.name === inst); if (!me || me.state !== 'open') return;
    const list = all('leads').filter(l => picDue(l.data) && target(l.data) && (!l.data.pic || (l.data.log || []).some(m => m.from !== 'note'))).sort((a, b) => (b.data.updatedAt || 0) - (a.data.updatedAt || 0));
    let fails = 0;
    for (const l of list) { if (settings().instance !== inst) break; const before = (getDoc('leads', l.id) || {}).picAt; await fetchPic(l.id); const d = getDoc('leads', l.id); if (d && d.picAt === before) { if (++fails >= 5) break; } else fails = 0; await new Promise(r => setTimeout(r, 4000 + Math.random() * 3000)); }
  } catch {} finally { picRun = false; }
}
setTimeout(() => { try { for (const l of all('leads')) { if (!l.data.pic || l.data.ph != null) continue; let hsh = ''; try { hsh = picHash(fs.readFileSync(path.join(PICS, l.id + '.img'))); } catch {} const d = getDoc('leads', l.id); if (d) { d.ph = hsh; setDoc('leads', l.id, d); } } for (const l of all('leads')) if (lidOnly(l.data) && l.data.ph) { try { picMatch(l.id); } catch {} } } catch {} }, 4000);
setTimeout(picSweep, 8000); setInterval(picSweep, 30 * 60e3);
/* etiquetas de los leads (campo etq): la misma etiqueta se escribe siempre igual, sin importar mayúsculas ni tildes. Manda la forma que ya existe */
const etqKey = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() || String(t || '').trim();
function etqFix(list, id) {
  const L = (Array.isArray(list) ? list : []).map(t => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean).slice(0, 30), out = new Map(); if (!L.length) return [];
  const known = new Map(); for (const l of all('leads')) if (l.id !== id) for (const t of l.data.etq || []) if (!known.has(etqKey(t))) known.set(etqKey(t), t);
  for (const t of L) { const k = etqKey(t); if (!out.has(k)) out.set(k, known.get(k) || t); } return [...out.values()];
}
/* mensajes programados: texto, fotos, videos, archivos y nota de voz. El texto va como pie del primer archivo; la nota de voz sale de última */
const SCHED_GAP = +process.env.SCHED_GAP || 3000;
function schedParts(s) {
  let text = String(s.text || '').trim(), files = Array.isArray(s.files) ? s.files : [];
  if (!text) { const r = all('replies').find(x => x.data.name === s.reply); if (r) { text = String(r.data.text || '').trim(); files = [...(r.data.images || []).map(x => ({ ...x, k: 'image' })), ...files, ...(r.data.audio ? [{ ...r.data.audio, k: 'audio' }] : [])]; } }
  const M = files.filter(x => x && x.k !== 'audio'), A = files.filter(x => x && x.k === 'audio'), pie = M.length && text.length <= 1000, out = M.map((x, i) => ({ ...x, cap: pie && !i ? text : '' }));
  if (text && !pie) out.push({ text }); return [...out, ...A];
}
async function schedSend(id, p) {
  const lead = getDoc('leads', id); if (!lead) throw new Error('El lead ya no existe'); const num = target(lead); let r, en;
  if (p.text) { r = await sendText(num, p.text); en = { text: p.text }; }
  else {
    const inst = settings().instance; if (!inst) throw new Error('No hay un número de WhatsApp conectado');
    const f = /^[a-f0-9]{20}\.\w+$/.test(String(p.f || '')) ? path.join(MEDIA, p.f) : ''; if (!f || !fs.existsSync(f)) throw new Error('No se encontró el archivo ' + (p.n || ''));
    const b64 = fs.readFileSync(f).toString('base64'), ext = p.f.split('.').pop();
    if (p.k === 'audio') { r = await evo('POST', '/message/sendWhatsAppAudio/' + encodeURIComponent(inst), { number: num, audio: b64, encoding: true }, 120e3); en = { text: '[Audio]', kind: 'audio', media: p.f }; }
    else { const kind = p.k === 'image' || p.k === 'video' ? p.k : 'document', name = p.n || 'archivo.' + ext; r = await evo('POST', '/message/sendMedia/' + encodeURIComponent(inst), { number: num, mediatype: kind, mimetype: MIME[ext] || 'application/octet-stream', caption: p.cap || '', media: b64, fileName: name }, 120e3); en = { text: p.cap || (kind === 'image' ? '[Imagen]' : kind === 'video' ? '[Video]' : '[Documento]'), kind, media: p.f, file: name }; }
  }
  const rj = String((r && r.key && r.key.remoteJid) || ''); sentLog(id, lead, { from: 'me', ...en, at: Date.now(), auto: true, wid: (r && r.key && r.key.id) || '', st: 1, ...(rj ? { rj } : {}) });
}
let busy = false;
setInterval(async () => {
  if (busy) return; const st = settings(); if (!st.autoSend || !st.instance) return; busy = true;
  try {
    for (const l of all('leads')) for (const s of l.data.sched || []) {
      if (s.done || s.at > Date.now() || !target(l.data)) continue;
      const lead = getDoc('leads', l.id); const item = lead && (lead.sched || []).find(x => x.id === s.id); if (!item || item.done) continue;
      item.done = true; const parts = schedParts(item); if (!parts.length) item.error = 'El mensaje está vacío';
      setDoc('leads', l.id, lead); if (!parts.length) continue;
      let ok = 0; try { for (const p of parts) { if (ok) await new Promise(r => setTimeout(r, SCHED_GAP)); await schedSend(l.id, p); ok++; } }
      catch (e) { const cur = getDoc('leads', l.id), it = cur && (cur.sched || []).find(x => x.id === s.id); if (it) { it.error = (ok ? 'salieron ' + ok + ' de ' + parts.length + '. ' : '') + e.message; setDoc('leads', l.id, cur); } }
      await new Promise(r => setTimeout(r, 30000 + Math.random() * 30000));
    }
  } finally { busy = false; }
}, 30000);

/* ---------- HTTP ---------- */
/* respuestas comprimidas (los datos completos pesan más de 1 MB sin comprimir) */
const sendZ = (res, code, head, body) => {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body); if (!res.gz || buf.length < 2000) { res.writeHead(code, head); return res.end(buf); }
  zlib.gzip(buf, { level: 5 }, (e, z) => { if (res.destroyed) return; if (e) { res.writeHead(code, head); return res.end(buf); } res.writeHead(code, { ...head, 'content-encoding': 'gzip', vary: 'accept-encoding' }); res.end(z); });
};
const send = (res, code, obj, headers) => sendZ(res, code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }, JSON.stringify(obj));
const readBody = (req, max = 2e6) => new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > max) { no(new Error('grande')); req.destroy(); } }); req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch { no(new Error('json')); } }); });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
http.createServer(async (req, res) => {
  res.gz = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  try {
    const u = new URL(req.url, 'http://x'), p = u.pathname, ip = (String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress);
    if (req.method === 'POST' && p === '/hook/' + SECRET) {
      /* un archivo muy pesado no cabe en el aviso: se deja pasar y el mensaje se recoge de la conexión, sin el archivo (se baja al abrirlo) */
      const raw = await new Promise(ok => { let P = [], n = 0; req.on('data', c => { n += c.length; if (n > HOOK_MAX) P = null; else if (P) P.push(c); }); req.on('end', () => ok(P && Buffer.concat(P).toString('utf8'))); req.on('error', () => ok('')); });
      if (raw === null) setTimeout(() => repaso(0).catch(() => {}), 4000); else { try { onHook(JSON.parse(raw)); } catch {} }
      return send(res, 200, { ok: true }); }
    if (req.method === 'GET' && p.startsWith('/bitacora/')) {
      const a = Buffer.from(p.slice(10)), k = Buffer.from(meta('bitKey') || ''); if (!k.length || a.length !== k.length || !crypto.timingSafeEqual(a, k)) { res.writeHead(limited(ip) ? 429 : 404); return res.end(); }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' }); return res.end(bitacoraTxt()); }
    if (p === '/hook/finanzas' && req.method === 'GET') { if (!fin.keyOk(req.headers['x-api-key'])) return send(res, limited(ip) ? 429 : 401, { error: 'clave' }); return fin.local() ? send(res, 200, fin.catsBot()) : send(res, 503, { error: 'finanzas no está activa' }); }
    if (p === '/hook/finanzas' && req.method === 'POST') {
      const t = (c, x) => { res.writeHead(c, { 'content-type': 'text/plain; charset=utf-8' }); res.end(x); };
      if (!fin.keyOk(req.headers['x-api-key'])) { if (limited(ip)) return t(429, 'ERROR:espera'); return t(401, 'ERROR:clave'); }
      if (!fin.local()) return t(503, 'ERROR:finanzas no está activa'); let d; try { d = await readBody(req, 1e5); } catch { return t(400, 'ERROR:formato'); }
      if (d.action === 'pauta') { const r = fin.pautaRecibir(d); return t(r.startsWith('SAVED') ? 200 : 400, r); }
      if (!['add', 'delete'].includes(d.action)) return t(400, 'ERROR:acción'); const r = fin.deBot(d, 'telegram'); if (r.startsWith('SAVED')) fin.bot(); return t(r.startsWith('SAVED') ? 200 : 400, r); }
    if (p === '/hook/reserva') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'cache-control': 'no-store' }); if (req.method !== 'POST') return res.end();
      let raw = ''; req.on('data', c => { raw += c; if (raw.length > 4000) req.destroy(); }); req.on('end', () => { try { if (limited(ip)) return; let o; try { o = JSON.parse(raw); } catch { o = Object.fromEntries(new URLSearchParams(raw)); } if (String(o.origen || '') === 'landing') reservaNueva(o); } catch {} }); return res.end(); }
    if (req.method === 'GET' && p.startsWith('/baja/')) { const [, , lid, tok] = p.split('/'); const page = t => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Creando Sueños Studio</title><body style="font-family:Arial,sans-serif;background:#081423;color:#EAF3FB;display:flex;min-height:90vh;align-items:center;justify-content:center;text-align:center;padding:24px"><div><h1 style="font-size:22px">Creando Sueños Studio</h1><p style="font-size:16px;line-height:1.5;max-width:420px">' + t + '</p></div></body>'); };
      if (lid === 'e') { const parts = p.split('/'); let em = ''; try { em = Buffer.from(String(parts[3] || ''), 'base64url').toString('utf8').toLowerCase(); } catch {} if (!MAIL_RE.test(em) || String(parts[4] || '') !== bajaTok('e:' + em)) return page('Este enlace no es válido.'); const o = mailOutOwn(); if (!o.has(em)) { o.add(em); setMeta('mailOut', JSON.stringify([...o].slice(-20000))); } return page('Listo. Ya no recibirás más correos nuestros.'); }
      const l = /^[\w-]{1,40}$/.test(lid || '') && getDoc('leads', lid); if (!l || String(tok || '') !== bajaTok(lid)) return page('Este enlace no es válido.'); if (!l.noMail) { l.noMail = true; l.noMailAt = Date.now(); setDoc('leads', lid, l); } return page('Listo. Ya no recibirás más correos nuestros.'); }
    if (p === '/api/login' && req.method === 'POST') {
      if (limited(ip)) return send(res, 429, { error: 'Demasiados intentos. Espera 10 minutos.' });
      const b = await readBody(req), email = String(b.email || '').trim().toLowerCase(), pw = String(b.password || '');
      const usr = q('SELECT * FROM users WHERE email=?', email)[0];
      if (!usr) return send(res, 401, { error: 'Ese correo no tiene acceso. Pídele al administrador que te agregue.' });
      if (!usr.hash) {
        if (!b.create) return send(res, 200, { needPassword: true, needCode: !!usr.code });
        if (usr.code && String(b.code || '').trim() !== usr.code) return send(res, 400, { error: 'El código de ingreso no coincide. Pídeselo al administrador.' });
        if (pw.length < 8) return send(res, 400, { error: 'La contraseña debe tener al menos 8 caracteres.' });
        const salt = crypto.randomBytes(12).toString('hex'); run('UPDATE users SET salt=?,hash=?,code=NULL,forgot=0 WHERE email=?', salt, hashPw(pw, salt), email); version++;
      } else if (b.create) {
        if (!usr.rcode || !usr.rexp || usr.rexp < Date.now()) return send(res, 400, { error: 'El código venció. Pulsa "Olvidé mi contraseña" otra vez.' });
        if (String(b.code || '').trim() !== usr.rcode) { const t = (usr.rtries || 0) + 1; if (t >= 5) run('UPDATE users SET rcode=NULL,rexp=NULL,rtries=0 WHERE email=?', email); else run('UPDATE users SET rtries=? WHERE email=?', t, email); return send(res, 400, { error: t >= 5 ? 'Demasiados intentos. Pide un código nuevo.' : 'El código no coincide.' }); }
        if (pw.length < 8) return send(res, 400, { error: 'La contraseña debe tener al menos 8 caracteres.' });
        const salt = crypto.randomBytes(12).toString('hex'); run('UPDATE users SET salt=?,hash=?,rcode=NULL,rexp=NULL,rtries=0,forgot=0 WHERE email=?', salt, hashPw(pw, salt), email); run('DELETE FROM sessions WHERE email=?', email); version++;
      } else if (hashPw(pw, usr.salt) !== usr.hash) return send(res, 401, { error: 'Contraseña incorrecta.' });
      const token = crypto.randomBytes(24).toString('hex'); run('INSERT INTO sessions VALUES(?,?,?)', token, email, Date.now() + 30 * 864e5);
      return send(res, 200, { ok: true }, { 'set-cookie': `sid=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${30 * 86400}` });
    }
    if (req.method === 'POST' && p === '/api/forgot') {
      const ip = (String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress); if (limited(ip)) return send(res, 429, { error: 'Demasiados intentos. Espera 10 minutos.' });
      const b = await readBody(req), email = String(b.email || '').trim().toLowerCase();
      const fu = q('SELECT email,rexp FROM users WHERE email=? AND hash IS NOT NULL', email)[0];
      if (fu && mailReady()) { if (!(fu.rexp && fu.rexp - 14 * 60000 > Date.now())) { const c = newCode(); run('UPDATE users SET rcode=?,rexp=?,rtries=0 WHERE email=?', c, Date.now() + 15 * 60000, email); sendMail(email, 'Tu código para cambiar la contraseña', '<p>Pediste cambiar tu contraseña de Vértice (Creando Sueños). Este es tu código:</p>' + codeBox(c) + '<p>Vence en 15 minutos y sirve una sola vez. Si no lo pediste, ignora este correo: tu contraseña sigue igual.</p>').catch(e => console.error('mail', e.message)); } }
      else if (fu) { run('UPDATE users SET forgot=1 WHERE email=?', email); version++; }
      return send(res, 200, { ok: true, mailed: mailReady() });
    }
    if (p.startsWith('/api/')) {
      const me = userOf(req); if (!me) return send(res, 401, { error: 'Inicia sesión.' });
      const admin = me.role === 'admin';
      if (p === '/api/logout') { run('DELETE FROM sessions WHERE email=?', me.email); return send(res, 200, { ok: true }, { 'set-cookie': 'sid=; Path=/; Max-Age=0' }); }
      if (p === '/api/state') {
        usoTick(me.email, false);
        if (u.searchParams.get('v') === String(version)) return send(res, 200, { same: true, v: version });
        const data = {}; for (const c of COLLS) data[c] = all(c); if (!admin && !me.perms.includes('tareas')) data.boards = []; if (me.funnels) { data.funnels = data.funnels.filter(x => fOk(me, x.id)); data.leads = data.leads.filter(x => fOk(me, x.data.funnel)); }
        return send(res, 200, { v: version, page: PAGE_VER, me, data, cal: { ready: !!calKey(), email: admin && calKey() ? calKey().client_email : undefined }, mail: { ready: mailReady(), from: admin ? meta('mailFrom') || '' : undefined, name: admin ? meta('mailName') || '' : undefined }, wa: { url: evoUrl(), ready: !!(evoUrl() && evoKey()) }, users: q('SELECT email,name,role,perms,cal,funnels,fin,code,forgot,hash IS NOT NULL AS active FROM users').map(u => ({ ...u, perms: permsOf(u), funnels: admin ? funnelsOf(u) : undefined, cal: calOf(u), code: admin ? u.code : undefined, forgot: admin ? u.forgot : undefined, fin: admin ? finOf(u) : undefined })) });
      }
      if (req.method === 'GET' && p === '/api/fin/app') {
        if (!me.perms.includes('finanzas') || !me.fin.length) { res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' }); return res.end('<p style="font-family:sans-serif;color:#C3D8EA">Todavía no tienes partes de Finanzas activas. Pídele al administrador que te dé acceso.</p>'); }
        if (!finCache.html || Date.now() - finCache.at > 60000) { try { const r = await fetch(FIN_URL, { signal: AbortSignal.timeout(15000), redirect: 'error' }); if (!r.ok) throw new Error('GitHub respondió ' + r.status); const t = await r.text(); if (t.length < 1000 || t.length > 5e6) throw new Error('archivo inesperado'); finCache = { html: t, at: Date.now() }; } catch (e) { if (!finCache.html) { res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' }); return res.end('<p style="font-family:sans-serif;color:#fff">No se pudo cargar Finanzas (' + String(e.message).replace(/[<>&]/g, '') + '). Intenta de nuevo en un momento.</p>'); } } }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'SAMEORIGIN' }); return res.end(finSkin(finLocal(finCache.html), me));
      }
      if (p === '/api/fin/data') {
        const txt = (c, t) => { res.writeHead(c, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(t); };
        if (!me.perms.includes('finanzas') || !me.fin.length) return txt(403, 'ERROR:sin permiso');
        if (!fin.local()) return txt(503, 'ERROR:finanzas todavía no está en Vértice');
        const fam = me.fin.includes('familia');
        if (req.method === 'GET') { if (u.searchParams.get('action') === 'getDeudas') return fam ? send(res, 200, fin.deudas()) : txt(403, 'ERROR:sin permiso'); if (u.searchParams.get('action') === 'getFamilia') return fam ? send(res, 200, fin.familia()) : txt(403, 'ERROR:sin permiso'); if (!fam && u.searchParams.get('action') === 'get') return send(res, 200, fin.rowsSinFam()); if (u.searchParams.get('action') === 'getSkool') await fin.pautaFresca(); let d = !fam && u.searchParams.get('action') === 'getConfig' ? fin.configSinFam() : fin.get(u.searchParams.get('action')); if (d === null) return txt(404, 'ERROR:acción'); if (u.searchParams.get('action') === 'getConfig' && !finVePres(me)) { d = { ...d }; delete d.budgets; } return send(res, 200, d); }
        const d = await readBody(req, 20e6); if (d.action === 'saveBudgets' && !finVePres(me)) return txt(403, 'ERROR:sin permiso');
        /* quien registra es quien tiene la sesión abierta, no lo que diga el navegador */
        if (d.action === 'add' || d.action === 'saveDeudas') d.who = finWho(me); if (d.action === 'addPago' && d.pago && typeof d.pago === 'object') d.pago.registradoPor = finWho(me);
        if (d.action === 'saveDeudas') return fam ? txt(200, fin.saveDeudas(d, me.email)) : txt(403, 'ERROR:sin permiso');
        if (d.action === 'saveFamilia') return fam ? txt(200, fin.saveFamilia(d, me.email)) : txt(403, 'ERROR:sin permiso');
        if (d.action === 'delete' && !fam && fin.ajeno(d.id, me.email)) return txt(200, 'SAVED:sin cambios');
        { const r = fin.post(fam ? d : fin.completar(d), me.email); if (d.action === 'saveArtistas' && r.startsWith('SAVED')) paySync(true); return txt(200, r); }
      }
      if (p.startsWith('/api/fin/admin/')) {
        if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const op = p.slice(15);
        if (req.method === 'GET' && op === 'estado') return send(res, 200, fin.status());
        if (req.method === 'GET' && op === 'copia' && !me.fin.includes('familia')) return send(res, 403, { error: 'Sin permiso' });
        if (req.method === 'GET' && op === 'copia') return send(res, 200, fin.dump(), { 'content-disposition': 'attachment; filename="finanzas-vertice-' + new Date().toISOString().slice(0, 10) + '.json"' });
        if (req.method === 'GET' && op === 'clave-bot') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' }); return res.end('<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Clave del bot · Vértice</title><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#040A13;color:#EAF3FB;font:16px/1.5 Inter,Arial,sans-serif"><main style="max-width:460px;padding:26px;border:1px solid #18365A;border-radius:14px;background:#0C1C2E"><h1 style="font-size:22px;margin:0 0 8px">Clave del bot de Telegram</h1><p style="color:#C3D8EA;margin:0 0 16px">Cópiala y pégala en Make. No la compartas con nadie.</p><input id="k" type="password" readonly aria-label="Clave" value="' + esc(meta('finKey')) + '" style="width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #1D4468;background:#10263C;color:#EAF3FB"><button id="b" style="margin-top:14px;width:100%;min-height:46px;border:0;border-radius:12px;background:linear-gradient(135deg,#22D3FF,#4C8DFF);color:#021824;font-weight:700;font-size:16px;cursor:pointer">Copiar clave</button></main><script>b.onclick=async()=>{await navigator.clipboard.writeText(k.value);b.textContent="Copiada"}</script></body></html>'); }
        if (req.method !== 'POST') return send(res, 404, { error: 'No existe' });
        if (op === 'pauta') { try { const b = await readBody(req, 1e4); if (b.op === 'conectar') await fin.pautaConectar(b); else if (b.op === 'quitar') fin.pautaQuitar(); else if (b.op === 'ya') await fin.pautaSync(); return send(res, 200, fin.pautaInfo()); } catch (e) { return send(res, 400, { error: e.message }); } }
        try { if (op === 'respaldo') { fin.backup(); return send(res, 200, fin.status()); } } catch (e) { return send(res, 400, { error: e.message }); }
        return send(res, 404, { error: 'No existe' });
      }
      if (req.method === 'GET' && p.startsWith('/api/res/img/')) {
        const id = path.basename(p), r = /^[\w-]{1,40}$/.test(id) && ((settings().resources || []).find(x => x && x.id === id));
        if (!r || !(await resThumb(r))) { res.writeHead(404, { 'cache-control': 'private, max-age=300' }); return res.end(); }
        let type = 'image/png'; try { type = fs.readFileSync(path.join(RESDIR, id + '.type'), 'utf8'); } catch {}
        res.writeHead(200, { 'content-type': type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' }); return fs.createReadStream(path.join(RESDIR, id + '.img')).pipe(res);
      }
      if (req.method === 'GET' && p.startsWith('/api/lead/doc/')) {
        const [lid, fid] = p.slice('/api/lead/doc/'.length).split('/'), l = /^[\w-]{1,60}$/.test(lid || '') && getDoc('leads', lid), d = l && (l.docs || []).find(x => x.id === fid), f = d && path.join(DOCS, d.id + '.' + d.ext);
        if (!d || !fOk(me, l.funnel) || !(me.role === 'admin' || ['embudos', 'chat'].some(x => me.perms.includes(x))) || !/^[a-f0-9]{20}$/.test(d.id) || !DOC_MIME[d.ext] || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': DOC_MIME[d.ext], 'content-length': fs.statSync(f).size, 'content-disposition': (/^(pdf|jpg|png|webp)$/.test(d.ext) ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(d.name), 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" }); return fs.createReadStream(f).pipe(res);
      }
      if (req.method === 'GET' && p.startsWith('/api/pic/')) {
        const id = path.basename(p), l = /^[\w-]{1,60}$/.test(id) && getDoc('leads', id), f = path.join(PICS, id + '.img');
        if (!l || !fOk(me, l.funnel) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
        let type = 'image/jpeg'; try { type = fs.readFileSync(path.join(PICS, id + '.type'), 'utf8'); } catch {}
        res.writeHead(200, { 'content-type': /^image\/(jpeg|png|webp)$/.test(type) ? type : 'image/jpeg', 'cache-control': 'private, max-age=604800', 'x-content-type-options': 'nosniff' }); return fs.createReadStream(f).pipe(res);
      }
      if (req.method === 'GET' && p.startsWith('/api/media/')) {
        const name = path.basename(p); const f = path.join(MEDIA, name); if (!/^[a-f0-9]{20}\.\w+$/.test(name) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
        const size = fs.statSync(f).size, type = MIME[name.split('.').pop()] || 'application/octet-stream', range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
        if (range) { const st = range[1] ? +range[1] : 0, en = range[2] ? Math.min(+range[2], size - 1) : size - 1; res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${st}-${en}/${size}`, 'accept-ranges': 'bytes', 'content-length': en - st + 1, 'cache-control': 'private, max-age=86400' }); return fs.createReadStream(f, { start: st, end: en }).pipe(res); }
        res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=86400' }); return fs.createReadStream(f).pipe(res);
      }
      if (req.method === 'GET' && p.startsWith('/api/mediaw/')) {
        const [, , , lid, wid] = p.split('/'); const lead = getDoc('leads', lid || ''), entry = lead && (lead.log || []).find(e => e.wid && e.wid === wid);
        if (!entry) { res.writeHead(404); return res.end(); }
        if (!entry.media) { const r = await evo('POST', '/chat/getBase64FromMediaMessage/' + encodeURIComponent(settings().instance), { message: { key: { id: wid } }, convertToMp4: false }, 180e3); entry.media = saveMedia(r.base64 || '', r.mimetype); if (!entry.media) { res.writeHead(404); return res.end(); } const cur = getDoc('leads', lid), ce = cur && (cur.log || []).find(e => e.wid === wid); if (ce) { ce.media = entry.media; setDoc('leads', lid, cur); } }
        res.writeHead(302, { location: '/api/media/' + entry.media }); return res.end();
      }
      if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido' });
      const b = await readBody(req, (p === '/api/wa/audio' || p === '/api/wa/file' || p === '/api/lead/doc' || p === '/api/task/file') ? 35e6 : 2e6);
      if (p === '/api/write') {
        if (!COLLS.includes(b.coll) || (b.coll === 'settings' && !admin)) return send(res, 403, { error: 'No permitido' });
        if (b.coll === 'boards' && !admin) { const cur = b.op === 'add' ? null : getDoc('boards', String(b.id || '')); if (b.op === 'delete' || (!cur && b.op !== 'add') || (cur && b.data && b.data.owner !== undefined && b.data.owner !== cur.owner) || (b.op === 'add' && (!b.data || !q('SELECT 1 FROM users WHERE email=?', String(b.data.owner || ''))[0] || all('boards').some(x => x.data.owner === b.data.owner)))) return send(res, 403, { error: 'No se puede hacer ese cambio en el tablero' }); }
        { const need = { replies: ['respuestas', 'embudos', 'chat'], rules: ['recordatorios'], funnels: ['embudos'], leads: ['embudos', 'chat'], boards: ['tareas'] }[b.coll]; if (need && !need.some(x => me.perms.includes(x))) return send(res, 403, { error: 'No tienes acceso a esta sección' }); }
        if (me.funnels && (b.coll === 'leads' || b.coll === 'funnels')) {
          const cur = b.op === 'add' ? null : getDoc(b.coll, String(b.id || ''));
          if (b.coll === 'funnels' ? (b.op === 'add' || b.op === 'delete' || !fOk(me, b.id)) : ((cur && !fOk(me, cur.funnel)) || (!cur && b.op !== 'add') || (b.data && b.data.funnel !== undefined && !fOk(me, b.data.funnel)) || (b.op !== 'update' && b.op !== 'delete' && !(b.data && b.data.funnel)))) return send(res, 403, { error: 'No tienes acceso a ese embudo' });
        }
        const id = b.op === 'add' ? newId() : String(b.id || '');
        if (!/^[\w-]{1,40}$/.test(id)) return send(res, 400, { error: 'Id inválido' });
        if (b.coll === 'leads' && b.data && b.data.etq !== undefined) b.data.etq = etqFix(b.data.etq, id);
        if (b.op === 'delete') delDoc(b.coll, id);
        else if (b.op === 'update') { const cur = getDoc(b.coll, id); if (!cur) return send(res, 404, { error: 'No existe' }); setDoc(b.coll, id, { ...cur, ...b.data }); }
        else setDoc(b.coll, id, b.data || {});
        if (b.coll === 'settings' && b.data && b.data.instance) await setHook(b.data.instance).catch(() => {});
        return send(res, 200, { ok: true, id });
      }
      if (p === '/api/users') {
        if (!admin) return send(res, 403, { error: 'Solo el administrador' });
        const email = String(b.email || '').trim().toLowerCase();
        if (b.op === 'name') { const nm = String(b.name || '').trim().slice(0, 60); if (!nm) return send(res, 400, { error: 'Escribe el nombre' }); run('UPDATE users SET name=? WHERE email=?', nm, email); }
        else if (b.op === 'fin') { if (email === ADMIN) return send(res, 400, { error: 'El usuario principal ve todo' }); run('UPDATE users SET fin=? WHERE email=?', JSON.stringify(FIN_PARTS.filter(x => Array.isArray(b.fin) && b.fin.includes(x))), email); }
        else if (b.op === 'funnels') { if (email === ADMIN) return send(res, 400, { error: 'El usuario principal ve todos los embudos' }); run('UPDATE users SET funnels=? WHERE email=?', Array.isArray(b.funnels) ? JSON.stringify(b.funnels.map(String).slice(0, 50)) : null, email); }
        else if (b.op === 'cal') { run('UPDATE users SET cal=? WHERE email=?', String(b.cal || '').slice(0, 200) || null, email); }
        else if (b.op === 'perms') { if (email === me.email || email === ADMIN) return send(res, 400, { error: 'El acceso del usuario principal no se puede cambiar' }); if (!q('SELECT 1 FROM users WHERE email=?', email)[0]) return send(res, 404, { error: 'No existe' }); run('UPDATE users SET perms=?,role=? WHERE email=?', JSON.stringify((Array.isArray(b.perms) ? b.perms : []).filter(x => SECTIONS.includes(x))), b.admin ? 'admin' : 'seller', email); }
        else if (b.op === 'delete') { if (email === me.email) return send(res, 400, { error: 'No puedes quitarte a ti mismo' }); run('DELETE FROM users WHERE email=?', email); run('DELETE FROM sessions WHERE email=?', email); }
        else if (b.op === 'reset') { run('UPDATE users SET salt=NULL,hash=NULL,forgot=0,code=? WHERE email=?', newCode(), email); run('DELETE FROM sessions WHERE email=?', email); }
        else { if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send(res, 400, { error: 'Correo inválido' }); run('INSERT OR IGNORE INTO users(email,name,role,code) VALUES(?,?,?,?)', email, String(b.name || '').slice(0, 60), 'seller', newCode()); b.op = 'invite'; }
        let mailed = false, mailError = '';
        if (b.op === 'invite' || b.op === 'reset') { const u = q('SELECT email,name,code FROM users WHERE email=?', email)[0]; if (u && u.code && mailReady()) { try { await inviteMail(u, u.code); mailed = true; } catch (e) { mailError = e.message; } } }
        version++; return send(res, 200, { ok: true, mailed, mailError });
      }
      if (p === '/api/debug/lid') { if (!admin) return send(res, 403, { error: 'Solo el administrador' });
        const inst = encodeURIComponent(settings().instance || ''), la = getDoc('leads', String(b.a || '')) || {}, lb = getDoc('leads', String(b.b || '')) || {}, ph = digits(la.phone || ''), lid = String(lb.lid || la.lid || ''), out = { ph: ph.length, lid: lid.length };
        const shape = v => { try { return JSON.stringify(v, (k, x) => typeof x === 'string' ? (x.length > 60 ? x.slice(0, 20) + '…' : x) : x).slice(0, 700); } catch { return String(v); } };
        const t = async (name, fn) => { try { out[name] = shape(await fn()); } catch (e) { out[name] = 'ERR ' + String(e.message).slice(0, 200); } };
        if (ph) await t('numbers', () => evo('POST', '/chat/whatsappNumbers/' + inst, { numbers: [ph] }));
        if (lid) { await t('contactLid', () => evo('POST', '/chat/findContacts/' + inst, { where: { remoteJid: lid } })); await t('numbersLid', () => evo('POST', '/chat/whatsappNumbers/' + inst, { numbers: [lid] })); }
        if (ph) await t('contactPn', () => evo('POST', '/chat/findContacts/' + inst, { where: { remoteJid: ph + '@s.whatsapp.net' } }));
        return send(res, 200, out); }
      if (p === '/api/debug/hist') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const l = getDoc('leads', String(b.id || '')); if (!l) return send(res, 404, { error: 'No existe' }); const inst = settings().instance, out = {};
        for (const jid of [digits(l.phone) && digits(l.phone) + '@s.whatsapp.net', l.lid].filter(Boolean)) { try { const r = await evo('POST', '/chat/findMessages/' + encodeURIComponent(inst), { where: { key: { remoteJid: jid } }, page: 1, offset: 50 }); const M = (r && r.messages) || r || {}, recs = M.records || (Array.isArray(M) ? M : []); out[/@lid$/.test(jid) ? 'lid' : 'pn'] = { total: M.total, pages: M.pages, n: recs.length, keys: Object.keys(recs[0] || {}).join(','), ej: recs.slice(0, 6).map(x => ({ me: !!(x.key && x.key.fromMe), ts: x.messageTimestamp, type: x.messageType, t: String((unwrap(x.message || {}).conversation) || ((unwrap(x.message || {}).extendedTextMessage || {}).text) || '').slice(0, 90) })) }; } catch (e) { out[/@lid$/.test(jid) ? 'lid' : 'pn'] = { error: e.message }; } }
        return send(res, 200, out); }
      if (p === '/api/debug/scan') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const inst = settings().instance, out = { total: 0, pages: 0, seen: 0, min: 0, max: 0, lidJ: 0, pnJ: 0, res: [] }, seenId = new Set();
        try { for (let pg = 1; pg <= 80; pg++) { const r = await evo('POST', '/chat/findMessages/' + encodeURIComponent(inst), { where: {}, page: pg, offset: 250 }); const M = (r && r.messages) || {}, recs = M.records || []; out.total = M.total; out.pages = M.pages; if (!recs.length) break;
            for (const x of recs) { const k = x.key || {}; if (seenId.has(k.id)) continue; seenId.add(k.id); out.seen++; const ts = +x.messageTimestamp || 0; if (ts && (!out.min || ts < out.min)) out.min = ts; if (ts > out.max) out.max = ts; const rj = String(k.remoteJid || ''); if (/@lid$/.test(rj)) out.lidJ++; else if (/@s\.whatsapp/.test(rj)) out.pnJ++;
              if (k.fromMe || /@g\.us$/.test(rj)) continue; const m = unwrap(x.message || {}), t = String(m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || ''); if (!/reserv/i.test(t) || !/hora\s+(de\s+)?colombia/i.test(t)) continue;
              const alt = [k.remoteJidAlt, k.senderPn, k.participantPn, rj].map(v => String(v || '')).find(v => /@s\.whatsapp/.test(v)) || ''; out.res.push({ rj, pn: digits(alt.split('@')[0]), name: String(x.pushName || '').slice(0, 40), ts, t: t.slice(0, 260) }); }
            if (pg >= (M.pages || 1)) break; } } catch (e) { out.error = e.message; }
        return send(res, 200, out); }
      if (p === '/api/admin/update') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); if (updBusy) return send(res, 400, { error: 'Ya se está actualizando.' }); updBusy = true;
        try { const c = b.op === 'apply' ? await updApply(String(b.next || '')) : await updCheck(); send(res, 200, c); if (b.op === 'apply' && c.restart) setTimeout(() => process.exit(0), 800); } catch (e) { send(res, 400, { error: 'No se pudo actualizar: ' + e.message }); } finally { updBusy = false; } return; }
      if (p === '/api/debug/evo') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const k = String(b.path || ''); if (!['whatsappNumbers', 'findContacts', 'findMessages', 'fetchProfilePictureUrl', 'findChats'].includes(k)) return send(res, 400, { error: 'No permitido' }); try { return send(res, 200, { r: await evo('POST', '/chat/' + k + '/' + encodeURIComponent(settings().instance), b.body || {}) }); } catch (e) { return send(res, 200, { error: e.message }); } }
      /* trae de la conexión un mensaje puntual que no llegó al chat */
      if (p === '/api/admin/rescate') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const inst = settings().instance, id = String(b.wid || ''); if (!id) return send(res, 400, { error: 'Falta el mensaje' });
        const r = await evo('POST', '/chat/findMessages/' + encodeURIComponent(inst), { where: { key: { id } }, page: 1, offset: 5 }), x = (((r || {}).messages || {}).records || []).find(y => y && y.key && y.key.id === id); if (!x) return send(res, 404, { error: 'La conexión no tiene ese mensaje' });
        onHook({ event: 'messages.upsert', instance: inst, data: x }); return send(res, 200, { ok: all('leads').some(l => (l.data.log || []).some(e => e.wid === id)) }); }
      if (p === '/api/admin/backfill') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const inst = settings().instance, st = settings(), pairs = (b.pairs && typeof b.pairs === 'object') ? b.pairs : {}, dry = !!b.dry, out = { msgs: 0, added: 0, leads: 0, created: 0, paired: 0, moved: 0, skipLid: 0, list: [] }, by = new Map(), seenId = new Set();
        try { for (let pg = 1; pg <= 80; pg++) { const r = await evo('POST', '/chat/findMessages/' + encodeURIComponent(inst), { where: {}, page: pg, offset: 250 }); const M = (r && r.messages) || {}, recs = M.records || []; if (!recs.length) break;
            for (const x of recs) { const k = x.key || {}, rj = String(k.remoteJid || ''); if (!k.id || seenId.has(k.id) || /@g\.us$|@broadcast$|@newsletter$/.test(rj)) continue; seenId.add(k.id); const m = unwrap(x.message || {});
              const text = String(m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || (m.imageMessage ? '[Imagen] ' + (m.imageMessage.caption || '') : m.audioMessage ? '[Audio]' : m.videoMessage ? '[Video] ' + (m.videoMessage.caption || '') : m.documentMessage ? '[Documento] ' + (m.documentMessage.caption || '') : m.stickerMessage ? '[Sticker]' : '')).trim(); if (!text) continue;
              const alt = [k.remoteJidAlt, k.senderPn, rj].map(v => String(v || '')).find(v => /@s\.whatsapp/.test(v)) || '', key = alt ? 'p' + digits(alt.split('@')[0]) : /@lid$/.test(rj) ? 'l' + rj : ''; if (!key) continue; out.msgs++;
              if (!by.has(key)) by.set(key, []); by.get(key).push({ from: k.fromMe ? 'me' : 'lead', text, at: (+x.messageTimestamp || 0) * 1000, wid: k.id, ...(k.fromMe ? { st: 2 } : {}) }); }
            if (pg >= (M.pages || 1)) break; } } catch (e) { return send(res, 200, { error: e.message }); }
        const L = all('leads'), isRes = t => /reserv/i.test(t) && /hora\s+(de\s+)?colombia/i.test(t);
        for (const [key, E] of by) { const lid = key[0] === 'l' ? key.slice(1) : '', ph = key[0] === 'p' ? key.slice(1) : ''; let hit = lid ? L.find(l => l.data.lid === lid) : L.find(l => !l.data.gid && samePhone(l.data.phone, ph)), how = 'lead';
          if (!hit && lid && pairs[lid]) { const d0 = getDoc('leads', String(pairs[lid])); if (d0 && !d0.gid && (!d0.lid || d0.lid === lid)) { hit = { id: String(pairs[lid]), data: d0 }; how = 'par'; } }
          const book = E.filter(e => e.from === 'lead' && isRes(e.text)).sort((a, c) => c.at - a.at)[0];
          if (!book) { if (lid && !hit) out.skipLid++; continue; } { const first = Math.min(...E.filter(e => e.from === 'lead' && isRes(e.text)).map(e => e.at)) - 5 * 60e3; for (let i = E.length - 1; i >= 0; i--) if (E[i].at < first) E.splice(i, 1); }
          if (!hit) { if (!lid || !book) { if (lid) out.skipLid++; continue; } const nm = String(((RES_RE.exec(book.text) || [])[1]) || 'Contacto sin número').replace(/\s+/g, ' ').trim().slice(0, 60); hit = { id: newId(), data: { name: nm, phone: '', lid, place: '', funnel: st.autoFunnel || 'ventas', column: st.autoColumn || 'primer', tags: [], note: 'WhatsApp no entregó el número de este contacto.', log: [], sched: [] } }; how = 'nuevo'; }
          const d = how === 'nuevo' ? hit.data : getDoc('leads', hit.id); if (!d) continue; const have = new Set((d.log || []).map(e => e.wid).filter(Boolean)), fresh = E.filter(e => !have.has(e.wid) && !(d.log || []).some(o => !o.wid && o.from === e.from && o.text === e.text && Math.abs(o.at - e.at) < 120000));
          if (!fresh.length && how === 'lead') { if (book && !dry && reservaPlace(hit.id)) { out.moved++; out.list.push(['ya', d.name, 'movido']); } continue; }
          out.added += fresh.length; out.leads++; if (how === 'nuevo') out.created++; if (how === 'par') out.paired++;
          if (dry) { out.list.push([how, d.name, fresh.length, book ? book.text.replace(/\s+/g, ' ').slice(60, 150) : '']); continue; }
          d.log = mergeLogs(d.log, fresh); if (how === 'par' && !d.lid) d.lid = lid; const last = [...d.log].reverse().find(e => e.from !== 'note'); if (last && how !== 'lead') d.last = String(last.text || '').slice(0, 80); d.updatedAt = Date.now(); setDoc('leads', hit.id, d);
          const mv = book ? reservaPlace(hit.id) : false; if (mv) out.moved++; out.list.push([how, d.name, fresh.length, mv ? 'movido' : '']); }
        return send(res, 200, out); }
      if (p === '/api/debug/hooks') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); return send(res, 200, { list: HOOKDBG, lids: Object.keys((() => { try { return JSON.parse(meta('lidMap') || '{}'); } catch { return {}; } })()).length }); }
      if (p === '/api/lead/doc') {
        if (!admin && !['embudos', 'chat'].some(x => me.perms.includes(x))) return send(res, 403, { error: 'No tienes acceso a los leads' });
        const lid = String(b.id || ''), l = getDoc('leads', lid); if (!l || !fOk(me, l.funnel)) return send(res, 404, { error: 'Ese lead ya no existe' });
        if (b.op === 'del') { const d = (l.docs || []).find(x => x.id === String(b.fid || '')); if (!d) return send(res, 404, { error: 'Ese archivo ya no está' }); try { fs.unlinkSync(path.join(DOCS, d.id + '.' + d.ext)); } catch {} l.docs = l.docs.filter(x => x.id !== d.id); setDoc('leads', lid, l); return send(res, 200, { ok: true }); }
        const m = /^data:([^;,]*)[^,]*,/.exec(String(b.data || '').slice(0, 200)), name = String(b.name || 'archivo').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'archivo', byExt = { pdf: 'pdf', jpg: 'jpg', jpeg: 'jpg', png: 'png', webp: 'webp', docx: 'docx', doc: 'doc' }[(name.split('.').pop() || '').toLowerCase()], ext = (m && DOC_TYPES[m[1]]) || byExt;
        if (!m || !ext || (DOC_TYPES[m[1]] && byExt && DOC_TYPES[m[1]] !== byExt && !(ext === 'jpg' && byExt === 'jpg'))) return send(res, 400, { error: 'Solo se pueden subir PDF, Word o imágenes (JPG, PNG).' });
        const buf = Buffer.from(String(b.data).slice(m[0].length), 'base64'); if (!buf.length) return send(res, 400, { error: 'El archivo llegó vacío' }); if (buf.length > 20e6) return send(res, 400, { error: 'El archivo pesa más de 20 MB' });
        if (ext === 'pdf' && buf.subarray(0, 5).toString('latin1') !== '%PDF-') return send(res, 400, { error: 'Ese archivo no es un PDF válido' });
        if ((l.docs || []).length >= 20) return send(res, 400, { error: 'Este lead ya tiene 20 archivos. Borra alguno antes de subir otro.' });
        const fid = crypto.randomBytes(10).toString('hex'); fs.writeFileSync(path.join(DOCS, fid + '.' + ext), buf);
        l.docs = [...(l.docs || []), { id: fid, name, ext, size: buf.length, at: Date.now(), by: me.email }]; setDoc('leads', lid, l); return send(res, 200, { ok: true, id: fid });
      }
      if (p === '/api/lead/pay') { /* día de pago de un lead (0 lo quita). Enlazar con un artista de Finanzas: solo el administrador */
        if (!['embudos', 'chat'].some(x => me.perms.includes(x))) return send(res, 403, { error: 'No tienes acceso a los chats' });
        const lid = String(b.id || ''), l = getDoc('leads', lid); if (!l || !fOk(me, l.funnel)) return send(res, 404, { error: 'Ese lead ya no existe' });
        if (b.art !== undefined) { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const c = fin.artistas().find(x => String(x.id) === String(b.art)); if (!c) return send(res, 400, { error: 'Ese artista no existe en Finanzas' });
          for (const o of all('leads')) if (o.id !== lid && o.data.artId === String(c.id)) { const d = getDoc('leads', o.id); delete d.artId; delete d.payDay; setDoc('leads', o.id, d); }
          l.artId = String(c.id); l.payDay = fin.diaVale(c.diaPago); setDoc('leads', lid, l); return send(res, 200, { ok: true, day: l.payDay }); }
        const day = b.day === 0 ? 0 : fin.diaVale(b.day); if (b.day !== 0 && !day) return send(res, 400, { error: 'Elige un día del 1 al 31' });
        if (l.artId && fin.artistas().some(x => String(x.id) === l.artId)) { if (!me.perms.includes('finanzas') || !me.fin.includes('clientes')) return send(res, 403, { error: 'Este día viene de Finanzas. Pídele a un administrador que lo cambie.' }); fin.setDia(l.artId, day, me.email); }
        l.payDay = day; setDoc('leads', lid, l); return send(res, 200, { ok: true, day });
      }
      if (p === '/api/lead/pausa') { /* pausa el contrato del artista enlazado hasta el día en que vuelve a pagar */
        if (!me.perms.includes('finanzas') || !me.fin.includes('clientes')) return send(res, 403, { error: 'Para pausar el contrato necesitas acceso a Artistas en Finanzas.' });
        const lid = String(b.id || ''), l = getDoc('leads', lid), f = String(b.desde || ''); if (!l || !fOk(me, l.funnel) || !l.artId) return send(res, 404, { error: 'Este chat no está enlazado con un contrato' });
        if (!/^\d{4}-\d\d-\d\d$/.test(f) || isNaN(Date.parse(f)) || f <= fin.hoyBog()) return send(res, 400, { error: 'La fecha en que vuelve a pagar el contrato debe ser después de hoy.' });
        const e = fin.pausar(l.artId, f, 'Contrato en pausa mientras paga: ' + String(b.nota || 'otro servicio').slice(0, 200), me.email); if (e) return send(res, 400, { error: e });
        l.pausa = f; setDoc('leads', lid, l); return send(res, 200, { ok: true });
      }
      if (p === '/api/cobros') { /* quiénes pagan hoy: artistas de Finanzas que aún deben su cuota y leads con día de pago puesto a mano */
        const mios = new Set(all('funnels').filter(f => f.data.cobra === me.email && fOk(me, f.id)).map(f => f.id)); /* embudos donde esta persona es quien cobra (campo cobra del embudo) */
        const seen = Array.isArray(b.visto) ? b.visto.map(String) : null; if (seen) { const P = cobPend(); let n = 0; for (const x of P) { const l = seen.includes(x.k) && !x.ok && getDoc('leads', x.lead); if (l && mios.has(l.funnel)) { x.ok = 1; n++; } } if (n) setMeta('cobPend', JSON.stringify(P)); }
        if (mios.size) cobAnota();
        if (!admin && !mios.size) return send(res, 403, { error: 'Solo el administrador' }); const hoy = fin.hoyBog(), L = all('leads'), A = fin.local() ? fin.cobrosHoy(hoy) : [], ids = new Set((fin.local() ? fin.artistas() : []).map(c => String(c.id)));
        return send(res, 200, { hoy, list: [...A.map(x => { const l = L.find(y => y.data.artId === x.id); return { id: x.id, lead: l ? l.id : '', name: x.nombre || (l && l.data.name) || 'Sin nombre', falta: x.falta, abono: x.abono, moneda: x.moneda }; }),
          ...L.filter(y => !(y.data.artId && ids.has(y.data.artId)) && fin.esHoy(fin.diaVale(y.data.payDay), hoy)).map(y => ({ id: y.id, lead: y.id, name: y.data.name || 'Sin nombre', falta: 0, abono: 0, moneda: '' }))].filter(x => admin || L.some(y => y.id === x.lead && mios.has(y.data.funnel))).map(x => admin ? x : { ...x, falta: 0, abono: 0 }).sort((x, y) => x.name.localeCompare(y.name, 'es')),
          mios: mios.size ? cobMios(mios) : [] });
      }
      if (p === '/api/lead/merge') {
        if (!['embudos', 'chat'].some(x => me.perms.includes(x))) return send(res, 403, { error: 'No tienes acceso a los chats' });
        const a = getDoc('leads', String(b.from || '')), c = getDoc('leads', String(b.into || ''));
        if (!a || !c || b.from === b.into) return send(res, 400, { error: 'Elige el chat con el que lo quieres unir' });
        if (a.gid || c.gid) return send(res, 400, { error: 'Los grupos no se pueden unir con otro chat' });
        if (me.funnels && (!fOk(me, a.funnel) || !fOk(me, c.funnel))) return send(res, 403, { error: 'No tienes acceso a ese embudo' });
        mergeLead(String(b.from), String(b.into)); return send(res, 200, { ok: true });
      }
      if (p === '/api/wa/groups') {
        if (!['embudos', 'chat'].some(x => me.perms.includes(x))) return send(res, 403, { error: 'No tienes acceso a los chats' });
        const inst = settings().instance; if (!inst) return send(res, 400, { error: 'Elige primero el número de WhatsApp en la pantalla WhatsApp por QR' });
        const r = await evo('GET', '/group/fetchAllGroups/' + encodeURIComponent(inst) + '?getParticipants=false');
        const arr = Array.isArray(r) ? r : (r && r.groups) || [];
        return send(res, 200, { groups: arr.filter(g => g && /@g\.us$/.test(g.id || '')).map(g => ({ id: g.id, name: String(g.subject || 'Grupo sin nombre').slice(0, 80), size: g.size || 0 })).sort((a, b) => a.name.localeCompare(b.name)) });
      }
      if (p === '/api/uso') { usoTick(me.email, true); return send(res, 200, { ok: true }); }
      if (p === '/api/uso/prender') {
        if (!famOk(me.email)) return send(res, 403, { error: 'Sin permiso' });
        if (b.on === true) { if (b.avisado !== true) return send(res, 400, { error: 'Primero cuéntale al equipo.' }); if (!usoOn()) { if (!meta('usoIni')) setMeta('usoIni', String(Date.now())); setMeta('usoOn', '1'); } }
        else { setMeta('usoOn', '0'); usoMem.clear(); }
        return send(res, 200, { ok: true, on: usoOn() }); }
      if (p === '/api/uso/ver') { /* tiempo del equipo: solo Juanpa y Valentina */
        if (!famOk(me.email)) return send(res, 403, { error: 'Sin permiso' }); const now = Date.now(), days = []; for (let i = 0; i < 7; i++) days.push(usoDay(now - i * 864e5));
        if (!usoOn()) return send(res, 200, { on: false }); return send(res, 200, { on: true, now, desde: +meta('usoIni'), days, rows: q('SELECT email,day,t0,t1,act,abi FROM uso WHERE day>=?', days[6]), online: [...usoMem].filter(([, m]) => now - m.o < 150e3).map(([e]) => e) }); }
      if (p === '/api/me/nov') { /* hasta qué novedad de Vértice leyó cada quien (NOVEDADES en public/index.html) */
        const n = Math.floor(+b.n); if (!(n > 0 && n < 1e6)) return send(res, 400, { error: 'Novedad inválida' }); run('UPDATE users SET nov=MAX(COALESCE(nov,0),?) WHERE email=?', n, me.email); version++; return send(res, 200, { ok: true }); }
      if (p === '/api/me/main') { /* embudo principal: cada quien marca el suyo y con ese le abre Embudos */
        const id = String(b.id || ''); if (id && (!getDoc('funnels', id) || !fOk(me, id))) return send(res, 400, { error: 'Ese embudo no está disponible.' });
        run('UPDATE users SET main=? WHERE email=?', id || null, me.email); version++; return send(res, 200, { ok: true, main: id });
      }
      if (p === '/api/metas') { /* privadas: cada quien ve y maneja solo las suyas, ni los administradores ven las de otros */
        const bad = (m, c) => send(res, c || 400, { error: m }), txt = (v, n) => String(v == null ? '' : v).trim().slice(0, n), day = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
        if (b.op === 'list') return send(res, 200, { list: all('metas').filter(x => x.data.owner === me.email).map(x => ({ id: x.id, ...x.data })).sort((x, y) => (x.at || 0) - (y.at || 0)) });
        let id = String(b.id || ''), m = id ? getDoc('metas', id) : null;
        if (id && (!m || m.owner !== me.email)) return bad('Esa meta ya no existe', 404);
        if (b.op === 'save') {
          const title = txt(b.title, 600); if (!title) return bad('Escribe la meta'); if (!METAS.includes(b.cat)) return bad('Categoría inválida');
          if (!m) { if (all('metas').filter(x => x.data.owner === me.email).length >= 300) return bad('Llegaste al máximo de metas. Elimina alguna primero.'); id = newId(); m = { owner: me.email, steps: [], at: Date.now() }; }
          Object.assign(m, { title, cat: b.cat, why: txt(b.why, 2000), due: day(b.due) }); { const old = m.freq || (m.once ? 'anual' : 'sem'); m.freq = ['sem', 'mes', 'tri', 'anual'].includes(b.freq) ? b.freq : b.once === true ? 'anual' : b.once === false && old === 'anual' ? 'sem' : old; m.once = m.freq === 'anual'; }
        } else if (!m) return bad('Esa meta ya no existe', 404);
        else if (b.op === 'delete') { run('DELETE FROM docs WHERE coll=? AND id=?', 'metas', id); return send(res, 200, { ok: true }); }
        else if (b.op === 'done') { m.done = b.done === true; m.doneAt = m.done ? Date.now() : 0; }
        else if (b.op === 'week') { /* respuesta de una semana (2027-3), un mes (m2027-3) o un trimestre (t2027-1): 1 cumplida, 0 no cumplida, null borra la respuesta */
          const w = /^([mt]?)(20\d\d)-([1-9]|[1-4]\d|5[0-3])$/.exec(String(b.k || '')); if (!w || +w[2] < 2027 || ![0, 1, null].includes(b.v) || (w[1] === 'm' && +w[3] > 12) || (w[1] === 't' && +w[3] > 4)) return bad('Periodo inválido');
          if ((w[1] ? Date.UTC(+w[2], (w[3] - 1) * (w[1] === 'm' ? 1 : 3), 1) : Date.UTC(+w[2], 0, 1 + (w[3] - 1) * 7)) > Date.now()) return bad('Ese periodo todavía no ha empezado');
          m.weeks = m.weeks || {}; if (b.v === null) delete m.weeks[b.k]; else m.weeks[b.k] = b.v; }
        else if (b.op === 'step') {
          const s = b.sid ? m.steps.find(x => x.id === b.sid) : null; if (b.sid && !s) return bad('Ese paso ya no existe', 404);
          if (b.remove) { if (!s) return bad('Ese paso ya no existe', 404); m.steps = m.steps.filter(x => x !== s); }
          else if (s && b.t === undefined) s.done = b.done === true;
          else { const t = txt(b.t, 300); if (!t) return bad('Escribe el paso'); if (s) { s.t = t; s.due = day(b.due); } else { if (m.steps.length >= 60) return bad('Un plan puede tener máximo 60 pasos'); m.steps.push({ id: newId(), t, due: day(b.due), done: false }); } }
        } else return bad('Acción inválida');
        setQuiet('metas', id, m); return send(res, 200, { ok: true, meta: { id, ...m } });
      }
      if (p === '/api/terceros') { /* pagos a terceros: una ficha por persona (guitarrista, bajista...) con sus canciones */
        if (!me.perms.includes('terceros')) return send(res, 403, { error: 'No tienes acceso a Pagos a terceros' });
        const bad = (m, c) => send(res, c || 400, { error: m }), txt = (v, n) => String(v == null ? '' : v).trim().slice(0, n), day = v => /^20\d\d-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '', num = v => Math.min(1e9, Math.max(0, Math.round(Number(v) || 0)));
        if (b.op === 'list') return send(res, 200, { list: all('terceros').map(x => ({ id: x.id, ...x.data })).sort((x, y) => (x.at || 0) - (y.at || 0)) });
        let id = String(b.id || ''), t = id ? getDoc('terceros', id) : null;
        if (id && !t) return bad('Esa persona ya no existe', 404);
        if (b.op === 'save') {
          const name = txt(b.name, 80), rol = txt(b.rol, 60); if (!name) return bad('Escribe el nombre'); if (!rol) return bad('Escribe qué hace');
          if (!t) { id = newId(); t = { items: [], at: Date.now(), by: me.email }; }
          Object.assign(t, { name, rol, val: num(b.val) }); if (b.acc !== undefined) t.acc = txt(b.acc, 400);
        } else if (!t) return bad('Esa persona ya no existe', 404);
        else if (b.op === 'delete') { run('DELETE FROM docs WHERE coll=? AND id=?', 'terceros', id); return send(res, 200, { ok: true }); }
        else if (b.op === 'add') { if (t.items.length >= 1000) return bad('Esta persona ya tiene demasiadas canciones'); t.items.push({ id: newId(), song: '', artist: '', val: t.val || 0, sent: '', back: '', sess: '', paid: '', note: '', at: Date.now() }); }
        else if (b.op === 'item') { const x = t.items.find(y => y.id === b.item); if (!x) return bad('Esa canción ya no existe', 404); const c = b.set || {};
          for (const k of ['song', 'artist']) if (c[k] !== undefined) x[k] = txt(c[k], 160);
          if (c.note !== undefined) x.note = txt(c.note, 1000); if (c.val !== undefined) x.val = num(c.val);
          for (const k of ['sent', 'back', 'sess', 'paid']) if (c[k] !== undefined) x[k] = day(c[k]); }
        else if (b.op === 'remove') t.items = t.items.filter(y => y.id !== b.item);
        else if (b.op === 'pay') { const d = day(b.day), ids = Array.isArray(b.items) ? b.items : []; if (!d) return bad('Falta la fecha'); for (const x of t.items) if (ids.includes(x.id) && x.back && !x.paid) x.paid = d; }
        else return bad('Acción inválida');
        setQuiet('terceros', id, t); return send(res, 200, { ok: true, person: { id, ...t } });
      }
      if (p === '/api/task/file') {
        if (!admin && !['tareas', 'embudos', 'chat'].some(x => me.perms.includes(x))) return send(res, 403, { error: 'No tienes acceso para subir archivos' });
        const mime = ((/^data:([^;,]+)/.exec(String(b.data || '')) || [])[1] || 'application/octet-stream').toLowerCase(); if (mime === 'image/svg+xml' || /html|javascript/.test(mime)) return send(res, 400, { error: 'Ese tipo de archivo no se puede subir' });
        const media = saveMedia(b.data || '', mime); if (!media) return send(res, 400, { error: 'El archivo está vacío o pesa demasiado' });
        return send(res, 200, { file: { f: media, n: String(b.name || 'archivo').replace(/[\\/\r\n]/g, ' ').slice(0, 120), k: mime.startsWith('image/') ? 'image' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video' : 'doc' } });
      }
      if (p === '/api/cal/config') {
        if (!admin) return send(res, 403, { error: 'Solo el administrador' });
        let k; try { k = JSON.parse(String(b.key || '')); } catch { return send(res, 400, { error: 'Eso no es el archivo de clave completo. Pega todo el contenido, desde { hasta }.' }); }
        if (!k || k.type !== 'service_account' || !k.client_email || !k.private_key) return send(res, 400, { error: 'El archivo no es una clave de cuenta de servicio de Google.' });
        setMeta('gcalKey', JSON.stringify({ client_email: k.client_email, private_key: k.private_key })); gTok = { t: '', exp: 0, who: '' }; calCache.clear();
        try { await gToken(); } catch (e) { setMeta('gcalKey', ''); return send(res, 400, { error: e.message }); }
        version++; return send(res, 200, { ok: true, email: k.client_email });
      }
      if (p === '/api/cal/update' || p === '/api/cal/delete') {
        if (!me.perms.includes('calendario')) return send(res, 403, { error: 'No tienes acceso al calendario' });
        const calDo = async (b, solo) => { const send = (_, st, o) => ({ st, o });
        const c = (settings().calendars || []).find(x => x && x.id === String(b.cal || '')); if (!c) return send(res, 400, { error: 'Elige un calendario' });
        const eid = String(b.id || ''); if (!/^[\w@.-]{1,200}$/.test(eid)) return send(res, 400, { error: 'Falta el evento' });
        const url = G_API + '/calendars/' + encodeURIComponent(c.id) + '/events/' + encodeURIComponent(eid), t = await gToken();
        const fail = st => send(res, 400, { error: st === 403 ? 'Vértice no tiene permiso de cambiar el calendario de ' + c.name + '.' : st === 404 || st === 410 ? 'Ese evento ya no existe en el calendario de ' + c.name + '.' : 'Google respondió ' + st });
        const gj = async (u, method, body) => { const r = await fetch(u, { method: method || 'GET', headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) }); return { ok: r.ok, st: r.status, j: await r.json().catch(() => ({})) }; };
        let scope = ['all', 'next'].includes(b.scope) ? b.scope : 'one', inst = null, master = null, murl = '';
        if (scope !== 'one') { const a = await gj(url); if (!a.ok) return fail(a.st); inst = a.j; if (!inst.recurringEventId) scope = 'one'; else { murl = G_API + '/calendars/' + encodeURIComponent(c.id) + '/events/' + encodeURIComponent(inst.recurringEventId); const m = await gj(murl); if (!m.ok) return fail(m.st); master = m.j; } }
        const tOf = x => x ? (x.dateTime ? new Date(x.dateTime).getTime() : new Date(x.date + 'T00:00:00Z').getTime()) : 0;
        const untilOf = ost => ost.date ? new Date(tOf(ost) - 864e5).toISOString().slice(0, 10).replace(/-/g, '') : new Date(tOf(ost) - 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
        const cutRec = until => (master.recurrence || []).map(x => /^RRULE:/i.test(x) ? x.replace(/;?(UNTIL|COUNT)=[^;]*/gi, '').replace(/^RRULE:;/i, 'RRULE:') + ';UNTIL=' + until : x);
        const dayN = (ms, tz) => Math.round(Date.parse(new Date(ms).toLocaleDateString('en-CA', { timeZone: tz }) + 'T00:00:00Z') / 864e5);
        /* si cambia de día, la regla de repetición también se corre (ej. de miércoles a jueves); null = no se puede */
        const shiftRec = (list, dd) => { if (!dd) return list; const rl = list.find(x => /^RRULE:/i.test(x)) || '', by = ((/;?BYDAY=([^;]*)/i.exec(rl) || [])[1] || '').toUpperCase(), W = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
          if (/FREQ=DAILY/i.test(rl) || /BY(MONTHDAY|SETPOS|MONTH)=/i.test(rl) || (by && !(/FREQ=WEEKLY/i.test(rl) && W.includes(by)))) return null;
          return by ? list.map(x => x === rl ? x.replace(/BYDAY=[^;]*/i, 'BYDAY=' + W[(((W.indexOf(by) + dd) % 7) + 7) % 7]) : x) : list; };
        const noShift = () => send(res, 400, { error: 'Esta serie se repite en varios días. Para pasarla a otro día, hazlo solo en este evento.' });
        const evs = cid => G_API + '/calendars/' + encodeURIComponent(cid) + '/events', one = (cid, id) => evs(cid) + '/' + encodeURIComponent(id);
        let sibSt = 0; const sibs = async () => {
          if (!inst) { const a = await gj(url); if (!a.ok) { sibSt = a.st; return { hits: [], bad: [], also: [] }; } inst = a.j; }
          /* las copias del mismo evento en los otros calendarios del equipo */
          const dayOf = x => x ? x.date || new Date(x.dateTime).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }) : '', day = dayOf(inst.originalStartTime || inst.start);
          const win = day ? 'timeMin=' + encodeURIComponent(new Date(day + 'T00:00:00-05:00').toISOString()) + '&timeMax=' + encodeURIComponent(new Date(Date.parse(day + 'T00:00:00-05:00') + 864e5).toISOString()) : '';
          const wide = day ? 'timeMin=' + encodeURIComponent(new Date(Date.parse(day + 'T00:00:00-05:00') - 15 * 864e5).toISOString()) + '&timeMax=' + encodeURIComponent(new Date(Date.parse(day + 'T00:00:00-05:00') + 16 * 864e5).toISOString()) : '';
          const g = vtGrp(scope === 'one' ? inst : master), MARK = /Creado en Vértice por /, old = !g && day && MARK.test(inst.description || ''), hits = [], bad = [], also = [];
          const list = async u => { const r = await gj(u); if (!r.ok) throw new Error('Google ' + r.st); return (r.j.items || []).filter(x => x.status !== 'cancelled'); };
          if (g || old) await Promise.all((settings().calendars || []).filter(x => x && x.id && x.id !== c.id).map(async k => { try {
            const m = new Map();
            if (g) for (const x of await list(evs(k.id) + '?maxResults=250&privateExtendedProperty=' + encodeURIComponent('vtGrupo=' + g))) {
              if (x.recurrence) { if (inst.recurringEventId) for (const y of await list(one(k.id, x.id) + '/instances?maxResults=250&' + wide)) if (dayOf(y.originalStartTime || y.start) === day) m.set(y.id, y); }
              else if (!inst.recurringEventId || (x.recurringEventId ? dayOf(x.originalStartTime || x.start) === day : scope === 'one')) m.set(x.id, x); }
            /* eventos de antes, sin grupo: mismo título, mismo día y creados en el mismo minuto desde Vértice */
            else for (const x of await list(evs(k.id) + '?singleEvents=true&maxResults=250&' + win)) if (!vtGrp(x) && dayOf(x.originalStartTime || x.start) === day && x.summary === inst.summary && !!x.recurringEventId === !!inst.recurringEventId && MARK.test(x.description || '') && Math.abs(Date.parse(x.created) - Date.parse(inst.created)) < 6e4) m.set(x.id, x);
            for (const x of m.values()) { let ms = null; if (scope !== 'one') { if (!x.recurringEventId) continue; const r = await gj(one(k.id, x.recurringEventId)); if (!r.ok) throw new Error('Google ' + r.st); ms = r.j; } hits.push({ k, x, ms }); }
          } catch { bad.push(k.name); } }));
          return { hits, bad, also }; };
        if (p === '/api/cal/delete') {
          const gone = r => r.ok || r.st === 410 || r.st === 404;
          const del = async (cid, ev, ms, sc) => { /* devuelve { ok, st, scope } */
            if (sc === 'one' || !ms) return { ...await gj(one(cid, ev.id), 'DELETE'), scope: 'one' };
            const ost = ev.originalStartTime || ev.start;
            if (sc === 'all' || tOf(ost) <= tOf(ms.start)) return { ...await gj(one(cid, ms.id), 'DELETE'), scope: 'all' };
            const rec = (ms.recurrence || []).map(x => /^RRULE:/i.test(x) ? x.replace(/;?(UNTIL|COUNT)=[^;]*/gi, '').replace(/^RRULE:;/i, 'RRULE:') + ';UNTIL=' + untilOf(ost) : x);
            if (!rec.some(x => /^RRULE:/i.test(x))) return { ok: false, st: 0, scope: 'next' };
            return { ...await gj(one(cid, ms.id), 'PATCH', { recurrence: rec }), scope: 'next' }; };
          const { hits, bad, also } = await sibs(); if (!inst) return fail(sibSt);
          const r = await del(c.id, inst, master, scope); if (!gone(r)) return r.st ? fail(r.st) : send(res, 400, { error: 'No se pudo leer cómo se repite ese evento' });
          for (const o of hits) { let ok = false; try { ok = gone(await del(o.k.id, o.x, o.ms, scope)); } catch {} const L = ok ? also : bad; if (!L.includes(o.k.name)) L.push(o.k.name); }
          calCache.clear(); return send(res, 200, { ok: true, scope: r.scope, also, bad });
        }
        /* compartido: el mismo cambio se hace en cada copia */
        if (!solo) {
          const { hits, bad, also } = await sibs(); if (!inst) return fail(sibSt);
          const r = await calDo(b, true); if (r.st !== 200) return r;
          for (const o of hits) { let ok = false; try { ok = (await calDo({ ...b, cal: o.k.id, id: o.x.id }, true)).st === 200; } catch {} const L = ok ? also : bad; if (!L.includes(o.k.name)) L.push(o.k.name); }
          calCache.clear(); r.o.also = also; r.o.bad = bad; return r;
        }
        const patch = {}; if (b.title !== undefined) { const title = String(b.title || '').trim().slice(0, 200); if (!title) return send(res, 400, { error: 'Escribe el título' }); patch.summary = title; } if (typeof b.where === 'string') patch.location = b.where.slice(0, 200);
        if (typeof b.desc === 'string') patch.description = b.desc.slice(0, 4000);
        if (okGrp(b.group) && scope === 'one') patch.extendedProperties = { private: { vtGrupo: String(b.group) } };
        if (b.color !== undefined) patch.colorId = /^([1-9]|1[01])$/.test(String(b.color)) ? String(b.color) : null;
        if (b.allDay) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))) return send(res, 400, { error: 'Elige la fecha' }); const d = new Date(b.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); patch.start = { date: b.date, dateTime: null, timeZone: null }; patch.end = { date: d.toISOString().slice(0, 10), dateTime: null, timeZone: null }; }
        else if (b.start != null) { const a = +b.start, z = +b.end; if (!(a > 0 && z > a && z - a <= 24 * 36e5)) return send(res, 400, { error: 'Revisa la hora de inicio y de fin' }); patch.start = { dateTime: new Date(a).toISOString(), date: null }; patch.end = { dateTime: new Date(z).toISOString(), date: null }; }
        /* este y los siguientes: la serie vieja termina antes de este día y empieza una nueva con el cambio */
        if (scope === 'next') { const ost = inst.originalStartTime || inst.start;
          if (tOf(ost) <= tOf(master.start)) scope = 'all';
          else {
            if (!!b.allDay !== !!ost.date && (b.allDay || b.start != null)) return send(res, 400, { error: 'Para cambiar entre "todo el día" y con hora, hazlo solo en este evento.' });
            const tz = master.start.timeZone || 'America/Bogota', nb = {};
            for (const k of ['summary', 'description', 'location', 'colorId', 'attendees', 'reminders', 'transparency', 'visibility', 'conferenceData', 'extendedProperties', 'guestsCanInviteOthers', 'guestsCanModify', 'guestsCanSeeOtherGuests']) if (master[k] !== undefined) nb[k] = master[k];
            for (const k of ['summary', 'location', 'description', 'colorId']) if (patch[k] !== undefined) { if (patch[k] === null) delete nb[k]; else nb[k] = patch[k]; }
            const len = tOf(master.end) - tOf(master.start), ns = ost.date ? tOf(b.allDay ? { date: b.date } : ost) : b.start != null ? +b.start : tOf(ost), ne = !ost.date && b.start != null ? +b.end : ns + len;
            const at = ms => ost.date ? { date: new Date(ms).toISOString().slice(0, 10) } : { dateTime: new Date(ms).toISOString(), timeZone: tz };
            nb.start = at(ns); nb.end = at(ne);
            const dd = ost.date ? Math.round((ns - tOf(ost)) / 864e5) : dayN(ns, tz) - dayN(tOf(ost), tz);
            let rec = shiftRec(master.recurrence || [], dd); if (!rec) return noShift(); if (!rec.some(x => /^RRULE:/i.test(x))) return send(res, 400, { error: 'No se pudo leer cómo se repite ese evento' });
            /* repeticiones de la serie: para respetar el total ("10 veces") y no revivir los días que ya se habían borrado */
            const its = []; let pg = ''; for (let i = 0; i < 4; i++) { const r = await gj(murl + '/instances?maxResults=2500&showDeleted=true' + (pg ? '&pageToken=' + encodeURIComponent(pg) : '')); if (!r.ok) return fail(r.st); its.push(...(r.j.items || [])); pg = r.j.nextPageToken; if (!pg) break; }
            const orig = x => tOf(x.originalStartTime || x.start), before = new Set(its.map(orig).filter(t => t < tOf(ost))).size;
            rec = rec.map(x => /^RRULE:/i.test(x) ? x.replace(/COUNT=(\d+)/i, (m, n) => 'COUNT=' + Math.max(1, n - before)) : x).filter(x => !/^(EXDATE|RDATE)/i.test(x));
            for (const x of its) if (x.status === 'cancelled' && orig(x) > tOf(ost)) { const t = orig(x) + ns - tOf(ost); rec.push(ost.date ? 'EXDATE;VALUE=DATE:' + new Date(t).toISOString().slice(0, 10).replace(/-/g, '') : 'EXDATE:' + new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')); }
            nb.recurrence = rec;
            const mk = await gj(G_API + '/calendars/' + encodeURIComponent(c.id) + '/events?conferenceDataVersion=1', 'POST', nb); if (!mk.ok) return fail(mk.st);
            const r = await gj(murl, 'PATCH', { recurrence: cutRec(untilOf(ost)) });
            if (!r.ok) { await gj(G_API + '/calendars/' + encodeURIComponent(c.id) + '/events/' + encodeURIComponent(mk.j.id), 'DELETE').catch(() => {}); calCache.clear(); return fail(r.st); }
            calCache.clear(); return send(res, 200, { ok: true, scope: 'next' });
          } }
        if (scope === 'all') {
          const mp = {}; for (const k of ['summary', 'location', 'description', 'colorId']) if (patch[k] !== undefined) mp[k] = patch[k];
          const mixed = () => send(res, 400, { error: 'Para cambiar entre "todo el día" y con hora, hazlo solo en este evento.' });
          if (b.allDay) { if (!master.start.date || !inst.start.date) return mixed(); const dl = tOf({ date: b.date }) - tOf(inst.start); if (dl) { const dur = tOf(master.end) - tOf(master.start), ns = tOf(master.start) + dl; mp.start = { date: new Date(ns).toISOString().slice(0, 10) }; mp.end = { date: new Date(ns + dur).toISOString().slice(0, 10) }; } }
          else if (b.start != null) { if (!master.start.dateTime || !inst.start.dateTime) return mixed(); const dur = +b.end - +b.start; if (+b.start !== tOf(inst.start) || dur !== tOf(inst.end) - tOf(inst.start)) { const dl = +b.start - tOf(inst.originalStartTime || inst.start), ns = tOf(master.start) + dl, tz = master.start.timeZone || 'America/Bogota';
            const dd = dayN(ns, tz) - dayN(tOf(master.start), tz); if (dd) { const sr = shiftRec(master.recurrence || [], dd); if (!sr) return noShift(); mp.recurrence = sr; }
            mp.start = { dateTime: new Date(ns).toISOString(), timeZone: tz }; mp.end = { dateTime: new Date(ns + dur).toISOString(), timeZone: (master.end && master.end.timeZone) || tz }; } }
          const r = await gj(murl, 'PATCH', mp); if (!r.ok) return fail(r.st);
          /* si este día ya tenía un horario propio, Google lo conserva: se iguala al de la serie */
          if (mp.start && mp.start.dateTime && tOf(mp.start) === tOf(master.start) && (tOf(inst.start) !== tOf(inst.originalStartTime) || tOf(inst.end) - tOf(inst.start) !== tOf(master.end) - tOf(master.start))) { const r2 = await gj(url, 'PATCH', { start: patch.start, end: patch.end }); if (!r2.ok) { calCache.clear(); return fail(r2.st); } }
          calCache.clear(); return send(res, 200, { ok: true, scope: 'all' });
        }
        const r = await fetch(url, { method: 'PATCH', headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: JSON.stringify(patch), signal: AbortSignal.timeout(15000) });
        if (!r.ok) return fail(r.status);
        calCache.clear(); return send(res, 200, { ok: true });
        }; const out = await calDo(b); return send(res, out.st, out.o);
      }
      if (p === '/api/cal/create') {
        if (!me.perms.includes('calendario') && !me.perms.includes('tareas')) return send(res, 403, { error: 'No tienes acceso al calendario' });
        const c = (settings().calendars || []).find(x => x && x.id === String(b.cal || '')); if (!c) return send(res, 400, { error: 'Elige un calendario' });
        const title = String(b.title || '').trim().slice(0, 200); if (!title) return send(res, 400, { error: 'Escribe el título' });
        let start, end;
        if (b.allDay) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || ''))) return send(res, 400, { error: 'Elige la fecha' }); const d = new Date(b.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); start = { date: b.date }; end = { date: d.toISOString().slice(0, 10) }; }
        else { const a = +b.start, z = +b.end; if (!(a > 0 && z > a && z - a <= 24 * 36e5)) return send(res, 400, { error: 'Revisa la hora de inicio y de fin' }); start = { dateTime: new Date(a).toISOString() }; end = { dateTime: new Date(z).toISOString() }; }
        const RR = { daily: 'FREQ=DAILY', weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', weekly: 'FREQ=WEEKLY', biweekly: 'FREQ=WEEKLY;INTERVAL=2', monthly: 'FREQ=MONTHLY' }[String(b.repeat || '')];
        let recurrence;
        if (RR) { const tz = /^[A-Za-z_]+\/[A-Za-z_\/+-]+$/.test(String(b.tz || '')) ? b.tz : 'America/Bogota'; if (!b.allDay) { start.timeZone = tz; end.timeZone = tz; } let u = ''; if (b.until) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.until))) return send(res, 400, { error: 'Revisa la fecha de fin de la repetición' }); u = ';UNTIL=' + String(b.until).replace(/-/g, '') + (b.allDay ? '' : 'T235959Z'); } recurrence = ['RRULE:' + RR + u]; }
        const t = await gToken();
        if (okGrp(b.group)) { const y = await fetch(G_API + '/calendars/' + encodeURIComponent(c.id) + '/events?maxResults=10&privateExtendedProperty=' + encodeURIComponent('vtGrupo=' + b.group), { headers: { authorization: 'Bearer ' + t }, signal: AbortSignal.timeout(15000) }), z = await y.json().catch(() => ({})), ya = y.ok && (z.items || []).find(x => x.status !== 'cancelled'); if (ya) return send(res, 200, { ok: true, id: ya.id, dup: true }); }
        const r = await fetch(G_API + '/calendars/' + encodeURIComponent(c.id) + '/events', { method: 'POST', headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: JSON.stringify({ colorId: /^([1-9]|1[01])$/.test(String(b.color || '')) ? String(b.color) : undefined, summary: title, location: String(b.where || '').slice(0, 200) || undefined, description: (String(b.desc || '').slice(0, 2000) + '\n\nCreado en Vértice por ' + (me.name || me.email)).trim(), start, end, recurrence, extendedProperties: okGrp(b.group) ? { private: { vtGrupo: String(b.group) } } : undefined }), signal: AbortSignal.timeout(15000) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) return send(res, 400, { error: r.status === 403 ? 'Vértice solo tiene permiso de ver el calendario de ' + c.name + '. Falta darle permiso de hacer cambios.' : r.status === 404 ? 'El calendario de ' + c.name + ' no está compartido con Vértice.' : 'Google respondió ' + r.status });
        calCache.clear(); return send(res, 200, { ok: true, id: j.id || '', link: j.htmlLink || '' });
      }
      if (p === '/api/cal/events' || p === '/api/cal/test') {
        if (!me.perms.includes('calendario') && !(p === '/api/cal/events' && b.mine)) return send(res, 403, { error: 'No tienes acceso al calendario' });
        if (p === '/api/cal/test') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); calCache.clear(); await calEvents(String(b.id || ''), Date.now(), Date.now() + 864e5); return send(res, 200, { ok: true }); }
        const from = +b.from, to = +b.to; if (!(from > 0 && to > from && to - from < 45 * 864e5)) return send(res, 400, { error: 'Rango inválido' });
        const cals = (settings().calendars || []).filter(c => c && c.id && (!b.mine || c.id === me.cal)), events = [], errors = {};
        await Promise.all(cals.map(async c => { try { for (const e of await calEvents(c.id, from, to)) events.push({ ...e, cal: c.id }); } catch (e) { errors[c.id] = e.message; } }));
        return send(res, 200, { events, errors });
      }
      if (p === '/api/mail/config') {
        if (!admin) return send(res, 403, { error: 'Solo el administrador' });
        const from = String(b.from || '').trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(from)) return send(res, 400, { error: 'Escribe el correo remitente' });
        if (!b.key && !meta('mailKey')) return send(res, 400, { error: 'Falta la clave de Brevo' });
        setMeta('mailFrom', from); setMeta('mailName', String(b.name || 'Vértice · Creando Sueños').slice(0, 60)); if (b.key) setMeta('mailKey', String(b.key).trim()); version++;
        return send(res, 200, { ok: true });
      }
      if (p === '/api/res/upload') {
        if (!admin) return send(res, 403, { error: 'Solo el administrador' });
        const id = String(b.id || ''); if (!/^[\w-]{1,40}$/.test(id)) return send(res, 400, { error: 'Falta el recurso' });
        const base = path.join(RESDIR, id);
        if (b.remove) { for (const e of ['.up', '.img', '.type', '.src', '.none']) { try { fs.unlinkSync(base + e); } catch {} } return send(res, 200, { ok: true }); }
        const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.data || '')); if (!m) return send(res, 400, { error: 'La imagen no es válida' });
        const buf = Buffer.from(m[2], 'base64'); if (buf.length < 80 || buf.length > 1.5e6) return send(res, 400, { error: 'La imagen está vacía o pesa demasiado' });
        fs.writeFileSync(base + '.img', buf); fs.writeFileSync(base + '.type', m[1]); fs.writeFileSync(base + '.up', ''); try { fs.unlinkSync(base + '.none'); } catch {}
        return send(res, 200, { ok: true });
      }
      if (p.startsWith('/api/mail/')) {
        if (!me.perms.includes('email')) return send(res, 403, { error: 'No tienes acceso a Email marketing' });
        const clean = () => ({ subject: String(b.subject || '').trim().slice(0, 160), body: String(b.body || '').trim().slice(0, 8000), btnText: String(b.btnText || '').trim().slice(0, 60), btnUrl: String(b.btnUrl || '').trim().slice(0, 500) });
        const check = c => !c.subject ? 'Escribe el asunto' : !c.body ? 'Escribe el mensaje' : (c.btnText || c.btnUrl) && !(c.btnText && /^https:\/\/[^\s"<>]+$/.test(c.btnUrl)) ? 'El botón necesita texto y un enlace que empiece por https://' : '';
        if (p === '/api/mail/stats') { const base = MAIL_API.replace(/\/smtp\/email$/, ''); if (!mailReady()) return send(res, 200, { error: 'El correo (Brevo) no está conectado en Vértice.' });
          const nb = new Date(Date.now() + BOG), iso = d => d.toISOString().slice(0, 10), y = nb.getUTCFullYear(), m = nb.getUTCMonth(); let from, to = iso(nb);
          if (b.range === 'pasado') { from = iso(new Date(Date.UTC(y, m - 1, 1))); to = iso(new Date(Date.UTC(y, m, 0))); } else if (b.range === '7') from = iso(new Date(nb.getTime() - 6 * 864e5)); else from = iso(new Date(Date.UTC(y, m, 1)));
          try { const r = await fetch(base + '/smtp/statistics/reports?startDate=' + from + '&endDate=' + to, { headers: { 'api-key': meta('mailKey'), accept: 'application/json' }, signal: AbortSignal.timeout(15000) }); const j = await r.json().catch(() => ({}));
            if (!r.ok) return send(res, 200, { error: r.status === 401 || r.status === 403 ? 'La clave de Brevo que tiene Vértice solo permite enviar, no leer estadísticas.' : 'Brevo respondió ' + r.status, from, to });
            const K = ['requests', 'delivered', 'uniqueOpens', 'opens', 'uniqueClicks', 'clicks', 'softBounces', 'hardBounces', 'blocked', 'unsubscribed', 'spamReports'], days = (j.reports || []).map(d => { const o = { date: String(d.date || '').slice(0, 10) }; for (const k of K) o[k] = +d[k] || 0; return o; }).sort((x, z) => x.date < z.date ? -1 : 1), total = {}; for (const k of K) total[k] = days.reduce((n, d) => n + d[k], 0);
            return send(res, 200, { from, to, days, total }); } catch (e) { return send(res, 200, { error: 'No se pudo consultar Brevo: ' + e.message, from, to }); } }
        if (p === '/api/mail/aud') { const a = await mailAudienceAny(me, b), day = mailDay(); return send(res, 200, { n: a.list.length, sin: a.sin, baja: a.baja, total: a.total, landing: a.landing || 0, muestra: a.list.slice(0, 6).map(x => x.name || x.email), ready: mailReady(), hoy: day.n, tope: MAIL_DAILY() }); }
        if (p === '/api/mail/bad') { try { if (b.op === 'sync') { const t = badSync(); t.catch(() => {}); await Promise.race([t, new Promise(z => setTimeout(z, 20000))]); } } catch (e) { return send(res, 400, { error: e.message }); }
          if (b.op === 'restore') { const em = String(b.email || '').toLowerCase(), m = mailBad(); if (!m[em]) return send(res, 404, { error: 'Ese correo ya no está en la lista' }); if (BAD_FIJO.includes(m[em].k)) return send(res, 400, { error: 'Esa persona pidió no recibir correos; no se puede volver a incluir.' }); delete m[em]; setMeta('mailBad', JSON.stringify(m)); const ok = jMeta('mailBadOk'); ok[em] = Date.now(); setMeta('mailBadOk', JSON.stringify(ok)); }
          const m = mailBad(), nom = {}; for (const l of all('leads')) { const e = String(l.data.email || '').trim().toLowerCase(); if (e && m[e] && fOk(me, l.data.funnel)) nom[e] = l.data.name || ''; } for (const c of all('contacts')) if (m[c.data.email] && !nom[c.data.email]) nom[c.data.email] = c.data.name || '';
          return send(res, 200, { at: +meta('mailBadAt') || 0, busy: !!badBusy, note: badNote, list: Object.keys(m).map(e => ({ email: e, name: nom[e] || '', ...m[e] })).sort((x, y) => y.at - x.at) }); }
        if (p === '/api/mail/import') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); let n = 0, t = 0; for (const c of (Array.isArray(b.contacts) ? b.contacts : []).slice(0, 5000)) { t++; if (contactUp(c[0], c[1], Date.parse(c[2]) || 0)) n++; } return send(res, 200, { nuevos: n, recibidos: t, total: all('contacts').length }); }
        if (p === '/api/mail/cstats') { /* resultados de una sola campaña: Brevo los separa por la marca que lleva cada correo */
          const id = String(b.id || ''), c = getDoc('campaigns', id); if (!c) return send(res, 404, { error: 'No existe' }); if (!c.tag) return send(res, 200, { none: 1 });
          const old = CSTATS.get(id), t0 = c.when || c.at; if (old && Date.now() - old.at < (Date.now() - t0 > 30 * 864e5 ? 12 * 3600e3 : 3 * 60e3)) return send(res, 200, old);
          const iso = t => new Date(t + BOG).toISOString().slice(0, 10);
          try { const r = await fetch(MAIL_API.replace(/\/smtp\/email$/, '') + '/smtp/statistics/aggregatedReport?startDate=' + iso(t0) + '&endDate=' + iso(Math.min(Date.now(), t0 + 80 * 864e5)) + '&tag=camp-' + id, { headers: { 'api-key': meta('mailKey'), accept: 'application/json' }, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error('Brevo respondió ' + r.status); const j = await r.json(), n = k => +j[k] || 0;
            const o = { at: Date.now(), enviados: n('requests'), entregados: n('delivered'), abrieron: n('uniqueOpens'), clic: n('uniqueClicks'), nollego: n('softBounces') + n('hardBounces') + n('blocked') + n('invalid'), bajas: n('unsubscribed'), spam: n('spamReports') }; CSTATS.set(id, o); return send(res, 200, o); }
          catch (e) { return send(res, 200, old || { error: e.message }); } }
        if (p === '/api/mail/plan') { try { const r = await fetch(MAIL_API.replace(/\/smtp\/email$/, '') + '/account', { headers: { 'api-key': meta('mailKey'), accept: 'application/json' }, signal: AbortSignal.timeout(15000) }), j = await r.json(); return send(res, 200, r.ok ? { plan: (j.plan || []).map(x => ({ type: x.type, credits: x.credits, creditsType: x.creditsType })) } : { error: 'Brevo respondió ' + r.status }); } catch (e) { return send(res, 200, { error: e.message }); } }
        if (p === '/api/mail/list') return send(res, 200, { list: all('campaigns').map(x => ({ id: x.id, subject: x.data.subject, at: x.data.at, by: x.data.by, aud: x.data.aud, total: x.data.list.length, sent: x.data.sent || 0, fail: x.data.fail || 0, skip: x.data.skip || 0, status: x.data.status, when: x.data.when || 0, tag: x.data.tag || 0, body: x.data.body, btnText: x.data.btnText || '', btnUrl: x.data.btnUrl || '', note: x.data.note || '' })).sort((x, y) => y.at - x.at).slice(0, 40) });
        if (!mailReady()) return send(res, 400, { error: 'El correo (Brevo) no está conectado en Vértice' });
        if (p === '/api/mail/test') { const c = clean(), er = check(c); if (er) return send(res, 400, { error: er }); const m = mailHtml(c, { id: 'prueba', name: me.name || '' }); await sendMail(me.email, '[Prueba] ' + m.subject, m.html, { brand: true, from: 'Creando Sueños Studio' }); return send(res, 200, { ok: true, to: me.email }); }
        if (p === '/api/mail/send') { const c = clean(), er = check(c); if (er) return send(res, 400, { error: er }); const a = await mailAudienceAny(me, b); if (!a.list.length) return send(res, 400, { error: 'Nadie de ese grupo tiene correo' }); if (+b.sure !== a.list.length) return send(res, 400, { error: 'La lista cambió (ahora son ' + a.list.length + '). Revisa y vuelve a enviar.' });
          const wh = b.when ? Number(b.when) : 0; if (b.when && !(wh > Date.now() + 60e3 && wh < Date.now() + 90 * 864e5)) return send(res, 400, { error: 'Elige una fecha y hora que no haya pasado (máximo 90 días).' });
          const many = Array.isArray(b.funnels) && b.funnels.length ? [...new Set(b.funnels.map(String))].filter(x => getDoc('funnels', x)) : null, f = !many && b.funnel && b.funnel !== '__landing' && getDoc('funnels', String(b.funnel)), col = f && (f.columns || []).find(x => x.id === String(b.column || '')); const id = newId();
          setQuiet('campaigns', id, { ...c, at: Date.now(), by: me.email, ...(many ? { funnels: many } : {}), ...(wh ? { when: wh } : {}), aud: many ? many.map(x => getDoc('funnels', x).name).join(' + ') : b.funnel === '__landing' ? 'Reservas de la landing' : f ? f.name + (col ? ' › ' + col.name : '') : 'Todos los leads', list: a.list.map(x => ({ ...x, st: '' })), sent: 0, fail: 0, status: wh ? 'programada' : 'enviando' }); setTimeout(mailWorker, 200); return send(res, 200, { ok: true, id, n: a.list.length }); }
        if (p === '/api/mail/stop' || p === '/api/mail/resume') { const c = getDoc('campaigns', String(b.id || '')); if (!c) return send(res, 404, { error: 'No existe' }); if (p === '/api/mail/stop' && ['enviando', 'programada'].includes(c.status)) { c.status = 'pausada'; c.note = 'Pausada por ' + (me.name || me.email) + '.'; setQuiet('campaigns', String(b.id), c); } else if (p === '/api/mail/resume' && c.status === 'pausada') { c.status = c.when > Date.now() ? 'programada' : 'enviando'; c.note = ''; setQuiet('campaigns', String(b.id), c); setTimeout(mailWorker, 200); } return send(res, 200, { ok: true }); }
        return send(res, 404, { error: 'No existe' });
      }
      if (p.startsWith('/api/cop/')) {
        if (!me.perms.includes('copiloto')) return send(res, 403, { error: 'No tienes acceso al Copiloto' });
        if (p === '/api/cop/data') { const c = copCfg(); return send(res, 200, { cfg: { metodo: c.metodo, reglas: c.reglas, extra: c.extra, coord: c.coord }, est: c.est || [], modulos: c.modulos || [], clases: all('cop_clases').map(x => ({ id: x.id, ...x.data })), faq: all('cop_faq').map(x => ({ id: x.id, ...x.data })).sort((a, b) => (b.at || 0) - (a.at || 0)), ai: !!meta('aiKey'), fichas: q('SELECT id FROM docs WHERE coll=?', 'cop_fichas').map(x => x.id), seed: admin && !all('cop_clases').length && fs.existsSync(path.join(__dirname, 'seed', 'copiloto.enc')) }); }
        if (p === '/api/cop/ficha') { const id = String(b.id || ''), l = /^[\w-]{1,60}$/.test(id) && getDoc('leads', id); if (!l || !fOk(me, l.funnel)) return send(res, 404, { error: 'Ese artista ya no existe' });
          if (b.op === 'get') return send(res, 200, { ficha: getDoc('cop_fichas', id) || {} });
          try { const f = fichaOp(id, b, me); return send(res, 200, { ok: true, at: f.at, by: f.by }); } catch (e) { return send(res, 400, { error: e.message }); } }
        if (p === '/api/cop/ret') { try { return send(res, 200, retOp(b, me, admin)); } catch (e) { return send(res, e.st || 400, { error: e.message }); } }
        if (p === '/api/cop/cfg') { const c = copCfg(); setDoc('cop_cfg', 'main', { ...c, metodo: copTxt(b.metodo, 60000), reglas: copTxt(b.reglas, 60000), extra: copTxt(b.extra, 60000), coord: copTxt(b.coord, 60), at: Date.now() }); return send(res, 200, { ok: true }); }
        if (p === '/api/cop/clase') { const id = String(b.id || ''); if (b.op === 'delete') { if (!getDoc('cop_clases', id)) return send(res, 404, { error: 'Esa clase ya no existe' }); delDoc('cop_clases', id); return send(res, 200, { ok: true }); }
          const d = b.data || {}, titulo = copTxt(d.titulo, 300).trim(); if (!titulo) return send(res, 400, { error: 'Escribe el título de la clase' }); if (id && !getDoc('cop_clases', id)) return send(res, 404, { error: 'Esa clase ya no existe' });
          const nid = id || newId(); setDoc('cop_clases', nid, { estacion: copTxt(d.estacion, 20) || 'central', modulo: copTxt(d.modulo, 200), titulo, profesor: copTxt(d.profesor, 120), orden: Number(d.orden) || 0, resumen: copTxt(d.resumen, 8000), puntos: copList(d.puntos, 1200), pasos: copList(d.pasos, 1200), herramientas: copList(Array.isArray(d.herramientas) ? d.herramientas : String(d.herramientas || '').split(','), 200), paraResponder: copTxt(d.paraResponder, 2000) }); return send(res, 200, { ok: true, id: nid }); }
        if (p === '/api/cop/faq') { const id = String(b.id || ''); if (b.op === 'delete') { delDoc('cop_faq', id); return send(res, 200, { ok: true }); } const pr = copTxt(b.pregunta, 2000).trim(); if (!pr) return send(res, 400, { error: 'La pregunta no puede quedar vacía' });
          if (b.op === 'edit') { const f = getDoc('cop_faq', id); if (!f) return send(res, 404, { error: 'Esa pregunta ya no existe' }); setDoc('cop_faq', id, { ...f, pregunta: pr }); return send(res, 200, { ok: true }); }
          const rs = copTxt(b.respuesta, 6000).trim(); if (!rs) return send(res, 400, { error: 'Falta la respuesta' }); setDoc('cop_faq', newId(), { pregunta: pr, respuesta: rs, at: Date.now(), by: me.email }); return send(res, 200, { ok: true }); }
        if (p === '/api/cop/ask') { const qs = copTxt(b.q, 3000).trim(); if (!qs) return send(res, 400, { error: 'Escribe la pregunta' }); try { return send(res, 200, { respuesta: await copAsk(qs, b.hist) }); } catch (e) { return send(res, 400, { error: e.name === 'TimeoutError' ? 'La respuesta tardó demasiado. Intenta de nuevo.' : e.message }); } }
        if (p === '/api/cop/aikey') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const k = String(b.key || '').trim(); if (b.remove) { setMeta('aiKey', ''); version++; return send(res, 200, { ok: true }); } if (!/^sk-ant-[\w-]{20,300}$/.test(k)) return send(res, 400, { error: 'Eso no parece una llave de Anthropic (empieza por sk-ant-).' }); setMeta('aiKey', k); version++; return send(res, 200, { ok: true }); }
        if (p === '/api/cop/import') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); try { return send(res, 200, { ok: true, ...copImport(b.key) }); } catch (e) { return send(res, 400, { error: e.message }); } }
        return send(res, 404, { error: 'No existe' });
      }
      if (p === '/api/week') {
        const r = weekRange(), mine = await weekStats(q('SELECT email,name,role,cal FROM users WHERE email=?', me.email)[0], r), out = { from: r.from, to: r.to, me: mine, mailReady: mailReady() };
        const last = weekHist().filter(h => h.week !== r.key).pop(); if (last) { const lr = last.rows.find(x => x.email === me.email); out.last = lr ? { week: last.week, ...lr } : null; if (admin) out.lastTeam = { week: last.week, rows: last.rows }; }
        if (admin) { out.team = []; for (const u of weekUsers()) out.team.push(u.email === me.email ? mine : await weekStats(u, r)); out.team.sort((a, b) => (b.pct == null ? -1 : b.pct) - (a.pct == null ? -1 : a.pct)); }
        return send(res, 200, out);
      }
      if (p === '/api/week/test') {
        if (!admin) return send(res, 403, { error: 'Solo el administrador' }); if (!mailReady()) return send(res, 400, { error: 'El correo no está conectado' });
        const r = await weekReport(me.email); if (!r.sent) return send(res, 500, { error: r.fail[0] || 'No se pudo enviar' }); return send(res, 200, { ok: true, sent: r.sent });
      }
      if (p === '/api/mail/test') {
        if (!admin) return send(res, 403, { error: 'Solo el administrador' });
        await sendMail(me.email, 'Prueba de correo de Vértice', '<p>Si lees esto, Vértice ya puede enviar correos.</p>');
        return send(res, 200, { ok: true });
      }
      if (p === '/api/wa/config') {
        if (!admin) return send(res, 403, { error: 'Solo el administrador' });
        const url = String(b.url || '').trim().replace(/\/$/, ''); if (!/^https?:\/\/[\w.-]+(:\d+)?$/.test(url)) return send(res, 400, { error: 'Dirección inválida' });
        setMeta('evoUrl', url); if (b.key) setMeta('evoKey', String(b.key).trim()); version++;
        try { await instances(); } catch (e) { return send(res, 400, { error: e.message }); }
        return send(res, 200, { ok: true });
      }
      if (p === '/api/geo/tz') { const c = String(b.c || '').toUpperCase(), city = String(b.city || '').trim(); if (!/^[A-Z]{2}$/.test(c)) return send(res, 400, { error: 'País inválido' });
        if (!GEO.tz) { try { GEO.tz = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'seed', 'tz.json.gz'))).toString('utf8')); } catch { GEO.tz = { def: {}, city: {} }; } }
        const multi = GEO.tz.city[c] || null; let tz = GEO.tz.def[c] || '';
        if (multi && city) { const nrm = x => String(x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim(), k = nrm(city); for (const z in multi) { if (multi[z].some(n => n === city || nrm(n) === k)) { tz = z; break; } } }
        return send(res, 200, { tz, multi: !!multi }); }
      /* buscar en el Drive de Creando Sueños (Irene). Solo lectura y para todo el equipo, por decisión de Juanpa: devuelve nombres y enlaces, no el contenido */
      if (p === '/api/drive/buscar') {
        const T = [...new Set((Array.isArray(b.t) ? b.t : []).map(x => String(x || '').replace(/[\\']/g, ' ').trim().slice(0, 40)).filter(Boolean))].slice(0, 6); if (!T.length) return send(res, 400, { error: 'Dime qué archivo busco' });
        const tok = await gDriveToken(), DR = process.env.G_DRIVE_API || 'https://www.googleapis.com/drive/v3', FO = "mimeType='application/vnd.google-apps.folder'", out = new Map();
        const list = async (q, n, ord) => { const r = await fetch(DR + '/files?q=' + encodeURIComponent('(' + q + ') and trashed=false') + '&fields=' + encodeURIComponent('files(id,name,mimeType,modifiedTime,webViewLink,owners(emailAddress))') + '&pageSize=' + n + (ord ? '&orderBy=' + encodeURIComponent('modifiedTime desc') : '') + '&supportsAllDrives=true&includeItemsFromAllDrives=true', { headers: { authorization: 'Bearer ' + tok }, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('Google Drive respondió ' + r.status); return (await r.json()).files || []; };
        const add = L => { for (const f of L) if (!out.has(f.id)) out.set(f.id, f); }, nom = x => "name contains '" + x + "'";
        add(await list(T.map(nom).join(' and '), 15, true));
        /* «contrato de Halel»: el archivo puede llamarse distinto y estar dentro de la carpeta Halel */
        if (out.size < 5 && T.length > 1) { const FF = (await list(FO + ' and (' + T.map(nom).join(' or ') + ')', 30, true)).slice(0, 30), low = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
          for (const f of FF.slice(0, 12)) { const rest = T.filter(x => !low(f.name).includes(low(x))); if (rest.length && rest.length < T.length) add(await list("'" + f.id + "' in parents and " + rest.map(nom).join(' and '), 10, true)); } }
        const porNombre = out.size; if (!out.size) add(await list(T.map(x => "fullText contains '" + x + "'").join(' and '), 10, false));
        return send(res, 200, { dentro: !porNombre && out.size > 0, files: [...out.values()].slice(0, 15).map(f => ({ n: String(f.name).slice(0, 160), k: f.mimeType, at: Date.parse(f.modifiedTime) || 0, u: /^https:\/\/(?:docs|drive)\.google\.com\//.test(f.webViewLink || '') ? f.webViewLink : 'https://drive.google.com/open?id=' + f.id, o: ((f.owners || [])[0] || {}).emailAddress || '' })) });
      }
      if (p === '/api/drive/scan' || p === '/api/drive/attach') {
        if (!admin) return send(res, 403, { error: 'Solo el administrador' });
        const tok = await gDriveToken(), DR = process.env.G_DRIVE_API || 'https://www.googleapis.com/drive/v3', H = { authorization: 'Bearer ' + tok };
        if (p === '/api/drive/scan') {
          const root = String(b.folder || ''); if (!/^[\w-]{10,80}$/.test(root)) return send(res, 400, { error: 'Falta la carpeta' });
          const out = [], queue = [{ id: root, path: '' }]; let folders = 0;
          while (queue.length && folders < 3000 && out.length < 20000) { const f = queue.shift(); folders++; let pt = '';
            do { const r = await fetch(DR + '/files?q=' + encodeURIComponent("'" + f.id + "' in parents and trashed=false") + '&fields=' + encodeURIComponent('nextPageToken,files(id,name,mimeType,size,modifiedTime)') + '&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true' + (pt ? '&pageToken=' + encodeURIComponent(pt) : ''), { headers: H, signal: AbortSignal.timeout(30000) });
              const j = await r.json().catch(() => ({})); if (!r.ok) return send(res, 400, { error: 'Google Drive respondió ' + r.status + ': ' + String((j.error && j.error.message) || '').slice(0, 300) });
              for (const x of j.files || []) { if (x.mimeType === 'application/vnd.google-apps.folder') queue.push({ id: x.id, path: f.path + '/' + x.name }); else out.push({ id: x.id, name: x.name, mime: x.mimeType, size: +x.size || 0, path: f.path, mod: x.modifiedTime }); }
              pt = j.nextPageToken || ''; } while (pt);
          }
          return send(res, 200, { files: out, folders });
        }
        const res2 = []; for (const pr of (Array.isArray(b.pairs) ? b.pairs : []).slice(0, 40)) {
          const fid = String(pr.file || ''), lid = String(pr.lead || ''), l = getDoc('leads', lid); if (!/^[\w-]{10,80}$/.test(fid) || !l) { res2.push({ file: fid, err: 'sin lead' }); continue; }
          if ((l.docs || []).some(x => x.drive === fid)) { res2.push({ file: fid, ok: true, ya: true }); continue; } if ((l.docs || []).length >= 20) { res2.push({ file: fid, err: 'lleno' }); continue; }
          try { const mr = await fetch(DR + '/files/' + fid + '?fields=' + encodeURIComponent('id,name,mimeType,size') + '&supportsAllDrives=true', { headers: H, signal: AbortSignal.timeout(20000) }); const md = await mr.json(); if (!mr.ok) throw new Error('meta ' + mr.status);
            const gdoc = md.mimeType === 'application/vnd.google-apps.document', ext = gdoc ? 'pdf' : DOC_TYPES[md.mimeType]; if (!ext) throw new Error('tipo no admitido'); if (+md.size > 20e6) throw new Error('pesa más de 20 MB');
            const dr = await fetch(DR + '/files/' + fid + (gdoc ? '/export?mimeType=application/pdf' : '?alt=media&supportsAllDrives=true'), { headers: H, signal: AbortSignal.timeout(60000) }); if (!dr.ok) throw new Error('descarga ' + dr.status);
            const buf = Buffer.from(await dr.arrayBuffer()); if (!buf.length || buf.length > 20e6) throw new Error('vacío o muy grande'); if (ext === 'pdf' && buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('no es PDF');
            let name = String(md.name || 'Contrato').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 115) || 'Contrato'; if (!new RegExp('\\.' + ext + '$', 'i').test(name)) name += '.' + ext;
            const id = crypto.randomBytes(10).toString('hex'); fs.writeFileSync(path.join(DOCS, id + '.' + ext), buf); const cur = getDoc('leads', lid); cur.docs = [...(cur.docs || []), { id, name, ext, size: buf.length, at: Date.now(), by: me.email, drive: fid }]; setDoc('leads', lid, cur); res2.push({ file: fid, ok: true });
          } catch (e) { res2.push({ file: fid, err: String(e.message).slice(0, 120) }); }
        }
        return send(res, 200, { res: res2 });
      }
      if (p === '/api/leads/bulk') {
        if (!['embudos', 'chat'].some(x => me.perms.includes(x))) return send(res, 403, { error: 'No tienes acceso a esta sección' });
        const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String))].filter(x => /^[\w-]{1,40}$/.test(x)); if (!ids.length || ids.length > 3000) return send(res, 400, { error: 'Elige los leads' });
        const docs = ids.map(id => ({ id, d: getDoc('leads', id) })).filter(x => x.d); if (docs.some(x => !fOk(me, x.d.funnel))) return send(res, 403, { error: 'No tienes acceso a ese embudo' });
        if (b.op === 'move') {
          const f = getDoc('funnels', String(b.funnel || '')), col = String(b.column || ''); if (!f || !fOk(me, b.funnel) || !(f.columns || []).some(c => c.id === col)) return send(res, 400, { error: 'Elige el embudo y la columna de destino' });
          let n = 0; for (const x of docs) { if (x.d.funnel === String(b.funnel) && x.d.column === col) continue; setDoc('leads', x.id, { ...x.d, funnel: String(b.funnel), column: col }); n++; } return send(res, 200, { ok: true, n });
        }
        if (b.op === 'delete') { if (b.sure !== docs.length) return send(res, 400, { error: 'La lista cambió. Vuelve a seleccionar los leads.' }); for (const x of docs) delDoc('leads', x.id); return send(res, 200, { ok: true, n: docs.length }); }
        return send(res, 400, { error: 'Acción inválida' });
      }
      if (p === '/api/lead/mailok') { const x = mailBad()[String(b.email || '').trim().toLowerCase()]; return send(res, 200, { k: x ? x.k : '' }); }
      if (p === '/api/geo/cities') { const c = String(b.c || '').toUpperCase(); if (!/^[A-Z]{2}$/.test(c)) return send(res, 400, { error: 'País inválido' }); if (!GEO.d) { try { GEO.d = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'seed', 'cities.json.gz'))).toString('utf8')); } catch { GEO.d = {}; } } return send(res, 200, { cities: GEO.d[c] || [] }); }
      if (p === '/api/wa/status') return send(res, 200, { instances: await instances() });
      if (p === '/api/wa/create') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const name = String(b.name || '').replace(/[^\w-]/g, '').slice(0, 30); if (!name) return send(res, 400, { error: 'Nombre inválido' }); await evo('POST', '/instance/create', { instanceName: name, integration: 'WHATSAPP-BAILEYS', qrcode: false }); return send(res, 200, { ok: true }); }
      if (p === '/api/wa/delete') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const name = String(b.name || ''); const it = (await instances()).find(i => i.name === name); if (!it) return send(res, 404, { error: 'Esa conexión ya no existe' });
        if (settings().instance === name) return send(res, 400, { error: 'Esa conexión es la que usa Vértice. Elige primero otra con "Usar en Vértice".' });
        if (it.state === 'open') { try { await evo('DELETE', '/instance/logout/' + encodeURIComponent(name)); } catch {} }
        await evo('DELETE', '/instance/delete/' + encodeURIComponent(name)); return send(res, 200, { ok: true }); }
      if (p === '/api/wa/qr') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); const r = await evo('GET', '/instance/connect/' + encodeURIComponent(String(b.name || ''))); return send(res, 200, { base64: r.base64 || '', code: r.pairingCode || '' }); }
      if (me.funnels && ['/api/wa/send', '/api/wa/audio', '/api/wa/file', '/api/wa/msgdel', '/api/wa/react', '/api/note'].includes(p)) { const l0 = getDoc('leads', String(b.id || '')); if (l0 && !fOk(me, l0.funnel)) return send(res, 403, { error: 'No tienes acceso a ese embudo' }); }
      if (p.startsWith('/api/wa/') || p === '/api/note') { if (!admin && !['/api/wa/status'].includes(p) && !['embudos', 'chat'].some(x => me.perms.includes(x))) return send(res, 403, { error: 'No tienes acceso a los chats' }); }
      if (p === '/api/citas') { if (!admin) return send(res, 403, { error: 'No permitido' }); return send(res, 200, { list: citas().map(j => ({ ...j, leadName: (getDoc('leads', j.lead) || {}).name || '' })) }); }
      if (p === '/api/admin/bitacora') { if (!admin) return send(res, 403, { error: 'Solo el administrador' }); return send(res, 200, { ruta: '/bitacora/' + bitKey(b.op === 'nueva') }); }
      if (p === '/api/ventas/stats') { if (!me.perms.includes('ventas')) return send(res, 403, { error: 'No tienes acceso a Análisis comercial' }); return send(res, 200, ventasStats(String(b.range || '7'))); }
      if (p === '/api/wa/send') {
        const lead = getDoc('leads', String(b.id || '')), text = String(b.text || '').trim();
        if (!lead || !text) return send(res, 400, { error: 'Falta el lead o el mensaje' });
        if (!target(lead)) return send(res, 400, { error: 'El lead no tiene número de WhatsApp' });
        const Q = quoteOf(lead, b.q); let noq = false;
        { const r = await sendText(target(lead), text, Q && Q.quoted); const rj = r && r.key && r.key.remoteJid; if (/@lid$/.test(String(rj || '')) && !lead.gid && lead.lid !== rj) lead.lid = rj; const en = { from: 'me', text, at: Date.now(), by: me.email, wid: (r && r.key && r.key.id) || '', st: 1 }; if (rj) en.rj = String(rj); if (Q) { if (quoteSent(r, Q.q.wid)) en.q = Q.q; else noq = true; } sentLog(String(b.id), lead, en); }
        return send(res, 200, { ok: true, noq });
      }
      if (p === '/api/wa/forward') {
        const from = String(b.from || ''), to = String(b.to || ''), src = getDoc('leads', from), dst = getDoc('leads', to);
        if (!src || !dst || from === to) return send(res, 400, { error: 'Elige a quién reenviarle el mensaje' });
        if (!fOk(me, src.funnel) || !fOk(me, dst.funnel)) return send(res, 403, { error: 'No tienes acceso a ese embudo' });
        const items = Array.isArray(b.items) && b.items.length ? b.items.slice(0, 40) : [{ wid: b.wid, at: b.at }];
        const found = [...new Set(items.map(it => (src.log || []).find(x => x.from !== 'note' && !x.del && (it && it.wid ? x.wid === String(it.wid) : x.at === +(it && it.at)))).filter(Boolean))].sort((x, y) => (x.at || 0) - (y.at || 0));
        if (!found.length) return send(res, 400, { error: 'Ese mensaje ya no está en el chat' });
        if (!target(dst)) return send(res, 400, { error: 'Ese lead no tiene número de WhatsApp' });
        const inst = settings().instance; if (!inst) return send(res, 400, { error: 'Elige primero el número de WhatsApp en la pantalla WhatsApp por QR' });
        const num = target(dst);
        const one = async e => {
          const ph = /^\[(Audio|Imagen|Video|Documento|Sticker)\]\s*$/.test(e.text || ''); let r, entry;
          if (!e.kind) { const text = String(e.text || '').trim(); if (!text) throw new Error('Ese mensaje no tiene texto'); r = await sendText(num, text); entry = { from: 'me', text }; }
          else {
            if (!e.media && e.wid && e.wid !== 'x') { try { const g = await evo('POST', '/chat/getBase64FromMediaMessage/' + encodeURIComponent(inst), { message: { key: { id: e.wid } }, convertToMp4: false }); e.media = saveMedia(g.base64 || '', g.mimetype); if (e.media) { const s2 = getDoc('leads', from), e2 = s2 && (s2.log || []).find(x => x.wid === e.wid); if (e2) { e2.media = e.media; setDoc('leads', from, s2); } } } catch {} }
            const f = e.media && /^[a-f0-9]{20}\.\w+$/.test(e.media) ? path.join(MEDIA, e.media) : ''; if (!f || !fs.existsSync(f)) throw new Error('No se pudo recuperar ese archivo para reenviarlo');
            const ext = e.media.split('.').pop(), mime = MIME[ext] || 'application/octet-stream', b64 = fs.readFileSync(f).toString('base64'), caption = ph ? '' : String(e.text || '').replace(/^\[(Imagen|Video|Documento)\]\s*/, '').trim();
            if (e.kind === 'audio') r = await evo('POST', '/message/sendWhatsAppAudio/' + encodeURIComponent(inst), { number: num, audio: b64, encoding: true });
            else r = await evo('POST', '/message/sendMedia/' + encodeURIComponent(inst), { number: num, mediatype: e.kind === 'image' ? 'image' : e.kind === 'video' ? 'video' : 'document', mimetype: mime, caption, media: b64, fileName: e.file || ('archivo.' + ext) });
            entry = { from: 'me', text: e.text || '[Archivo]', kind: e.kind, media: e.media }; if (e.file) entry.file = e.file;
          }
          const d2 = getDoc('leads', to); const rj = String((r && r.key && r.key.remoteJid) || ''); if (/@lid$/.test(rj) && !d2.gid && d2.lid !== rj) d2.lid = rj;
          addLog(to, d2, { ...entry, fwd: true, at: Date.now(), by: me.email, wid: (r && r.key && r.key.id) || '', st: 1, ...(rj ? { rj } : {}) });
        };
        let sent = 0, err = '';
        for (let i = 0; i < found.length; i++) { try { await one(found[i]); sent++; } catch (x) { err = x.message || 'No se pudo reenviar'; } if (i < found.length - 1) await new Promise(r => setTimeout(r, FWD_GAP)); }
        if (!sent) return send(res, 400, { error: err });
        return send(res, 200, { ok: true, sent, failed: found.length - sent, error: err });
      }
      if (p === '/api/wa/msgdel') {
        const id = String(b.id || ''), lead = getDoc('leads', id); if (!lead) return send(res, 400, { error: 'Falta el chat' });
        const items = (Array.isArray(b.items) ? b.items : []).slice(0, 60), pick = L => items.map(it => (L.log || []).find(x => x.from !== 'note' && (it && it.wid ? x.wid === String(it.wid) : x.at === +(it && it.at)))).filter(Boolean);
        let found = [...new Set(pick(lead))]; if (!found.length) return send(res, 400, { error: 'Ese mensaje ya no está en el chat' });
        if (b.all) {
          if (found.some(e => e.from !== 'me' || !e.wid || e.wid === 'x' || e.del)) return send(res, 400, { error: 'Para todos solo se pueden eliminar mensajes enviados desde este número.' });
          const inst = settings().instance; if (!inst) return send(res, 400, { error: 'Elige primero el número de WhatsApp en la pantalla WhatsApp por QR' });
          const jidOf = e => e.rj || (lead.gid ? lead.gid : digits(lead.phone) ? digits(lead.phone) + '@s.whatsapp.net' : lead.lid || ''), done = []; let err = '';
          for (const e of found) { try { await evo('DELETE', '/chat/deleteMessageForEveryone/' + encodeURIComponent(inst), { id: e.wid, remoteJid: jidOf(e), fromMe: true }); done.push(e.wid); } catch (x) { err = x.message; } }
          if (!done.length) return send(res, 400, { error: 'WhatsApp no dejó eliminar: ' + err });
          const cur = getDoc('leads', id); for (const e of cur.log || []) if (done.includes(e.wid)) { e.del = true; e.text = 'Eliminaste este mensaje'; delete e.kind; delete e.media; delete e.file; delete e.q; delete e.fwd; }
          const last = (cur.log || []).filter(x => x.from !== 'note').pop(); if (last) cur.last = String(last.text || '').slice(0, 80); setDoc('leads', id, cur);
          return send(res, 200, { ok: true, n: done.length, failed: found.length - done.length });
        }
        const cur = getDoc('leads', id), gone = new Set(pick(cur)); cur.log = (cur.log || []).filter(e => !gone.has(e));
        const last = cur.log.filter(x => x.from !== 'note').pop(); cur.last = last ? String(last.text || '').slice(0, 80) : ''; setDoc('leads', id, cur);
        return send(res, 200, { ok: true, n: gone.size });
      }
      if (p === '/api/wa/react') {
        const id = String(b.id || ''), wid = String(b.wid || ''), emoji = String(b.emoji || ''), lead = getDoc('leads', id), e = lead && wid && wid !== 'x' && (lead.log || []).find(x => x.wid === wid && x.from !== 'note');
        if (!e || e.del) return send(res, 400, { error: 'Ese mensaje ya no está en el chat' }); if (emoji && !REACT.test(emoji)) return send(res, 400, { error: 'Elige un solo emoji' });
        const inst = settings().instance; if (!inst) return send(res, 400, { error: 'Elige primero el número de WhatsApp en la pantalla WhatsApp por QR' });
        /* la llave exacta del mensaje la tiene la conexión de WhatsApp (en grupos hace falta saber quién lo escribió) */
        let key = null; try { const r = await evo('POST', '/chat/findMessages/' + encodeURIComponent(inst), { where: { key: { id: wid } }, page: 1, offset: 5 }), M = (r && r.messages) || r || {}, x = (M.records || (Array.isArray(M) ? M : [])).find(y => y && y.key && y.key.id === wid); if (x && x.key.remoteJid) key = { id: wid, remoteJid: String(x.key.remoteJid), fromMe: !!x.key.fromMe, ...(x.key.participant ? { participant: String(x.key.participant) } : {}) }; } catch {}
        if (!key) { if (lead.gid && e.from !== 'me') return send(res, 400, { error: 'WhatsApp ya no tiene ese mensaje para reaccionar' }); key = { id: wid, remoteJid: e.rj || lead.gid || (digits(lead.phone) ? digits(lead.phone) + '@s.whatsapp.net' : lead.lid || ''), fromMe: e.from === 'me' }; }
        const go = r => evo('POST', '/message/sendReaction/' + encodeURIComponent(inst), { key, reaction: r });
        try { try { await go(emoji); } catch (x) { const alt = emoji.replace(/\ufe0f/g, ''); if (alt === emoji) throw x; await go(alt); } } catch (x) { return send(res, 400, { error: 'WhatsApp no dejó reaccionar: ' + x.message }); }
        const cur = getDoc('leads', id), ce = cur && (cur.log || []).find(x => x.wid === wid); if (ce) { setRx(ce, 'me', emoji); setDoc('leads', id, cur); }
        return send(res, 200, { ok: true });
      }
      if (p === '/api/wa/audio') {
        const lead = getDoc('leads', String(b.id || '')); if (!lead || !b.data) return send(res, 400, { error: 'Falta el lead o el audio' });
        if (!target(lead)) return send(res, 400, { error: 'El lead no tiene número de WhatsApp' });
        const inst = settings().instance; if (!inst) return send(res, 400, { error: 'Elige primero el número de WhatsApp en la pantalla WhatsApp por QR' });
        const Q = quoteOf(lead, b.q), mime = (/^data:([^;,]+)/.exec(String(b.data)) || [])[1] || 'audio/webm', media = saveMedia(b.data, mime); if (!media) return send(res, 400, { error: 'El audio está vacío o es demasiado largo' });
        const r = await evo('POST', '/message/sendWhatsAppAudio/' + encodeURIComponent(inst), { number: target(lead), audio: String(b.data).replace(/^data:[^,]*,/, ''), encoding: true, ...(Q ? { quoted: Q.quoted } : {}) });
        { const rj = r && r.key && r.key.remoteJid; if (/@lid$/.test(String(rj || '')) && !lead.gid && lead.lid !== rj) lead.lid = rj; } const en = { from: 'me', text: '[Audio]', kind: 'audio', media, at: Date.now(), by: me.email, wid: (r && r.key && r.key.id) || '', st: 1 }; if (r && r.key && r.key.remoteJid) en.rj = String(r.key.remoteJid); let noq = false; if (Q) { if (quoteSent(r, Q.q.wid)) en.q = Q.q; else noq = true; } sentLog(String(b.id), lead, en);
        return send(res, 200, { ok: true, noq });
      }
      if (p === '/api/note') {
        const lead = getDoc('leads', String(b.id || '')), text = String(b.text || '').trim().slice(0, 4000);
        if (lead && b.op === 'del') { const nid = String(b.nid || ''), at = Number(b.at) || 0; lead.notes = (lead.notes || []).filter(n => n.id !== nid); if (at) { lead.log = (lead.log || []).filter(m => !(m.from === 'note' && m.at === at)); lead.noteDel = [...(lead.noteDel || []), at].slice(-200); } if (b.legacy) lead.note = ''; setDoc('leads', String(b.id), lead); return send(res, 200, { ok: true }); }
        if (!lead || !text) return send(res, 400, { error: 'Falta el lead o la nota' }); const title = String(b.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (b.op === 'edit') { /* la nota editada queda con la fecha de hoy y con el nombre de quien la editó */
          const nid = String(b.nid || ''), old = Number(b.at) || 0, isLog = m => m.from === 'note' && m.at === old, cur = nid && (lead.notes || []).find(n => n.id === nid);
          if (cur ? cur.at !== old : !(b.legacy ? String(lead.note || '').trim() : (lead.log || []).some(isLog))) return send(res, 409, { error: 'Esa nota cambió o se borró mientras la editabas. Copia tu texto, cierra y vuelve a abrirla.' });
          const now = Date.now(), nn = { ...(title ? { title } : {}), text, at: now, by: me.email, ed: 1 };
          lead.notes = [...(lead.notes || []).filter(n => n !== cur), { id: cur ? nid : newId(), ...nn }].slice(-150);
          if (b.legacy) lead.note = ''; else if (old) { lead.log = (lead.log || []).filter(m => !isLog(m)); lead.noteDel = [...(lead.noteDel || []), old].slice(-200); }
          lead.log = [...(lead.log || []), { from: 'note', ...nn }].slice(-200); setDoc('leads', String(b.id), lead); return send(res, 200, { ok: true }); }
        const at = Date.now(); lead.notes = [...(lead.notes || []), { id: newId(), ...(title ? { title } : {}), text, at, by: me.email }].slice(-150);
        lead.log = [...(lead.log || []), { from: 'note', ...(title ? { title } : {}), text, at, by: me.email }].slice(-200); setDoc('leads', String(b.id), lead);
        return send(res, 200, { ok: true });
      }
      if (p === '/api/wa/file') {
        const lead = getDoc('leads', String(b.id || '')); if (!lead || !b.data) return send(res, 400, { error: 'Falta el lead o el archivo' });
        if (!target(lead)) return send(res, 400, { error: 'El lead no tiene número de WhatsApp' });
        const inst = settings().instance; if (!inst) return send(res, 400, { error: 'Elige primero el número de WhatsApp en la pantalla WhatsApp por QR' });
        const mime = (/^data:([^;,]+)/.exec(String(b.data)) || [])[1] || 'application/octet-stream', name = String(b.name || 'archivo').replace(/[\\/\r\n]/g, ' ').slice(0, 120), caption = String(b.caption || '').trim().slice(0, 3000);
        const kind = mime.startsWith('image/') && mime !== 'image/svg+xml' ? 'image' : mime.startsWith('video/') ? 'video' : 'document';
        const Q = quoteOf(lead, b.q), media = saveMedia(b.data, mime); if (!media) return send(res, 400, { error: 'El archivo está vacío o pesa demasiado' });
        const r = await evo('POST', '/message/sendMedia/' + encodeURIComponent(inst), { number: target(lead), mediatype: kind, mimetype: mime, caption, media: String(b.data).replace(/^data:[^,]*,/, ''), fileName: name, ...(Q ? { quoted: Q.quoted } : {}) });
        const en = { from: 'me', text: caption || (kind === 'image' ? '[Imagen]' : kind === 'video' ? '[Video]' : '[Documento]'), kind, media, file: name, at: Date.now(), by: me.email, wid: (r && r.key && r.key.id) || '', st: 1 }; if (r && r.key && r.key.remoteJid) en.rj = String(r.key.remoteJid); let noq = false; if (Q) { if (quoteSent(r, Q.q.wid)) en.q = Q.q; else noq = true; } sentLog(String(b.id), lead, en);
        return send(res, 200, { ok: true, noq });
      }
      return send(res, 404, { error: 'No existe' });
    }
    const file = path.join(__dirname, 'public', p === '/' ? 'index.html' : path.normalize(p).replace(/^(\.\.[\/\\])+/, ''));
    if (!file.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('No encontrado'); }
    const type = TYPES[path.extname(file)] || 'application/octet-stream'; if (/^text\/|javascript|json/.test(type)) return sendZ(res, 200, { 'content-type': type, 'cache-control': 'no-store' }, fs.readFileSync(file));
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); fs.createReadStream(file).pipe(res);
  } catch (e) { send(res, 500, { error: e.message || 'Error' }); }
}).listen(PORT, () => { console.log('CRM escuchando en ' + PORT); const i = settings().instance; if (i) setHook(i).catch(() => {}); });

/* repaso: cada 3 minutos compara lo que recibió la conexión de WhatsApp con lo que pasó por Vértice y recoge lo que falte.
   Solo mira desde que arrancó (lo anterior lo recoge catchUp), y SEEN evita revivir tarjetas que alguien ya borró */
const HOOK_MAX = +process.env.HOOK_MAX || 45e6, BOOT = Date.now(); let repBusy = false;
async function repaso(edad = 60e3) {
  const inst = settings().instance; if (!inst || repBusy) return; repBusy = true;
  try {
    const from = Math.max(BOOT - 60e3, Date.now() - 6 * 3600e3), got = [];
    for (let pg = 1; pg <= 10; pg++) {
      const r = await evo('POST', '/chat/findMessages/' + encodeURIComponent(inst), { where: {}, page: pg, offset: 100 }), recs = (r && r.messages && r.messages.records) || []; if (!recs.length) break;
      for (const x of recs) { const at = (+(x && x.messageTimestamp) || 0) * 1000; if (x && x.key && x.key.id && !SEEN.has(x.key.id) && at >= from && at <= Date.now() - edad) got.push(x); }
      if (recs.every(x => (+x.messageTimestamp || 0) * 1000 < from)) break;
    }
    for (const d of got.sort((a, b) => a.messageTimestamp - b.messageTimestamp)) { try { onHook({ event: 'messages.upsert', instance: inst, data: d }); } catch {} }
    if (SEEN.size > 40000) { const k = [...SEEN].slice(-20000); SEEN.clear(); k.forEach(x => SEEN.add(x)); }
  } finally { repBusy = false; }
}
setInterval(() => { if (caught) repaso().catch(() => {}); }, +process.env.REP_TICK || 180e3);

/* al arrancar, recoge los mensajes que llegaron mientras Vértice estaba reiniciando (la conexión de WhatsApp los guarda); onHook descarta los repetidos */
const DOWN_SINCE = Math.max(+meta('alive') || 0, Date.now() - 24 * 3600e3) === (+meta('alive') || 0) ? +meta('alive') - 60e3 : Date.now() - 5 * 60e3;
const beat = () => { try { setMeta('alive', String(Date.now())); } catch {} }; let caught = false;
async function catchUp() {
  const inst = settings().instance; if (!inst) { caught = true; return; }
  const got = []; let done = false;
  for (let pg = 1; pg <= 15 && !done; pg++) {
    const r = await evo('POST', '/chat/findMessages/' + encodeURIComponent(inst), { where: {}, page: pg, offset: 100 }), recs = (r && r.messages && r.messages.records) || []; if (!recs.length) break;
    for (const x of recs) if (x && x.key && (+x.messageTimestamp || 0) * 1000 >= DOWN_SINCE) got.push(x); if (recs.every(x => (+x.messageTimestamp || 0) * 1000 < DOWN_SINCE)) done = true;
  }
  for (const d of got.sort((a, b) => a.messageTimestamp - b.messageTimestamp)) { try { onHook({ event: 'messages.upsert', instance: inst, data: d }); } catch {} }
  caught = true;
}
/* tres pasadas: la última cubre lo que llegó mientras la dirección pública volvía a responder; hasta lograr una no se marca "alive" */
for (const t of [4e3, 30e3, 90e3]) setTimeout(() => catchUp().catch(() => {}), process.env.CATCH_FAST ? t / 20 : t);
setInterval(() => { if (caught) beat(); else catchUp().catch(() => {}); }, 20e3);
