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
//   Snapshot → saves the current camera frame (for photos/)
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

  // ---------- Snapshot (camera frame only, for photos/) ----------
  $('btn-snap').addEventListener('click', async () => {
    if (!stream || video.readyState < 2) { toast('No camera image'); return; }
    const c = document.createElement('canvas');
    c.width = video.videoWidth; c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    const d = new Date(), z = (n) => String(n).padStart(2, '0');
    const name = `${fig.id}-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}.jpg`;
    const file = new File([blob], name, { type: 'image/jpeg' });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: name });
        toast(`Saved ${name} — put it in figures/${fig.id}/photos/`);
        return;
      }
    } catch (err) { if (err && err.name === 'AbortError') return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast(`Downloaded ${name} — put it in figures/${fig.id}/photos/`);
  });

  // ---------- Panel ----------
  $('panel-toggle').addEventListener('click', () => {
    const p = $('panel');
    p.classList.toggle('is-collapsed');
    $('panel-toggle').setAttribute('aria-expanded', String(!p.classList.contains('is-collapsed')));
  });

  // ---------- Helpers ----------
  let toastTimer = null;
  function toast(t) {
    const el = $('toast');
    el.textContent = t;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.textContent = ''; }, 6000);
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
