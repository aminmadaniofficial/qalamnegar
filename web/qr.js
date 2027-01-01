/*
 * Minimal zero-dependency ISO/IEC 18004 QR Code Generator (Byte mode, ECC Level M, Versions 1..6).
 * Renders crisp scannable QR codes onto any HTMLCanvasElement (works 100% offline / LAN).
 */

(() => {
  "use strict";

  // GF(256) tables (poly 0x11d)
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(ecCount) {
    let poly = [1];
    for (let i = 0; i < ecCount; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      for (let j = 0; j < ecCount - 1; j++) rem[j] = rem[j + 1];
      rem[ecCount - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecCount; j++) rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return rem;
  }

  // Version specs for ECC Level M: [version, size, totalDataBytes, ecPerBlock, blocks, alignPositions]
  const VERSIONS = [
    { v: 1, size: 21, data: 16, ec: 10, blocks: 1, align: [] },
    { v: 2, size: 25, data: 28, ec: 16, blocks: 1, align: [6, 18] },
    { v: 3, size: 29, data: 44, ec: 26, blocks: 1, align: [6, 22] },
    { v: 4, size: 33, data: 64, ec: 18, blocks: 2, align: [6, 26] },
    { v: 5, size: 37, data: 86, ec: 24, blocks: 2, align: [6, 30] },
    { v: 6, size: 41, data: 108, ec: 16, blocks: 4, align: [6, 34] },
  ];

  function encodeQR(text) {
    const bytes = new TextEncoder().encode(text);
    const spec = VERSIONS.find((s) => bytes.length + 2 <= s.data) || VERSIONS[VERSIONS.length - 1];
    const payload = bytes.slice(0, spec.data - 2);

    // Bit buffer: 0100 (Byte mode) + 8-bit length + bytes + terminator + padding
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(payload.length, 8);
    for (const b of payload) pushBits(b, 8);
    const maxBits = spec.data * 8;
    pushBits(0, Math.min(4, maxBits - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);
    const padBytes = [0xec, 0x11];
    let pi = 0;
    while (bits.length < maxBits) {
      pushBits(padBytes[pi % 2], 8);
      pi++;
    }

    const dataCodewords = new Uint8Array(spec.data);
    for (let i = 0; i < spec.data; i++) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
      dataCodewords[i] = b;
    }

    // Split into blocks & interleave (all V1..V6 Level M have equal block sizes!)
    const blkSize = spec.data / spec.blocks;
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < spec.blocks; b++) {
      const slice = dataCodewords.slice(b * blkSize, (b + 1) * blkSize);
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ec));
    }

    const stream = [];
    for (let i = 0; i < blkSize; i++) for (let b = 0; b < spec.blocks; b++) stream.push(dataBlocks[b][i]);
    for (let i = 0; i < spec.ec; i++) for (let b = 0; b < spec.blocks; b++) stream.push(ecBlocks[b][i]);

    const N = spec.size;
    const mat = Array.from({ length: N }, () => new Int8Array(N).fill(-1));
    const isFunc = Array.from({ length: N }, () => new Uint8Array(N));

    const setFunc = (r, c, v) => {
      if (r >= 0 && r < N && c >= 0 && c < N) {
        mat[r][c] = v ? 1 : 0;
        isFunc[r][c] = 1;
      }
    };

    // Finder patterns + separators
    const placeFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || r >= N || c < 0 || c >= N) continue;
          const on =
            (dr >= 0 && dr <= 6 && (dc === 0 || dc === 6)) ||
            (dc >= 0 && dc <= 6 && (dr === 0 || dr === 6)) ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
          setFunc(r, c, on);
        }
      }
    };
    placeFinder(0, 0);
    placeFinder(0, N - 7);
    placeFinder(N - 7, 0);

    // Alignment patterns
    for (const r of spec.align) {
      for (const c of spec.align) {
        if (isFunc[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const on = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(r + dr, c + dc, on);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < N - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Reserve format info + dark module
    for (let i = 0; i <= 8; i++) {
      if (!isFunc[8][i]) setFunc(8, i, 0);
      if (!isFunc[i][8]) setFunc(i, 8, 0);
    }
    for (let i = N - 8; i < N; i++) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
    setFunc(N - 8, 8, 1);

    // Place data bits in zigzag columns
    let bitIdx = 0;
    const totalStreamBits = stream.length * 8;
    for (let right = N - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = ((N - 1 - right) >> 1) % 2 === 0;
      for (let step = 0; step < N; step++) {
        const r = upward ? N - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (isFunc[r][c]) continue;
          let bit = 0;
          if (bitIdx < totalStreamBits) {
            bit = (stream[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          // Apply mask 0: (r + c) % 2 === 0
          mat[r][c] = bit ^ (((r + c) & 1) === 0 ? 1 : 0);
        }
      }
    }

    // Format info for ECC Level M (00) + Mask 0 (000) -> 5-bit data = 00000
    // BCH(15,5) of 00000 is 0, XOR with mask 101010000010010 = 0x5412
    const fmtBits = 0x5412;
    const fBit = (i) => (fmtBits >>> i) & 1;
    // Around top-left
    const tlCoords = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (let i = 0; i < 15; i++) {
      const [r, c] = tlCoords[i];
      mat[r][c] = fBit(14 - i);
    }
    // Split bottom-left (bits 14..8) & top-right (bits 7..0) per ISO/IEC 18004
    for (let i = 0; i < 7; i++) mat[N - 1 - i][8] = fBit(14 - i);
    for (let i = 0; i < 8; i++) mat[8][N - 8 + i] = fBit(7 - i);

    return { size: N, mat };
  }

  function drawQRToCanvas(canvas, text, opts = {}) {
    const { size = 168, fg = "#1d1d1f", bg = "#ffffff", quiet = 3 } = opts;
    const qr = encodeQR(text);
    const total = qr.size + quiet * 2;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);

    const cell = size / total;
    ctx.fillStyle = fg;
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.mat[r][c]) {
          ctx.fillRect(
            Math.floor((c + quiet) * cell),
            Math.floor((r + quiet) * cell),
            Math.ceil(cell),
            Math.ceil(cell)
          );
        }
      }
    }
    return qr;
  }

  window.QalamQR = { encodeQR, drawQRToCanvas };
})();
