// find.js — the camera (find.html): find a figure without a QR code.
// Figures are unlocked ONLY by the camera match below. The demo (find.html?demo,
// reached via /demo → demo.html) adds a figure picker and an Unlock button.
//
//   1. GPS pre-filter: only figures within RADIUS of the phone are candidates.
//      Figures without lat/lng in meta.json are always candidates (so the test
//      also works before coordinates are entered). No GPS → all figures.
//   2. Camera: every frame is matched against the reference photos of the
//      candidates (Matcher: a few strong ORB feature points, taken only from
//      each photo's match area = the main façade / object, + RANSAC geometry check).
//   3. The best candidate's drawing fades in as the number of geometrically
//      consistent matches ("inliers") rises from SHOW to UNLOCK.
//   4. UNLOCK inliers, spread over at least MIN_SPREAD of the match area, on two
//      checks in a row → unlocked (same store as the app), then the player: ./?f=<id>#listen
//
//   6. Night (dark frame or flash on): matcher.js boosts the contrast of dark frames;
//      the flash switches on by itself once the picture stays dark (Torch, js/torch.js,
//      button top right; a tap on it hands control to the user); and the unlock bar
//      drops to NIGHT_UNLOCK inliers / NIGHT_SPREAD — but only for a figure whose
//      coordinates GPS has confirmed within RADIUS. No confirmed position → day rules.
//
//   7. Help (extras.js): "Feel stuck?" shows the hints of figures not found yet (nearby first).
//      "Can't unlock?" appears after CANT_AFTER_S seconds at a GPS-confirmed spot and offers
//        - "Unlock anyway": GPS within FALLBACK_RADIUS (accuracy ≤ FALLBACK_ACC) for FALLBACK_AFTER_S
//          and the drawing has shown at least partly (≥ SHOW inliers) during that time
//        - the figure's spot question (meta.json "question"): a right answer unlocks
//      ?debug=1 shows a readout (brightness, night, torch capabilities and errors, GPS).
//
//   5. Capture ceremony (capture()): the frame freezes, the figure lights up as glowing
//      white lines, white blooms out of it over the whole screen, then the player opens.
//
// Demo only (?demo) — ignored on the real site:
//   Unlock button: the picked figure's drawing fades in over the camera (or, without a
//     camera, over a photo of its spot), then the capture ceremony and its player.
//     Unlocks go to sessionStorage (this browser session), never to the real collection.
//   No GPS filter: every figure is a candidate, so real matching also works anywhere.
//   Test options:  ?demo&unlock=15&show=5&spread=0.25&radius=75&nightunlock=11&nightspread=0.2
//   ?demo&celebrate=<figure-id>   the capture moment straight away, no camera

(async function () {
  const $ = (id) => document.getElementById(id);
  const q = new URLSearchParams(location.search);
  const DEMO = q.has('demo');
  const DEMO_KEY = 'berlin-kvetch.demo-unlocked';   // sessionStorage, read by demo.html
  // test overrides only in the demo, never on the real site
  const num = (k, d) => (DEMO && q.has(k) && isFinite(+q.get(k)) ? +q.get(k) : d);

  const UNLOCK = num('unlock', 15);   // inliers needed to unlock (other photos of the same spot: 27–103, a wrong spot: 0)
  const SHOW = num('show', 5);        // inliers at which the drawing starts to appear
  const MIN_SPREAD = num('spread', 0.25); // agreeing points must cover ≥ this share of the match area's width and height
  const RADIUS = num('radius', 75);   // metres
  const NIGHT_UNLOCK = num('nightunlock', 11);    // night + GPS-confirmed: inliers needed (wrong spot: 0)
  const NIGHT_SPREAD = num('nightspread', 0.2);   // night + GPS-confirmed: spread needed
  const DARK_TICKS_FOR_TORCH = 3;     // dark checks in a row before the flash switches on by itself
  const CANT_AFTER_S = num('cantafter', 45);          // seconds at a GPS-confirmed spot before "Can't unlock?" shows
  const FALLBACK_AFTER_S = num('fallbackafter', 60);  // … before "Unlock anyway" is offered
  const FALLBACK_RADIUS = 50, FALLBACK_ACC = 35;      // metres: stricter GPS for "Unlock anyway"
  const DEBUG = q.has('debug');
  const NO_GPS = DEMO;                // demo: shown anywhere, so no location filter
  const HITS_NEEDED = 2;              // consecutive checks at UNLOCK
  const TICK_PAUSE_MS = 150;          // pause between checks
  const STORE_KEY = 'berlin-kvetch.unlocked';
  const PREVIEW = DEMO && q.has('celebrate');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const video = $('camera-feed');
  const overlay = $('camera-overlay');

  // ---------- Data ----------
  let allFigures = [], figures = [];
  try {
    const res = await fetch('figures/index.json', { cache: 'no-cache' });
    allFigures = (await res.json()).figures || [];
    figures = allFigures.filter((f) => f.photos && f.photos.length);   // only these can be matched
  } catch (err) { console.error('figures/index.json', err); }

  let cvState = 'loading';
  window.Matcher.load().then(() => { cvState = 'ready'; }, (err) => { cvState = 'failed: ' + err.message; });

  // ---------- GPS ----------
  const gps = { status: NO_GPS ? 'off (demo)' : 'not started', lat: null, lng: null, acc: null };
  function startGps() {
    if (NO_GPS) return;
    if (!('geolocation' in navigator)) { gps.status = 'unsupported'; return; }
    gps.status = 'waiting…';
    navigator.geolocation.watchPosition(
      (p) => { gps.lat = p.coords.latitude; gps.lng = p.coords.longitude; gps.acc = p.coords.accuracy; gps.status = 'ok'; },
      (e) => { gps.status = e.code === 1 ? 'denied' : 'error ' + e.code; },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
  }
  function distance(f) {
    const L = f.location || {};
    if (gps.status !== 'ok' || L.lat == null || L.lng == null) return null;
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (L.lat - gps.lat) * rad, dLng = (L.lng - gps.lng) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(gps.lat * rad) * Math.cos(L.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  // GPS has a position AND the figure has coordinates AND it is within RADIUS.
  // (isCandidate also lets through figures without coordinates — those never get night rules.)
  function gpsConfirmed(f) {
    if (gps.status !== 'ok') return false;
    const d = distance(f);
    return d != null && d - Math.min(gps.acc || 0, 100) <= RADIUS;
  }
  function isCandidate(f) {
    if (gps.status !== 'ok') return true;                 // no position → don't filter
    const d = distance(f);
    if (d == null) return true;                           // no coordinates yet → always a candidate
    return d - Math.min(gps.acc || 0, 100) <= RADIUS;     // generous with poor accuracy
  }

  // ---------- Camera ----------
  let stream = null, running = false, session = 0;
  async function start() {
    $('find-start').classList.add('hidden');
    setStatus('Starting camera…');
    startGps();
    try {
      stream = window.Torch
        ? await window.Torch.findTorchStream({ width: { ideal: 1280 } })
        : await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false });
    } catch (err) {
      if (DEMO) { demoNoCamera(); return; }
      $('find-start-msg').textContent = err && err.name === 'NotAllowedError'
        ? 'Camera access was blocked. Allow it in your browser settings, then try again.'
        : 'The camera could not be started.';
      $('find-start').classList.remove('hidden');
      setStatus('No camera');
      return;
    }
    video.srcObject = stream;
    await video.play().catch(() => {});
    if (window.Torch) window.Torch.attach(stream, $('torch-btn'));
    darkTicks = 0;
    running = true;
    loop(++session);
  }
  function stop() {
    running = false; session++;
    if (window.Torch) window.Torch.detach();
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; video.srcObject = null;
  }
  $('find-start-btn').addEventListener('click', start);
  $('torch-btn').addEventListener('click', () => { torchByUser = true; });

  // ---------- Night ----------
  let darkTicks = 0, torchByUser = false, lumaEma = null;
  function updateNight() {
    const luma = window.Matcher.brightness ? window.Matcher.brightness() : null;
    if (luma == null) return;
    lumaEma = lumaEma == null ? luma : 0.7 * lumaEma + 0.3 * luma;
    const dark = luma < (window.Matcher.DARK_LUMA || 70);
    darkTicks = dark ? darkTicks + 1 : 0;
    // flash on by itself once it stays dark — unless the user has used the button
    if (darkTicks >= DARK_TICKS_FOR_TORCH && !torchByUser && window.Torch && window.Torch.supported() && !window.Torch.isOn()) {
      window.Torch.set(true);
    }
  }
  function isNight() {
    return (window.Torch && window.Torch.isOn()) || (lumaEma != null && lumaEma < (window.Matcher.DARK_LUMA || 70));
  }
  // unlock bar for a figure: lower at night, but only where GPS confirmed the spot
  function bar(f) {
    return f && isNight() && gpsConfirmed(f)
      ? { unlock: NIGHT_UNLOCK, spread: NIGHT_SPREAD }
      : { unlock: UNLOCK, spread: MIN_SPREAD };
  }
  window.addEventListener('pagehide', stop);
  let wasRunning = false;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { wasRunning = running; stop(); }
    else if (wasRunning) start();
  });

  // ---------- Matching loop ----------
  const prepared = {};          // id → Promise<{id, refs}>
  const ema = {};               // id → smoothed 0..1 score
  const last = {};              // id → last {inliers, good}
  let hits = { id: null, n: 0 };
  let shown = null;             // id of the figure whose drawing is on the overlay
  let tickMs = 0, unlocking = false;

  async function loop(s) {
    while (running && s === session && !unlocking) {
      const t0 = performance.now();
      try { await tick(); } catch (err) { console.warn('[find]', err); }
      tickMs = Math.round(performance.now() - t0);
      await new Promise((r) => setTimeout(r, TICK_PAUSE_MS));
    }
  }

  async function tick() {
    if (simulating) return;
    if (cvState !== 'ready') { setStatus(cvState === 'loading' ? 'Loading matcher…' : 'Matcher unavailable'); await window.Matcher.load().catch(() => {}); return; }
    const cands = figures.filter(isCandidate);
    if (cands.length === 0) {
      setStatus('Nothing nearby');
      $('find-hint').textContent = 'No figure is hiding close to here.';
      fade(null, 0);
      return;
    }
    $('find-hint').textContent = 'Point the camera at the spot.';
    const preps = await Promise.all(cands.map((f) => (prepared[f.id] ||= window.Matcher.prepare(f))));
    const results = await window.Matcher.match(video, preps);
    updateNight();

    let leader = null;
    for (const r of results) {
      last[r.id] = r;
      const b = bar(figureById(r.id));
      let raw = Math.max(0, Math.min(1, (r.inliers - SHOW) / Math.max(1, b.unlock - SHOW)));
      if (r.spread < b.spread) raw = Math.min(raw, 0.6);   // matches bunched on one small detail: never a full match
      ema[r.id] = 0.55 * (ema[r.id] || 0) + 0.45 * raw;
      if (!leader || ema[r.id] > ema[leader.id]) leader = r;
    }
    for (const id of Object.keys(ema)) if (!cands.some((f) => f.id === id)) ema[id] = 0;

    const best = results.reduce((a, b) => (b.inliers > (a ? a.inliers : -1) ? b : a), null);
    const bb = best && bar(figureById(best.id));
    if (best && best.inliers >= bb.unlock && best.spread >= bb.spread) hits = { id: best.id, n: hits.id === best.id ? hits.n + 1 : 1 };
    else hits = { id: null, n: 0 };

    const score = leader ? ema[leader.id] : 0;
    fade(score > 0.02 ? leader.id : null, score);
    $('find-score').textContent = Math.round(score * 100) + '%';
    $('find-meter').style.width = Math.round(score * 100) + '%';
    setStatus(score >= 0.7 ? 'Almost there…' : score >= 0.3 ? 'Getting warmer…' : 'Searching…');
    $('find-title').textContent = score >= 0.3 ? figureById(leader.id).title : 'Looking around…';

    trackHelp(cands, results);
    if (DEBUG) debugReadout(results);
    if (hits.n >= HITS_NEEDED) unlock(figureById(hits.id));
  }

  // ---------- Help: Feel stuck? / Can't unlock? ----------
  const since = {};        // id → ms when GPS first confirmed this spot (continuously)
  const strictSince = {};  // id → ms when the stricter fallback GPS rule first held
  const partial = {};      // id → the drawing showed (≥ SHOW inliers) while at the spot
  function readUnlocked() {
    try { return JSON.parse((DEMO ? sessionStorage : localStorage).getItem(DEMO ? DEMO_KEY : STORE_KEY)) || {}; } catch { return {}; }
  }
  function strictGps(f) { const d = distance(f); return d != null && d <= FALLBACK_RADIUS && gps.acc != null && gps.acc <= FALLBACK_ACC; }
  function trackHelp(cands, results) {
    const now = Date.now();
    for (const f of allFigures) {
      if (cands.includes(f) && gpsConfirmed(f)) since[f.id] ||= now; else { delete since[f.id]; delete partial[f.id]; }
      if (since[f.id] && strictGps(f)) strictSince[f.id] ||= now; else delete strictSince[f.id];
    }
    for (const r of results) if (since[r.id] && r.inliers >= SHOW) partial[r.id] = true;
    $('find-cant').classList.toggle('hidden', !cantFigure());
  }
  // the GPS-confirmed figure the user has been at longest (≥ CANT_AFTER_S), not yet found
  function cantFigure() {
    const u = readUnlocked(), now = Date.now();
    let best = null;
    for (const [id, t] of Object.entries(since)) {
      if (u[id] || (now - t) / 1000 < CANT_AFTER_S) continue;
      if (!best || t < since[best.id]) best = figureById(id);
    }
    return best;
  }
  $('find-stuck').addEventListener('click', () => {
    const near = allFigures.filter((f) => gpsConfirmed(f)).map((f) => f.id);
    window.Kvetch.stuck(allFigures, readUnlocked(), near);
  });
  $('find-cant').addEventListener('click', () => {
    const f = cantFigure();
    if (!f) return;
    const now = Date.now();
    const canForce = partial[f.id] && strictSince[f.id] && (now - strictSince[f.id]) / 1000 >= FALLBACK_AFTER_S;
    const body = document.createElement('div');
    body.innerHTML = `
      <p>Your phone says you are at the spot of <b>${window.Kvetch.esc(f.title)}</b>, but the camera can't lock on. Low light, reflections or a different angle can cause this.</p>
      <p class="sheet__lede">First try: step back so the whole object is in view, hold the phone still, and wait a second.</p>
      ${f.question ? `
        <p><b>Answer this to unlock instead:</b><br>${window.Kvetch.esc(f.question.q)}</p>
        <input type="text" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Your answer" />
        <p class="sheet__lede hidden" data-wrong>Not quite. Have another look around.</p>
        <div class="sheet__actions"><button class="btn" data-check>Check answer</button></div>` : ''}
      ${canForce ? `<div class="sheet__actions"><button class="btn" data-force>Unlock anyway</button></div>` : ''}
      ${!f.question && !canForce ? `<p class="sheet__note">If the drawing has shown up at least a little and you stay here for another minute, an "Unlock anyway" button appears here.</p>` : ''}`;
    const sh = window.Kvetch.sheet("Can't unlock?", body);
    body.querySelector('[data-check]')?.addEventListener('click', async () => {
      const ok = await window.Kvetch.checkAnswer(f, body.querySelector('input').value);
      if (ok) { sh.close(); unlock(f); } else body.querySelector('[data-wrong]').classList.remove('hidden');
    });
    body.querySelector('input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') body.querySelector('[data-check]').click(); });
    body.querySelector('[data-force]')?.addEventListener('click', () => { sh.close(); unlock(f); });
  });

  function debugReadout(results) {
    const el = $('find-debug');
    el.classList.remove('hidden');
    const t = window.Torch ? window.Torch.info() : {};
    const luma = window.Matcher.brightness ? window.Matcher.brightness() : null;
    const top = results.slice().sort((a, b) => b.inliers - a.inliers).slice(0, 3).map((r) => `${r.id} ${r.inliers}/${r.spread}`).join(' · ');
    el.textContent = [
      `luma ${luma == null ? '–' : Math.round(luma)} · night ${isNight()} · darkTicks ${darkTicks} · tick ${tickMs} ms`,
      `torch: supported ${window.Torch ? window.Torch.supported() : '–'} · on ${t.on} · tries ${t.tries} · byUser ${torchByUser}`,
      `  capTorch ${t.capTorch} · settingTorch ${t.settingTorch} · constraint ${t.supportedConstraint} · getCaps ${t.getCapabilities}`,
      `  track ${t.track}`,
      `  lastError ${t.lastError || '–'}`,
      `  caps ${t.capKeys || '–'}`,
      `gps ${gps.status} · acc ${gps.acc == null ? '–' : Math.round(gps.acc)} m`,
      `best ${top || '–'}`,
      `help: ${Object.keys(since).map((id) => id + ' ' + Math.round((Date.now() - since[id]) / 1000) + 's' + (partial[id] ? ' partial' : '') + (strictSince[id] ? ' strict' : '')).join(' · ') || '–'}`,
    ].join('\n');
  }

  function figureById(id) { return allFigures.find((f) => f.id === id); }
  function setStatus(t) { $('find-status').textContent = t; }

  // ---------- Overlay: drawing fades in with the score ----------
  function fade(id, score) {
    if (id !== shown) {
      shown = id;
      overlay.style.opacity = 0;
      if (!id) { overlay.removeAttribute('src'); return; }
      const f = figureById(id);
      overlay.style.setProperty('--fig-scale', f.scale || 1);
      if (f.drawing) lineArt(f.drawing).then((src) => { if (shown === id) overlay.src = src; });
    }
    if (id) overlay.style.opacity = (0.15 + 0.8 * score).toFixed(2);
  }

  // Same as app.js: white / light paper becomes transparent, darkness → black line opacity.
  const lineArtCache = {};
  function lineArt(url) {
    if (lineArtCache[url]) return lineArtCache[url];
    lineArtCache[url] = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
          const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const d = ctx.getImageData(0, 0, w, h), px = d.data;
          for (let i = 0; i < px.length; i += 4) {
            const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
            const a = Math.max(0, Math.min(1, (0.85 - lum / 255) / 0.85)) * (px[i + 3] / 255);
            px[i] = px[i + 1] = px[i + 2] = 0;
            px[i + 3] = Math.round(a * 255);
          }
          ctx.putImageData(d, 0, 0);
          resolve(c.toDataURL('image/png'));
        } catch (err) { resolve(encodeURI(url)); }
      };
      img.onerror = () => resolve(encodeURI(url));
      img.src = encodeURI(url);
    });
    return lineArtCache[url];
  }

  // ---------- Unlock → capture ceremony → player ----------
  function unlock(f) {
    if (!f || unlocking) return;
    unlocking = true;
    try {
      const store = DEMO ? sessionStorage : localStorage, key = DEMO ? DEMO_KEY : STORE_KEY;
      const u = JSON.parse(store.getItem(key) || '{}');
      u[f.id] = new Date().toISOString();
      store.setItem(key, JSON.stringify(u));
    } catch {}
    setStatus('Match');
    $('find-score').textContent = '100%';
    $('find-meter').style.width = '100%';
    $('find-title').textContent = f.title;
    const dest = (DEMO ? 'demo.html' : './') + '?f=' + encodeURIComponent(f.id) + '&new=1#listen';
    capture(f).then(() => { location.href = dest; });
  }

  async function capture(f) {
    const view = $('view-find'), cap = $('capture'), fig = $('capture-fig');
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // 1. Freeze the moment: the current camera frame becomes a still, the camera goes off.
    const still = $('camera-still');
    if (video.videoWidth) {
      try {
        const c = document.createElement('canvas');
        c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0);
        still.src = c.toDataURL('image/jpeg', 0.85);
      } catch {}
    }
    if (still.getAttribute('src')) still.classList.remove('hidden');
    stop();

    // The figure's line art, exactly where the overlay sat.
    let src = shown === f.id ? overlay.getAttribute('src') : null;
    if (!src && f.drawing) src = await lineArt(f.drawing);
    fig.style.setProperty('--fig-scale', f.scale || 1);
    if (src) { fig.src = src; if (fig.decode) await fig.decode().catch(() => {}); }
    else fig.removeAttribute('src');
    $('capture-name').textContent = f.title;

    // White blooms out of the centre of the drawing (same box as .cam-overlay: padding 96 top / 140 bottom).
    cap.style.setProperty('--cx', innerWidth / 2 + 'px');
    cap.style.setProperty('--cy', (innerHeight + 96 - 140) / 2 + 'px');

    try { if (navigator.vibrate) navigator.vibrate([30, 70, 30, 70, 160]); } catch {}
    cap.classList.remove('hidden');
    void cap.offsetWidth;                     // start the transitions from the current state

    view.classList.add('is-capturing');       // 2. figure lights up, scene goes dark
    await wait(reduce ? 350 : 1250);
    view.classList.add('is-bloom');           // 3. white fills the screen
    await wait(reduce ? 350 : 850);
    view.classList.add('is-white');           // 4. "Found — <name>" on white
    await wait(reduce ? 700 : 1300);
  }

  // ---------- Demo (find.html?demo): figure picker + Unlock ----------
  let simulating = false;
  // the drawing fades in like a real approach, then the capture ceremony
  async function approach(f) {
    simulating = true;
    for (let i = 0; i <= 24; i++) {
      const s = i / 24;
      fade(f.id, s);
      $('find-score').textContent = Math.round(s * 100) + '%';
      $('find-meter').style.width = Math.round(s * 100) + '%';
      setStatus(s >= 0.7 ? 'Almost there…' : s >= 0.3 ? 'Getting warmer…' : 'Searching…');
      $('find-title').textContent = s >= 0.3 ? f.title : 'Looking around…';
      await wait(100);
    }
    await wait(400);
    unlock(f);
  }
  let pick = null;
  function showSpotPhoto() {
    const f = pick && figureById(pick.value), still = $('camera-still');
    if (running || !f || !f.photos || !f.photos[0]) { still.classList.add('hidden'); return; }
    still.src = encodeURI(f.photos[0]);
    still.classList.remove('hidden');
  }
  function demoNoCamera() {
    $('find-start').classList.add('hidden');
    setStatus('No camera');
    $('find-hint').textContent = 'No camera: showing a photo of the spot. Pick a figure, then Unlock.';
    showSpotPhoto();
  }
  if (DEMO) {
    document.body.classList.add('demo');
    document.title = 'berlin Kvetch — Demo';
    const robots = document.createElement('meta'); robots.name = 'robots'; robots.content = 'noindex';
    document.head.appendChild(robots);
    const style = document.createElement('style');
    style.textContent = `
      .demo-badge { margin-left: .5em; padding: 1px 6px; border: 1px solid currentColor; font-size: 10px; letter-spacing: .12em; vertical-align: middle; }
      .demo-actions { display: inline-flex; gap: 8px; align-items: center; }
      .demo-pick { max-width: 46vw; font: inherit; font-size: 12px; padding: 6px 8px; background: transparent; color: inherit; border: 1px solid currentColor; border-radius: 0; }
      .demo-pick option { color: #000; }`;
    document.head.appendChild(style);
    const brand = document.querySelector('.cam-bar .brand-small');
    if (brand) brand.insertAdjacentHTML('beforeend', '<span class="demo-badge">DEMO</span>');
    const close = document.querySelector('.cam-bar a.icon-btn');
    if (close) close.href = 'demo.html';

    const box = document.createElement('span');
    box.className = 'demo-actions';
    pick = document.createElement('select');
    pick.className = 'demo-pick';
    pick.setAttribute('aria-label', 'Figure to unlock');
    for (const f of allFigures.filter((x) => x.drawing)) pick.add(new Option(f.title, f.id));
    const btn = document.createElement('button');
    btn.className = 'btn btn--light btn--small';
    btn.textContent = 'Unlock';
    btn.addEventListener('click', () => {
      const f = pick && figureById(pick.value);
      if (f && !simulating && !unlocking) { $('find-start').classList.add('hidden'); approach(f); }
    });
    pick.addEventListener('change', showSpotPhoto);
    box.append(pick, btn);
    document.querySelector('.cam-foot__row').appendChild(box);
    $('find-start-msg').textContent = 'Demo: start the camera anywhere, or just pick a figure and press Unlock.';
  }

  // ---------- ?demo&celebrate preview ----------
  async function runPreview() {
    const f = figureById(q.get('celebrate')) || allFigures.find((x) => x.drawing) || allFigures[0];
    if (!f) return;
    $('find-start').classList.add('hidden');
    $('find-hint').textContent = 'Preview: no camera, simulated match.';
    const still = $('camera-still');
    if (f.photos && f.photos[0]) { still.src = encodeURI(f.photos[0]); still.classList.remove('hidden'); }
    await wait(600);
    approach(f);
  }
  if (PREVIEW) runPreview();
})();
