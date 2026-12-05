// Lógica pura de la cola (sin base de datos).

// Texto normalizado para detectar canciones repetidas: minúsculas, sin tildes, sin espacios extra.
export function normalizar(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

// Inserta la canción c de forma justa (turnos intercalados por mesa). Devuelve el índice.
export function insertarJusto(cola, c) {
  const cnt = {};
  let at = 0;
  const r = cola.filter(x => x.mesa === c.mesa).length + 1;
  cola.forEach((x, i) => {
    cnt[x.mesa] = (cnt[x.mesa] || 0) + 1;
    if (cnt[x.mesa] <= r) at = i + 1;
  });
  cola.splice(at, 0, c);
  return at;
}

// Índice más alto (menor número) al que puede subir la canción i.
export function minDestino(cola, i, bloqueadas, maxSaltos) {
  let t = i;
  while (t - 1 >= bloqueadas && cola[t - 1].saltada < maxSaltos) t--;
  return t;
}

// Mueve la canción i al índice t (t < i); las saltadas suman 1.
export function mover(cola, i, t) {
  if (t >= i) return cola;
  const [c] = cola.splice(i, 1);
  for (let k = t; k < i; k++) cola[k].saltada++;
  cola.splice(t, 0, c);
  return cola;
}

// Minutos aproximados de espera para el índice i.
export function espera(i, hayCantando, minPorCancion) {
  return (hayCantando ? 2 : 0) + i * minPorCancion;
}
