// torch.js — the camera flashlight ("torch") for the camera page (find.html).
//
// Uses the camera stream that find.js already opens: no extra permission.
//   Android Chrome / Samsung Internet: yes (rear camera with a flash)
//   iPhone, iOS 17.4+ (all iOS browsers are WebKit): yes
//   Desktop, front cameras, Firefox on Android: no → the button stays hidden
//
// Quirks handled here:
//   - iOS 18 getSettings().torch reports a stale value → own on/off state.
//   - getSupportedConstraints().torch can be wrong on iOS → read the track's capabilities.
//   - Multi-lens Android phones: facingMode 'environment' sometimes opens a lens
//     without a flash → findTorchStream() tries the other rear lenses.
//
//   Torch.findTorchStream(videoConstraints)  replaces getUserMedia
//   Torch.attach(stream, button)             shows the button if the camera has a torch
//   Torch.detach()                           torch off; call before stopping the tracks
//   Torch.set(true|false), Torch.isOn(), Torch.supported()

window.Torch = (function () {
  let track = null, button = null, on = false, lastError = null, tries = 0;

  function hasTorch(t) {
    try { return !!(t && t.getCapabilities && t.getCapabilities().torch); } catch (_) { return false; }
  }

  async function set(value) {
    if (!track || !hasTorch(track)) return false;
    tries++;
    try { await track.applyConstraints({ advanced: [{ torch: !!value }] }); on = !!value; lastError = null; }
    catch (err) {
      // some WebKit builds only accept the plain (non-advanced) form
      try { await track.applyConstraints({ torch: !!value }); on = !!value; lastError = 'advanced failed: ' + (err && err.name); }
      catch (err2) { console.warn('[torch]', err, err2); on = false; lastError = (err2 && (err2.name + ': ' + err2.message)) || String(err2); }
    }
    render();
    return on;
  }

  function render() {
    if (!button) return;
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
    button.setAttribute('aria-label', on ? 'Flash off' : 'Flash on');
    button.classList.toggle('is-on', on);
    const icon = button.querySelector('.material-symbols-outlined');
    if (icon) icon.textContent = on ? 'flashlight_off' : 'flashlight_on';
  }
  function onClick() { set(!on); }

  async function findTorchStream(video = {}) {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, ...video }, audio: false });
    const first = stream.getVideoTracks()[0];
    if (hasTorch(first)) return stream;
    try {
      const currentId = first.getSettings().deviceId;
      const others = (await navigator.mediaDevices.enumerateDevices()).filter((d) =>
        d.kind === 'videoinput' && d.deviceId && d.deviceId !== currentId && !/front|user|facetime|vorder/i.test(d.label));
      for (const d of others) {
        let s;
        try { s = await navigator.mediaDevices.getUserMedia({ video: { ...video, deviceId: { exact: d.deviceId } }, audio: false }); }
        catch (_) { continue; }
        if (hasTorch(s.getVideoTracks()[0])) { stream.getTracks().forEach((t) => t.stop()); return s; }
        s.getTracks().forEach((t) => t.stop());
      }
    } catch (err) { console.warn('[torch] lens fallback', err); }
    return stream;   // no lens with a torch → the first stream, button stays hidden
  }

  function attach(stream, btn) {
    detach();
    track = stream ? stream.getVideoTracks()[0] : null;
    button = btn || null;
    on = false;
    if (button) { button.addEventListener('click', onClick); render(); }
    const show = () => { if (button) button.classList.toggle('hidden', !hasTorch(track)); };
    show();
    setTimeout(show, 700);   // some phones report the torch only once frames flow
    setTimeout(show, 2000);
    return hasTorch(track);
  }

  function detach() {
    if (track && on) { try { track.applyConstraints({ advanced: [{ torch: false }] }); } catch (_) {} }
    if (button) { button.removeEventListener('click', onClick); on = false; render(); }
    track = null; button = null; on = false;
  }

  // For find.html?debug=1: why the torch does (not) work on this phone
  function info() {
    let caps = null, settings = null;
    try { caps = track && track.getCapabilities ? track.getCapabilities() : null; } catch (_) {}
    try { settings = track && track.getSettings ? track.getSettings() : null; } catch (_) {}
    return {
      track: track ? track.label || '(no label)' : '(none)',
      getCapabilities: Boolean(track && track.getCapabilities),
      capTorch: caps ? caps.torch : undefined,
      capKeys: caps ? Object.keys(caps).join(',') : '',
      settingTorch: settings ? settings.torch : undefined,
      supportedConstraint: Boolean(navigator.mediaDevices && navigator.mediaDevices.getSupportedConstraints && navigator.mediaDevices.getSupportedConstraints().torch),
      on, tries, lastError,
    };
  }

  return { findTorchStream, attach, detach, set, info, isOn: () => on, supported: () => hasTorch(track) };
})();
