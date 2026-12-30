// tools/field-test.mjs — would the app unlock? Checked on every build with the
// snapshots in figures/<id>/tests/ (made with the builders page):
//   test     must unlock its own figure
//   nothere  must not unlock any figure
// Same steps and numbers as the app's matcher (js/matcher.js + js/find.js):
// ORB in the reference photos' match areas, ratio test, RANSAC homography,
// unlock at ≥ UNLOCK inliers spread over ≥ MIN_SPREAD of the match area.
// (The app also needs this twice in a row and uses GPS; one still photo can't show that.)

import fs from 'node:fs';
import path from 'node:path';
import { loadCv, getCv, grayOf } from './auto-areas.mjs';
import { readRecord, snapshotType } from './snapshots.mjs';

const REF_MAX = 640, FRAME_MAX = 480, REF_FEATURES = 400, FRAME_FEATURES = 500, LEVELS = 10;
const RATIO = 0.75, RANSAC_PX = 5, MIN_GOOD = 8;
export const UNLOCK = 15, MIN_SPREAD = 0.25;

function detect(cv, gray, n, poly) {
  const orb = new cv.ORB(n, 1.2, LEVELS), kp = new cv.KeyPointVector(), des = new cv.Mat();
  let mask = new cv.Mat();
  if (poly) {
    mask.delete();
    mask = cv.Mat.zeros(gray.rows, gray.cols, cv.CV_8UC1);
    const flat = []; for (const [x, y] of poly) flat.push(Math.round(x * gray.cols), Math.round(y * gray.rows));
    const p = cv.matFromArray(poly.length, 1, cv.CV_32SC2, flat), mv = new cv.MatVector();
    mv.push_back(p); cv.fillPoly(mask, mv, new cv.Scalar(255)); p.delete(); mv.delete();
  }
  orb.detectAndCompute(gray, mask, kp, des);
  const pts = new Float32Array(kp.size() * 2);
  for (let i = 0; i < kp.size(); i++) { const q = kp.get(i).pt; pts[2 * i] = q.x; pts[2 * i + 1] = q.y; }
  orb.delete(); kp.delete(); mask.delete();
  let box = { x0: 0, y0: 0, x1: gray.cols, y1: gray.rows };
  if (poly) {
    const xs = poly.map((q) => q[0] * gray.cols), ys = poly.map((q) => q[1] * gray.rows);
    box = { x0: Math.max(0, Math.min(...xs)), y0: Math.max(0, Math.min(...ys)), x1: Math.min(gray.cols, Math.max(...xs)), y1: Math.min(gray.rows, Math.max(...ys)) };
  }
  return { pts, des, box };
}
// Same night boost as js/matcher.js (boostIfDark): dark images (mean < 70) get CLAHE.
function boost(cv, g) {
  if (cv.mean(g)[0] >= 70) return g;
  const b = new cv.Mat(), o = new cv.Mat(), c = new cv.CLAHE(2.5, new cv.Size(8, 8));
  cv.GaussianBlur(g, b, new cv.Size(3, 3), 0); c.apply(b, o); c.delete(); b.delete(); g.delete();
  return o;
}
function sane(H) { const h = H.data64F, d = h[0] * h[4] - h[1] * h[3]; return d > 0.05 && d < 20 && Math.abs(h[6]) < 0.005 && Math.abs(h[7]) < 0.005; }

function matchOne(cv, bf, frame, ref) {
  if (!frame.des.rows || !ref.des.rows) return { inliers: 0, spread: 0 };
  const knn = new cv.DMatchVectorVector();
  bf.knnMatch(frame.des, ref.des, knn, 2);
  const src = [], dst = [];
  for (let i = 0; i < knn.size(); i++) {
    const p = knn.get(i);
    if (p.size() === 2) { const a = p.get(0), b = p.get(1); if (a.distance < RATIO * b.distance) { src.push(ref.pts[2 * a.trainIdx], ref.pts[2 * a.trainIdx + 1]); dst.push(frame.pts[2 * a.queryIdx], frame.pts[2 * a.queryIdx + 1]); } }
    p.delete();
  }
  knn.delete();
  if (src.length / 2 < MIN_GOOD) return { inliers: 0, spread: 0 };
  const S = cv.matFromArray(src.length / 2, 1, cv.CV_32FC2, src), D = cv.matFromArray(dst.length / 2, 1, cv.CV_32FC2, dst), M = new cv.Mat();
  const H = cv.findHomography(S, D, cv.RANSAC, RANSAC_PX, M);
  let n = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  if (!H.empty() && sane(H)) for (let i = 0; i < M.rows; i++) if (M.data[i]) {
    n++; const x = src[2 * i], y = src[2 * i + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  S.delete(); D.delete(); M.delete(); H.delete();
  const b = ref.box, bw = Math.max(1, b.x1 - b.x0), bh = Math.max(1, b.y1 - b.y0);
  const spread = n ? Math.min(1, Math.sqrt(Math.min(1, (x1 - x0) / bw) * Math.min(1, (y1 - y0) / bh))) : 0;
  return { inliers: n, spread: Math.round(spread * 100) / 100 };
}

// figures: index.json entries (photos, areas); root: project folder
// → { [id]: [{ file, type, inliers, spread, unlocks, wrong? , ok }] }  (only figures with tests/)
export async function fieldTest(root, figures) {
  const withTests = figures.filter((f) => {
    const d = path.join(root, 'figures', f.id, 'tests');
    return fs.existsSync(d) && fs.readdirSync(d).some((x) => /\.(jpe?g|png)$/i.test(x) && !x.startsWith('.'));
  });
  if (!withTests.length) return {};
  await loadCv();
  const cv = getCv();
  const bf = new cv.BFMatcher(cv.NORM_HAMMING, false);
  const refs = {};
  for (const f of figures.filter((x) => x.photos.length)) {
    refs[f.id] = f.photos.map((ph, i) => {
      try { const g = boost(cv, grayOf(path.join(root, ph), REF_MAX)); const r = detect(cv, g, REF_FEATURES, f.areas && f.areas[i]); g.delete(); return r; }
      catch { return null; }
    }).filter(Boolean);
  }
  const best = (frame, id) => (refs[id] || []).reduce((a, r) => { const m = matchOne(cv, bf, frame, r); return m.inliers > a.inliers ? m : a; }, { inliers: 0, spread: 0 });
  const unlocks = (m) => m.inliers >= UNLOCK && m.spread >= MIN_SPREAD;
  const out = {};
  for (const f of withTests) {
    const dir = path.join(root, 'figures', f.id, 'tests');
    out[f.id] = [];
    for (const name of fs.readdirSync(dir).filter((x) => /\.(jpe?g|png)$/i.test(x) && !x.startsWith('.')).sort()) {
      const file = path.join(dir, name);
      const type = snapshotType(file, readRecord(file));
      let frame;
      try { const g = boost(cv, grayOf(file, FRAME_MAX)); frame = detect(cv, g, FRAME_FEATURES, null); g.delete(); }
      catch (e) { out[f.id].push({ file: name, type, error: e.message }); continue; }
      if (type === 'nothere') {
        // must not unlock ANY figure (the app would also accept a neighbouring figure)
        let worst = { id: null, inliers: 0, spread: 0 };
        for (const id of Object.keys(refs)) { const m = best(frame, id); if (m.inliers > worst.inliers) worst = { id, ...m }; }
        out[f.id].push({ file: name, type, ...worst, unlocks: unlocks(worst), ok: !unlocks(worst) });
      } else {
        const m = best(frame, f.id);
        out[f.id].push({ file: name, type, ...m, unlocks: unlocks(m), ok: unlocks(m) });
      }
      frame.des.delete();
    }
  }
  for (const id of Object.keys(refs)) for (const r of refs[id]) r.des.delete();
  bf.delete();
  return out;
}
