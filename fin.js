// Finanzas dentro de Vértice: guarda los mismos datos que antes vivían en Google Sheets, con las mismas reglas de guardado seguro.
// Cada cambio queda además en un historial (fin_log) y se copia a la hoja de Google, que pasa a ser solo respaldo.
const zlib = require('zlib'), fs = require('fs'), path = require('path'), crypto = require('crypto');
module.exports = ({ db, q, run, meta, setMeta, DATA, gurl }) => {
  db.exec(`CREATE TABLE IF NOT EXISTS fin_tx(n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, row TEXT, del INTEGER DEFAULT 0, at INTEGER, who TEXT);
CREATE TABLE IF NOT EXISTS fin_doc(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS fin_log(n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, who TEXT, op TEXT, data TEXT);
CREATE TABLE IF NOT EXISTS fin_out(n INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT, body TEXT, tries INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS fin_bad(n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, body TEXT, err TEXT);`);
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
    if (!same(old, n)) { log(who, 'familia:antes', old); put('familia', n); } return 'SAVED:familia'; }); }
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
    if (Object.keys(topes).length) { setCfg(c, 'sistema', 'familia aparte'); run("DELETE FROM fin_out WHERE k='saveBudgets'"); run('INSERT INTO fin_out(k,body) VALUES(?,?)', 'saveBudgets', J({ action: 'saveBudgets' })); } }); }
  const setCfg = (c, who, op) => { if (c.budgets) c = { ...c, budgets: sinFam(c.budgets) }; const old = config(), t = x => ({ ...x, timestamp: 0, budgets_timestamp: 0, metas_timestamp: 0 }); if (!same(t(old), t(c))) log(who, op + ':antes', old); put('config', c); };
  const filled = x => x && typeof x === 'object' && Object.keys(x).length > 0;
  const OPS = {
    add: (d, w) => addTx(d, w),
    delete: d => { run('UPDATE fin_tx SET del=1 WHERE id=?', S(d.id)); return 'SAVED:borrado'; },
    saveArtistas: (d, w) => { if (!Array.isArray(d.artistas)) return 'ERROR:formato'; const g = artistas(); if (!d.artistas.length && g.length) return 'ERROR:vacio'; const m = mergeArt(g, d.artistas, artDel()); setArt(m, w, 'artistas'); return 'SAVED:artistas ' + m.length; },
    addPago: (d, w) => { const l = artistas(), c = l.find(x => S(x.id) === S(d.clienteId)); if (!c) return 'ERROR:artista no encontrado'; if (!d.pago || d.pago.id == null) return 'ERROR:pago'; if ((c.pagosBorrados || []).map(S).includes(S(d.pago.id))) return 'SAVED:pago ya eliminado'; c.pagos = c.pagos || []; if (c.pagos.some(p => S(p.id) === S(d.pago.id))) return 'SAVED:pago ya existía'; c.pagos.push(d.pago); setArt(l, w, 'pago'); return 'SAVED:pago'; },
    deletePago: (d, w) => { const l = artistas(), c = l.find(x => S(x.id) === S(d.clienteId)); if (!c) return 'SAVED:artista ya no existe'; c.pagos = (c.pagos || []).filter(p => S(p.id) !== S(d.pagoId)); c.pagosBorrados = ids(c.pagosBorrados, [d.pagoId]); setArt(l, w, 'borrar pago'); return 'SAVED:pago eliminado'; },
    deleteCliente: (d, w) => { put('artDel', ids(artDel(), [d.id])); setArt(artistas().filter(x => S(x.id) !== S(d.id)), w, 'borrar artista'); return 'SAVED:artista eliminado'; },
    saveBudgets: (d, w) => { const c = config(); if (!filled(d.budgets)) return filled(c.budgets) ? 'ERROR:vacio' : 'SAVED:nada'; setCfg({ ...c, budgets: { ...c.budgets, ...d.budgets }, budgets_timestamp: d.timestamp }, w, 'presupuestos'); return 'SAVED:presupuestos'; },
    saveConfig: (d, w) => { const c = config(), n = { ...c, timestamp: d.timestamp || Date.now() }; for (const k of ['pct', 'expenseCats', 'incomeCats', 'grupos']) if (filled(d[k]) || !filled(c[k])) if (d[k] !== undefined) n[k] = d[k]; setCfg(n, w, 'config'); return 'SAVED:config'; },
    setMeta: (d, w) => { if (!d.mes) return 'ERROR:sin mes'; const c = config(); setCfg({ ...c, metas: { ...c.metas, [S(d.mes)]: +d.valor || 0 }, metas_timestamp: Date.now() }, w, 'meta'); return 'SAVED:meta'; },
    skoolAdd: d => { const c = d.cliente, s = skool(); if (!c || c.id == null) return 'ERROR:cliente'; if (s.borrados.map(S).includes(S(c.id))) return 'SAVED:ya borrado'; if (s.clientes.some(x => S(x.id) === S(c.id))) return 'SAVED:ya existía'; s.clientes.push(c); put('skool', s); return 'SAVED:cliente'; },
    skoolDelete: (d, w) => { const s = skool(), old = s.clientes.find(x => S(x.id) === S(d.id)); if (old) log(w, 'skool:antes', old); s.clientes = s.clientes.filter(x => S(x.id) !== S(d.id)); s.borrados = ids(s.borrados, [d.id]); put('skool', s); return 'SAVED:borrado'; },
    skoolSetInversion: d => { if (!d.mes) return 'ERROR:sin mes'; const s = skool(); s.inversiones[S(d.mes)] = +d.valor || 0; put('skool', s); return 'SAVED:inversion'; },
  };
  const LAST = { saveArtistas: 1, saveBudgets: 1, saveConfig: 1 }, qkey = d => LAST[d.action] ? d.action : /^(setMeta|skoolSetInversion)$/.test(d.action) ? d.action + ':' + d.mes : '';
  let seq = 0;
  function post(d, who, mirror = true) {
    const f = d && Object.hasOwn(OPS, d.action) && OPS[d.action]; if (!f) return 'ERROR:acción';
    return tx(() => { const r = f(d, who); if (!r.startsWith('SAVED')) return r; seq++;
      if (!LAST[d.action]) log(who, d.action, d);
      if (mirror) { const k = qkey(d); if (k) run('DELETE FROM fin_out WHERE k=?', k); run('INSERT INTO fin_out(k,body) VALUES(?,?)', k, J(LAST[d.action] ? { action: d.action } : d)); }
      return r; });
  }
  const get = a => a === 'get' ? rows() : a === 'getArtistas' ? artistas() : a === 'getConfig' ? config() : a === 'getSkool' ? skool() : null;

  /* ---------- Google: traída inicial, copia de respaldo y puente para lo que todavía llegue allá ---------- */
  async function gGet(a) { const r = await fetch(gurl() + '?action=' + a + '&t=' + Date.now(), { signal: AbortSignal.timeout(45000) }); if (!r.ok) throw new Error('Google respondió ' + r.status); let j; try { j = JSON.parse(await r.text()); } catch { throw new Error('Google no devolvió los datos (' + a + ')'); } return j; }
  const okRows = t => Array.isArray(t) && t.length > 1 && Array.isArray(t[0]) && t[0][0] === 'ID';
  const save = (name, o) => { const f = path.join(BAK, name + '.json.gz'), t = f + '.tmp'; fs.writeFileSync(t, zlib.gzipSync(J(o))); fs.renameSync(t, f); };
  const dump = () => ({ at: new Date().toISOString(), get: rows(), getArtistas: artistas(), getConfig: config(), getSkool: skool(), familia: familia(), artDel: artDel(), borrados: q('SELECT row FROM fin_tx WHERE del=1').map(r => JSON.parse(r.row)) });
  const compare = g => { const m = new Map(rows().slice(1).map(r => [S(r[0]), r])), G = g.get.slice(1).filter(r => S(r[0])); return {
    movimientos: [G.length, m.size], distintos: G.filter(r => !same(r, m.get(S(r[0])))).length, artistas: [g.getArtistas.length, artistas().length, same(g.getArtistas, artistas())], pagos: [g.getArtistas, artistas()].map(l => l.reduce((n, a) => n + (a.pagos || []).length, 0)), config: same(g.getConfig, config()), skool: [g.getSkool.clientes.length, skool().clientes.length, same(g.getSkool, skool())] }; };
  async function importar(activar) {
    if (local()) throw new Error('Finanzas ya está en Vértice');
    const g = {}; for (const a of ['get', 'getArtistas', 'getConfig', 'getSkool']) g[a] = await gGet(a);
    if (!okRows(g.get) || !Array.isArray(g.getArtistas) || !g.getArtistas.length || !filled(g.getConfig) || !filled(g.getConfig.budgets) || !Array.isArray((g.getSkool || {}).clientes)) throw new Error('Google devolvió datos incompletos; no se cambió nada');
    const G = g.get.slice(1).filter(r => S(r[0])); if (new Set(G.map(r => S(r[0]))).size !== G.length) throw new Error('Hay movimientos con el mismo número; no se cambió nada');
    save('google-' + new Date().toISOString().replace(/[:.]/g, '-'), g);
    return tx(() => { run('DELETE FROM fin_tx'); for (const r of G) run('INSERT INTO fin_tx(id,row,at,who) VALUES(?,?,?,?)', S(r[0]), J(r), Date.now(), 'google');
      put('artistas', g.getArtistas); put('config', g.getConfig); put('skool', g.getSkool); put('artDel', []);
      put('base', { ids: G.map(r => S(r[0])), config: g.getConfig, skool: g.getSkool });
      const c = compare(g), ok = c.movimientos[0] === c.movimientos[1] && !c.distintos && c.artistas[2] && c.config && c.skool[2]; if (!ok) throw new Error('Los totales no cuadraron; no se cambió nada');
      if (activar) { run('DELETE FROM fin_out'); setMeta('finMode', 'local'); setMeta('finAt', S(Date.now())); } return { ok, activo: !!activar, ...c }; });
  }
  let busy = false, st = { envio: 0, puente: 0, error: '' };
  async function pushOut() {
    for (let r; (r = q('SELECT * FROM fin_out ORDER BY n LIMIT 1')[0]);) {
      let d = JSON.parse(r.body); if (d.action === 'saveArtistas') d = { action: d.action, artistas: artistas() }; else if (d.action === 'saveBudgets') d = { action: d.action, budgets: config().budgets, timestamp: Date.now() }; else if (d.action === 'saveConfig') { const c = config(); d = { action: d.action, pct: c.pct, expenseCats: c.expenseCats, incomeCats: c.incomeCats, grupos: c.grupos, timestamp: Date.now() }; }
      const x = await fetch(gurl(), { method: 'POST', body: J(d), signal: AbortSignal.timeout(45000) }), t = (await x.text()).trim();
      if (!x.ok || !t || t.startsWith('<') || t.length > 200) throw new Error('Google no confirmó la copia');
      if (/^ERROR/i.test(t)) run('INSERT INTO fin_bad(at,body,err) VALUES(?,?,?)', Date.now(), J(d).slice(0, 4000), t);
      run('DELETE FROM fin_out WHERE n=?', r.n); st.envio = Date.now();
    }
  }
  /* lo que cambió en Google desde la última vez y no se ha tocado aquí, entra; si aquí también cambió, manda lo de aquí */
  const merge3 = (base, mine, theirs) => { const o = { ...mine }; let n = 0; for (const k of Object.keys(theirs || {})) if (!same(theirs[k], (base || {})[k]) && same((mine || {})[k], (base || {})[k])) { o[k] = theirs[k]; n++; } return n ? o : null; };
  let missing = '', fullAt = 0;
  async function pull(full) {
    const s0 = seq, t = await gGet('get'); if (!okRows(t)) throw new Error('Google devolvió la hoja vacía'); const g = {};
    if (full) for (const a of ['getArtistas', 'getConfig', 'getSkool']) g[a] = await gGet(a);
    if (seq !== s0 || q('SELECT 1 FROM fin_out LIMIT 1')[0]) return;
    tx(() => { const b = doc('base', { ids: [] }), had = new Set(b.ids), now = t.slice(1).filter(r => S(r[0])), N = new Set(now.map(r => S(r[0])));
      for (const r of now) if (!q('SELECT 1 FROM fin_tx WHERE id=?', S(r[0]))[0]) { run('INSERT INTO fin_tx(id,row,at,who) VALUES(?,?,?,?)', S(r[0]), J(r), Date.now(), 'google'); log('google', 'add', r); }
      const gone = b.ids.filter(i => !N.has(i) && q('SELECT 1 FROM fin_tx WHERE id=? AND del=0', i)[0]);
      if (gone.length && gone.length <= 5 && missing === gone.join()) { for (const i of gone) { run('UPDATE fin_tx SET del=1 WHERE id=?', i); log('google', 'delete', { id: i }); } missing = ''; } else missing = gone.join();
      b.ids = missing ? [...new Set([...N, ...had])] : [...N];
      if (full) {
        if (Array.isArray(g.getArtistas) && g.getArtistas.length) { const nuevos = mergeArt(g.getArtistas, artistas(), artDel()); setArt(nuevos, 'google', 'artistas'); }
        const c = config(), gc = g.getConfig || {}; if (filled(gc.budgets)) { const n = { ...c }; let ch = false; for (const k of ['budgets', 'metas']) { const m = merge3((b.config || {})[k], c[k], gc[k]); if (m) { n[k] = m; ch = true; } } if (ch) setCfg(n, 'google', 'config'); b.config = gc; }
        const k = g.getSkool; if (k && Array.isArray(k.clientes)) { const s = skool(), B = new Set(ids(s.borrados, k.borrados)), have = new Set(s.clientes.map(x => S(x.id))), n = { ...s, borrados: [...B], clientes: [...s.clientes, ...k.clientes.filter(x => !have.has(S(x.id)))].filter(x => !B.has(S(x.id))) }; const m = merge3((b.skool || {}).inversiones, s.inversiones, k.inversiones); if (m) n.inversiones = m; if (!same(n, s)) { log('google', 'skool:antes', s); put('skool', n); } b.skool = k; }
      }
      put('base', b); });
    st.puente = Date.now(); if (full) fullAt = Date.now();
  }
  function daily() { const d = new Date(Date.now() - 5 * 3600e3), day = d.toISOString().slice(0, 10); if (d.getUTCHours() < 3 || meta('finBak') === day) return; save('fin-' + day, dump()); setMeta('finBak', day);
    const old = fs.readdirSync(BAK).filter(f => /^fin-.*\.gz$/.test(f)).sort(); for (const f of old.slice(0, -90)) fs.unlinkSync(path.join(BAK, f)); run("DELETE FROM fin_log WHERE op LIKE '%:antes' AND at<?", Date.now() - 60 * 864e5); }
  migrarFam();
  let last = 0;
  async function tick(force) { if (!local() || busy) return; busy = true; try { daily(); await pushOut(); const wait = +meta('finBot') ? 10 * 60e3 : 55e3; if (force || Date.now() - last > wait) { last = Date.now(); await pull(force || Date.now() - fullAt > 15 * 60e3); } st.error = ''; } catch (e) { st.error = S(e.message).slice(0, 200); } finally { busy = false; } }
  if (!process.env.FIN_NOTICK) setInterval(() => tick().catch(() => {}), 20e3).unref();
  if (!meta('finKey')) setMeta('finKey', crypto.randomBytes(24).toString('hex'));
  const keyOk = k => { const h = x => crypto.createHash('sha256').update(S(x)).digest(); return crypto.timingSafeEqual(h(k || ''), h(meta('finKey'))); };
  const status = () => ({ modo: local() ? 'vertice' : 'google', desde: +meta('finAt') || 0, movimientos: rows().length - 1, artistas: artistas().length, skool: skool().clientes.length, porCopiar: q('SELECT COUNT(*) n FROM fin_out')[0].n, noCopiados: q('SELECT COUNT(*) n FROM fin_bad')[0].n, copias: fs.readdirSync(BAK).filter(f => f.endsWith('.gz')).sort().slice(-5), bot: +meta('finBot') || 0, ...st });
  return { local, get, post, familia, saveFamilia, rowsSinFam, configSinFam, completar, ajeno, importar, status, tick, dump, keyOk, compare: async () => { const g = {}; for (const a of ['get', 'getArtistas', 'getConfig', 'getSkool']) g[a] = await gGet(a); return compare(g); }, bot: () => setMeta('finBot', S(Date.now())), volver: () => { if (q('SELECT 1 FROM fin_out LIMIT 1')[0]) throw new Error('Todavía hay cambios por copiar a Google'); setMeta('finMode', 'google'); }, backup: () => save('fin-manual-' + Date.now(), dump()) };
};
