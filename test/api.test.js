// Tests de integración: levantan dev/servidor.js en un puerto libre y usan Postgres local.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE_URL ||= 'postgres://postgres@localhost:5433/postgres';
delete process.env.DJ_PIN;
const { crearServidor } = await import('../dev/servidor.js');
const { getPool, cerrar, migrar } = await import('../lib/db.js');

let srv, base, tokens;
const PIN = '1234';

async function api(a, body = {}, metodo = 'POST') {
  let r;
  if (metodo === 'GET') {
    const qs = new URLSearchParams({ a, ...body }).toString();
    r = await fetch(`${base}/api/k?${qs}`);
  } else {
    r = await fetch(`${base}/api/k`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ a, ...body }) });
  }
  const j = await r.json();
  return { status: r.status, ...j };
}
const dj = (a, o = {}) => api(a, { pin: PIN, ...o });
const pedir = (mesa, titulo, artista = '') => api('pedir', { m: tokens[mesa], titulo, artista });
const estado = (mesa, v) => api('estado', { ...(mesa ? { m: tokens[mesa] } : {}), ...(v != null ? { v } : {}) }, 'GET');
const ids = async () => (await estado()).cola.map(x => x.id);

before(async () => {
  await migrar();
  srv = crearServidor();
  await new Promise(r => srv.listen(0, r));
  base = `http://localhost:${srv.address().port}`;
});
after(async () => { await new Promise(r => srv.close(r)); await cerrar(); });

beforeEach(async () => {
  const p = getPool();
  await p.query('TRUNCATE canciones, adelantos RESTART IDENTITY');
  await p.query(`UPDATE ajustes SET noche=1, pin_hash=NULL, precio=2000, num_mesas=15, nombre='La Lista', version=1`);
  const r = await api('dj_login', { pin: PIN });
  assert.equal(r.creado, true);
  tokens = {};
  for (const m of (await dj('dj_mesas')).mesas) tokens[m.num] = m.token;
});

test('PIN: crear, verificar, incorrecto 401, formato inválido', async () => {
  const ok = await api('dj_login', { pin: PIN });
  assert.equal(ok.ok, true); assert.equal(ok.creado, undefined);
  const mal = await api('dj_login', { pin: '9999' });
  assert.equal(mal.status, 401); assert.equal(mal.error, 'PIN incorrecto');
  assert.equal((await api('dj_siguiente', { pin: '0000' })).status, 401);
  assert.equal((await api('dj_estado', {})).status, 401);
  await getPool().query('UPDATE ajustes SET pin_hash=NULL');
  const corto = await api('dj_login', { pin: '12' });
  assert.equal(corto.status, 400);
  const letras = await api('dj_login', { pin: 'abcd' });
  assert.equal(letras.status, 400);
});

test('token inválido: error en pedir, mesa:null en estado, sin tokens públicos', async () => {
  const r = await api('pedir', { m: 'xxxxxxxxxx', titulo: 'A' });
  assert.equal(r.status, 400);
  assert.equal(r.error, 'Este QR no es válido. Pídele al DJ uno nuevo.');
  const e = await api('estado', { m: 'nope' }, 'GET');
  assert.equal(e.ok, true); assert.equal(e.mesa, null);
  const txt = JSON.stringify(await estado(1));
  for (const t of Object.values(tokens)) assert.ok(!txt.includes(t));
  assert.equal((await estado(3)).mesa, 3);
});

test('validación de título y artista', async () => {
  assert.equal((await pedir(1, '   ')).status, 400);
  assert.equal((await pedir(1, 'x'.repeat(81))).status, 400);
  assert.equal((await pedir(1, 'ok', 'y'.repeat(61))).status, 400);
  assert.equal((await pedir(1, '  Hola  ', '  Yo ')).ok, true);
  const e = await estado();
  assert.equal(e.cola[0].titulo, 'Hola'); assert.equal(e.cola[0].artista, 'Yo');
});

test('máximo 5 pendientes por mesa', async () => {
  for (let i = 1; i <= 5; i++) assert.equal((await pedir(1, 'S' + i)).ok, true);
  const r = await pedir(1, 'S6');
  assert.equal(r.status, 400);
  assert.equal(r.error, 'Tu mesa ya tiene 5 canciones esperando. Cuando suene una, pueden pedir otra.');
  assert.equal((await pedir(2, 'otra')).ok, true);
});

test('intercalado justo: 5 de una mesa no quedan seguidas', async () => {
  for (const m of [2, 3, 4]) for (let k = 1; k <= 3; k++) await pedir(m, `O${m}-${k}`);
  for (let i = 1; i <= 5; i++) await pedir(1, 'A' + i);
  const mesas = (await estado()).cola.map(x => x.mesa);
  // mientras otras mesas tengan canciones, la mesa 1 solo aparece una vez por ronda
  assert.ok(!/1,1,1/.test(mesas.slice(0, 12).join(',')), mesas.join(','));
  assert.equal(mesas.slice(0, 12).filter(m => m === 1).length, 3);
});

test('pedir no arranca sola y responde pos 1-based', async () => {
  const r = await pedir(1, 'Primera');
  assert.equal(r.pos, 1);
  const e = await estado();
  assert.equal(e.ahora, null); assert.equal(e.cola.length, 1);
});

test('duplicada', async () => {
  assert.equal((await pedir(1, 'Qué Bonito')).duplicada, false);
  assert.equal((await pedir(2, '  que bonito ')).duplicada, true);
  await dj('dj_siguiente'); // la primera pasa a cantando
  assert.equal((await pedir(3, 'QUE BONITO')).duplicada, true);
  assert.equal((await pedir(3, 'Otra')).duplicada, false);
});

test('version y same:true', async () => {
  const e1 = await estado();
  const e2 = await estado(null, e1.v);
  assert.equal(e2.same, true); assert.equal(e2.v, e1.v); assert.equal(e2.cola, undefined);
  await pedir(1, 'X');
  const e3 = await estado(null, e1.v);
  assert.equal(e3.same, undefined); assert.equal(e3.v, e1.v + 1); assert.equal(e3.cola.length, 1);
  // dj_estado también
  const d1 = await dj('dj_estado');
  assert.ok(Array.isArray(d1.reqs)); assert.ok(Array.isArray(d1.cuentas));
  assert.equal((await dj('dj_estado', { v: d1.v })).same, true);
});

// Prepara cola de mesas 1..n con una canción cada una; devuelve ids.
async function cola(n) {
  const r = [];
  for (let i = 1; i <= n; i++) r.push((await pedir(i, 'T' + i)).id);
  return r;
}

test('adelantar: validaciones y precio', async () => {
  const [a, b, c, d, e] = await cola(5);
  // mesa 5 está en el índice 4; bloqueadas=2 => destino mínimo 2
  assert.equal((await api('adelantar', { m: tokens[5], id: e, hasta: 1 })).status, 400); // zona bloqueada
  assert.equal((await api('adelantar', { m: tokens[5], id: e, hasta: 4 })).status, 400); // no sube
  assert.equal((await api('adelantar', { m: tokens[1], id: e, hasta: 2 })).status, 400); // no es de su mesa
  assert.equal((await api('adelantar', { m: tokens[1], id: a, hasta: 0 })).status, 400); // canción bloqueada
  assert.equal((await api('adelantar', { m: 'zzzzzzzzzz', id: e, hasta: 2 })).status, 400);
  const ok = await api('adelantar', { m: tokens[5], id: e, hasta: 2 });
  assert.equal(ok.ok, true); assert.equal(ok.precio, 4000); // 2 posiciones * 2000
  const otra = await api('adelantar', { m: tokens[5], id: e, hasta: 3 });
  assert.equal(otra.status, 400); // ya hay uno pendiente
  assert.deepEqual((await api('estado', { m: tokens[5] }, 'GET')).esperandoDJ, [e]);
  const d1 = await dj('dj_estado');
  assert.equal(d1.reqs.length, 1);
  assert.equal(d1.reqs[0].precio, 4000); assert.equal(d1.reqs[0].titulo, 'T5');
  assert.equal(d1.reqs[0].desde, 4); assert.equal(d1.reqs[0].hasta, 2);
  void b; void c; void d;
});

test('adelantar: máximo 3 saltos por canción', async () => {
  const q = await cola(7);
  const c = q[2];
  // la última canción sube a la posición 2 tres veces: la canción c es saltada 3 veces
  for (let k = 0; k < 3; k++) {
    const ult = (await estado()).cola.at(-1);
    const r = await api('adelantar', { m: tokens[ult.mesa], id: ult.id, hasta: 2 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const ap = await dj('dj_aprobar', { id: (await dj('dj_estado')).reqs[0].id });
    assert.equal(ap.ok, true, JSON.stringify(ap));
  }
  const cl = (await estado()).cola;
  const ic = cl.findIndex(x => x.id === c);
  assert.equal(cl[ic].saltada, 3);
  // la canción justo debajo de c no puede cruzarla (c ya fue saltada 3 veces)
  const debajo = cl[ic + 1];
  const r = await api('adelantar', { m: tokens[debajo.mesa], id: debajo.id, hasta: ic });
  assert.equal(r.status, 400);
});

test('dj_aprobar mueve la canción y cobra a la cuenta', async () => {
  const q = await cola(5);
  await api('adelantar', { m: tokens[5], id: q[4], hasta: 2 });
  const req = (await dj('dj_estado')).reqs[0];
  const ap = await dj('dj_aprobar', { id: req.id });
  assert.equal(ap.ok, true);
  assert.deepEqual(await ids(), [q[0], q[1], q[4], q[2], q[3]]);
  const d = await dj('dj_estado');
  assert.equal(d.reqs.length, 0);
  assert.deepEqual(d.cuentas, [{ mesa: 5, n: 1, total: 4000 }]);
  assert.equal(d.total, 4000);
  const cola2 = (await estado()).cola;
  assert.equal(cola2[3].saltada, 1); assert.equal(cola2[4].saltada, 1);
  assert.equal((await dj('dj_aprobar', { id: req.id })).status, 400); // ya no está pendiente
});

test('dj_aprobar: si ya no se puede, se rechaza con error', async () => {
  const q = await cola(5);
  await api('adelantar', { m: tokens[5], id: q[4], hasta: 3 });
  const req = (await dj('dj_estado')).reqs[0];
  await dj('dj_siguiente'); // la cola se corre: el adelanto 4->3 ahora sería 3->3 (ya no sube)
  const r = await dj('dj_aprobar', { id: req.id });
  assert.equal(r.status, 400); assert.equal(r.error, 'Ya no se puede adelantar esa canción');
  assert.equal((await dj('dj_estado')).reqs.length, 0);
});

test('dj_rechazar', async () => {
  const q = await cola(5);
  await api('adelantar', { m: tokens[5], id: q[4], hasta: 3 });
  const req = (await dj('dj_estado')).reqs[0];
  assert.equal((await dj('dj_rechazar', { id: req.id })).ok, true);
  const d = await dj('dj_estado');
  assert.equal(d.reqs.length, 0); assert.equal(d.total, 0);
  assert.deepEqual(await ids(), q);
  assert.equal((await dj('dj_rechazar', { id: req.id })).status, 400);
  assert.deepEqual((await api('estado', { m: tokens[5] }, 'GET')).esperandoDJ, []);
});

test('cancelar: solo propias, rechaza adelantos pendientes', async () => {
  const q = await cola(5);
  await api('adelantar', { m: tokens[5], id: q[4], hasta: 3 });
  assert.equal((await api('cancelar', { m: tokens[1], id: q[4] })).status, 400);
  assert.equal((await api('cancelar', { m: tokens[5], id: q[4] })).ok, true);
  assert.deepEqual(await ids(), q.slice(0, 4));
  assert.equal((await dj('dj_estado')).reqs.length, 0);
  assert.equal((await api('cancelar', { m: tokens[5], id: q[4] })).status, 400);
  // posiciones renumeradas
  const { rows } = await getPool().query(`SELECT pos FROM canciones WHERE estado='cola' ORDER BY pos`);
  assert.deepEqual(rows.map(r => r.pos), [0, 1, 2, 3]);
});

test('dj_siguiente: cola -> cantando -> cantada; hechas últimas 3', async () => {
  const q = await cola(5);
  assert.equal((await dj('dj_siguiente')).ok, true);
  let e = await estado();
  assert.equal(e.ahora.id, q[0]); assert.equal(e.cola.length, 4);
  for (let i = 0; i < 4; i++) await dj('dj_siguiente');
  e = await estado();
  assert.equal(e.ahora.id, q[4]); assert.equal(e.cola.length, 0);
  assert.deepEqual(e.hechas.map(x => x.id), [q[1], q[2], q[3]]); // la más antigua primero
  await dj('dj_siguiente');
  e = await estado();
  assert.equal(e.ahora, null);
  assert.deepEqual(e.hechas.map(x => x.id), [q[2], q[3], q[4]]);
  assert.equal((await dj('dj_siguiente')).status, 400); // nada que hacer
  assert.equal((await dj('dj_estado')).cantadas, 5);
});

test('dj_no_aparecio: primera vez vuelve al índice 3, segunda se quita', async () => {
  const q = await cola(6); // [1..6]
  await dj('dj_siguiente'); // canta q0
  assert.equal((await dj('dj_no_aparecio')).ok, true);
  let e = await estado();
  assert.equal(e.ahora.id, q[1]);
  assert.deepEqual(e.cola.map(x => x.id), [q[2], q[3], q[4], q[0], q[5]]); // q0 en índice 3
  // llevar q0 a cantar otra vez
  await dj('dj_siguiente'); await dj('dj_siguiente'); await dj('dj_siguiente'); await dj('dj_siguiente');
  e = await estado();
  assert.equal(e.ahora.id, q[0]);
  await dj('dj_no_aparecio');
  e = await estado();
  assert.ok(![e.ahora, ...e.cola].some(x => x && x.id === q[0])); // eliminada
  const { rows } = await getPool().query('SELECT estado, no_show FROM canciones WHERE id=$1', [q[0]]);
  assert.equal(rows[0].estado, 'quitada'); assert.equal(rows[0].no_show, 2);
});

test('dj_no_aparecio sin nadie cantando da error', async () => {
  assert.equal((await dj('dj_no_aparecio')).status, 400);
});

test('dj_quitar: de cola y de cantando; rechaza adelantos', async () => {
  const q = await cola(5);
  await api('adelantar', { m: tokens[5], id: q[4], hasta: 3 });
  assert.equal((await dj('dj_quitar', { id: q[4] })).ok, true);
  assert.equal((await dj('dj_estado')).reqs.length, 0);
  assert.deepEqual(await ids(), q.slice(0, 4));
  await dj('dj_siguiente');
  assert.equal((await dj('dj_quitar', { id: q[0] })).ok, true);
  assert.equal((await estado()).ahora, null);
  assert.equal((await dj('dj_quitar', { id: q[0] })).status, 400);
  assert.equal((await api('dj_quitar', { id: q[1] })).status, 401);
});

test('dj_nueva_noche reinicia lista y cuentas', async () => {
  const q = await cola(5);
  await api('adelantar', { m: tokens[5], id: q[4], hasta: 3 });
  await dj('dj_aprobar', { id: (await dj('dj_estado')).reqs[0].id });
  await api('adelantar', { m: tokens[4], id: q[3], hasta: 2 }); // queda pendiente
  await dj('dj_siguiente');
  assert.equal((await dj('dj_nueva_noche')).ok, true);
  const e = await estado();
  assert.equal(e.cola.length, 0); assert.equal(e.ahora, null); assert.deepEqual(e.hechas, []);
  const d = await dj('dj_estado');
  assert.deepEqual(d.cuentas, []); assert.equal(d.total, 0); assert.equal(d.reqs.length, 0); assert.equal(d.cantadas, 0);
  assert.equal((await pedir(1, 'Nueva')).pos, 1);
  const { rows } = await getPool().query('SELECT count(*)::int n FROM canciones');
  assert.equal(rows[0].n, 6); // lo viejo sigue en la DB
});

test('dj_ajustes, dj_mesas y dj_nuevo_token', async () => {
  assert.equal((await dj('dj_ajustes', { nombre: '' })).status, 400);
  assert.equal((await dj('dj_ajustes', { precio: 1550 })).status, 400);
  assert.equal((await dj('dj_ajustes', { numMesas: 61 })).status, 400);
  assert.equal((await dj('dj_ajustes', { nuevoPin: '12' })).status, 400);
  assert.equal((await dj('dj_ajustes', { nombre: 'Bar Luna', precio: 3000, numMesas: 20 })).ok, true);
  const e = await estado();
  assert.equal(e.nombre, 'Bar Luna'); assert.equal(e.precio, 3000);
  const m = await dj('dj_mesas');
  assert.equal(m.mesas.length, 20);
  assert.ok(m.mesas.every(x => /^[a-z0-9]{10}$/.test(x.token)));
  const viejo = m.mesas[0].token;
  const nt = await dj('dj_nuevo_token', { num: 1 });
  assert.notEqual(nt.token, viejo);
  assert.equal((await api('pedir', { m: viejo, titulo: 'x' })).status, 400);
  assert.equal((await api('pedir', { m: nt.token, titulo: 'x' })).ok, true);
  assert.equal((await dj('dj_nuevo_token', { num: 99 })).status, 400);
  // cambiar PIN
  assert.equal((await dj('dj_ajustes', { nuevoPin: '5678' })).ok, true);
  assert.equal((await api('dj_login', { pin: PIN })).status, 401);
  assert.equal((await api('dj_login', { pin: '5678' })).ok, true);
});

test('concurrencia: 20 pedidos en paralelo dan posiciones 0..n-1 limpias', async () => {
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => pedir((i % 15) + 1, 'Par' + i)));
  const buenos = rs.filter(r => r.ok);
  assert.equal(buenos.length, 20);
  const { rows } = await getPool().query(`SELECT pos FROM canciones WHERE estado='cola' ORDER BY pos`);
  assert.deepEqual(rows.map(r => r.pos), Array.from({ length: 20 }, (_, i) => i));
  const e = await estado();
  assert.equal(new Set(e.cola.map(x => x.id)).size, 20);
});

test('concurrencia: pedidos de una misma mesa respetan el máximo de 5', async () => {
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => pedir(1, 'M' + i)));
  assert.equal(rs.filter(r => r.ok).length, 5);
  assert.equal(rs.filter(r => !r.ok).length, 3);
});

test('cuerpo grande (>10 KB) se rechaza y JSON inválido da 400', async () => {
  const r = await fetch(`${base}/api/k`, { method: 'POST', body: JSON.stringify({ a: 'pedir', titulo: 'x'.repeat(11000) }) });
  assert.equal(r.status, 400);
  const r2 = await fetch(`${base}/api/k`, { method: 'POST', body: '{no json' });
  assert.equal(r2.status, 400);
  assert.equal((await api('nada', {})).status, 400);
  assert.equal((await api('dj_estado', {}, 'GET')).status, 400); // dj_estado no es GET
});

test('server: estáticos seguros', async () => {
  const get = async p => (await fetch(base + p)).status;
  for (const p of ['/lib/db.js', '/test/api.test.js', '/node_modules/pg/package.json', '/api/k.js',
    '/package.json', '/dev/servidor.js', '/vercel.json', '/../package.json', '/%2e%2e/package.json',
    '/assets/../dev/servidor.js', '/%2e%2e%2fdev/servidor.js', '/SPEC.md', '/.git/config']) {
    assert.ok([400, 404].includes(await get(p)), p);
  }
  const r = await fetch(base + '/');
  assert.ok([200, 404].includes(r.status));
});
