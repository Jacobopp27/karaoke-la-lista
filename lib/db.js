// Conexión a Postgres, migración idempotente y helpers de transacción.
import pg from 'pg';
import crypto from 'node:crypto';

const { Pool } = pg;
let pool = null;
let migrado = null;

function url() {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
}

// Pool perezoso (en serverless se reutiliza entre invocaciones calientes).
export function getPool() {
  if (pool) return pool;
  const u = url();
  if (!u) throw new Error('Falta DATABASE_URL');
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(u);
  const ssl = !local && (/sslmode=require/.test(u) || /neon\.tech/.test(u))
    ? { rejectUnauthorized: false } : undefined;
  pool = new Pool({ connectionString: u, ssl, max: 5, idleTimeoutMillis: 10000 });
  pool.on('error', () => {}); // errores de clientes ociosos: no tumbar el proceso
  return pool;
}

export function tokenNuevo() {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const b = crypto.randomBytes(10);
  let t = '';
  for (let i = 0; i < 10; i++) t += abc[b[i] % abc.length];
  return t;
}

// Crea las mesas 1..n que falten (con su token).
export async function asegurarMesas(c, n) {
  const { rows } = await c.query('SELECT num FROM mesas');
  const tiene = new Set(rows.map(r => r.num));
  for (let i = 1; i <= n; i++) {
    if (!tiene.has(i)) {
      await c.query('INSERT INTO mesas(num, token) VALUES ($1,$2)', [i, tokenNuevo()]);
    }
  }
}

const DDL = `
CREATE TABLE IF NOT EXISTS ajustes(
  id int primary key default 1 check (id=1),
  nombre text not null default 'La Lista',
  pin_hash text, precio int not null default 2000, max_pend int not null default 5,
  bloqueadas int not null default 2, max_saltos int not null default 3,
  min_por_cancion int not null default 5, num_mesas int not null default 15,
  noche int not null default 1, version bigint not null default 1);
CREATE TABLE IF NOT EXISTS mesas(num int primary key, token text unique not null);
CREATE TABLE IF NOT EXISTS canciones(
  id serial primary key, noche int not null, mesa int not null, titulo text not null,
  artista text not null default '',
  estado text not null check (estado in ('cola','cantando','cantada','quitada')),
  pos int, saltada int not null default 0, no_show int not null default 0,
  creada timestamptz not null default now(), terminada timestamptz);
CREATE TABLE IF NOT EXISTS adelantos(
  id serial primary key, noche int not null, cancion_id int not null, mesa int not null,
  desde int not null, hasta int not null, precio int not null,
  estado text not null check (estado in ('pendiente','aprobado','rechazado')),
  cobrado int not null default 0, creado timestamptz not null default now());
CREATE INDEX IF NOT EXISTS canciones_noche_estado ON canciones(noche, estado);
CREATE INDEX IF NOT EXISTS adelantos_noche_estado ON adelantos(noche, estado);
`;

// Migración: se ejecuta una vez por proceso, serializada con un lock propio.
export function migrar() {
  if (!migrado) {
    migrado = (async () => {
      const c = await getPool().connect();
      try {
        await c.query('BEGIN');
        await c.query('SELECT pg_advisory_xact_lock(424243)');
        await c.query(DDL);
        await c.query('INSERT INTO ajustes(id) VALUES (1) ON CONFLICT DO NOTHING');
        const { rows } = await c.query('SELECT num_mesas FROM ajustes WHERE id=1');
        await asegurarMesas(c, rows[0].num_mesas);
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    })().catch(e => { migrado = null; throw e; });
  }
  return migrado;
}

// Transacción de escritura: lock global para serializar todas las mutaciones.
export async function tx(fn) {
  await migrar();
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(424242)');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// Lectura con snapshot consistente (sin lock).
export async function lectura(fn) {
  await migrar();
  const c = await getPool().connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function cerrar() {
  if (pool) { const p = pool; pool = null; migrado = null; await p.end(); }
}
