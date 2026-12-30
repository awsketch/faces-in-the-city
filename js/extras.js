// extras.js — small shared features for the app (index.html, demo.html) and the camera (find.html):
//
//   Kvetch.sheet(title, content)         bottom sheet (Editorial Noir); content = HTML string or element
//   Kvetch.stuck(figures, unlocked, near) "Feel stuck?" sheet: the hint of every figure not found yet
//                                         (meta.json "hint"); figures in `near` (ids, from GPS) first.
//                                         Hints are hidden behind "Show hint" so nothing is spoiled.
//   Kvetch.checkAnswer(figure, text)     → Promise<boolean>: spot question (meta.json "question"),
//                                         compared as a SHA-256 hash, so the answer is not in index.json
//   Kvetch.kiezStatus(figures, unlocked) → [{ kiez, figures, found, total, complete, bonus }]
//                                         (meta.json "kiez"; a figure with "bonus": true is the reward
//                                         figure of its kiez: unlocked once all the others are found)
//   Kvetch.kiezPoster(kiez, figures)     → Promise<Blob> PNG: the kiez badge / poster to share
//   Kvetch.share(blob, name)             Web Share (phone) or download
window.Kvetch = (function () {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- Sheet ----------
  let open = null;
  function close() {
    if (!open) return;
    const el = open; open = null;
    el.classList.remove('is-open');
    setTimeout(() => el.remove(), 250);
  }
  function sheet(title, content) {
    close();
    const el = document.createElement('div');
    el.className = 'sheet';
    el.innerHTML = `
      <div class="sheet__scrim" data-close></div>
      <section class="sheet__panel" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <header class="sheet__head">
          <h2 class="sheet__title">${esc(title)}</h2>
          <button class="icon-btn" data-close aria-label="Close"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
        </header>
        <div class="sheet__body"></div>
      </section>`;
    const body = el.querySelector('.sheet__body');
    if (typeof content === 'string') body.innerHTML = content; else if (content) body.appendChild(content);
    el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
    document.body.appendChild(el);
    open = el;
    requestAnimationFrame(() => el.classList.add('is-open'));
    return { el, body, close };
  }

  // ---------- Feel stuck? ----------
  function stuck(figures, unlocked, near = []) {
    const todo = figures.filter((f) => !unlocked[f.id] && !f.bonus && f.drawing);
    todo.sort((a, b) => (near.includes(b.id) ? 1 : 0) - (near.includes(a.id) ? 1 : 0));
    const list = document.createElement('div');
    if (!todo.length) list.innerHTML = '<p>You have found every figure. Nothing left to hint at.</p>';
    else {
      list.innerHTML = '<p class="sheet__lede">Pick the figure from your card. The hint is hidden until you tap it.</p>';
      for (const f of todo) {
        const row = document.createElement('div');
        row.className = 'hint-row';
        row.innerHTML = `
          <div class="hint-row__head">
            <span class="hint-row__name">${esc(f.title)}</span>
            ${near.includes(f.id) ? '<span class="label-caps">Close by</span>' : ''}
          </div>
          <button class="btn btn--small hint-row__btn">Show hint</button>
          <p class="hint-row__text hidden"></p>`;
        row.querySelector('.hint-row__text').textContent = f.hint || 'No hint for this one yet. Stand where the map on your card points and look for the object the drawing sits on.';
        row.querySelector('button').addEventListener('click', (e) => {
          e.currentTarget.remove();
          row.querySelector('.hint-row__text').classList.remove('hidden');
        });
        list.appendChild(row);
      }
      list.insertAdjacentHTML('beforeend', '<p class="sheet__note">Tip: keep the whole object in view, hold still for a second, and step back a little if you are very close.</p>');
    }
    return sheet('Feel stuck?', list);
  }

  // ---------- Spot question ----------
  const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');
  async function sha256(s) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function checkAnswer(f, text) {
    if (!f || !f.question || !Array.isArray(f.question.answers)) return false;
    try { return f.question.answers.includes(await sha256('kvetch:' + norm(text))); } catch { return false; }
  }

  // ---------- Kiez ----------
  function kiezStatus(figures, unlocked) {
    const groups = {};
    for (const f of figures) if (f.kiez) (groups[f.kiez] ||= []).push(f);
    return Object.entries(groups).map(([kiez, fs]) => {
      const regular = fs.filter((f) => !f.bonus), bonus = fs.find((f) => f.bonus) || null;
      const found = regular.filter((f) => unlocked[f.id]).length;
      return { kiez, figures: regular, found, total: regular.length, complete: regular.length > 0 && found === regular.length, bonus };
    });
  }

  function loadImg(src) {
    return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = encodeURI(src); });
  }
  async function kiezPoster(kiez, figures) {
    try { await document.fonts.load('700 80px Epilogue'); } catch {}
    const W = 1080, H = 1350, c = document.createElement('canvas');
    c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
    x.fillStyle = '#000'; x.fillRect(0, 0, W, 260);
    x.fillStyle = '#fff';
    x.font = '400 40px Epilogue, Arial'; x.fillText('berlin', 72, 110);
    x.font = '700 40px Epilogue, Arial'; x.fillText('Kvetch', 72 + x.measureText('berlin ').width + 6, 110);
    x.font = '700 92px Epilogue, Arial'; x.fillText(kiez.toUpperCase(), 72, 210, W - 144);
    const imgs = (await Promise.all(figures.filter((f) => f.drawing).map((f) => loadImg(f.drawing)))).filter(Boolean);
    const n = Math.max(1, imgs.length), cols = n <= 4 ? 2 : 3, rows = Math.ceil(n / cols);
    const gx = 72, gy = 320, gw = W - 144, gh = H - 320 - 200, cw = gw / cols, ch = gh / rows;
    x.strokeStyle = '#000'; x.lineWidth = 3;
    imgs.forEach((im, i) => {
      const cx = gx + (i % cols) * cw, cy = gy + Math.floor(i / cols) * ch;
      x.strokeRect(cx, cy, cw, ch);
      const k = Math.min((cw - 40) / im.width, (ch - 40) / im.height);
      x.drawImage(im, cx + (cw - im.width * k) / 2, cy + (ch - im.height * k) / 2, im.width * k, im.height * k);
    });
    x.fillStyle = '#000';
    x.font = '600 30px Inter, Arial';
    x.fillText(`ALL ${figures.length} FIGURES FOUND`, 72, H - 110);
    x.font = '400 28px Inter, Arial';
    x.fillText('They kvetched. You listened.', 72, H - 64);
    return new Promise((res) => c.toBlob(res, 'image/png'));
  }
  async function share(blob, name) {
    const file = new File([blob], name, { type: 'image/png' });
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  return { sheet, close, stuck, checkAnswer, kiezStatus, kiezPoster, share, esc };
})();
