// Minimal, dependency-free QR Code encoder.
//
// Scope is deliberately limited to what an invite link needs: byte mode, error
// correction level L, versions 1–5 (single error-correction block, so no block
// interleaving). That covers up to 108 data bytes — far more than any invite
// URL. Returns a boolean module matrix; `qrSvg` renders it as an SVG string.
//
// Implements ISO/IEC 18004: GF(256) Reed–Solomon ECC, function-pattern layout,
// data zig-zag placement, the 8 data masks with penalty scoring, and BCH
// format information.

// ---- GF(256) arithmetic (primitive polynomial 0x11d) ----------------------
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

// Reed–Solomon generator polynomial coefficients of the given degree, MSB-first
// and excluding the implicit leading 1 (length === degree). Standard QR form.
function rsDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1; // polynomial "1"
  let root = 1; // α^0
  for (let i = 0; i < degree; i++) {
    // Multiply the current polynomial by (x − α^i) == (x + root) in GF(256).
    for (let j = 0; j < degree; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 2); // next power of the generator element
  }
  return result;
}

function rsEncode(data, degree) {
  const divisor = rsDivisor(degree);
  const result = new Array(degree).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift();
    result.push(0);
    for (let i = 0; i < result.length; i++) result[i] ^= gfMul(divisor[i], factor);
  }
  return result;
}

// ---- Version / capacity tables (EC level L, single block) -----------------
// [ data codewords, ec codewords ] per version 1..5
const VERSIONS = {
  1: { data: 19, ec: 7 },
  2: { data: 34, ec: 10 },
  3: { data: 55, ec: 15 },
  4: { data: 80, ec: 20 },
  5: { data: 108, ec: 26 },
};
const ALIGN_CENTER = { 1: null, 2: 18, 3: 22, 4: 26, 5: 30 };

function chooseVersion(byteLen) {
  for (let v = 1; v <= 5; v++) {
    // 2 codewords of mode+length overhead in byte mode (versions < 10).
    if (byteLen + 2 <= VERSIONS[v].data) return v;
  }
  throw new Error('Data too long for QR versions 1–5');
}

// ---- Bit buffer ------------------------------------------------------------
function buildCodewords(bytes, version) {
  const { data: dataLen } = VERSIONS[version];
  const bits = [];
  const push = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, 8); // char count (versions < 10)
  for (const b of bytes) push(b, 8);
  // Terminator + byte alignment.
  const capacity = dataLen * 8;
  for (let i = 0; i < 4 && bits.length < capacity; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  // Pad bytes.
  const pad = [0xec, 0x11];
  let p = 0;
  while (codewords.length < dataLen) codewords.push(pad[p++ % 2]);
  return codewords;
}

// ---- Matrix construction ---------------------------------------------------
function makeMatrix(version) {
  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(null));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (r, c, val) => {
    modules[r][c] = val;
    reserved[r][c] = true;
  };

  // Finder pattern + separator at a corner.
  const finder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inRing = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const isDark = inRing && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        set(rr, cc, isDark ? 1 : 0);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  // Timing patterns.
  for (let i = 8; i < size - 8; i++) {
    const v = i % 2 === 0 ? 1 : 0;
    if (modules[6][i] === null) set(6, i, v);
    if (modules[i][6] === null) set(i, 6, v);
  }

  // Single alignment pattern (versions 2–5).
  const ac = ALIGN_CENTER[version];
  if (ac !== null) {
    for (let r = -2; r <= 2; r++) {
      for (let c = -2; c <= 2; c++) {
        const isDark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
        set(ac + r, ac + c, isDark ? 1 : 0);
      }
    }
  }

  // Dark module.
  set(size - 8, 8, 1);

  // Reserve format-information areas.
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true;
    reserved[size - 1 - i][8] = true;
  }

  return { modules, reserved, size };
}

function placeData(matrix, codewords) {
  const { modules, reserved, size } = matrix;
  const bits = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1);

  let bitIndex = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--; // skip the vertical timing column
    for (let i = 0; i < size; i++) {
      const row = upward ? size - 1 - i : i;
      for (let c = 0; c < 2; c++) {
        const cc = col - c;
        if (reserved[row][cc]) continue;
        modules[row][cc] = bitIndex < bits.length ? bits[bitIndex] : 0;
        bitIndex++;
      }
    }
    upward = !upward;
  }
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyMask(matrix, maskFn) {
  const { modules, reserved, size } = matrix;
  const out = modules.map((row) => row.slice());
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!reserved[r][c] && maskFn(r, c)) out[r][c] ^= 1;
    }
  }
  return out;
}

function penalty(grid) {
  const size = grid.length;
  let score = 0;
  // Rule 1: runs of 5+ same-colour modules in rows and columns.
  for (let r = 0; r < size; r++) {
    for (let dir = 0; dir < 2; dir++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        const a = dir === 0 ? grid[r][c] : grid[c][r];
        const b = dir === 0 ? grid[r][c - 1] : grid[c - 1][r];
        if (a === b) {
          run++;
        } else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
  }
  // Rule 2: 2x2 blocks of the same colour.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 3: finder-like patterns.
  const pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      for (const [dr, dc] of [[0, 1], [1, 0]]) {
        let m1 = true;
        let m2 = true;
        for (let k = 0; k < 11; k++) {
          const rr = r + dr * k;
          const cc = c + dc * k;
          if (rr >= size || cc >= size) {
            m1 = m2 = false;
            break;
          }
          if (grid[rr][cc] !== pat1[k]) m1 = false;
          if (grid[rr][cc] !== pat2[k]) m2 = false;
        }
        if (m1) score += 40;
        if (m2) score += 40;
      }
    }
  }
  // Rule 4: dark/light balance.
  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark += grid[r][c];
  const ratio = (dark / (size * size)) * 100;
  score += Math.floor(Math.abs(ratio - 50) / 5) * 10;
  return score;
}

// Format info: EC level L (01) + 3-bit mask, BCH(15,5), XOR 0x5412.
function formatBits(mask) {
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  const g = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= g << (i - 10);
  }
  return ((data << 10) | (rem & 0x3ff)) ^ 0b101010000010010;
}

function placeFormat(grid, mask) {
  const size = grid.length;
  const bits = formatBits(mask);
  const get = (i) => (bits >> i) & 1;
  for (let i = 0; i <= 5; i++) grid[8][i] = get(i);
  grid[8][7] = get(6);
  grid[8][8] = get(7);
  grid[7][8] = get(8);
  for (let i = 9; i <= 14; i++) grid[14 - i][8] = get(i);
  for (let i = 0; i <= 7; i++) grid[size - 1 - i][8] = get(i);
  for (let i = 8; i <= 14; i++) grid[8][size - 15 + i] = get(i);
  grid[size - 8][8] = 1; // dark module stays set
}

export function qrMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const { data: dataLen, ec } = VERSIONS[version];
  const dataCw = buildCodewords(bytes, version);
  if (dataCw.length !== dataLen) dataCw.length = dataLen;
  const ecCw = rsEncode(dataCw, ec);
  const all = dataCw.concat(ecCw);

  const matrix = makeMatrix(version);
  placeData(matrix, all);

  let best = null;
  let bestScore = Infinity;
  let bestMask = 0;
  for (let m = 0; m < 8; m++) {
    const grid = applyMask(matrix, MASKS[m]);
    placeFormat(grid, m);
    const score = penalty(grid);
    if (score < bestScore) {
      bestScore = score;
      best = grid;
      bestMask = m;
    }
  }
  void bestMask;
  return best.map((row) => row.map((v) => v === 1));
}

export function qrSvg(text, { size = 180, margin = 4 } = {}) {
  const matrix = qrMatrix(text);
  const n = matrix.length;
  const dim = n + margin * 2;
  const cell = size / dim;
  let rects = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        const x = (c + margin) * cell;
        const y = (r + margin) * cell;
        rects += `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${cell.toFixed(2)}" height="${cell.toFixed(2)}"/>`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

// Exposed for unit tests.
export const __test = { rsDivisor, EXP, LOG };
