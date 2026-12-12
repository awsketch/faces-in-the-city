// tools/snapshots.mjs — snapshots from the builders page (builders/ → Snapshot).
//
// File name: <figure>--<type>--<date>.jpg, type = ref | test | nothere.
// Each carries a data record in a JPEG comment: "KVETCH:{figure, type, time, gps{lat,lng,acc},
// heading, scale, offset, drawingBox, frame, screen}".
//
//   unpackInbox(root)         inbox/*.zip (builders "Export ZIP") → the JPGs into inbox/; a JPG
//                             that lost its data record gets it back from the zip's session.json;
//                             the zip is then moved to inbox/.unpacked/
//   sortInbox(root, ids)      inbox/*.jpg → ref:  figures/<id>/photos/
//                                           test, nothere: figures/<id>/tests/
//   readRecord(file)          the data record of a JPG (or null)
//   snapshotType(file, rec)   'ref' | 'test' | 'nothere'
//   suggestMeta(records)      { location, scale } from the figure's ref/test snapshots

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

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

// ---------- ZIP (from the builders page's Export ZIP; also plain zips from a Mac) ----------
function readZip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const out = [];
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('broken zip');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    if (method !== 0 && method !== 8) throw new Error(`${name}: unsupported compression`);
    out.push({ name, bytes: method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw) });
  }
  return out;
}

function withComment(bytes, text) {
  const data = Buffer.from(text, 'utf8');
  const head = Buffer.from([0xff, 0xfe, (data.length + 2) >> 8, (data.length + 2) & 0xff]);
  return Buffer.concat([bytes.subarray(0, 2), head, data, bytes.subarray(2)]);
}
function recordOf(bytes) {
  const tmp = path.join(fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'kv-')), 'x.jpg');
  fs.writeFileSync(tmp, bytes);
  try { return readRecord(tmp); } finally { fs.rmSync(path.dirname(tmp), { recursive: true, force: true }); }
}

// → { unpacked: [{ zip, files, restored }], failed: [{ zip, why }] }
export function unpackInbox(root) {
  const inbox = path.join(root, 'inbox');
  const unpacked = [], failed = [];
  if (!fs.existsSync(inbox)) return { unpacked, failed };
  for (const z of fs.readdirSync(inbox).sort()) {
    if (z.startsWith('.') || path.extname(z).toLowerCase() !== '.zip') continue;
    const abs = path.join(inbox, z);
    try {
      const entries = readZip(fs.readFileSync(abs));
      const sess = entries.find((e) => path.basename(e.name) === 'session.json');
      const recs = new Map();
      if (sess) for (const r of (JSON.parse(sess.bytes.toString('utf8')).snapshots || [])) {
        const { file, ...rec } = r; if (file) recs.set(path.basename(file), rec);
      }
      let files = 0, restored = 0;
      for (const e of entries) {
        const base = path.basename(e.name);
        if (base.startsWith('.') || e.name.includes('__MACOSX') || !IMG.includes(path.extname(base).toLowerCase())) continue;
        let bytes = e.bytes;
        if (/\.jpe?g$/i.test(base) && recs.has(base) && !recordOf(bytes)) {
          bytes = withComment(bytes, 'KVETCH:' + JSON.stringify(recs.get(base)));
          restored++;
        }
        let dest = path.join(inbox, base);
        if (fs.existsSync(dest) && fs.readFileSync(dest).equals(bytes)) { files++; continue; }   // same file already there
        for (let k = 2; fs.existsSync(dest); k++) dest = path.join(inbox, `${path.parse(base).name}-${k}${path.extname(base)}`);
        fs.writeFileSync(dest, bytes);
        files++;
      }
      const done = path.join(inbox, '.unpacked');
      fs.mkdirSync(done, { recursive: true });
      let to = path.join(done, z);
      for (let k = 2; fs.existsSync(to); k++) to = path.join(done, `${path.parse(z).name}-${k}.zip`);
      fs.renameSync(abs, to);
      unpacked.push({ zip: z, files, restored });
    } catch (err) {
      failed.push({ zip: z, why: err.message });
    }
  }
  return { unpacked, failed };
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
