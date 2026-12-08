// tools/auto-areas.mjs — finds the match area of every reference photo automatically.
//
// Idea: the photos of one figure all show the same spot. Feature points that
// can be matched (with a geometry check, like the camera matcher does) across
// several photos belong to the fixed scene — the object and the façades around
// it. Points on people, cars, sky, moving trees or lighting effects do not
// repeat and drop out. The area per photo is the outline around the points that
// survive, a little enlarged.
//
// Called by tools/build.mjs; writes figures/<id>/photos/auto-areas.json:
//   { "_meta": { sig, version, … }, "<photo name>": [[x, y], …], … }
// Points are fractions (0..1) of the photo's width / height, same as areas.json.
// A hand-drawn area for a photo (in <id>-areas.json / areas.json) still wins.
//
// Needs at least MIN_PHOTOS photos per figure. Results are cached: the file is
// only recomputed when the photos change (_meta.sig).

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');

export const VERSION = 2;
export const FILE = 'auto-areas.json';
const MIN_PHOTOS = 3;
const MAX_SIDE = 640;       // same scale as the camera matcher's reference photos
const FEATURES = 1500;      // more than the matcher uses — we want to see the whole scene
const LEVELS = 8;
const RATIO = 0.8;          // Lowe ratio test
const RANSAC_PX = 6;
const MIN_GOOD = 12;
const MIN_POINTS = 20;      // fewer consistent points in a photo → no auto area for it
const NEIGHBOURS = 3;       // a kept point needs this many kept points nearby…
const NEAR = 0.08;          // …within this share of the photo diagonal
const MARGIN = 0.04;        // outline is pushed out by this share of the diagonal
const WEAK = 0.6;           // an area smaller than this share of the figure's median is "weak":
                            // it gets the area of its best-matching strong photo projected on top

// ---------- OpenCV (WebAssembly, initialises asynchronously) ----------
export const getCv = () => CV;   // after loadCv()
// The module object is a "thenable": never await it or resolve a promise with it.
let CV = null;
export function loadCv() {
  if (CV) return Promise.resolve();
  const cv = require('@techstark/opencv-js');
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const poll = setInterval(() => {
      if (cv.Mat && cv.ORB && cv.findHomography) { clearInterval(poll); CV = cv; resolve(); }
      else if (Date.now() - t0 > 60000) { clearInterval(poll); reject(new Error('OpenCV did not initialise')); }
    }, 20);
  });
}

function decode(file) {
  const buf = fs.readFileSync(file);
  const e = path.extname(file).toLowerCase();
  if (e === '.jpg' || e === '.jpeg') return jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
  if (e === '.png') return PNG.sync.read(buf);
  throw new Error('unsupported format ' + e);
}

export function grayOf(file, maxSide = MAX_SIDE) {
  const cv = CV;
  const { width, height, data } = decode(file);
  const rgba = cv.matFromImageData({ data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width, height });
  const gray = new cv.Mat();
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  rgba.delete();
  const k = Math.min(1, maxSide / Math.max(width, height));
  if (k < 1) {
    const small = new cv.Mat();
    cv.resize(gray, small, new cv.Size(Math.round(width * k), Math.round(height * k)), 0, 0, cv.INTER_AREA);
    gray.delete();
    return small;
  }
  return gray;
}

function detect(gray) {
  const cv = CV;
  const orb = new cv.ORB(FEATURES, 1.2, LEVELS);
  const kp = new cv.KeyPointVector();
  const des = new cv.Mat();
  const none = new cv.Mat();
  orb.detectAndCompute(gray, none, kp, des);
  const pts = new Float32Array(kp.size() * 2);
  for (let i = 0; i < kp.size(); i++) { const p = kp.get(i).pt; pts[2 * i] = p.x; pts[2 * i + 1] = p.y; }
  orb.delete(); kp.delete(); none.delete();
  return { pts, des, n: kp.size ? pts.length / 2 : 0, w: gray.cols, h: gray.rows };
}

function saneHomography(H) {
  const h = H.data64F;
  const det = h[0] * h[4] - h[1] * h[3];
  return det > 0.05 && det < 20 && Math.abs(h[6]) < 0.005 && Math.abs(h[7]) < 0.005;
}

// Inlier pairs (index in a, index in b) of a geometry-checked match a → b.
function pairInliers(matcher, a, b) {
  const cv = CV;
  if (!a.des.rows || !b.des.rows) return [];
  const knn = new cv.DMatchVectorVector();
  matcher.knnMatch(a.des, b.des, knn, 2);
  const ia = [], ib = [], src = [], dst = [];
  for (let i = 0; i < knn.size(); i++) {
    const p = knn.get(i);
    if (p.size() === 2) {
      const m = p.get(0), m2 = p.get(1);
      if (m.distance < RATIO * m2.distance) {
        ia.push(m.queryIdx); ib.push(m.trainIdx);
        src.push(a.pts[2 * m.queryIdx], a.pts[2 * m.queryIdx + 1]);
        dst.push(b.pts[2 * m.trainIdx], b.pts[2 * m.trainIdx + 1]);
      }
    }
    p.delete();
  }
  knn.delete();
  if (ia.length < MIN_GOOD) return Object.assign([], { H: null });
  const s = cv.matFromArray(ia.length, 1, cv.CV_32FC2, src);
  const d = cv.matFromArray(ia.length, 1, cv.CV_32FC2, dst);
  const mask = new cv.Mat();
  const H = cv.findHomography(s, d, cv.RANSAC, RANSAC_PX, mask);
  const out = [];
  let Hm = null;
  if (!H.empty() && saneHomography(H)) {
    for (let i = 0; i < mask.rows; i++) if (mask.data[i]) out.push([ia[i], ib[i]]);
    Hm = Array.from(H.data64F);
  }
  s.delete(); d.delete(); mask.delete(); H.delete();
  out.H = Hm;
  return out.length >= MIN_GOOD / 2 ? out : [];
}

// Andrew's monotone chain → convex hull, counter-clockwise
function hull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function polyArea(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length]; s += x1 * y2 - x2 * y1; }
  return Math.abs(s) / 2;
}

// Signature of the inputs, so unchanged photos are not recomputed.
export function signature(files) {
  return 'v' + VERSION + ':' + files.map((f) => { const s = fs.statSync(f); return `${path.basename(f)}|${s.size}|${Math.round(s.mtimeMs)}`; }).join(';');
}

// files: absolute paths of the figure's photos (the same list as index.json, in order)
// → { areas: { name: poly }, stats: { name: { points, cover } }, skipped: reason|null }
export async function computeAutoAreas(files) {
  if (files.length < MIN_PHOTOS) return { areas: {}, stats: {}, skipped: `needs ${MIN_PHOTOS}+ photos` };
  await loadCv();
  const cv = CV;
  const imgs = [];
  for (const f of files) {
    try { const g = grayOf(f); imgs.push({ file: f, ...detect(g) }); g.delete(); }
    catch (e) { imgs.push({ file: f, pts: new Float32Array(0), des: new cv.Mat(), w: 1, h: 1, err: e.message }); }
  }
  const N = imgs.length;
  // support[i][k] = in how many OTHER photos keypoint k of photo i is a geometry-checked match
  const support = imgs.map((im) => new Uint16Array(im.pts.length / 2));
  const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
  // links[i] = [{ j, n, H }] : H maps photo j's pixels onto photo i (n = inliers)
  const links = imgs.map(() => []);
  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      // both directions, so a point counts once per partner photo
      const ab = pairInliers(matcher, imgs[i], imgs[j]);
      const ba = pairInliers(matcher, imgs[j], imgs[i]);
      const si = new Set(ab.map((q) => q[0]).concat(ba.map((q) => q[1])));
      const sj = new Set(ab.map((q) => q[1]).concat(ba.map((q) => q[0])));
      if (ba.length && ba.H) links[i].push({ j, n: ba.length, H: ba.H });
      if (ab.length && ab.H) links[j].push({ j: i, n: ab.length, H: ab.H });
      for (const k of si) support[i][k]++;
      for (const k of sj) support[j][k]++;
    }
  }
  matcher.delete();
  // with many photos, demand more partners (also keeps near-duplicate photos from carrying noise)
  const minSupport = Math.max(1, Math.min(3, Math.floor((N - 1) / 3)));

  const areas = {}, stats = {};
  const px = [];   // per photo: outline in pixels (or null)
  const toFrac = (im, poly) => poly.map(([x, y]) => [Math.round(Math.min(1, Math.max(0, x / im.w)) * 1000) / 1000, Math.round(Math.min(1, Math.max(0, y / im.h)) * 1000) / 1000]);
  const grow = (im, h) => {
    const diag = Math.hypot(im.w, im.h), m = MARGIN * diag;
    const cx = h.reduce((s, p) => s + p[0], 0) / h.length, cy = h.reduce((s, p) => s + p[1], 0) / h.length;
    return h.map(([x, y]) => { const dx = x - cx, dy = y - cy, len = Math.hypot(dx, dy) || 1; return [x + dx / len * m, y + dy / len * m]; });
  };
  for (let i = 0; i < N; i++) {
    const im = imgs[i];
    const name = path.parse(im.file).name;
    const diag = Math.hypot(im.w, im.h);
    let kept = [];
    for (let k = 0; k < support[i].length; k++) if (support[i][k] >= minSupport) kept.push([im.pts[2 * k], im.pts[2 * k + 1]]);
    // drop isolated points (a lone chance match far away would blow up the outline)
    const r2 = (NEAR * diag) ** 2;
    kept = kept.filter((p, a) => { let c = 0; for (let b = 0; b < kept.length && c < NEIGHBOURS; b++) if (b !== a && (kept[b][0] - p[0]) ** 2 + (kept[b][1] - p[1]) ** 2 < r2) c++; return c >= NEIGHBOURS; });
    im.des.delete();
    im.kept = kept;
    px[i] = kept.length >= MIN_POINTS ? grow(im, hull(kept)) : null;
    im.cover = px[i] ? polyArea(toFrac(im, px[i])) : 0;
    stats[name] = { points: kept.length, cover: Math.round(im.cover * 100) };
    if (!px[i]) stats[name].note = im.err || 'too few repeating points';
  }
  // weak photos (fog, night, other angle): project the best-linked strong photo's outline onto them
  const covers = imgs.map((im) => im.cover).filter((c) => c > 0).sort((a, b) => a - b);
  const median = covers.length ? covers[Math.floor(covers.length / 2)] : 0;
  const strong = imgs.map((im) => im.cover >= WEAK * median && im.cover > 0);
  for (let i = 0; i < N; i++) {
    if (strong[i]) continue;
    const im = imgs[i];
    const best = links[i].filter((l) => strong[l.j]).sort((a, b) => b.n - a.n)[0];
    if (!best || best.n < MIN_GOOD) continue;
    const H = best.H;
    const proj = px[best.j].map(([x, y]) => { const w = H[6] * x + H[7] * y + H[8]; return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w]; })
      .map(([x, y]) => [Math.min(im.w, Math.max(0, x)), Math.min(im.h, Math.max(0, y))]);
    px[i] = hull(proj.concat(px[i] || [], im.kept));
    const name = path.parse(im.file).name;
    im.cover = polyArea(toFrac(im, px[i]));
    stats[name] = { ...stats[name], cover: Math.round(im.cover * 100), from: path.parse(imgs[best.j].file).name };
    delete stats[name].note;
  }
  for (let i = 0; i < N; i++) if (px[i]) areas[path.parse(imgs[i].file).name] = toFrac(imgs[i], px[i]);
  return { areas, stats, skipped: null };
}

// Reads the cached file, recomputes if the photos changed. → { areas, stats, cached, skipped }
export async function autoAreasFor(photoDir, files) {
  const out = path.join(photoDir, FILE);
  const sig = signature(files);
  if (fs.existsSync(out)) {
    try {
      const old = JSON.parse(fs.readFileSync(out, 'utf8'));
      if (old._meta && old._meta.sig === sig) { const { _meta, ...areas } = old; return { areas, stats: _meta.stats || {}, cached: true, skipped: null }; }
    } catch { /* recompute */ }
  }
  const r = await computeAutoAreas(files);
  if (r.skipped) return { ...r, cached: false };
  fs.writeFileSync(out, JSON.stringify({ _meta: { version: VERSION, sig, made: new Date().toISOString(), stats: r.stats }, ...r.areas }, null, 1)
    .replace(/\[\n\s+([\d.]+),\n\s+([\d.]+)\n\s+\]/g, '[$1, $2]') + '\n');
  return { ...r, cached: false };
}
