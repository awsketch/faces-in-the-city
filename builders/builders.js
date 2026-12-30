// builders.js — internal page for lining up drawings with their spots.
//
//   /builders/            gallery of ALL figures (nothing locked, works on any screen)
//   /builders/?f=<id>     camera with that figure's drawing as overlay
//
// On the camera:
//   drag = move the drawing · pinch (or the Size slider) = resize
//   Ref. photo slider = fade a reference photo over the live image, ‹ › to switch photos
//   Copy size → "scale" for meta.json (same geometry as the app camera)
//   Copy GPS here → "location" block for meta.json from the phone's current position
//   Snapshot → stores the current camera frame in this phone's session (IndexedDB) as
//     <figure>--<type>--<date>.jpg; Export ZIP saves all of them as ONE zip (→ Files, then
//     inbox/ in the project). Nothing goes through the Photos app, which strips the data. Type =
//     Reference (becomes a match photo) · Test (checked on every build: would it unlock?)
//     · Not here (taken near the spot, must NOT unlock). Put all of them into inbox/ in the
//     project; tools/build.mjs files them. Each JPG carries a data record in a JPEG comment
//     ("KVETCH:{…}"): figure, type, time, GPS + accuracy, compass heading, drawing size
//     and the drawing's box in the frame — build.mjs fills meta.json location/scale from it.
// Nothing is written to the app's unlock store.

(async function () {
  const $ = (id) => document.getElementById(id);
  const ROOT = '../';                        // figures/index.json paths are relative to the site root
  const url = (p) => encodeURI(ROOT + p);

  // ---------- Data ----------
  let figures = [];
  try {
    const res = await fetch(ROOT + 'figures/index.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(res.status);
    figures = (await res.json()).figures || [];
  } catch (err) {
    console.error('Could not load figures/index.json', err);
  }
  const byId = Object.fromEntries(figures.map((f) => [f.id, f]));
  const figure = () => byId[new URLSearchParams(location.search).get('f')] || null;

  const views = { gallery: $('view-gallery'), camera: $('view-camera') };
  let current = null;

  function go(search) {
    history.pushState(null, '', location.pathname + (search || ''));
    render();
  }
  function render() {
    const next = figure() ? 'camera' : 'gallery';
    if (current === 'camera') stopAll();
    current = next;
    for (const [k, el] of Object.entries(views)) el.classList.toggle('hidden', k !== next);
    document.body.dataset.view = next;
    window.scrollTo(0, 0);
    if (next === 'gallery') renderGallery();
    else enterCamera(figure());
  }
  window.addEventListener('popstate', render);

  // ---------- Gallery ----------
  function renderGallery() {
    const grid = $('g-grid');
    grid.innerHTML = '';
    $('g-count').textContent = `${figures.length} figures`;
    if (!figures.length) {
      grid.innerHTML = '<li class="coll-empty">No figures — run <code>node tools/build.mjs</code>.</li>';
      return;
    }
    for (const f of figures) {
      const hasGps = f.location && f.location.lat != null && f.location.lng != null;
      const nPhotos = (f.photos || []).length;
      const flag = (ok, label) => `<span class="${ok ? '' : 'no'}">${label}</span>`;
      const li = document.createElement('li');
      li.className = 'coll-tile';
      const a = document.createElement('a');
      a.className = 'coll-tile__inner';
      a.href = `?f=${encodeURIComponent(f.id)}`;
      a.addEventListener('click', (e) => { e.preventDefault(); go(`?f=${encodeURIComponent(f.id)}`); });
      a.innerHTML = `
        <span class="coll-tile__img">${f.drawing
          ? `<img src="${url(f.drawing)}" alt="" loading="lazy" />`
          : '<span class="b-noimg">No drawing yet</span>'}</span>
        <span class="coll-tile__meta">
          <span class="coll-tile__name">${esc(f.title)}</span>
          <span class="b-status">
            ${flag(f.drawing, 'Drawing')} · ${flag(f.audio, 'Audio')} ·
            ${flag(nPhotos, nPhotos + ' photos')} · ${flag(hasGps, 'GPS')} ·
            size ${Number(f.scale || 1).toFixed(2)}
          </span>
        </span>`;
      li.appendChild(a);
      grid.appendChild(li);
    }
  }

  // ---------- Camera ----------
  const video = $('camera-feed');
  const overlay = $('camera-overlay');
  const ghost = $('ref-ghost');
  const msg = $('cam-msg');
  let stream = null, session = 0, fig = null;
  let dx = 0, dy = 0, scale = 1;
  let ghostIdx = 0;

  function applyTransform() {
    overlay.style.setProperty('--dx', dx + 'px');
    overlay.style.setProperty('--dy', dy + 'px');
    overlay.style.setProperty('--fig-scale', scale);
    $('s-scale').value = scale;
    $('v-scale').textContent = scale.toFixed(2);
  }
  function resetTransform() {
    dx = 0; dy = 0; scale = Number(fig && fig.scale) || 1;
    applyTransform();
  }

  async function enterCamera(f) {
    fig = f;
    $('cam-title').textContent = f.title;
    resetTransform();
    overlay.classList.add('hidden');
    overlay.removeAttribute('src');
    if (f.drawing) {
      lineArt(ROOT + f.drawing).then((src) => {
        if (fig !== f) return;
        overlay.src = src;
        overlay.classList.remove('hidden');
      });
    }
    overlay.style.opacity = $('s-opacity').value;

    // reference photos
    ghostIdx = 0;
    setGhost();

    // map link to the stored spot
    const map = $('btn-map');
    if (hasLoc(f)) {
      map.href = `https://www.openstreetmap.org/?mlat=${f.location.lat}&mlon=${f.location.lng}#map=19/${f.location.lat}/${f.location.lng}`;
      map.classList.remove('hidden');
    } else map.classList.add('hidden');

    startGps();
    keepAwake();
    await startCamera();
  }

  async function startCamera() {
    const s = ++session;
    showMsg('Starting camera…');
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
    } catch (err) {
      // no camera (e.g. computer): align against the reference photo instead
      showMsg(err && err.name === 'NotAllowedError'
        ? 'Camera blocked — allow it in the browser settings. Meanwhile the reference photo is shown.'
        : 'No camera here. The reference photo is shown instead, so the drawing can still be lined up.');
      if ((fig.photos || []).length) { $('s-ghost').value = 1; setGhostOpacity(); }
      return;
    }
    if (s !== session || current !== 'camera') { stopStream(); return; }
    video.srcObject = stream;
    await video.play().catch(() => {});
    showMsg('');
  }
  function stopStream() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
  }
  function stopAll() {
    session++;
    stopStream();
    stopGps();
    releaseAwake();
  }
  function showMsg(t) { msg.textContent = t; msg.classList.toggle('hidden', !t); }

  $('cam-close').addEventListener('click', () => go(''));
  window.addEventListener('pagehide', stopAll);
  document.addEventListener('visibilitychange', () => {
    if (current !== 'camera') return;
    if (document.hidden) stopAll();
    else { startCamera(); startGps(); keepAwake(); }
  });

  // ---------- Drawing: drag to move, pinch to resize ----------
  const pts = new Map();
  let start = null;
  const layer = $('drag-layer');
  layer.addEventListener('pointerdown', (e) => {
    layer.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    start = snapshotGesture();
  });
  layer.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = snapshotGesture();
    if (!start || g.n !== start.n) { start = g; return; }
    dx = start.dx + (g.cx - start.cx);
    dy = start.dy + (g.cy - start.cy);
    if (g.n >= 2 && start.dist > 0) scale = clamp(start.scale * (g.dist / start.dist), 0.3, 3);
    applyTransform();
  });
  const up = (e) => { pts.delete(e.pointerId); start = snapshotGesture(); };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => layer.addEventListener(ev, up));
  function snapshotGesture() {
    const p = [...pts.values()];
    const n = p.length;
    if (!n) return null;
    const cx = p.reduce((s, q) => s + q.x, 0) / n;
    const cy = p.reduce((s, q) => s + q.y, 0) / n;
    const dist = n >= 2 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
    return { n, cx, cy, dist, dx, dy, scale };
  }
  // mouse wheel / trackpad = resize (computer)
  layer.addEventListener('wheel', (e) => {
    e.preventDefault();
    scale = clamp(scale * Math.exp(-e.deltaY * 0.0015), 0.3, 3);
    applyTransform();
  }, { passive: false });

  $('s-scale').addEventListener('input', (e) => { scale = Number(e.target.value); applyTransform(); });
  $('s-opacity').addEventListener('input', (e) => { overlay.style.opacity = e.target.value; });
  $('btn-reset').addEventListener('click', resetTransform);
  $('btn-copy-scale').addEventListener('click', () => {
    const moved = Math.abs(dx) > 2 || Math.abs(dy) > 2;
    copy(`"scale": ${scale.toFixed(2)}`,
      `Copied "scale": ${scale.toFixed(2)} → figures/${fig.id}/meta.json` +
      (moved ? ' (the app has no offset — move the phone instead of the drawing)' : ''));
  });

  // ---------- Reference photo ghost ----------
  function setGhost() {
    const photos = fig.photos || [];
    const name = $('ghost-name');
    ['s-ghost', 'ghost-prev', 'ghost-next'].forEach((id) => { $(id).disabled = !photos.length; });
    if (!photos.length) {
      ghost.classList.add('hidden'); ghost.removeAttribute('src');
      name.textContent = 'no photos yet';
      return;
    }
    ghostIdx = (ghostIdx + photos.length) % photos.length;
    ghost.src = url(photos[ghostIdx]);
    ghost.classList.remove('hidden');
    name.textContent = `${ghostIdx + 1}/${photos.length} ${photos[ghostIdx].split('/').pop()}`;
    setGhostOpacity();
  }
  function setGhostOpacity() { ghost.style.opacity = $('s-ghost').value; }
  $('s-ghost').addEventListener('input', setGhostOpacity);
  $('ghost-prev').addEventListener('click', () => { ghostIdx--; setGhost(); });
  $('ghost-next').addEventListener('click', () => { ghostIdx++; setGhost(); });

  // ---------- GPS ----------
  let watchId = null, here = null;
  function hasLoc(f) { return f && f.location && f.location.lat != null && f.location.lng != null; }
  function startGps() {
    stopGps();
    const line = $('gps-line');
    if (!('geolocation' in navigator)) { line.textContent = 'GPS: not available'; return; }
    line.textContent = 'GPS: waiting…';
    watchId = navigator.geolocation.watchPosition((p) => {
      here = p.coords;
      let t = `GPS ±${Math.round(here.accuracy)} m`;
      if (hasLoc(fig)) {
        const d = distance(here.latitude, here.longitude, fig.location.lat, fig.location.lng);
        const b = bearing(here.latitude, here.longitude, fig.location.lat, fig.location.lng);
        t += ` · spot ${d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(1) + ' km'} ${compass(b)}`;
      } else t += ' · no spot saved yet';
      line.textContent = t;
    }, (err) => {
      line.textContent = err.code === 1 ? 'GPS: blocked' : 'GPS: no fix';
    }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
  }
  function stopGps() { if (watchId != null) navigator.geolocation.clearWatch(watchId); watchId = null; }
  $('btn-copy-gps').addEventListener('click', () => {
    if (!here) { toast('No GPS fix yet'); return; }
    const lat = here.latitude.toFixed(6), lng = here.longitude.toFixed(6);
    copy(`"location": {\n  "name": "Berlin",\n  "lat": ${lat},\n  "lng": ${lng}\n}`,
      `Copied ${lat}, ${lng} (±${Math.round(here.accuracy)} m) → figures/${fig.id}/meta.json`);
  });

  function distance(a1, o1, a2, o2) {
    const R = 6371000, r = Math.PI / 180;
    const dA = (a2 - a1) * r, dO = (o2 - o1) * r;
    const h = Math.sin(dA / 2) ** 2 + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin(dO / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function bearing(a1, o1, a2, o2) {
    const r = Math.PI / 180;
    const y = Math.sin((o2 - o1) * r) * Math.cos(a2 * r);
    const x = Math.cos(a1 * r) * Math.sin(a2 * r) - Math.sin(a1 * r) * Math.cos(a2 * r) * Math.cos((o2 - o1) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  }
  function compass(b) { return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8]; }

  // ---------- Snapshot type ----------
  let snapType = 'ref';
  const TYPE_HINT = {
    ref: 'Becomes a match photo for this figure.',
    test: 'Kept apart: every build checks it would unlock.',
    nothere: 'Take it a few metres away / at a similar façade: must NOT unlock.',
  };
  document.querySelectorAll('.b-type').forEach((b) => b.addEventListener('click', () => {
    snapType = b.dataset.type;
    document.querySelectorAll('.b-type').forEach((x) => {
      x.classList.toggle('is-on', x === b);
      x.setAttribute('aria-checked', String(x === b));
    });
    $('type-hint').textContent = TYPE_HINT[snapType];
  }));

  // ---------- Compass (which way the phone points) ----------
  let heading = null, compassAsked = false;
  function onOrient(e) {
    if (typeof e.webkitCompassHeading === 'number') heading = e.webkitCompassHeading;          // iPhone
    else if (e.absolute && typeof e.alpha === 'number') heading = (360 - e.alpha) % 360;       // Android
  }
  async function startCompass() {             // must run inside a tap (iPhone permission)
    if (compassAsked) return;
    compassAsked = true;
    try {
      if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') {
        if (await DeviceOrientationEvent.requestPermission() !== 'granted') return;
      }
      window.addEventListener('deviceorientationabsolute', onOrient);
      window.addEventListener('deviceorientation', onOrient);
    } catch {}
  }

  // Where the drawing sits in the camera frame, as fractions [x0, y0, x1, y1] of the frame.
  // Video: object-fit cover; drawing: object-fit contain inside the overlay's padding, then
  // the --dx/--dy/--fig-scale transform (included in getBoundingClientRect).
  function drawingBox() {
    if (!overlay.naturalWidth || !video.videoWidth || overlay.classList.contains('hidden')) return null;
    const r = overlay.getBoundingClientRect(), k = r.width / (overlay.offsetWidth || 1);
    const cs = getComputedStyle(overlay), pad = (p) => parseFloat(cs[p]) * k;
    const cx0 = r.left + pad('paddingLeft'), cy0 = r.top + pad('paddingTop');
    const cw = r.width - pad('paddingLeft') - pad('paddingRight'), ch = r.height - pad('paddingTop') - pad('paddingBottom');
    const ia = overlay.naturalWidth / overlay.naturalHeight;
    const w = Math.min(cw, ch * ia), h = w / ia;
    const x0 = cx0 + (cw - w) / 2, y0 = cy0 + (ch - h) / 2;
    const vr = video.getBoundingClientRect(), vw = video.videoWidth, vh = video.videoHeight;
    const s = Math.max(vr.width / vw, vr.height / vh);
    const ox = vr.left + (vr.width - vw * s) / 2, oy = vr.top + (vr.height - vh * s) / 2;
    const fx = (x) => Math.round(((x - ox) / s / vw) * 1000) / 1000, fy = (y) => Math.round(((y - oy) / s / vh) * 1000) / 1000;
    return [fx(x0), fy(y0), fx(x0 + w), fy(y0 + h)];
  }

  // Inserts a JPEG comment segment (FF FE) right after the start marker.
  function withComment(bytes, text) {
    const data = new TextEncoder().encode(text);
    const len = data.length + 2;
    const out = new Uint8Array(bytes.length + len + 2);
    out.set(bytes.subarray(0, 2), 0);
    out[2] = 0xff; out[3] = 0xfe; out[4] = len >> 8; out[5] = len & 0xff;
    out.set(data, 6);
    out.set(bytes.subarray(2), 6 + data.length);
    return out;
  }

  // ---------- Snapshot (camera frame + data record → inbox/) ----------
  $('btn-snap').addEventListener('click', async () => {
    if (!stream || video.readyState < 2) { toast('No camera image'); return; }
    if (!compassAsked) { await startCompass(); await new Promise((r) => setTimeout(r, 400)); }
    const c = document.createElement('canvas');
    c.width = video.videoWidth; c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
    const name = `${fig.id}--${snapType}--${stamp}.jpg`;
    const record = {
      v: 1, figure: fig.id, type: snapType, time: d.toISOString(),
      gps: here ? { lat: +here.latitude.toFixed(6), lng: +here.longitude.toFixed(6), acc: Math.round(here.accuracy) } : null,
      heading: heading == null ? null : Math.round(heading),
      scale: +scale.toFixed(3), offset: [Math.round(dx), Math.round(dy)],
      drawingBox: drawingBox(),
      frame: [video.videoWidth, video.videoHeight], screen: [innerWidth, innerHeight],
    };
    const bytes = withComment(new Uint8Array(await blob.arrayBuffer()), 'KVETCH:' + JSON.stringify(record));
    const label = { ref: 'Reference', test: 'Test', nothere: 'Not here' }[snapType];
    const gpsTxt = record.gps ? `GPS ±${record.gps.acc} m` : 'no GPS';
    try {
      await Session.put({ name, bytes, record, exported: false });
    } catch (err) {
      console.error('Session store failed', err);
      toast('Could not store the snapshot on this phone (private browsing?)');
      return;
    }
    const n = await refreshSession();
    toast(`${label} saved (${gpsTxt}) · ${n.total} in session — Export ZIP at the end`);
    snapFlash();
  });

  // Folded panel: the small Snapshot button does the same as the big one; it shows the
  // current type (set it with the panel open) and flashes white when a snapshot is saved.
  const mini = $('btn-snap-mini');
  mini.addEventListener('click', () => $('btn-snap').click());
  let miniTimer = null;
  function snapFlash() {
    mini.classList.add('is-done');
    clearTimeout(miniTimer);
    miniTimer = setTimeout(() => mini.classList.remove('is-done'), 700);
  }
  function syncMiniType() { $('snap-mini-type').textContent = { ref: 'Ref', test: 'Test', nothere: 'Not here' }[snapType] || ''; }
  document.querySelectorAll('.b-type').forEach((b) => b.addEventListener('click', () => setTimeout(syncMiniType, 0)));
  syncMiniType();

  // ---------- Session: snapshots stay on the phone until exported as one ZIP ----------
  const Session = (() => {
    let dbp = null;
    const db = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('kvetch-builders', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('snaps', { keyPath: 'name' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => { dbp = null; rej(r.error); };
    }));
    const tx = async (mode, fn) => {
      const d = await db();
      return new Promise((res, rej) => {
        const t = d.transaction('snaps', mode), st = t.objectStore('snaps');
        let out; const q = fn(st);
        if (q) q.onsuccess = () => { out = q.result; };
        t.oncomplete = () => res(out);
        t.onerror = () => rej(t.error);
      });
    };
    return {
      put: (item) => tx('readwrite', (st) => st.put(item)),
      all: () => tx('readonly', (st) => st.getAll()),
      clear: () => tx('readwrite', (st) => st.clear()),
      markExported: (names) => tx('readwrite', (st) => {
        const want = new Set(names);
        st.openCursor().onsuccess = (e) => {
          const c = e.target.result; if (!c) return;
          if (want.has(c.value.name)) c.update({ ...c.value, exported: true });
          c.continue();
        };
      }),
    };
  })();
  try { navigator.storage?.persist?.(); } catch {}

  async function refreshSession() {
    let items = [];
    try { items = await Session.all() || []; } catch {}
    const total = items.length, fresh = items.filter((i) => !i.exported).length;
    const txt = total ? `Session: ${total}${fresh ? ` (${fresh} not exported)` : ' (all exported)'}` : 'Session: empty';
    document.querySelectorAll('.sess-count').forEach((el) => { el.textContent = txt; el.classList.toggle('has-new', fresh > 0); });
    document.querySelectorAll('.js-export, .js-clear').forEach((b) => { b.disabled = !total; });
    return { total, fresh };
  }

  // Minimal ZIP writer (stored, no compression — JPGs don't shrink anyway).
  const CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = t[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  })();
  function zip(entries) {                       // entries: [{ name, bytes: Uint8Array }]
    const enc = new TextEncoder(), parts = [], central = [];
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    let off = 0;
    for (const e of entries) {
      const nm = enc.encode(e.name), crc = CRC(e.bytes), size = e.bytes.length;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
      h.setUint16(8, 0, true); h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true);
      h.setUint32(14, crc, true); h.setUint32(18, size, true); h.setUint32(22, size, true);
      h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), nm, e.bytes);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true);
      c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, dosTime, true);
      c.setUint16(14, dosDate, true); c.setUint32(16, crc, true); c.setUint32(20, size, true);
      c.setUint32(24, size, true); c.setUint16(28, nm.length, true);
      c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), nm);
      off += 30 + nm.length + size;
    }
    const cSize = central.reduce((s, b) => s + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true); end.setUint32(12, cSize, true); end.setUint32(16, off, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
  }

  async function exportSession() {
    let items = [];
    try { items = await Session.all() || []; } catch {}
    if (!items.length) { toast('Session is empty'); return; }
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    const name = `kvetch-session-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.zip`;
    const records = items.map((i) => ({ file: i.name, ...i.record }));
    const blob = zip([
      ...items.map((i) => ({ name: i.name, bytes: new Uint8Array(i.bytes) })),
      { name: 'session.json', bytes: new TextEncoder().encode(JSON.stringify({ v: 1, exported: d.toISOString(), snapshots: records }, null, 1)) },
    ]);
    const file = new File([blob], name, { type: 'application/zip' });
    let done = false;
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file] });
        done = true;
      }
    } catch (err) { if (err && err.name === 'AbortError') { toast('Export cancelled — nothing lost'); return; } }
    if (!done) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
    await Session.markExported(items.map((i) => i.name)).catch(() => {});
    await refreshSession();
    toast(`${items.length} snapshots → ${name}. Save to Files, then put it in inbox/. Clear the session once it is there.`);
  }
  async function clearSession() {
    const n = await refreshSession();
    if (!n.total) return;
    const q = n.fresh
      ? `${n.fresh} snapshot(s) were never exported and will be lost. Clear anyway?`
      : `Remove all ${n.total} exported snapshots from this phone?`;
    if (!window.confirm(q)) return;
    await Session.clear().catch(() => {});
    await refreshSession();
    toast('Session cleared');
  }
  document.querySelectorAll('.js-export').forEach((b) => b.addEventListener('click', exportSession));
  document.querySelectorAll('.js-clear').forEach((b) => b.addEventListener('click', clearSession));
  refreshSession();

  // ---------- Panel ----------
  $('panel-toggle').addEventListener('click', () => {
    const p = $('panel');
    p.classList.toggle('is-collapsed');
    $('panel-toggle').setAttribute('aria-expanded', String(!p.classList.contains('is-collapsed')));
  });

  // ---------- Helpers ----------
  let toastTimer = null;
  function toast(t) {
    const els = document.querySelectorAll('.b-toast');
    els.forEach((el) => { el.textContent = t; });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.forEach((el) => { el.textContent = ''; }), t.length > 80 ? 12000 : 6000);
  }
  async function copy(text, done) {
    try { await navigator.clipboard.writeText(text); toast(done); }
    catch { window.prompt('Copy this:', text); }
  }
  let wakeLock = null;
  async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }
  function releaseAwake() { try { wakeLock?.release(); } catch {} wakeLock = null; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Same line-art conversion as the app camera (js/app.js): white → transparent, dark → black lines.
  const lineArtCache = {};
  function lineArt(src) {
    if (lineArtCache[src]) return lineArtCache[src];
    lineArtCache[src] = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const MAX = 1400;
          const k = Math.min(1, MAX / Math.max(img.naturalWidth || MAX, img.naturalHeight || MAX));
          const w = Math.round((img.naturalWidth || MAX) * k), h = Math.round((img.naturalHeight || MAX) * k);
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const d = ctx.getImageData(0, 0, w, h);
          const px = d.data;
          for (let i = 0; i < px.length; i += 4) {
            const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
            let a = (0.85 - lum / 255) / 0.85;
            a = Math.max(0, Math.min(1, a)) * (px[i + 3] / 255);
            px[i] = px[i + 1] = px[i + 2] = 0;
            px[i + 3] = Math.round(a * 255);
          }
          ctx.putImageData(d, 0, 0);
          resolve(c.toDataURL('image/png'));
        } catch (err) { resolve(encodeURI(src)); }
      };
      img.onerror = () => resolve(encodeURI(src));
      img.src = encodeURI(src);
    });
    return lineArtCache[src];
  }

  render();
})();
