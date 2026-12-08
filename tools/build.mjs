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
//   - meta.json     : optional — title, subtitle, location {name, lat, lng}, order, fps, scale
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
import { fileURLToPath, pathToFileURL } from 'node:url';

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
let autoMod;
async function autoAreasModule() {
  if (autoMod !== undefined) return autoMod;
  const load = () => import(pathToFileURL(path.join(ROOT, 'tools', 'auto-areas.mjs')).href);
  try { autoMod = await load(); }
  catch {
    console.log('  … installing the helpers for automatic match areas (one time, needs internet)');
    try {
      execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent'], { cwd: path.join(ROOT, 'tools'), stdio: 'inherit' });
      autoMod = await load();
    } catch (e) {
      console.warn(`  ! automatic match areas skipped (${e.message.split('\n')[0]}) — run "npm install" in tools/ once`);
      autoMod = null;
    }
  }
  return autoMod;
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
  };
}

const ids = fs.readdirSync(FIG_DIR).filter(visible).filter((f) => fs.statSync(path.join(FIG_DIR, f)).isDirectory());
console.log(`Berlin Kvetch — building figures/index.json (${ids.length} figures, image tool: ${CONVERTER || 'none'})`);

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
