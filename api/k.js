// Handler serverless (Vercel) y también usado por server.js. Una sola ruta: /api/k
import { ejecutar, ErrorApi } from '../lib/acciones.js';

const MAX_BODY = 10 * 1024; // 10 KB

function leerStream(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const partes = [];
    req.on('data', d => {
      n += d.length;
      if (n > MAX_BODY) { reject(new ErrorApi('La petición es demasiado grande.')); req.destroy?.(); return; }
      partes.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(partes).toString('utf8')));
    req.on('error', reject);
  });
}

// En Vercel req.body puede venir ya como objeto, string o Buffer; en server.js hay que leer el stream.
async function cuerpo(req) {
  const cl = Number(req.headers?.['content-length'] || 0);
  if (cl > MAX_BODY) throw new ErrorApi('La petición es demasiado grande.');
  let b = req.body;
  if (b === undefined || b === null) b = await leerStream(req);
  if (Buffer.isBuffer(b)) b = b.toString('utf8');
  if (typeof b === 'string') {
    if (Buffer.byteLength(b) > MAX_BODY) throw new ErrorApi('La petición es demasiado grande.');
    if (!b.trim()) return {};
    try { b = JSON.parse(b); } catch { throw new ErrorApi('El cuerpo no es un JSON válido.'); }
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new ErrorApi('El cuerpo no es válido.');
  if (JSON.stringify(b).length > MAX_BODY) throw new ErrorApi('La petición es demasiado grande.');
  return b;
}

function responder(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

export default async function handler(req, res) {
  try {
    const metodo = (req.method || 'GET').toUpperCase();
    let params;
    if (metodo === 'GET') {
      params = req.query && typeof req.query === 'object'
        ? { ...req.query }
        : Object.fromEntries(new URL(req.url, 'http://x').searchParams);
      // si Vercel entrega arrays (parámetro repetido) nos quedamos con el primero
      for (const k of Object.keys(params)) if (Array.isArray(params[k])) params[k] = params[k][0];
    } else if (metodo === 'POST') {
      params = await cuerpo(req);
    } else {
      throw new ErrorApi('Método no permitido.', 405);
    }
    const out = await ejecutar(metodo, params.a, params);
    responder(res, 200, out);
  } catch (e) {
    if (e instanceof ErrorApi) return responder(res, e.status, { ok: false, error: e.message });
    console.error('Error interno:', e);
    responder(res, 500, { ok: false, error: 'Algo salió mal de nuestro lado. Intenta de nuevo.' });
  }
}
