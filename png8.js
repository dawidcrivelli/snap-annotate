/* PNG8-BEGIN: palette quantizer + indexed PNG encoder (no deps; zlib via CompressionStream) */
const ALPHA_CUTOFF = 128;    // alpha below → fully transparent (1-bit alpha via tRNS)
const HIST_BITS = 5;         // per-channel precision of the median-cut histogram
const CACHE_BITS = 6;        // per-channel precision of the nearest-color cache
const KMEANS_ITERS = 5;      // palette refinement passes after median cut
const DITHER = { NONE: 'none', FLOYD_STEINBERG: 'fs' };
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const PNG_COLOR_INDEXED = 3;

// Perceptually weighted squared RGB distance → index of closest palette color
function nearest(pal, r, g, b) {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < pal.length; i++) {
    const c = pal[i], d = 2 * (r - c[0]) ** 2 + 4 * (g - c[1]) ** 2 + 3 * (b - c[2]) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

// Map of opaque RGB → index if the image fits in `limit` colors (lossless path), else null
function exactColors(px, limit) {
  const seen = new Map();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < ALPHA_CUTOFF) continue;
    const k = px[i] << 16 | px[i + 1] << 8 | px[i + 2];
    if (!seen.has(k)) {
      if (seen.size === limit) return null;
      seen.set(k, seen.size);
    }
  }
  return seen;
}

// Median cut on a 15-bit histogram (split busiest × widest box at weighted median), then k-means refine
function medianCut(px, k) {
  const shift = 8 - HIST_BITS, size = 1 << 3 * HIST_BITS;
  const cnt = new Uint32Array(size), sum = new Float64Array(size * 3);
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < ALPHA_CUTOFF) continue;
    const h = (px[i] >> shift) << 2 * HIST_BITS | (px[i + 1] >> shift) << HIST_BITS | px[i + 2] >> shift;
    cnt[h]++; sum[h * 3] += px[i]; sum[h * 3 + 1] += px[i + 1]; sum[h * 3 + 2] += px[i + 2];
  }
  const bins = [];
  cnt.forEach((c, h) => c && bins.push([sum[h * 3] / c, sum[h * 3 + 1] / c, sum[h * 3 + 2] / c, c]));

  const box = list => {
    const lo = [255, 255, 255], hi = [0, 0, 0];
    let n = 0;
    for (const p of list) {
      n += p[3];
      for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], p[c]); hi[c] = Math.max(hi[c], p[c]); }
    }
    const axis = [0, 1, 2].reduce((a, c) => hi[c] - lo[c] > hi[a] - lo[a] ? c : a, 0);
    return { list, axis, score: list.length > 1 ? n * (hi[axis] - lo[axis]) : 0 };
  };
  const mean = list => {
    const a = [0, 0, 0, 0];
    for (const p of list) { a[0] += p[0] * p[3]; a[1] += p[1] * p[3]; a[2] += p[2] * p[3]; a[3] += p[3]; }
    return [a[0] / a[3], a[1] / a[3], a[2] / a[3]];
  };

  const boxes = [box(bins)];
  while (boxes.length < k) {
    const b = boxes.reduce((a, c) => c.score > a.score ? c : a);
    if (!b.score) break;
    b.list.sort((p, q) => p[b.axis] - q[b.axis]);
    let half = b.list.reduce((s, p) => s + p[3], 0) / 2, cut = 0;
    while (cut < b.list.length - 2 && (half -= b.list[cut][3]) > 0) cut++;
    boxes.splice(boxes.indexOf(b), 1, box(b.list.slice(0, cut + 1)), box(b.list.slice(cut + 1)));
  }

  let pal = boxes.map(b => mean(b.list));
  for (let it = 0; it < KMEANS_ITERS; it++) {
    const groups = pal.map(() => []);
    for (const p of bins) groups[nearest(pal, p[0], p[1], p[2])].push(p);
    pal = groups.map((g, i) => g.length ? mean(g) : pal[i]);
  }
  return pal.map(c => c.map(Math.round));
}

// RGBA pixels → { idx, palette (RGB bytes), transparent (index 0), lossless }
function quantize(px, width, maxColors, dither) {
  let transparent = false, partialAlpha = false;
  for (let i = 3; i < px.length; i += 4) {
    transparent ||= px[i] < ALPHA_CUTOFF;
    partialAlpha ||= px[i] > 0 && px[i] < 255;
  }
  const base = transparent ? 1 : 0;   // index 0 reserved for transparency
  const exact = exactColors(px, maxColors - base);
  const pal = exact ? [...exact.keys()].map(k => [k >> 16, k >> 8 & 255, k & 255]) : medianCut(px, maxColors - base);

  const cs = 8 - CACHE_BITS, cache = new Int16Array(1 << 3 * CACHE_BITS).fill(-1);
  const lookup = exact
    ? (r, g, b) => exact.get(r << 16 | g << 8 | b)
    : (r, g, b) => {
      const k = (r >> cs) << 2 * CACHE_BITS | (g >> cs) << CACHE_BITS | b >> cs;
      return cache[k] >= 0 ? cache[k] : (cache[k] = nearest(pal, r, g, b));
    };

  // Floyd–Steinberg error diffusion over two row buffers (padded by 1 px each side)
  const diffuse = dither === DITHER.FLOYD_STEINBERG && !exact;
  const clamp = v => v < 0 ? 0 : v > 255 ? 255 : v | 0;
  const spread = (buf, j, dr, dg, db, w) => { buf[j] += dr * w; buf[j + 1] += dg * w; buf[j + 2] += db * w; };
  const n = px.length / 4, idx = new Uint8Array(n);
  let cur = new Float32Array((width + 2) * 3), next = new Float32Array((width + 2) * 3);
  for (let i = 0; i < n; i++) {
    const x = i % width, o = i * 4, e = (x + 1) * 3;
    if (px[o + 3] >= ALPHA_CUTOFF) {
      const r = clamp(px[o] + cur[e]), g = clamp(px[o + 1] + cur[e + 1]), b = clamp(px[o + 2] + cur[e + 2]);
      const p = lookup(r, g, b);
      idx[i] = p + base;
      if (diffuse) {
        const c = pal[p], dr = r - c[0], dg = g - c[1], db = b - c[2];
        spread(cur, e + 3, dr, dg, db, 7 / 16);
        spread(next, e - 3, dr, dg, db, 3 / 16);
        spread(next, e, dr, dg, db, 5 / 16);
        spread(next, e + 3, dr, dg, db, 1 / 16);
      }
    }
    if (x === width - 1) { [cur, next] = [next, cur]; next.fill(0); }
  }

  const palette = new Uint8Array((pal.length + base) * 3);
  palette.set(pal.flat(), base * 3);
  return { idx, palette, transparent, lossless: !!exact && !partialAlpha };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1;
  return n >>> 0;
});
const crc32 = bytes => {
  let c = ~0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ c >>> 8;
  return ~c >>> 0;
};
function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set([...type].map(ch => ch.charCodeAt(0)), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// Indexed PNG at the smallest bit depth that fits the palette; filter 0 (best for palettes)
async function encodePng8({ idx, palette, transparent }, w, h) {
  const colors = palette.length / 3;
  const depth = colors <= 2 ? 1 : colors <= 4 ? 2 : colors <= 16 ? 4 : 8;
  const stride = Math.ceil(w * depth / 8) + 1;
  const raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bit = x * depth;
      raw[y * stride + 1 + (bit >> 3)] |= idx[y * w + x] << (8 - depth - (bit & 7));
    }
  }
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = depth; ihdr[9] = PNG_COLOR_INDEXED;
  const zlib = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const chunks = [pngChunk('IHDR', ihdr), pngChunk('PLTE', palette)];
  if (transparent) chunks.push(pngChunk('tRNS', new Uint8Array([0])));
  chunks.push(pngChunk('IDAT', zlib), pngChunk('IEND', new Uint8Array()));
  return { blob: new Blob([new Uint8Array(PNG_SIGNATURE), ...chunks], { type: 'image/png' }), depth };
}
// Shared entry: quantize + encode one RGBA frame
async function encodeJob({ px, w, h, colors, dither }) {
  const q = quantize(px, w, colors, dither);
  const { blob, depth } = await encodePng8(q, w, h);
  return { blob, depth, colors: q.palette.length / 3, lossless: q.lossless };
}

// Loaded as a Worker: encode off the main thread
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async ({ data }) => self.postMessage(await encodeJob(data));
}
/* PNG8-END */
