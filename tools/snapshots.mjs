// tools/snapshots.mjs — snapshots from the builders page (builders/ → Snapshot).
//
// File name: <figure>--<type>--<date>.jpg, type = ref | test | nothere.
// Each carries a data record in a JPEG comment: "KVETCH:{figure, type, time, gps{lat,lng,acc},
// heading, scale, offset, drawingBox, frame, screen}".
//
//   sortInbox(root, ids)      inbox/*.jpg → ref:  figures/<id>/photos/
//                                           test, nothere: figures/<id>/tests/
//   readRecord(file)          the data record of a JPG (or null)
//   snapshotType(file, rec)   'ref' | 'test' | 'nothere'
//   suggestMeta(records)      { location, scale } from the figure's ref/test snapshots

import fs from 'node:fs';
import path from 'node:path';

export const TYPES = ['ref', 'test', 'nothere'];
const IMG = ['.jpg', '.jpeg', '.png'];
const GOOD_GPS_M = 15;       // GPS readings worse than this are not used for "location"

export function readRecord(file) {
  if (!/\.jpe?g$/i.test(file)) return null;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    const b = head.subarray(0, n);
    if (b[0] !== 0xff || b[1] !== 0xd8) return null;
    let i = 2;
    while (i + 4 <= b.length && b[i] === 0xff) {
      const m = b[i + 1];
      if (m === 0xda || m === 0xd9) break;            // image data starts: no more headers
      const len = b.readUInt16BE(i + 2);
      if (m === 0xfe) {
        const txt = b.subarray(i + 4, i + 2 + len).toString('utf8');
        if (txt.startsWith('KVETCH:')) return JSON.parse(txt.slice(7));
      }
      i += 2 + len;
    }
  } catch { /* not readable → no record */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return null;
}

function parseName(file) {
  const parts = path.parse(file).name.split('--');
  return parts.length >= 3 ? { id: parts[0], type: parts[1] } : null;
}

export function snapshotType(file, rec) {
  const t = (rec && rec.type) || (parseName(file) || {}).type;
  return TYPES.includes(t) ? t : 'test';               // a photo dropped into tests/ by hand = test
}

// → [{ file, to, id, type }] moved, and [{ file, why }] left in inbox/
export function sortInbox(root, ids) {
  const inbox = path.join(root, 'inbox');
  const moved = [], left = [];
  if (!fs.existsSync(inbox)) return { moved, left };
  for (const f of fs.readdirSync(inbox).sort()) {
    if (f.startsWith('.') || !IMG.includes(path.extname(f).toLowerCase())) continue;
    const abs = path.join(inbox, f);
    const rec = readRecord(abs);
    const byName = parseName(f);
    const id = (rec && rec.figure) || (byName && byName.id);
    const type = (rec && rec.type) || (byName && byName.type);
    if (!id || !ids.includes(id)) { left.push({ file: f, why: id ? `no figure "${id}"` : 'name is not <figure>--<type>--<date>.jpg' }); continue; }
    if (!TYPES.includes(type)) { left.push({ file: f, why: `unknown type "${type}"` }); continue; }
    const dir = path.join(root, 'figures', id, type === 'ref' ? 'photos' : 'tests');
    fs.mkdirSync(dir, { recursive: true });
    let dest = path.join(dir, f);
    for (let k = 2; fs.existsSync(dest); k++) dest = path.join(dir, `${path.parse(f).name}-${k}${path.extname(f)}`);
    fs.renameSync(abs, dest);
    moved.push({ file: f, to: path.relative(root, dest), id, type });
  }
  return { moved, left };
}

function median(a) { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; }
export function metres(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dA = (b.lat - a.lat) * r, dO = (b.lng - a.lng) * r;
  const h = Math.sin(dA / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dO / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// records: data records of the figure's ref + test snapshots (not "nothere")
export function suggestMeta(records) {
  const gps = records.map((r) => r.gps).filter((g) => g && g.acc <= GOOD_GPS_M);
  let location = null;
  if (gps.length) {
    const best = Math.min(...gps.map((g) => g.acc));
    const use = gps.filter((g) => g.acc <= Math.max(best * 1.5, 8));   // the most accurate readings
    location = { lat: +median(use.map((g) => g.lat)).toFixed(6), lng: +median(use.map((g) => g.lng)).toFixed(6), acc: best, n: use.length };
  }
  const scales = records.map((r) => r.scale).filter((v) => typeof v === 'number' && v > 0);
  const scale = scales.length ? +median(scales).toFixed(2) : null;
  return { location, scale, n: records.length };
}
