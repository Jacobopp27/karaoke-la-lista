import test from 'node:test';
import assert from 'node:assert/strict';
import { insertarJusto, minDestino, mover, espera, normalizar } from '../lib/cola.js';

const c = (id, mesa, saltada = 0) => ({ id, mesa, saltada });

test('insertarJusto: cola vacía va primero', () => {
  const q = [];
  assert.equal(insertarJusto(q, c(1, 1)), 0);
});

test('insertarJusto: una mesa con 5 canciones no queda con 5 seguidas', () => {
  const q = [];
  [2, 3, 4].forEach(m => [1, 2, 3].forEach(k => insertarJusto(q, c(m * 10 + k, m))));
  for (let i = 0; i < 5; i++) insertarJusto(q, c(i + 1, 1));
  const mesas = q.map(x => x.mesa).join(',');
  assert.ok(!/1,1,1/.test(q.slice(0, 12).map(x => x.mesa).join(',')), mesas);
  assert.equal(q.slice(0, 12).filter(x => x.mesa === 1).length, 3);
});

test('insertarJusto: mesa nueva se intercala tras la primera ronda', () => {
  const q = [c(1, 1), c(2, 1), c(3, 1)];
  const at = insertarJusto(q, c(4, 2));
  assert.equal(at, 1);
  assert.deepEqual(q.map(x => x.id), [1, 4, 2, 3]);
});

test('minDestino respeta bloqueadas y máx. saltos', () => {
  const q = [c(1, 1), c(2, 2), c(3, 3), c(4, 4), c(5, 5)];
  assert.equal(minDestino(q, 4, 2, 3), 2);
  assert.equal(minDestino(q, 1, 2, 3), 1);
});

test('minDestino: se detiene ante una canción ya saltada 3 veces', () => {
  const q = [c(1, 1), c(2, 2), c(3, 3, 3), c(4, 4), c(5, 5)];
  assert.equal(minDestino(q, 4, 2, 3), 3);
  q[3].saltada = 3;
  assert.equal(minDestino(q, 4, 2, 3), 4);
});

test('mover sube la canción y suma saltada a las saltadas', () => {
  const q = [c(1, 1), c(2, 2), c(3, 3), c(4, 4)];
  mover(q, 3, 1);
  assert.deepEqual(q.map(x => x.id), [1, 4, 2, 3]);
  assert.deepEqual(q.map(x => x.saltada), [0, 0, 1, 1]);
});

test('espera', () => {
  assert.equal(espera(3, true, 5), 17);
  assert.equal(espera(0, false, 5), 0);
});

test('normalizar quita tildes, mayúsculas y espacios', () => {
  assert.equal(normalizar('  Qué  Bonito  '), 'que bonito');
});
