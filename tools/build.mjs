#!/usr/bin/env node
// tools/build.mjs — scans figures/ and writes figures/index.json.
//
// Run:  node tools/build.mjs      (push.sh runs this automatically)
//
// Per figure folder (figures/<id>/) it looks for:
//   - the drawing   : the image file at the top of the folder (svg/png/jpg/webp/heic)
//   - the audio     : the audio file at the top of the folder (mp3/m4a/aac/wav/ogg)
//   - the photos    : every image inside photos/
//   - match areas   : where in each photo the camera matcher looks. Found automatically
//                     (tools/auto-areas.mjs → photos/auto-areas.json, cached) from the
//                     feature points that repeat across the figure's photos (3+ photos).
//                     photos/<id>-areas.json (or areas.json), drawn with tools/area.html,
//                     overrides it per photo. Order per photo: hand-drawn for that photo >
//                     automatic > hand-drawn "default" > whole photo.
//                     meta.json "autoArea": false switches the automatic part off.
//   - the animation : numbered frames inside animation/ (01.png, 02.png, …),
//                     played like a gif while the audio plays; 01 = the drawing
//   - meta.json     : optional — title, subtitle, location {name, lat, lng}, order, fps, scale,
//                     hint ("Feel stuck?" text), about ("About this spot" text, shown after unlock),
//                     question {q, a: [answers]} (spot question for "Can't unlock?"; answers are
//                     stored only as hashes), kiez (name of the neighbourhood), bonus (true = the
//                     kiez's reward figure, unlocked when all other figures of the kiez are found)
//                     location and scale are filled in automatically from builders-page
//                     snapshots when missing (never overwritten; differences are reported)
//   - tests/        : builders-page snapshots of type Test / Not here — not used for matching;
//                     every build checks them (tools/field-test.mjs) and prints the result,
//                     also saved to figures/field-test.json
//
// Before that, inbox/ is emptied: snapshots (<figure>--<type>--<date>.jpg) go to
// figures/<figure>/photos/ (Reference) or figures/<figure>/tests/ (Test, Not here).
//
// Photos are shrunk to small JPGs in photos/_web/ (the matcher only needs
// ~224px; full phone photos would make the page download tens of MB at the
// spot). HEIC files are converted the same way. Uses macOS `sips`, or
// ImageMagick if present; without either, originals are used as-is and HEIC
// files are skipped with a warning.
//
// Folders starting with "_" or "." are ignored (use e.g. _template/).

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unpackInbox, sortInbox, readRecord, snapshotType, suggestMeta, metres } from './snapshots.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIG_DIR = path.join(ROOT, 'figures');
const WEB_MAX = 640;

const IMG = ['.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.heic'];
const AUD = ['.mp3', '.m4a', '.aac', '.wav', '.ogg'];
const RASTER_NEEDS_CONVERT = ['.heic'];

const ext = (f) => path.extname(f).toLowerCase();
const visible = (f) => !f.startsWith('.') && !f.startsWith('_');
const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');
const warn = (id, msg) => console.warn(`  ! ${id}: ${msg}`);

function which(cmd) {
  try { execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch { return false; }
}
const CONVERTER = which('sips') ? 'sips' : which('magick') ? 'magick' : which('convert') ? 'convert' : null;

function toWebJpg(src, dest) {
  if (!CONVERTER) return false;
  try {
    if (fs.existsSync(dest) && fs.statSync(dest).mtimeMs >= fs.statSync(src).mtimeMs) return true;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (CONVERTER === 'sips') {
      execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', String(WEB_MAX), src, '--out', dest], { stdio: 'ignore' });
    } else {
      execFileSync(CONVERTER, [src, '-auto-orient', '-resize', `${WEB_MAX}x${WEB_MAX}>`, '-quality', '80', dest], { stdio: 'ignore' });
    }
    return fs.existsSync(dest);
  } catch {
    return false;
  }
}

// Automatic match areas need OpenCV + image decoders (tools/node_modules, not pushed).
// Installed on first use; without them the build still works, just without auto areas.
const toolMods = {};
let installTried = false;
async function loadTool(file, what) {
  if (file in toolMods) return toolMods[file];
  const load = () => import(pathToFileURL(path.join(ROOT, 'tools', file)).href);
  try { toolMods[file] = await load(); }
  catch {
    try {
      if (installTried) throw new Error('helpers missing');
      installTried = true;
      console.log('  … installing the build helpers (one time, needs internet)');
      execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent'], { cwd: path.join(ROOT, 'tools'), stdio: 'inherit' });
      toolMods[file] = await load();
    } catch (e) {
      console.warn(`  ! ${what} skipped (${e.message.split('\n')[0]}) — run "npm install" in tools/ once`);
      toolMods[file] = null;
    }
  }
  return toolMods[file];
}
const autoAreasModule = () => loadTool('auto-areas.mjs', 'automatic match areas');

// location from builders-page snapshots (Reference + Test) only where meta.json has none;
// scale from the snapshots always (overwrites meta.json)
function fillMetaFromSnapshots(id, dir, meta) {
  const files = [];
  for (const sub of ['photos', 'tests']) {
    const d = path.join(dir, sub);
    if (fs.existsSync(d)) for (const f of fs.readdirSync(d)) if (/\.jpe?g$/i.test(f) && !f.startsWith('.')) files.push(path.join(d, f));
  }
  const recs = files.map((f) => [f, readRecord(f)]).filter(([f, r]) => r && snapshotType(f, r) !== 'nothere').map(([, r]) => r);
  if (!recs.length) return meta;
  const sug = suggestMeta(recs);
  const next = { ...meta };
  const notes = [];
  const loc = meta.location || {};
  if (sug.location) {
    if (typeof loc.lat !== 'number' || typeof loc.lng !== 'number') {
      next.location = { name: loc.name || 'Berlin', lat: sug.location.lat, lng: sug.location.lng };
      notes.push(`location set from snapshots (${sug.location.lat}, ${sug.location.lng}, GPS ±${sug.location.acc} m)`);
    } else {
      const d = metres(loc, sug.location);
      if (d > 30) warn(id, `snapshots were taken ${Math.round(d)} m from the location in meta.json (${sug.location.lat}, ${sug.location.lng}) — check it`);
    }
  }
  if (sug.scale) {
    // the snapshot size always wins (decision Dec 2026): it is what was lined up on site
    if (typeof meta.scale !== 'number') { next.scale = sug.scale; notes.push(`scale set from snapshots (${sug.scale})`); }
    else if (Math.abs(sug.scale - meta.scale) > 0.005) { next.scale = sug.scale; notes.push(`scale ${meta.scale} → ${sug.scale} (from snapshots)`); }
  }
  if (notes.length) {
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(next, null, 2) + '\n');
    for (const n of notes) console.log(`  + ${id}: ${n} → meta.json`);
  }
  return next;
}

function titleFromId(id) {
  return id.split(/[-_ ]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

function pickOne(files, preferredNames, id, kind) {
  if (files.length === 0) return null;
  const pref = files.find((f) => preferredNames.includes(path.parse(f).name.toLowerCase()));
  if (pref) return pref;
  if (files.length > 1) warn(id, `several ${kind} files found, using "${files[0]}" (name one "${preferredNames[0]}.*" to choose)`);
  return files[0];
}

async function buildFigure(id) {
  const dir = path.join(FIG_DIR, id);
  const top = fs.readdirSync(dir).filter(visible).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();

  let meta = {};
  if (fs.existsSync(path.join(dir, 'meta.json'))) {
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); }
    catch (e) { warn(id, `meta.json is not valid JSON (${e.message}) — ignoring it`); }
  }
  meta = fillMetaFromSnapshots(id, dir, meta);

  // Files in a subfolder (drawing/, audio/) win; files at the top level still work.
  const sub = (name) => {
    const d = path.join(dir, name);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).filter(visible).filter((f) => fs.statSync(path.join(d, f)).isFile()).sort().map((f) => `${name}/${f}`);
  };
  const drawingCandidates = [...sub('drawing'), ...top].filter((f) => IMG.includes(ext(f)));
  const audioCandidates = [...sub('audio'), ...top].filter((f) => AUD.includes(ext(f)));

  // Drawing
  let drawingFile = pickOne(drawingCandidates, ['drawing', 'cartoon', 'figure'], id, 'image');
  let drawing = null;
  if (drawingFile) {
    const abs = path.join(dir, drawingFile);
    if (RASTER_NEEDS_CONVERT.includes(ext(drawingFile))) {
      const dest = path.join(dir, '_web', 'drawing.jpg');
      if (toWebJpg(abs, dest)) drawing = rel(dest);
      else warn(id, `drawing is HEIC and could not be converted — export it as PNG`);
    } else {
      drawing = rel(abs);
    }
  } else {
    warn(id, 'no drawing yet (put the cartoon image in drawing/)');
  }

  // Audio
  const audioFile = pickOne(audioCandidates, ['audio', 'speech'], id, 'audio');
  const audio = audioFile ? rel(path.join(dir, audioFile)) : null;
  if (!audio) warn(id, 'no audio yet (put the mp3/m4a in audio/)');

  // Photos
  const photoDir = path.join(dir, 'photos');
  const photos = [];
  if (fs.existsSync(photoDir)) {
    const all = fs.readdirSync(photoDir).filter(visible).filter((f) => IMG.includes(ext(f)) && ext(f) !== '.svg').sort();
    const baseNames = new Set(all.filter((f) => ext(f) !== '.heic').map((f) => path.parse(f).name.toLowerCase()));
    for (const f of all) {
      const isHeic = ext(f) === '.heic';
      if (isHeic && baseNames.has(path.parse(f).name.toLowerCase())) continue; // already have a png/jpg twin
      const abs = path.join(photoDir, f);
      const dest = path.join(photoDir, '_web', path.parse(f).name + '.jpg');
      if (toWebJpg(abs, dest)) photos.push(rel(dest));
      else if (!isHeic) photos.push(rel(abs));
      else warn(id, `skipped ${f} (HEIC needs sips or ImageMagick to convert)`);
    }
  }
  if (photos.length === 0) warn(id, 'no photos in photos/ yet — camera matching cannot work without them');

  // Match areas — photos/<id>-areas.json (or areas.json): { "default": [[x,y],…], "<photo name>": [[x,y],…] }
  // Points are fractions (0..1) of the photo's width/height; the photo name is
  // the file name without extension. Photos without an entry use "default",
  // or the whole photo if there is none.
  let manual = {};
  const areasFile = [path.join(photoDir, `${id}-areas.json`), path.join(photoDir, 'areas.json')].find((f) => fs.existsSync(f));
  const ok = (p) => Array.isArray(p) && p.length >= 3 && p.every((q) => Array.isArray(q) && q.length === 2 && q.every((v) => typeof v === 'number'));
  if (areasFile) {
    try {
      const raw = JSON.parse(fs.readFileSync(areasFile, 'utf8'));
      for (const [k, v] of Object.entries(raw)) if (ok(v)) manual[k.toLowerCase()] = v;
    } catch (e) { warn(id, `photos/${path.basename(areasFile)} is not valid JSON (${e.message}) — ignoring it`); }
  }
  let auto = {};
  let autoInfo = '';
  if (meta.autoArea !== false && photos.length >= 3) {
    const mod = await autoAreasModule();
    if (mod) {
      try {
        const r = await mod.autoAreasFor(photoDir, photos.map((ph) => path.join(ROOT, ph)));
        for (const [k, v] of Object.entries(r.areas)) if (ok(v)) auto[k.toLowerCase()] = v;
        const weak = Object.entries(r.stats).filter(([, s]) => !s.cover).map(([n]) => n);
        autoInfo = r.cached ? 'auto areas unchanged' : `auto areas computed${weak.length ? `, none for: ${weak.join(', ')}` : ''}`;
      } catch (e) { warn(id, `automatic match areas failed (${e.message})`); }
    }
  }
  const src = { manual: 0, auto: 0, shared: 0 };
  let areas = photos.map((ph) => {
    const n = path.parse(ph).name.toLowerCase();
    if (manual[n]) { src.manual++; return manual[n]; }
    if (auto[n]) { src.auto++; return auto[n]; }
    if (manual.default) { src.shared++; return manual.default; }
    return null;
  });
  if (!areas.some(Boolean)) areas = null;

  // Animation frames — numbered images in animation/, in number order
  const animDir = path.join(dir, 'animation');
  let animation = [];
  if (fs.existsSync(animDir)) {
    animation = fs.readdirSync(animDir).filter(visible)
      .filter((f) => IMG.includes(ext(f)) && !RASTER_NEEDS_CONVERT.includes(ext(f)))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((f) => rel(path.join(animDir, f)));
    if (fs.readdirSync(animDir).some((f) => ext(f) === '.heic')) warn(id, 'HEIC frames in animation/ are skipped — export them as PNG');
  }
  const fps = typeof meta.fps === 'number' && meta.fps > 0 ? meta.fps : 3;
  const scale = typeof meta.scale === 'number' && meta.scale > 0 ? meta.scale : 1;

  const loc = meta.location || {};
  return {
    id,
    title: meta.title || titleFromId(id),
    subtitle: meta.subtitle || '',
    location: {
      name: loc.name || '',
      lat: typeof loc.lat === 'number' ? loc.lat : null,
      lng: typeof loc.lng === 'number' ? loc.lng : null,
    },
    order: typeof meta.order === 'number' ? meta.order : 999,
    drawing,
    audio,
    photos,
    ...(areas ? { areas } : {}),
    _areaInfo: { ...src, note: autoInfo },
    animation,
    fps,
    scale,
    ...(typeof meta.hint === 'string' && meta.hint.trim() ? { hint: meta.hint.trim() } : {}),
    ...(typeof meta.about === 'string' && meta.about.trim() ? { about: meta.about.trim() } : {}),
    ...(typeof meta.kiez === 'string' && meta.kiez.trim() ? { kiez: meta.kiez.trim() } : {}),
    ...(meta.bonus === true ? { bonus: true } : {}),
    ...questionOf(id, meta.question),
  };
}

// Spot question for "Can't unlock?": the answers go into index.json only as hashes
// (same normalisation as checkAnswer() in js/extras.js: lower case, no accents, ß → ss,
// letters and digits only), so they can't be read from the site.
function normAnswer(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');
}
function questionOf(id, q) {
  if (!q) return {};
  const answers = (Array.isArray(q.a) ? q.a : [q.a]).map(normAnswer).filter(Boolean);
  if (typeof q.q !== 'string' || !q.q.trim() || !answers.length) { warn(id, 'meta.json "question" needs {"q": "…", "a": ["answer", …]} — ignored'); return {}; }
  return { question: { q: q.q.trim(), answers: [...new Set(answers)].map((a) => createHash('sha256').update('kvetch:' + a).digest('hex')) } };
}

const ids = fs.readdirSync(FIG_DIR).filter(visible).filter((f) => fs.statSync(path.join(FIG_DIR, f)).isDirectory());
console.log(`Berlin Kvetch — building figures/index.json (${ids.length} figures, image tool: ${CONVERTER || 'none'})`);

// inbox/ → the figures' photos/ and tests/
{
  const { unpacked, failed } = unpackInbox(ROOT);
  for (const u of unpacked) console.log(`  → inbox/${u.zip}: ${u.files} snapshots unpacked${u.restored ? ` (${u.restored} data records restored from session.json)` : ''}`);
  for (const f of failed) console.warn(`  ! inbox/${f.zip} stays: ${f.why}`);
  const { moved, left } = sortInbox(ROOT, ids);
  const label = { ref: 'reference photo', test: 'test', nothere: 'not-here test' };
  for (const m of moved) console.log(`  → inbox/${m.file} → ${m.to} (${label[m.type]})`);
  for (const l of left) console.warn(`  ! inbox/${l.file} stays: ${l.why}`);
}

const built = [];
for (const id of ids) built.push(await buildFigure(id));
const figures = built
  .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
  .map(({ order, ...f }) => f);
const areaInfo = new Map(figures.map((f) => [f.id, f._areaInfo]));
for (const f of figures) delete f._areaInfo;

for (const f of figures) {
  const a = areaInfo.get(f.id);
  const parts = [a.auto && `${a.auto} automatic`, a.manual && `${a.manual} hand-drawn`, a.shared && `${a.shared} shared`].filter(Boolean);
  const areaTxt = f.photos.length ? ` (match areas: ${parts.length ? parts.join(', ') : 'none, whole photos'}${a.note ? `; ${a.note}` : ''})` : '';
  console.log(`  ✓ ${f.id}: drawing ${f.drawing ? 'yes' : 'NO'}, audio ${f.audio ? 'yes' : 'NO'}, ${f.photos.length} photos${areaTxt}, ${f.animation.length} animation frames`);
}

fs.writeFileSync(path.join(FIG_DIR, 'index.json'), JSON.stringify({ figures }, null, 2) + '\n');
console.log('  → figures/index.json written');

// Field test: would the test snapshots unlock, and do the "not here" ones stay locked?
{
  const ft = await loadTool('field-test.mjs', 'field test');
  if (ft) {
    try {
      const res = await ft.fieldTest(ROOT, figures);
      const ids2 = Object.keys(res);
      if (ids2.length) {
        console.log(`Field test (unlock = ${ft.UNLOCK}+ inliers, spread ${ft.MIN_SPREAD}+):`);
        for (const id of ids2) {
          const rs = res[id], tests = rs.filter((r) => r.type !== 'nothere'), nh = rs.filter((r) => r.type === 'nothere');
          const parts = [];
          if (tests.length) parts.push(`would unlock ${tests.filter((r) => r.ok).length}/${tests.length} tests`);
          if (nh.length) parts.push(`${nh.filter((r) => !r.ok).length}/${nh.length} wrong unlocks`);
          console.log(`  ${rs.every((r) => r.ok) ? '✓' : '!'} ${id}: ${parts.join(', ')}`);
          for (const r of rs) {
            if (r.error) { console.log(`      ${r.file}: unreadable (${r.error})`); continue; }
            const what = r.type === 'nothere'
              ? (r.ok ? `stays locked (max ${r.inliers} inliers${r.id ? ', ' + r.id : ''})` : `WRONG: would unlock ${r.id} (${r.inliers} inliers, spread ${r.spread})`)
              : (r.ok ? `unlocks (${r.inliers} inliers, spread ${r.spread})` : `would NOT unlock (${r.inliers} inliers, spread ${r.spread})`);
            console.log(`      ${r.file}: ${what}`);
          }
        }
        fs.writeFileSync(path.join(FIG_DIR, 'field-test.json'), JSON.stringify({ made: new Date().toISOString(), unlock: ft.UNLOCK, spread: ft.MIN_SPREAD, results: res }, null, 1) + '\n');
      } else if (fs.existsSync(path.join(FIG_DIR, 'field-test.json'))) fs.rmSync(path.join(FIG_DIR, 'field-test.json'));
    } catch (e) { console.warn(`  ! field test failed (${e.message})`); }
  }
}
