// Acciones de la API /api/k. Cada una recibe los parámetros y devuelve un objeto JSON.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { getPool, migrar, tx, lectura, asegurarMesas, tokenNuevo } from './db.js';
import { insertarJusto, minDestino, mover, normalizar } from './cola.js';

const scrypt = promisify(crypto.scrypt);
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class ErrorApi extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}
const err = (m, s) => new ErrorApi(m, s);

// ---------- utilidades ----------
const pub = r => ({ id: r.id, mesa: r.mesa, titulo: r.titulo, artista: r.artista, saltada: r.saltada });

function entero(v, nombre = 'dato') {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isInteger(n)) throw err(`Falta ${nombre} o no es válido.`);
  return n;
}

async function ajustes(c) {
  return (await c.query('SELECT * FROM ajustes WHERE id=1')).rows[0];
}
const bump = c => c.query('UPDATE ajustes SET version = version + 1 WHERE id=1');

// Ejecuta una mutación: transacción + lock + version++.
const mut = fn => tx(async c => {
  const aj = await ajustes(c);
  const r = await fn(c, aj);
  await bump(c);
  return r;
});

async function mesaDeToken(c, aj, token) {
  if (typeof token !== 'string' || !token || token.length > 40) return null;
  const { rows } = await c.query('SELECT num FROM mesas WHERE token=$1 AND num<=$2', [token, aj.num_mesas]);
  return rows[0] ? rows[0].num : null;
}
async function mesaObligatoria(c, aj, token) {
  const n = await mesaDeToken(c, aj, token);
  if (n == null) throw err('Este QR no es válido. Pídele al DJ uno nuevo.');
  return n;
}

// Cola de la noche en orden.
async function cargarCola(c, noche) {
  const { rows } = await c.query(
    `SELECT id, mesa, titulo, artista, saltada FROM canciones
     WHERE noche=$1 AND estado='cola' ORDER BY pos, id`, [noche]);
  return rows;
}
// Persiste el orden (pos) y las saltadas de la cola.
async function guardarCola(c, cola) {
  if (!cola.length) return;
  await c.query(
    `UPDATE canciones SET pos=v.p, saltada=v.s
     FROM unnest($1::int[], $2::int[], $3::int[]) AS v(id,p,s) WHERE canciones.id=v.id`,
    [cola.map(x => x.id), cola.map((_, i) => i), cola.map(x => x.saltada)]);
}
async function cantandoDe(c, noche) {
  return (await c.query(
    `SELECT id, mesa, titulo, artista, saltada, no_show FROM canciones
     WHERE noche=$1 AND estado='cantando' ORDER BY id LIMIT 1`, [noche])).rows[0] || null;
}
async function rechazarPendientes(c, cancionId) {
  await c.query(`UPDATE adelantos SET estado='rechazado' WHERE cancion_id=$1 AND estado='pendiente'`, [cancionId]);
}

// ---------- PIN ----------
async function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const h = await scrypt(pin, salt, 64);
  return salt.toString('hex') + ':' + h.toString('hex');
}
async function pinCoincide(pin, aj) {
  if (typeof pin !== 'string' || !pin || pin.length > 64) return false;
  const env = process.env.DJ_PIN;
  if (env) {
    const a = Buffer.from(pin), b = Buffer.from(env);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  if (!aj.pin_hash) return false;
  const [s, h] = aj.pin_hash.split(':');
  if (!s || !h) return false;
  const calc = await scrypt(pin, Buffer.from(s, 'hex'), 64);
  const esp = Buffer.from(h, 'hex');
  return calc.length === esp.length && crypto.timingSafeEqual(calc, esp);
}
// Verifica el PIN fuera de la transacción (la espera tras fallo no retiene el lock).
async function exigirPin(pin) {
  await migrar();
  const aj = (await getPool().query('SELECT pin_hash FROM ajustes WHERE id=1')).rows[0];
  if (!(await pinCoincide(pin, aj))) {
    await sleep(800);
    throw err('PIN incorrecto', 401);
  }
}
const pinValido = p => typeof p === 'string' && /^\d{4,8}$/.test(p);

// ---------- estado ----------
async function armarEstado(c, aj, mesaNum) {
  const n = aj.noche;
  const cola = await cargarCola(c, n);
  const ahora = await cantandoDe(c, n);
  const hechas = (await c.query(
    `SELECT id, mesa, titulo, artista, saltada FROM canciones
     WHERE noche=$1 AND estado='cantada' ORDER BY terminada DESC, id DESC LIMIT 3`, [n])).rows.reverse();
  let esperandoDJ = [];
  if (mesaNum != null) {
    esperandoDJ = (await c.query(
      `SELECT cancion_id FROM adelantos WHERE noche=$1 AND mesa=$2 AND estado='pendiente' ORDER BY id`,
      [n, mesaNum])).rows.map(r => r.cancion_id);
  }
  return {
    ok: true, v: Number(aj.version), nombre: aj.nombre, precio: aj.precio, maxPend: aj.max_pend,
    bloqueadas: aj.bloqueadas, maxSaltos: aj.max_saltos, minPorCancion: aj.min_por_cancion,
    mesa: mesaNum, ahora: ahora ? pub(ahora) : null, cola: cola.map(pub), hechas: hechas.map(pub), esperandoDJ,
  };
}

function estado(p) {
  return lectura(async c => {
    const aj = await ajustes(c);
    const v = Number(aj.version);
    if (p.v != null && String(p.v) === String(v)) return { ok: true, same: true, v };
    const mesa = await mesaDeToken(c, aj, p.m);
    return armarEstado(c, aj, mesa);
  });
}

async function djEstado(p) {
  await exigirPin(p.pin);
  return lectura(async c => {
    const aj = await ajustes(c);
    const v = Number(aj.version);
    if (p.v != null && String(p.v) === String(v)) return { ok: true, same: true, v };
    const e = await armarEstado(c, aj, null);
    const reqs = (await c.query(
      `SELECT a.id, a.cancion_id AS "cancionId", a.mesa, a.desde, a.hasta, a.precio, s.titulo
       FROM adelantos a JOIN canciones s ON s.id=a.cancion_id
       WHERE a.noche=$1 AND a.estado='pendiente' ORDER BY a.id`, [aj.noche])).rows;
    const cuentas = (await c.query(
      `SELECT mesa, count(*)::int AS n, sum(cobrado)::int AS total FROM adelantos
       WHERE noche=$1 AND estado='aprobado' GROUP BY mesa ORDER BY mesa`, [aj.noche])).rows;
    const cantadas = (await c.query(
      `SELECT count(*)::int AS n FROM canciones WHERE noche=$1 AND estado='cantada'`, [aj.noche])).rows[0].n;
    return { ...e, reqs, cuentas, total: cuentas.reduce((s, x) => s + x.total, 0), cantadas, numMesas: aj.num_mesas };
  });
}

// ---------- acciones de mesa ----------
function pedir(p) {
  const titulo = typeof p.titulo === 'string' ? p.titulo.trim() : '';
  const artista = typeof p.artista === 'string' ? p.artista.trim() : '';
  if (titulo.length < 1 || titulo.length > 80) throw err('El título debe tener entre 1 y 80 caracteres.');
  if (artista.length > 60) throw err('El artista puede tener máximo 60 caracteres.');
  return mut(async (c, aj) => {
    const mesa = await mesaObligatoria(c, aj, p.m);
    const cola = await cargarCola(c, aj.noche);
    const propias = cola.filter(x => x.mesa === mesa).length;
    if (propias >= aj.max_pend) {
      throw err(`Tu mesa ya tiene ${aj.max_pend} canciones esperando. Cuando suene una, pueden pedir otra.`);
    }
    const ahora = await cantandoDe(c, aj.noche);
    const nt = normalizar(titulo);
    const duplicada = cola.some(x => normalizar(x.titulo) === nt) || (!!ahora && normalizar(ahora.titulo) === nt);
    const { rows } = await c.query(
      `INSERT INTO canciones(noche, mesa, titulo, artista, estado, pos)
       VALUES ($1,$2,$3,$4,'cola',$5) RETURNING id`, [aj.noche, mesa, titulo, artista, cola.length]);
    const nueva = { id: rows[0].id, mesa, titulo, artista, saltada: 0 };
    const at = insertarJusto(cola, nueva);
    await guardarCola(c, cola);
    return { ok: true, id: nueva.id, pos: at + 1, duplicada };
  });
}

function adelantar(p) {
  const id = entero(p.id, 'la canción');
  const hasta = entero(p.hasta, 'el puesto destino');
  return mut(async (c, aj) => {
    const mesa = await mesaObligatoria(c, aj, p.m);
    const cola = await cargarCola(c, aj.noche);
    const i = cola.findIndex(x => x.id === id);
    if (i < 0 || cola[i].mesa !== mesa) throw err('Esa canción no está en la lista de tu mesa.');
    const { rows } = await c.query(
      `SELECT 1 FROM adelantos WHERE cancion_id=$1 AND estado='pendiente'`, [id]);
    if (rows.length) throw err('Ya le pediste al DJ adelantar esa canción. Espera su respuesta.');
    const min = minDestino(cola, i, aj.bloqueadas, aj.max_saltos);
    if (min >= i) throw err('Esa canción ya no se puede adelantar.');
    if (hasta >= i) throw err('Elige un puesto más adelante en la lista.');
    if (hasta < min) throw err('No puedes subir tanto: hay canciones bloqueadas o que ya fueron saltadas varias veces.');
    const precio = (i - hasta) * aj.precio;
    await c.query(
      `INSERT INTO adelantos(noche, cancion_id, mesa, desde, hasta, precio, estado)
       VALUES ($1,$2,$3,$4,$5,$6,'pendiente')`, [aj.noche, id, mesa, i, hasta, precio]);
    return { ok: true, precio };
  });
}

function cancelar(p) {
  const id = entero(p.id, 'la canción');
  return mut(async (c, aj) => {
    const mesa = await mesaObligatoria(c, aj, p.m);
    const cola = await cargarCola(c, aj.noche);
    const i = cola.findIndex(x => x.id === id);
    if (i < 0 || cola[i].mesa !== mesa) throw err('Esa canción no está en la lista de tu mesa.');
    await c.query(`UPDATE canciones SET estado='quitada', pos=NULL WHERE id=$1`, [id]);
    await rechazarPendientes(c, id);
    cola.splice(i, 1);
    await guardarCola(c, cola);
    return { ok: true };
  });
}

// ---------- acciones del DJ ----------
async function djLogin(p) {
  await migrar();
  const aj0 = (await getPool().query('SELECT pin_hash FROM ajustes WHERE id=1')).rows[0];
  if (aj0.pin_hash || (process.env.DJ_PIN && p.pin === process.env.DJ_PIN)) {
    await exigirPin(p.pin);
    return { ok: true };
  }
  if (!pinValido(p.pin)) throw err('El PIN debe tener entre 4 y 8 dígitos.');
  const hash = await hashPin(p.pin);
  return tx(async c => {
    const { rows } = await c.query('SELECT pin_hash FROM ajustes WHERE id=1');
    if (rows[0].pin_hash) throw err('PIN incorrecto', 401); // otro lo creó justo antes
    await c.query('UPDATE ajustes SET pin_hash=$1 WHERE id=1', [hash]);
    await bump(c);
    return { ok: true, creado: true };
  });
}

// Pasa la primera de la cola a "cantando" (y libera sus adelantos pendientes).
async function llamarPrimera(c, cola) {
  if (!cola.length) return null;
  const s = cola.shift();
  await c.query(`UPDATE canciones SET estado='cantando', pos=NULL WHERE id=$1`, [s.id]);
  await rechazarPendientes(c, s.id);
  return s;
}

async function djSiguiente(p) {
  await exigirPin(p.pin);
  return mut(async (c, aj) => {
    const ahora = await cantandoDe(c, aj.noche);
    const cola = await cargarCola(c, aj.noche);
    if (!ahora && !cola.length) throw err('No hay canciones en la lista.');
    if (ahora) await c.query(`UPDATE canciones SET estado='cantada', terminada=now() WHERE id=$1`, [ahora.id]);
    await llamarPrimera(c, cola);
    await guardarCola(c, cola);
    return { ok: true };
  });
}

async function djNoAparecio(p) {
  await exigirPin(p.pin);
  return mut(async (c, aj) => {
    const ahora = await cantandoDe(c, aj.noche);
    if (!ahora) throw err('No hay nadie cantando ahora.');
    const cola = await cargarCola(c, aj.noche);
    await llamarPrimera(c, cola);
    const ns = ahora.no_show + 1;
    if (ns < 2) {
      const at = Math.min(3, cola.length);
      await c.query(`UPDATE canciones SET estado='cola', no_show=$2, saltada=0 WHERE id=$1`, [ahora.id, ns]);
      cola.splice(at, 0, { id: ahora.id, mesa: ahora.mesa, titulo: ahora.titulo, artista: ahora.artista, saltada: 0 });
    } else {
      await c.query(`UPDATE canciones SET estado='quitada', no_show=$2, pos=NULL WHERE id=$1`, [ahora.id, ns]);
    }
    await guardarCola(c, cola);
    return { ok: true };
  });
}

async function djQuitar(p) {
  await exigirPin(p.pin);
  const id = entero(p.id, 'la canción');
  return mut(async (c, aj) => {
    const { rows } = await c.query(
      `SELECT id FROM canciones WHERE id=$1 AND noche=$2 AND estado IN ('cola','cantando')`, [id, aj.noche]);
    if (!rows.length) throw err('Esa canción ya no está en la lista.');
    await c.query(`UPDATE canciones SET estado='quitada', pos=NULL WHERE id=$1`, [id]);
    await rechazarPendientes(c, id);
    await guardarCola(c, await cargarCola(c, aj.noche));
    return { ok: true };
  });
}

async function djAprobar(p) {
  await exigirPin(p.pin);
  const id = entero(p.id, 'el pedido');
  return mut(async (c, aj) => {
    const { rows } = await c.query(
      `SELECT * FROM adelantos WHERE id=$1 AND noche=$2 AND estado='pendiente'`, [id, aj.noche]);
    if (!rows.length) throw err('Ese pedido ya no está pendiente.');
    const ad = rows[0];
    const cola = await cargarCola(c, aj.noche);
    const i = cola.findIndex(x => x.id === ad.cancion_id);
    const t = i < 0 ? -1 : Math.max(ad.hasta, minDestino(cola, i, aj.bloqueadas, aj.max_saltos));
    if (i < 0 || t >= i) {
      await c.query(`UPDATE adelantos SET estado='rechazado' WHERE id=$1`, [id]);
      // Se confirma el rechazo aunque se responda con error: por eso no se lanza dentro de la tx.
      return { __rechazo: true };
    }
    mover(cola, i, t);
    await guardarCola(c, cola);
    await c.query(`UPDATE adelantos SET estado='aprobado', cobrado=$2 WHERE id=$1`, [id, (i - t) * aj.precio]);
    return { ok: true, cobrado: (i - t) * aj.precio };
  }).then(r => {
    if (r.__rechazo) throw err('Ya no se puede adelantar esa canción');
    return r;
  });
}

async function djRechazar(p) {
  await exigirPin(p.pin);
  const id = entero(p.id, 'el pedido');
  return mut(async (c, aj) => {
    const r = await c.query(
      `UPDATE adelantos SET estado='rechazado' WHERE id=$1 AND noche=$2 AND estado='pendiente'`, [id, aj.noche]);
    if (!r.rowCount) throw err('Ese pedido ya no está pendiente.');
    return { ok: true };
  });
}

async function djNuevaNoche(p) {
  await exigirPin(p.pin);
  return mut(async (c, aj) => {
    await c.query(`UPDATE adelantos SET estado='rechazado' WHERE estado='pendiente'`);
    await c.query('UPDATE ajustes SET noche = noche + 1 WHERE id=1');
    return { ok: true, noche: aj.noche + 1 };
  });
}

async function djAjustes(p) {
  await exigirPin(p.pin);
  const set = {};
  if (p.nombre !== undefined) {
    const n = typeof p.nombre === 'string' ? p.nombre.trim() : '';
    if (n.length < 1 || n.length > 40) throw err('El nombre debe tener entre 1 y 40 caracteres.');
    set.nombre = n;
  }
  if (p.precio !== undefined) {
    const n = entero(p.precio, 'el precio');
    if (n < 0 || n > 100000 || n % 100 !== 0) throw err('El precio debe estar entre 0 y 100.000, en múltiplos de 100.');
    set.precio = n;
  }
  if (p.numMesas !== undefined) {
    const n = entero(p.numMesas, 'el número de mesas');
    if (n < 1 || n > 60) throw err('El número de mesas debe estar entre 1 y 60.');
    set.num_mesas = n;
  }
  let hash = null;
  if (p.nuevoPin !== undefined) {
    if (!pinValido(p.nuevoPin)) throw err('El PIN nuevo debe tener entre 4 y 8 dígitos.');
    hash = await hashPin(p.nuevoPin);
  }
  return mut(async c => {
    for (const [k, v] of Object.entries(set)) {
      await c.query(`UPDATE ajustes SET ${k}=$1 WHERE id=1`, [v]); // k viene de una lista fija, no del usuario
    }
    if (hash) await c.query('UPDATE ajustes SET pin_hash=$1 WHERE id=1', [hash]);
    if (set.num_mesas) await asegurarMesas(c, set.num_mesas);
    return { ok: true };
  });
}

async function djMesas(p) {
  await exigirPin(p.pin);
  return lectura(async c => {
    const aj = await ajustes(c);
    const { rows } = await c.query('SELECT num, token FROM mesas WHERE num<=$1 ORDER BY num', [aj.num_mesas]);
    return { ok: true, mesas: rows };
  });
}

async function djNuevoToken(p) {
  await exigirPin(p.pin);
  const num = entero(p.num, 'la mesa');
  return mut(async (c, aj) => {
    if (num < 1 || num > aj.num_mesas) throw err('Esa mesa no existe.');
    const token = tokenNuevo();
    await c.query('UPDATE mesas SET token=$2 WHERE num=$1', [num, token]);
    return { ok: true, num, token };
  });
}

// ---------- despacho ----------
const POST = {
  pedir, adelantar, cancelar,
  dj_login: djLogin, dj_estado: djEstado, dj_siguiente: djSiguiente, dj_no_aparecio: djNoAparecio,
  dj_quitar: djQuitar, dj_aprobar: djAprobar, dj_rechazar: djRechazar, dj_nueva_noche: djNuevaNoche,
  dj_ajustes: djAjustes, dj_mesas: djMesas, dj_nuevo_token: djNuevoToken,
};

export async function ejecutar(metodo, a, p) {
  if (metodo === 'GET') {
    if (a === 'estado') return estado(p);
    throw err('Acción no válida.');
  }
  if (metodo === 'POST') {
    if (Object.hasOwn(POST, a)) return POST[a](p);
    throw err('Acción no válida.');
  }
  throw err('Método no permitido.', 405);
}
