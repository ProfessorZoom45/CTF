// Shared viewport embers for Carry The Flame.
(() => {
  if (window.CTFEmbers) return;
  window.CTFEmbers = true;

  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  const settingsKey = 'ctf:settings';
  let layers = [];
  let width = 0;
  let height = 0;
  let frameId = 0;
  let lastFrame = null;

  function makeLayer(id, foreground) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) return null;
    canvas.id = id;
    canvas.className = foreground ? 'ctf-ember-layer ctf-ember-front' : 'ctf-ember-layer';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.prepend(canvas);
    return { canvas, context, foreground, particles: [] };
  }

  function makeParticle(foreground, initial = false) {
    return {
      x: Math.random() * width,
      y: initial ? Math.random() * height : height + 12,
      radius: foreground ? 1 + Math.random() * 1.5 : .5 + Math.random() * 1.5,
      speed: foreground ? 16 + Math.random() * 19 : 25 + Math.random() * 35,
      drift: (Math.random() - .5) * 22,
      phase: Math.random() * Math.PI * 2,
      brightness: .4 + Math.random() * .6
    };
  }

  function resize() {
    width = document.documentElement.clientWidth;
    height = innerHeight;
    const scale = Math.min(devicePixelRatio || 1, 2);
    const compact = width < 650;
    for (const { canvas, context, foreground, particles } of layers) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      particles.length = foreground ? (compact ? 12 : 22) : (compact ? 30 : 55);
      for (let i = 0; i < particles.length; i++) particles[i] = makeParticle(foreground, true);
    }
  }

  function motionIsReduced() {
    if (motionPreference.matches || document.body.classList.contains('reduced-motion')) return true;
    try {
      return JSON.parse(localStorage.getItem(settingsKey) || '{}')?.motion === true;
    } catch {
      return false;
    }
  }

  function paint(now) {
    const seconds = lastFrame === null ? 0 : Math.min((now - lastFrame) / 1000, .05);
    lastFrame = now;
    for (const { context, foreground, particles } of layers) {
      context.clearRect(0, 0, width, height);
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.y -= p.speed * seconds;
        p.x += (p.drift + Math.sin(p.y * .012 + p.phase) * 16) * seconds;
        if (p.y < -15 || p.x < -20 || p.x > width + 20) {
          particles[i] = makeParticle(foreground);
          continue;
        }
        const alpha = Math.max(0, Math.min(1, p.y / (height * .22))) * p.brightness;
        context.beginPath();
        context.arc(p.x, p.y, p.radius * 3, 0, Math.PI * 2);
        context.fillStyle = `rgba(255,106,0,${alpha * .12})`;
        context.fill();
        context.beginPath();
        context.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        context.fillStyle = `rgba(255,164,63,${alpha * .72})`;
        context.fill();
      }
    }
    frameId = requestAnimationFrame(paint);
  }

  function syncMotion() {
    const reduced = motionIsReduced();
    for (const { canvas } of layers) canvas.hidden = reduced;
    const shouldAnimate = !reduced && !document.hidden;
    if (shouldAnimate && !frameId) {
      resize();
      frameId = requestAnimationFrame(paint);
    } else if (!shouldAnimate && frameId) {
      cancelAnimationFrame(frameId);
      frameId = 0;
      lastFrame = null;
    }
  }

  function init() {
    const style = document.createElement('style');
    style.textContent = `
      body:has(> .ctf-ember-layer) { isolation: isolate; }
      .ctf-ember-layer {
        position: fixed;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        z-index: -1;
        opacity: .8;
      }
      .ctf-ember-layer.ctf-ember-front { z-index: 2; opacity: .6; }
      .ctf-ember-layer[hidden] { display: none; }
    `;
    document.head.append(style);
    layers = [makeLayer('ctf-embers-canvas', false), makeLayer('ctf-embers-foreground', true)].filter(Boolean);
    if (!layers.length) return;

    syncMotion();
    addEventListener('resize', () => { if (frameId) resize(); }, { passive: true });
    addEventListener('storage', event => { if (!event.key || event.key === settingsKey) syncMotion(); });
    document.addEventListener('visibilitychange', syncMotion);
    motionPreference.addEventListener('change', syncMotion);
    new MutationObserver(syncMotion).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
