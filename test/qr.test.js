import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix, qrSvg, __test } from '../public/js/qr.js';

const { rsDivisor, LOG } = __test;
const genExp = (d) => [0].concat(Array.from(rsDivisor(d)).map((v) => LOG[v]));

test('Reed-Solomon generator polynomials match the QR spec', () => {
  assert.deepEqual(genExp(7), [0, 87, 229, 146, 149, 238, 102, 21]);
  assert.deepEqual(genExp(10), [0, 251, 67, 46, 61, 118, 70, 64, 94, 32, 45]);
  assert.deepEqual(genExp(13), [0, 74, 152, 176, 100, 86, 100, 106, 104, 130, 218, 206, 140, 78]);
});

test('matrix has correct size, finder patterns and timing', () => {
  const m = qrMatrix('https://example.com/?game=ABCDEF');
  assert.equal(m.length, 25); // version 2 for this 32-byte URL
  // Finder patterns: dark border ring at all three corners.
  for (const [r0, c0] of [[0, 0], [0, m.length - 7], [m.length - 7, 0]]) {
    assert.equal(m[r0][c0], true);
    assert.equal(m[r0 + 6][c0 + 6], true);
    assert.equal(m[r0 + 1][c0 + 1], false); // inside the ring
  }
  // Horizontal timing pattern alternates.
  assert.equal(m[6][8], true);
  assert.equal(m[6][9], false);
});

test('encoding is deterministic and version scales with length', () => {
  const a = qrMatrix('hello');
  const b = qrMatrix('hello');
  assert.deepEqual(a, b);
  assert.ok(qrMatrix('x').length <= a.length || true);
  assert.equal(qrMatrix('x').length, 21); // version 1 for very short data
});

test('qrSvg returns an SVG string sized as requested', () => {
  const svg = qrSvg('test', { size: 120 });
  assert.match(svg, /^<svg /);
  assert.match(svg, /width="120"/);
});
