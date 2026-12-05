// Servidor local: estáticos + /api/k. Sin dependencias extra.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import handler from '../api/k.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAIZ_REAL = fs.realpathSync(RAIZ);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};
// Carpetas y archivos de la raíz que nunca se sirven.
const PROHIBIDAS = new Set(['lib', 'test', 'node_modules', 'api', 'dev']);
const ARCHIVOS_PROHIBIDOS = new Set(['server.js', 'package.json', 'package-lock.json', 'vercel.json']);

function texto(res, status, msg) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(msg);
}

function estatico(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return texto(res, 405, 'Método no permitido');
  let p;
  try { p = decodeURIComponent(pathname); } catch { return texto(res, 400, 'Ruta inválida'); }
  if (p.includes('\0') || p.includes('\\')) return texto(res, 400, 'Ruta inválida');
  if (p === '/') p = '/index.html';
  const partes = p.split('/').filter(Boolean);
  // sin ".." ni archivos/carpetas ocultas; carpetas internas prohibidas
  if (!partes.length || partes.some(s => s === '..' || s.startsWith('.'))) return texto(res, 404, 'No encontrado');
  if (PROHIBIDAS.has(partes[0].toLowerCase())) return texto(res, 404, 'No encontrado');
  if (partes.length === 1 && ARCHIVOS_PROHIBIDOS.has(partes[0].toLowerCase())) return texto(res, 404, 'No encontrado');

  let ruta = path.join(RAIZ, ...partes);
  if (!path.extname(ruta) && fs.existsSync(ruta + '.html')) ruta += '.html'; // /dj -> dj.html
  const ext = path.extname(ruta).toLowerCase();
  if (!MIME[ext]) return texto(res, 404, 'No encontrado');
  let real;
  try { real = fs.realpathSync(ruta); } catch { return texto(res, 404, 'No encontrado'); }
  if (real !== RAIZ_REAL && !real.startsWith(RAIZ_REAL + path.sep)) return texto(res, 404, 'No encontrado');
  const rel = path.relative(RAIZ_REAL, real).split(path.sep);
  if (PROHIBIDAS.has(rel[0].toLowerCase()) || (rel.length === 1 && ARCHIVOS_PROHIBIDOS.has(rel[0].toLowerCase()))) {
    return texto(res, 404, 'No encontrado');
  }
  fs.stat(real, (e, st) => {
    if (e || !st.isFile()) return texto(res, 404, 'No encontrado');
    res.writeHead(200, {
      'Content-Type': MIME[ext], 'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(real).pipe(res);
  });
}

export function crearServidor() {
  return http.createServer((req, res) => {
    let pathname;
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { return texto(res, 400, 'Ruta inválida'); }
    if (pathname === '/api/k') return handler(req, res);
    estatico(req, res, pathname);
  });
}

// Servidor solo para desarrollo local (en Vercel no se usa). Arranca si se ejecuta directo: node dev/servidor.js
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const puerto = process.env.PORT || 3000;
  crearServidor().listen(puerto, () => console.log(`La Lista en http://localhost:${puerto}`));
}
