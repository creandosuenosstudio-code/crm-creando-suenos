// Finanzas dentro de Vértice: guarda los mismos datos que antes vivían en Google Sheets, con las mismas reglas de guardado seguro.
// Cada cambio queda además en un historial (fin_log) y hay una copia diaria en el servidor. Ya no depende de Google (se desconectó el 27 dic 2026).
const zlib = require('zlib'), fs = require('fs'), path = require('path'), crypto = require('crypto');
module.exports = ({ db, q, run, meta, setMeta, DATA }) => {
  db.exec(`CREATE TABLE IF NOT EXISTS fin_tx(n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, row TEXT, del INTEGER DEFAULT 0, at INTEGER, who TEXT);
CREATE TABLE IF NOT EXISTS fin_doc(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS fin_log(n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, who TEXT, op TEXT, data TEXT);
`);
  const BAK = path.join(DATA, 'finbak'); fs.mkdirSync(BAK, { recursive: true });
  const HEAD = ['ID', 'Tipo', 'Descripción', 'Monto', 'Categoría', 'Fecha', 'Nota', 'Quién', '', '', '', '', '', ''];
  const S = String, J = JSON.stringify, same = (a, b) => canon(a) === canon(b);
  const canon = v => v === undefined ? 'null' : J(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x);
  const doc = (k, d) => { const r = q('SELECT v FROM fin_doc WHERE k=?', k)[0]; return r ? JSON.parse(r.v) : d; };
  const put = (k, v) => run('INSERT INTO fin_doc VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, J(v));
  const local = () => meta('finMode') === 'local';
  const tx = f => { db.exec('BEGIN IMMEDIATE'); try { const r = f(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const log = (who, op, data) => run('INSERT INTO fin_log(at,who,op,data) VALUES(?,?,?,?)', Date.now(), who, op, J(data));
  const artistas = () => doc('artistas', []), config = () => doc('config', {}), skool = () => doc('skool', { v: 2, clientes: [], inversiones: {}, borrados: [] }), artDel = () => doc('artDel', []);
  const rows = () => [HEAD, ...q('SELECT row FROM fin_tx WHERE del=0 ORDER BY n').map(r => JSON.parse(r.row))];
  const ids = (a, b) => [...new Set([...(a || []), ...(b || [])].map(S))];

  /* mezcla de artistas: ni pagos ni artistas nuevos se pierden por una copia vieja */
  function mergeArt(saved, inc, gone) {
    const G = new Set(gone.map(S)), by = new Map(saved.filter(c => c && c.id != null).map(c => [S(c.id), c])), used = new Set(), out = [];
    for (const c of inc) { if (!c || c.id == null) continue; const id = S(c.id); if (G.has(id) || used.has(id)) continue; used.add(id); const old = by.get(id); if (!old) { out.push(c); continue; }
      const bor = ids(old.pagosBorrados, c.pagosBorrados), B = new Set(bor), seen = new Set(), pagos = [];
      for (const p of [...(c.pagos || []), ...(old.pagos || [])]) { if (!p || p.id == null) continue; const i = S(p.id); if (seen.has(i) || B.has(i)) continue; seen.add(i); pagos.push(p); }
      const m = { ...c }; if (pagos.length || c.pagos || old.pagos) m.pagos = pagos; if (bor.length) m.pagosBorrados = bor; out.push(m); }
    for (const c of saved) if (c && c.id != null && !used.has(S(c.id)) && !G.has(S(c.id))) out.push(c);
    return out;
  }
  const gDate = d => /^\d{4}-\d\d-\d\d$/.test(S(d || '')) ? d + 'T05:00:00.000Z' : S(d || '');
  function addTx(d, who) {
    if (d.id == null || d.id === '' || !/^(income|expense)$/.test(S(d.type)) || !isFinite(+d.amount) || !/^\d{4}-\d\d-\d\d/.test(S(d.date))) return 'ERROR:movimiento incompleto';
    if (q('SELECT 1 FROM fin_tx WHERE id=?', S(d.id))[0]) return 'SAVED:ya existía';
    const v = x => x == null ? '' : x;
    run('INSERT INTO fin_tx(id,row,at,who) VALUES(?,?,?,?)', S(d.id), J([d.id, d.type, v(d.desc), +d.amount, v(d.cat), gDate(d.date), v(d.note), v(d.who), d.currency || 'COP', d.payment || '', d.tipoPago || '', d.programa || '', d.amountCOP || '', d.tasaDia || '']), Date.now(), who);
    return 'SAVED:movimiento';
  }
  const setArt = (l, who, op) => { const old = artistas(); if (same(old, l)) return; log(who, op + ':antes', old); put('artistas', l); };
  /* Presupuesto familia: vive aparte de la configuración de la empresa, no se copia a Google y solo lo entrega el servidor a quien tiene permiso */
  const FAM = 'Juanpa y Valen', sinFam = b => { const o = { ...b }; for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object' && o[k]._familia) { o[k] = { ...o[k] }; delete o[k]._familia; } return o; };
  const familia = () => doc('familia', { topes: {}, cats: null });
  const nom = x => S(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, 40), okKey = k => k && !['__proto__', 'constructor', 'prototype'].includes(k);
  function saveFamilia(d, who) { return tx(() => { const old = familia(), n = { ...old, topes: { ...old.topes } };
    if (Array.isArray(d.cats)) n.cats = [...new Set(d.cats.map(nom).filter(okKey))].slice(0, 60);
    if (d.topes !== undefined) { if (!/^\d{4}-\d\d$/.test(S(d.mes)) || !d.topes || typeof d.topes !== 'object' || Array.isArray(d.topes)) return 'ERROR:formato'; const t = {}; for (const [k, v] of Object.entries(d.topes)) if (okKey(nom(k)) && +v > 0 && isFinite(+v)) t[nom(k)] = Math.round(+v); n.topes[d.mes] = t; }
    if (d.tipos && typeof d.tipos === 'object' && !Array.isArray(d.tipos)) { n.tipos = {}; for (const [k, v] of Object.entries(d.tipos).slice(0, 80)) if (okKey(nom(k)) && (v === 'recibo' || v === 'gasto')) n.tipos[nom(k)] = v; }
    if (d.pago) { const k = nom(d.pago.cat); if (!/^\d{4}-\d\d$/.test(S(d.mes)) || !okKey(k)) return 'ERROR:formato'; n.pagos = { ...old.pagos, [d.mes]: { ...(old.pagos || {})[d.mes], [k]: !!d.pago.v } }; }
    if (!same(old, n)) { log(who, 'familia:antes', old); put('familia', n); if (d.topes !== undefined) setCfg(config(), who, 'familia a empresa'); } return 'SAVED:familia'; }); }
  /* Deudas de la familia: privadas igual que el presupuesto familia. saldo0 es lo que se debía al empezar; el saldo de hoy es saldo0 menos los abonos */
  const deudas = () => doc('deudas', { lista: [], abonos: [], meta: '2027-12', desde: new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10), ignorar: [] });
  const plata = v => { const n = Math.round(+v); return isFinite(n) && n > 0 && n < 1e11 ? n : 0; };
  function saveDeudas(d, who) { return tx(() => { const old = deudas(), n = JSON.parse(J(old)), de = id => n.lista.find(x => x.id === S(id)), ab = id => n.abonos.filter(a => a.d === id).reduce((s, a) => s + a.monto, 0);
    if (d.op === 'guardar') { const k = nom(d.n); if (!okKey(k) || !(+d.saldo >= 0) || +d.saldo > 1e11) return 'ERROR:formato'; const x = de(d.id), dia = Math.min(31, Math.max(0, Math.round(+d.dia) || 0)); if (d.id && !x) return 'ERROR:no existe';
      const ex = d.t === 'ahorro' || (x && x.t === 'ahorro') ? { t: 'ahorro', para: /^\d{4}-(0[1-9]|1[0-2])$/.test(S(d.para)) ? d.para : '' } : {};
      if (x) Object.assign(x, { ...ex, n: k, saldo0: Math.round(+d.saldo) + ab(x.id), cuota: plata(d.cuota), dia }); else { if (n.lista.length >= 100) return 'ERROR:muchas'; n.lista.push({ id: crypto.randomBytes(6).toString('hex'), n: k, saldo0: Math.round(+d.saldo), cuota: plata(d.cuota), dia, ...ex }); } }
    else if (d.op === 'quitar') { n.lista = n.lista.filter(x => x.id !== S(d.id)); n.abonos = n.abonos.filter(a => a.d !== S(d.id)); }
    else if (d.op === 'abono') { const x = de(d.id), m = plata(d.monto); if (!x || !m || !/^\d{4}-\d\d-\d\d$/.test(S(d.fecha))) return 'ERROR:formato'; const a = { id: crypto.randomBytes(6).toString('hex'), d: x.id, monto: m, fecha: d.fecha };
      if (d.tx != null) { const r = q('SELECT row FROM fin_tx WHERE id=? AND del=0', S(d.tx))[0]; if (!r || n.abonos.some(y => y.tx === S(d.tx))) return 'ERROR:ese pago ya está asignado'; const R = JSON.parse(r.row); a.tx = S(d.tx); a.monto = plata(R[8] === 'USD' ? R[12] : R[3]); a.fecha = S(R[5]).slice(0, 10); }
      else if (d.gasto) { const t = { id: Date.now(), type: 'expense', desc: 'Gasto', amount: m, currency: 'COP', amountCOP: m, cat: 'Deudas', date: d.fecha, note: 'Abono a deuda', who: S(d.who || '').slice(0, 30) }; const r = addTx(t, who); if (r !== 'SAVED:movimiento') return 'ERROR:gasto'; log(who, 'add', t); a.tx = S(t.id); a.auto = true; }
      n.abonos.push(a); }
    else if (d.op === 'borrarAbono') { const a = n.abonos.find(x => x.id === S(d.id)); if (!a) return 'SAVED:ya no existe'; n.abonos = n.abonos.filter(x => x !== a); if (a.auto) { run('UPDATE fin_tx SET del=1 WHERE id=?', a.tx); log(who, 'delete', { id: a.tx }); } }
    else if (d.op === 'orden') { if (!Array.isArray(d.ids)) return 'ERROR:formato'; n.orden = [...new Set(d.ids.map(S))].filter(i => de(i)); }
    else if (d.op === 'fijo') n.fijo = { d: plata(d.d), a: plata(d.a) };
    else if (d.op === 'ignorar') n.ignorar = ids(n.ignorar, [d.tx]).slice(-500);
    else if (d.op === 'meta') { if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(S(d.meta))) return 'ERROR:formato'; n.meta = d.meta; }
    else return 'ERROR:acción';
    log(who, 'deudas:antes', old); put('deudas', n); if (d.op === 'fijo') setCfg(config(), who, 'deudas a empresa'); return 'SAVED:deudas'; }); }
  /* para quien no es de la familia: "Juanpa y Valen" no existe, ni en movimientos ni en presupuestos ni en categorías */
  const rowsSinFam = () => rows().filter(r => r[4] !== FAM);
  const esObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const quitar = v => Array.isArray(v) ? v.filter(x => x !== FAM).map(quitar) : esObj(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== FAM).map(([k, x]) => [k, quitar(x)])) : v;
  const configSinFam = () => quitar(config());
  /* cuando esa persona guarda, se vuelve a poner lo que no vio, para que no se pierda */
  const reponer = (n, o) => { if (Array.isArray(n) && Array.isArray(o)) { const i = o.indexOf(FAM); return i < 0 || n.includes(FAM) ? n : [...n.slice(0, i), FAM, ...n.slice(i)]; } if (!esObj(n) || !esObj(o)) return n; const r = {}; for (const k of Object.keys(n)) r[k] = Object.hasOwn(o, k) ? reponer(n[k], o[k]) : n[k]; if (Object.hasOwn(o, FAM)) r[FAM] = o[FAM]; return r; };
  function completar(d) {
    const c = config();
    if (d.action === 'saveBudgets' && esObj(d.budgets)) { const old = c.budgets || {}, b = {}; for (const [m, v] of Object.entries(quitar(d.budgets))) { let base = old[m]; if (/^\d{4}-\d\d$/.test(m) && !base) { const p = Object.keys(old).filter(x => /^\d{4}-\d\d$/.test(x) && x < m).sort().pop(); if (p && Object.hasOwn(old[p], FAM)) base = { [FAM]: old[p][FAM] }; } b[m] = base ? reponer(v, base) : v; } return { ...d, budgets: b }; }
    if (d.action === 'saveConfig') { const o = { ...d }; for (const k of ['expenseCats', 'grupos']) if (o[k] !== undefined) o[k] = reponer(quitar(o[k]), c[k]);
      if (esObj(o.grupos) && filled(o.grupos)) { const en = g => Object.keys(g || {}).find(k => ((g[k] || {}).cats || []).includes(FAM)); if (en(c.grupos) && !en(o.grupos)) { const k = Object.keys(o.grupos)[0]; o.grupos = { ...o.grupos, [k]: { ...o.grupos[k], cats: [...(o.grupos[k].cats || []), FAM] } }; } } return o; }
    return d;
  }
  const ajeno = (id, who) => { const r = q('SELECT row,who FROM fin_tx WHERE id=?', S(id))[0]; return !!r && JSON.parse(r.row)[4] === FAM && r.who !== who; };
  function migrarFam() { if (!local() || q("SELECT 1 FROM fin_doc WHERE k='familia'")[0]) return; tx(() => { const c = config(), topes = {}; for (const [m, b] of Object.entries(c.budgets || {})) if (/^\d{4}-\d\d$/.test(m) && b && b._familia) topes[m] = b._familia; put('familia', { topes, cats: null });
    if (Object.keys(topes).length) { setCfg(c, 'sistema', 'familia aparte'); } }); }
  /* "Juanpa y Valen" del presupuesto empresa = total del Presupuesto familia de ese mes (o del último mes anterior que tenga). Los meses anteriores al primero de familia no se tocan */
  const ligarDeudas = o => { const f = deudas().fijo, hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 7); if (f && f.d) for (const m of Object.keys(o)) if (/^\d{4}-\d\d$/.test(m) && m >= '2027-01' && m >= hoy && o[m] && typeof o[m] === 'object' && o[m].Deudas !== f.d) o[m] = { ...o[m], Deudas: f.d }; return o; }; /* el pago fijo de deudas manda en "Deudas" del presupuesto empresa, de este mes en adelante */
  const ligar = b => { const T = familia().topes || {}, ms = Object.keys(T).sort(), o = { ...b }; for (const m of Object.keys(o)) { if (!/^\d{4}-\d\d$/.test(m) || !o[m] || typeof o[m] !== 'object') continue; const k = ms.filter(x => x <= m).pop(); if (!k) continue; const t = Object.values(T[k]).reduce((s, v) => s + (+v || 0), 0); if (t > 0 && o[m][FAM] !== t) o[m] = { ...o[m], [FAM]: t }; } return ligarDeudas(o); };
  const setCfg = (c, who, op) => { if (c.budgets) c = { ...c, budgets: ligar(sinFam(c.budgets)) }; const old = config(), t = x => ({ ...x, timestamp: 0, budgets_timestamp: 0, metas_timestamp: 0 }); if (!same(t(old), t(c))) log(who, op + ':antes', old); put('config', c); };
  const filled = x => x && typeof x === 'object' && Object.keys(x).length > 0;
  const OPS = {
    add: (d, w) => addTx(d, w),
    delete: d => { run('UPDATE fin_tx SET del=1 WHERE id=?', S(d.id)); const e = deudas(); if (e.abonos.some(a => a.tx === S(d.id))) put('deudas', { ...e, abonos: e.abonos.filter(a => a.tx !== S(d.id)) }); return 'SAVED:borrado'; },
    saveArtistas: (d, w) => { if (!Array.isArray(d.artistas)) return 'ERROR:formato'; const g = artistas(); if (!d.artistas.length && g.length) return 'ERROR:vacio'; const m = mergeArt(g, d.artistas, artDel()); setArt(m, w, 'artistas'); return 'SAVED:artistas ' + m.length; },
    addPago: (d, w) => { const l = artistas(), c = l.find(x => S(x.id) === S(d.clienteId)); if (!c) return 'ERROR:artista no encontrado'; if (!d.pago || d.pago.id == null) return 'ERROR:pago'; if ((c.pagosBorrados || []).map(S).includes(S(d.pago.id))) return 'SAVED:pago ya eliminado'; c.pagos = c.pagos || []; if (c.pagos.some(p => S(p.id) === S(d.pago.id))) return 'SAVED:pago ya existía'; c.pagos.push(d.pago); setArt(l, w, 'pago'); return 'SAVED:pago'; },
    deletePago: (d, w) => { const l = artistas(), c = l.find(x => S(x.id) === S(d.clienteId)); if (!c) return 'SAVED:artista ya no existe'; c.pagos = (c.pagos || []).filter(p => S(p.id) !== S(d.pagoId)); c.pagosBorrados = ids(c.pagosBorrados, [d.pagoId]); setArt(l, w, 'borrar pago'); return 'SAVED:pago eliminado'; },
    deleteCliente: (d, w) => { put('artDel', ids(artDel(), [d.id])); setArt(artistas().filter(x => S(x.id) !== S(d.id)), w, 'borrar artista'); return 'SAVED:artista eliminado'; },
    saveBudgets: (d, w) => { const c = config(); if (!filled(d.budgets)) return filled(c.budgets) ? 'ERROR:vacio' : 'SAVED:nada'; setCfg({ ...c, budgets: { ...c.budgets, ...d.budgets }, budgets_timestamp: d.timestamp }, w, 'presupuestos'); return 'SAVED:presupuestos'; },
    saveConfig: (d, w) => { const c = config(), n = { ...c, timestamp: d.timestamp || Date.now() }; for (const k of ['pct', 'expenseCats', 'incomeCats', 'grupos']) if (filled(d[k]) || !filled(c[k])) if (d[k] !== undefined) n[k] = d[k]; setCfg(n, w, 'config'); return 'SAVED:config'; },
    setMeta: (d, w) => { if (!d.mes) return 'ERROR:sin mes'; const c = config(); setCfg({ ...c, metas: { ...c.metas, [S(d.mes)]: +d.valor || 0 }, metas_timestamp: Date.now() }, w, 'meta'); return 'SAVED:meta'; },
    skoolAdd: d => { const c = d.cliente, s = skool(); if (!c || c.id == null) return 'ERROR:cliente'; if (s.borrados.map(S).includes(S(c.id))) return 'SAVED:ya borrado'; if (s.clientes.some(x => S(x.id) === S(c.id))) return 'SAVED:ya existía'; s.clientes.push(c); put('skool', s); return 'SAVED:cliente'; },
    skoolDelete: (d, w) => { const s = skool(), old = s.clientes.find(x => S(x.id) === S(d.id)); if (old) log(w, 'skool:antes', old); s.clientes = s.clientes.filter(x => S(x.id) !== S(d.id)); s.borrados = ids(s.borrados, [d.id]); put('skool', s); return 'SAVED:borrado'; },
    skoolSetInversion: d => { if (!d.mes) return 'ERROR:sin mes'; if (pautaAuto(S(d.mes))) return 'SAVED:automático desde Meta'; const s = skool(); s.inversiones[S(d.mes)] = +d.valor || 0; put('skool', s); return 'SAVED:inversion'; },
  };
  /* ---------- pauta automática: gasto real de la cuenta publicitaria de Meta (solo lectura) ----------
     La clave vive solo en la base del servidor y nunca se devuelve. Desde el mes "desde" manda Meta; los meses anteriores quedan como se escribieron a mano. */
  const GRAPH = process.env.META_API || 'https://graph.facebook.com/v26.0';
  const pautaCfg = () => { try { return JSON.parse(meta('pauta') || 'null'); } catch { return null; } }, setPauta = o => setMeta('pauta', J(o));
  const pautaAuto = mes => { const c = pautaCfg(); return !!c && !!(c.meses || {})[mes]; };
  const pautaInfo = () => { const c = pautaCfg(); return c ? { on: true, cuenta: c.nombre, desde: c.desde, meses: Object.keys(c.meses || {}), at: c.at || 0, via: c.via || '', err: c.err || (c.via === 'make' && Date.now() - (c.at || 0) > 6 * 3600e3 ? 'Hace rato no llega el gasto desde Make. Hay que revisar esa conexión.' : '') } : { on: false }; };
  async function graph(ruta, token) {
    let r, j; try { r = await fetch(GRAPH + ruta, { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(20000), redirect: 'error' }); j = await r.json(); } catch { throw new Error('Meta no respondió. Se vuelve a intentar solo.'); }
    if (!r.ok || j.error) { const e = j.error || {}; throw new Error(e.code === 190 ? 'La clave de Meta venció o no es válida. Hay que conectarla de nuevo.' : [10, 200, 294].includes(e.code) ? 'La clave no tiene permiso para leer esta cuenta (ads_read).' : 'Meta respondió: ' + S(e.message || r.status).slice(0, 160)); }
    return j;
  }
  const hoyBog = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10), mesMas = (m, n) => { const d = new Date(m + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
  async function pautaLeer(c) { const hoy = hoyBog(), ini = [c.desde, mesMas(hoy.slice(0, 7), -2)].sort().pop() + '-01';
    const j = await graph('/act_' + c.id + '/insights?level=account&fields=spend&time_increment=monthly&time_range=' + encodeURIComponent(J({ since: ini, until: hoy })), c.token), out = {};
    for (const x of j.data || []) { const m = S(x.date_start).slice(0, 7), v = Math.round(+x.spend); if (/^\d{4}-\d\d$/.test(m) && m >= c.desde && v > 0) out[m] = (out[m] || 0) + v; }
    return out; }
  function pautaGuardar(c, gasto) { tx(() => { const s = skool(), antes = {}; let n = 0; for (const [m, v] of Object.entries(gasto)) if (s.inversiones[m] !== v) { if (!(c.meses || {})[m]) antes[m] = s.inversiones[m] || 0; s.inversiones[m] = v; n++; }
    if (Object.keys(antes).length) log('Meta', 'pauta:valor a mano', antes); if (n) put('skool', s);
    setPauta({ ...c, meses: { ...c.meses, ...Object.fromEntries(Object.keys(gasto).map(m => [m, 1])) }, at: Date.now(), err: '' }); }); }
  let pautaBusy = false, pautaTry = 0;
  async function pautaSync() { const c = pautaCfg(); if (!c || !c.token || pautaBusy || !local()) return; pautaBusy = true; pautaTry = Date.now();
    try { const g = await pautaLeer(c), a = pautaCfg(); if (a && a.token === c.token && a.id === c.id) pautaGuardar(a, g); }
    catch (e) { const a = pautaCfg(); if (a && a.token === c.token) setPauta({ ...a, err: S(e.message) }); } finally { pautaBusy = false; } }
  async function pautaConectar(d) {
    const token = S(d.token || '').trim(), pide = S(d.cuenta || '').trim(); if (!local()) throw new Error('Finanzas todavía no está en Vértice'); if (!/^[\w|.-]{20,600}$/.test(token)) throw new Error('Pega la clave completa de Meta');
    const k = x => S(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^act_/, '').trim(), L = (await graph('/me/adaccounts?fields=account_id,name,currency&limit=200', token)).data || [];
    const f = L.filter(x => k(x.name) === k(pide) || S(x.account_id) === k(pide)); if (f.length !== 1) throw new Error(f.length ? 'Hay varias cuentas con ese nombre. Escribe el número de la cuenta.' : L.length ? 'Esa clave no ve la cuenta "' + pide.slice(0, 60) + '". Ve: ' + L.slice(0, 6).map(x => x.name).join(', ') : 'Esa clave no tiene ninguna cuenta publicitaria asignada.');
    if (f[0].currency !== 'COP') throw new Error('Esa cuenta está en ' + f[0].currency + ' y Finanzas la necesita en pesos (COP).');
    const hoy = hoyBog(), mes = hoy.slice(0, 7), viejo = pautaCfg(), id = S(f[0].account_id), igual = viejo && viejo.id === id;
    const c = { token, id, nombre: S(f[0].name).slice(0, 80), desde: igual ? viejo.desde : +hoy.slice(8) <= 10 ? mesMas(mes, -1) : mes, meses: igual ? viejo.meses : {} };
    pautaGuardar(c, await pautaLeer(c)); return pautaInfo(); }
  /* el gasto también puede llegar desde Make, que lo lee con el Facebook del dueño: una fila por mes. Solo se acepta el mes en curso y el anterior */
  function pautaRecibir(d) { const mes = S(d.mes).slice(0, 7), v = Math.round(+d.gasto), hoy = hoyBog(), act = hoy.slice(0, 7), viejo = pautaCfg(), id = S(d.cuenta || '').replace(/^act_/, '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes) || !(v >= 0 && v < 1e10) || !/^\d{5,25}$/.test(id)) return 'ERROR:formato'; if (viejo && viejo.token) return 'SAVED:ya hay conexión directa'; if (viejo && viejo.id !== id) return 'ERROR:otra cuenta'; if (S(d.moneda || 'COP') !== 'COP') return 'ERROR:moneda';
    const c = viejo || { via: 'make', id, nombre: S(d.nombre || 'Meta').slice(0, 80), desde: +hoy.slice(8) <= 10 ? mesMas(act, -1) : act, meses: {} };
    pautaGuardar(c, v > 0 && mes >= c.desde && mes <= act && mes >= mesMas(act, -1) ? { [mes]: v } : {}); return 'SAVED:pauta'; }
  /* al abrir Reportes se pide el gasto del momento; como mucho una consulta cada 2 minutos y sin demorar la pantalla más de 4 segundos */
  const pautaFresca = async () => { if ((pautaCfg() || {}).token && Date.now() - pautaTry > 120e3) await Promise.race([pautaSync(), new Promise(k => setTimeout(k, 4000))]); };
  const pautaQuitar = () => { run("DELETE FROM meta WHERE k='pauta'"); return pautaInfo(); };
  if (!process.env.FIN_NOTICK) { setTimeout(() => pautaSync(), 20e3).unref(); setInterval(() => pautaSync(), 10 * 60e3).unref(); }
  const LAST = { saveArtistas: 1, saveBudgets: 1, saveConfig: 1 };
  function post(d, who) {
    const f = d && Object.hasOwn(OPS, d.action) && OPS[d.action]; if (!f) return 'ERROR:acción';
    return tx(() => { const r = f(d, who); if (!r.startsWith('SAVED')) return r;
      if (!LAST[d.action]) log(who, d.action, d);
      return r; });
  }
  const get = a => a === 'get' ? rows() : a === 'getArtistas' ? artistas() : a === 'getConfig' ? config() : a === 'getSkool' ? { ...skool(), pauta: pautaInfo() } : null;

  /* ---------- copias de seguridad ---------- */
  const save = (name, o) => { const f = path.join(BAK, name + '.json.gz'), t = f + '.tmp'; fs.writeFileSync(t, zlib.gzipSync(J(o))); fs.renameSync(t, f); };
  const dump = () => ({ at: new Date().toISOString(), get: rows(), getArtistas: artistas(), getConfig: config(), getSkool: skool(), familia: familia(), deudas: deudas(), artDel: artDel(), borrados: q('SELECT row FROM fin_tx WHERE del=1').map(r => JSON.parse(r.row)) });
  function daily() { const d = new Date(Date.now() - 5 * 3600e3), day = d.toISOString().slice(0, 10); if (d.getUTCHours() < 3 || meta('finBak') === day) return; save('fin-' + day, dump()); setMeta('finBak', day);
    const old = fs.readdirSync(BAK).filter(f => /^fin-.*\.gz$/.test(f)).sort(); for (const f of old.slice(0, -90)) fs.unlinkSync(path.join(BAK, f)); run("DELETE FROM fin_log WHERE op LIKE '%:antes' AND at<?", Date.now() - 60 * 864e5); }
  migrarFam();
  /* una sola vez: lo que registró alguien distinto de Juanpa, Valen o Jhonfer quedaba firmado como "Juanpa". Se corrige con el usuario que de verdad lo guardó */
  if (local() && !meta('finFirmas')) tx(() => {
    const quien = {}; for (const u of q('SELECT email,name FROM users')) { const n = S(u.name || '').trim(); if (n && !/^(juanpa|valen|jhonfer|administrador)\b/i.test(n)) quien[u.email] = n.slice(0, 30); }
    for (const r of q('SELECT id,row,who FROM fin_tx')) { const n = Object.hasOwn(quien, r.who || '') && quien[r.who], R = n && JSON.parse(r.row); if (R && R[7] !== n) { log('sistema', 'firma:antes', { id: r.id, who: R[7] }); R[7] = n; run('UPDATE fin_tx SET row=? WHERE id=?', J(R), r.id); } }
    const pagos = new Map(); for (const r of q("SELECT who,data FROM fin_log WHERE op='addPago'")) if (Object.hasOwn(quien, r.who || '')) { const d = JSON.parse(r.data); if (d.pago) pagos.set(S(d.clienteId) + '|' + S(d.pago.id), quien[r.who]); }
    const l = artistas(); for (const c of l) for (const p of c.pagos || []) { const n = pagos.get(S(c.id) + '|' + S(p.id)); if (n) p.registradoPor = n; }
    if (pagos.size) setArt(l, 'sistema', 'firmas');
    setMeta('finFirmas', S(Date.now())); });
  if (local() && config().budgets) tx(() => setCfg(config(), 'sistema', 'familia a empresa'));
  const tick = () => { if (local()) daily(); };
  if (!process.env.FIN_NOTICK) setInterval(() => { try { tick(); } catch (e) { console.error('Copia de finanzas:', e.message); } }, 60e3).unref();
  if (!meta('finKey')) setMeta('finKey', crypto.randomBytes(24).toString('hex'));
  const keyOk = k => { const h = x => crypto.createHash('sha256').update(S(x)).digest(); return crypto.timingSafeEqual(h(k || ''), h(meta('finKey'))); };
  const status = () => ({ modo: local() ? 'vertice' : 'google', desde: +meta('finAt') || 0, movimientos: rows().length - 1, artistas: artistas().length, skool: skool().clientes.length, copias: fs.readdirSync(BAK).filter(f => f.endsWith('.gz')).sort().slice(-5), bot: +meta('finBot') || 0 });
  /* categorías vigentes para el bot de Telegram: las lee en cada mensaje, así toda categoría nueva, cambiada o quitada queda lista sola */
  function catsBot() { const c = config(), f = familia(), L = a => [...new Set((Array.isArray(a) ? a : []).map(nom).filter(Boolean))].join(', '), mes = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 7), b = c.budgets || {};
    const m = Object.keys(b).filter(k => /^\d{4}-\d\d$/.test(k) && k <= mes && b[k] && filled(b[k]._programas)).sort().pop(), t = Object.keys(f.topes || {}).filter(k => k <= mes).sort().pop();
    return { familia: L([...(f.cats || []), ...Object.keys((t && f.topes[t]) || {})]), empresa: L((c.expenseCats || []).filter(x => x !== FAM)), programas: L(m ? Object.keys(b[m]._programas) : []), ingresos: L(c.incomeCats), deudas: L(pend(false)), ahorros: L(pend(true)) }; }
  /* lo que falta de una deuda o meta de ahorro */
  const faltaDe = (e, x) => Math.max(x.saldo0 - e.abonos.filter(a => a.d === x.id).reduce((s, a) => s + a.monto, 0), 0);
  function pend(ah) { const e = deudas(), pos = id => { const i = (e.orden || []).indexOf(id); return i < 0 ? 1e3 : i; }; return e.lista.filter(x => (x.t === 'ahorro') === ah && faltaDe(e, x) > 0).sort((a, b) => pos(a.id) - pos(b.id)).map(x => x.n); }
  /* gasto que llega por Telegram. Si es de una deuda o de un ahorro (viene su nombre en "programa"), queda abonado ahí mismo y se responde cuánto falta */
  function deBot(d, who) { const k = x => nom(x).toLowerCase(), x = d.action === 'add' && d.type === 'expense' && d.cat === 'Deudas' && k(d.programa) && deudas().lista.find(y => k(y.n) === k(d.programa));
    if (!x) return post(d, who);
    const r = post({ ...d, programa: '', note: (x.t === 'ahorro' ? 'Ahorro: ' : 'Abono: ') + x.n }, who); if (r !== 'SAVED:movimiento') return r;
      const a = saveDeudas({ op: 'abono', id: x.id, monto: d.amount, fecha: S(d.date).slice(0, 10), tx: d.id }, who); if (!a.startsWith('SAVED')) return r;
      const f = faltaDe(deudas(), x), v = '$' + f.toLocaleString('es-CO'); return r + '|' + (f ? (x.t === 'ahorro' ? 'Para la meta faltan ' : 'Quedan por pagar ') + v : x.t === 'ahorro' ? '🎉 ¡Meta completa!' : '🎉 ¡Deuda pagada!'); }
  /* ---------- día de pago ---------- */
  const diaVale = v => { const n = Math.round(+v); return n >= 1 && n <= 31 ? n : 0; };
  const esHoy = (dia, hoy) => !!dia && Math.min(dia, new Date(Date.UTC(+hoy.slice(0, 4), +hoy.slice(5, 7), 0)).getUTCDate()) === +hoy.slice(8, 10);
  // Cuotas que debe un artista, de la más vieja a la más nueva: cada pago cubre primero lo vencido. Un abono a capital también tapa primero lo que
  // estaba vencido ese día, y solo lo que sobra es capital. cuotasAntes guarda el valor viejo cuando la cuota cambia: [{ hasta: 'AAAA-MM', cuota }].
  // Si hay un plan (acuerdo u Otro Sí con fechas y valores propios: plan { desde, cuotas: [{ fecha, valor }], nota }), manda el plan y solo cuentan los pagos desde ese día.
  // El pago inicial (tipo 'inicial') baja el saldo pero no reemplaza ninguna cuota mensual.
  // ESTA FUNCIÓN ESTÁ IGUAL en fin.js (Vértice) y en finanzas_CS_compartida.html (Finanzas): si se cambia una, cambiar la otra.
  function cuotasPendientes(c, hoy) {
    const plan = c.plan && Array.isArray(c.plan.cuotas) && c.plan.cuotas.length ? c.plan : null; if (c.estado !== 'activo' || c.sinCobro) return [];
    const ini = String(c.mesInicioCobro || ''), dia = +c.diaPago || 0; if (!plan && (!(dia >= 1 && dia <= 31) || !(+c.cuota > 0) || !/^\d{4}-\d\d$/.test(ini))) return [];
    const P = (c.pagos || []).filter(p => p && +p.monto > 0).map(p => ({ f: String(p.fecha || '').slice(0, 10), m: +p.monto, cap: p.tipo === 'capital', ini: p.tipo === 'inicial' })).sort((a, b) => a.f < b.f ? -1 : a.f > b.f ? 1 : a.cap - b.cap);
    let saldo = (+c.total || 0) - (+c.abonoHistorico || 0) - P.reduce((s, p) => s + p.m, 0); if (!(saldo > 0)) return [];
    const antes = (c.cuotasAntes || []).slice().sort((a, b) => a.hasta < b.hasta ? -1 : 1), V = plan ? plan.cuotas.filter(v => v.fecha <= hoy).map(v => ({ fecha: v.fecha, valor: +v.valor || 0 })).sort((a, b) => a.fecha < b.fecha ? -1 : 1) : []; let [y, m] = ini.split('-').map(Number);
    if (!plan) for (let i = 0; i < 240; i++) { const mes = y + '-' + String(m).padStart(2, '0'), f = mes + '-' + String(Math.min(dia, new Date(Date.UTC(y, m, 0)).getUTCDate())).padStart(2, '0'); if (f > hoy) break;
      V.push({ fecha: f, valor: +(antes.find(a => mes <= a.hasta) || c).cuota }); if (++m > 12) { m = 1; y++; } }
    let cub = 0; for (const p of P) if (!p.ini && (!plan || p.f >= plan.desde)) cub += p.cap ? Math.min(Math.max(V.reduce((s, v) => s + (v.fecha <= p.f ? v.valor : 0), 0) - cub, 0), p.m) : p.m;
    const out = []; for (const v of V) { const falta = Math.round(Math.min(Math.max(v.valor - cub, 0), saldo) * 100) / 100; cub = Math.max(cub - v.valor, 0); if (falta > 0) { out.push({ ...v, falta }); saldo -= falta; } }
    return out;
  }
  const cobrosHoy = hoy => artistas().map(c => { const x = cuotasPendientes(c, hoy).find(v => v.fecha === hoy); return x && { id: S(c.id), nombre: S(c.nombreArt || c.nombre || ''), moneda: c.moneda || 'COP', falta: x.falta, abono: Math.max(x.valor - x.falta, 0) }; }).filter(Boolean);
  const setDia = (id, dia, who) => tx(() => { const l = artistas(), c = l.find(x => S(x.id) === S(id)); if (!c) return false; if ((+c.diaPago || 0) !== dia) { c.diaPago = dia; setArt(l, who, 'dia de pago'); } return true; });
  /* contrato en pausa mientras el artista paga otra cosa: lo que falta del contrato queda en cuotas mensuales desde el día en que vuelve a pagar (usa el mismo plan del Otro Sí) */
  const pausar = (id, desde, nota, who) => tx(() => { const l = artistas(), c = l.find(x => S(x.id) === S(id)); if (!c) return 'Ese artista no existe en Finanzas'; if (c.plan && !c.plan.pausa) return 'Este artista ya tiene un plan de pagos propio. Cámbialo en Finanzas > Artistas.';
    const cuota = +c.cuota || 0, r2 = n => Math.round(n * 100) / 100; let falta = r2((+c.total || 0) - (+c.abonoHistorico || 0) - (c.pagos || []).reduce((s, p) => s + (+p.monto || 0), 0)); if (!(cuota > 0) || !(falta > 0)) return 'El contrato no tiene saldo o cuota en Finanzas, así que no hay nada que pausar.';
    const [y, m, d] = desde.split('-').map(Number), cuotas = []; for (let i = 0; i < 240 && falta > 0; i++) { const t = new Date(Date.UTC(y, m - 1 + i, 1)), u = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(), v = Math.min(cuota, falta); cuotas.push({ fecha: t.toISOString().slice(0, 8) + String(Math.min(d, u)).padStart(2, '0'), valor: v }); falta = r2(falta - v); }
    c.plan = { desde: hoyBog(), cuotas, nota: S(nota).slice(0, 300), por: S(who), pausa: true }; setArt(l, who, 'contrato en pausa'); return ''; });
  return { artistas, cobrosHoy, setDia, pausar, esHoy, diaVale, hoyBog, pautaRecibir, pautaFresca, pautaInfo, pautaSync, pautaConectar, pautaQuitar, local, get, post, familia, catsBot, saveFamilia, deudas, saveDeudas, rowsSinFam, configSinFam, completar, ajeno, status, dump, keyOk, deBot, bot: () => setMeta('finBot', S(Date.now())), backup: () => save('fin-manual-' + Date.now(), dump()) };
};
