/* =========================================================
   madhup.  — small bits of behaviour, no libraries.
   ========================================================= */
const root = document.documentElement;
const $ = id => document.getElementById(id);   // pages share this script; parts skip themselves if their elements aren't on the page
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
};

/* ---------- Time of day in India ----------
   Used for the avatar's sleepiness.
   For testing, add ?t=dawn, ?t=day, ?t=dusk or ?t=night to the address. */
const TIME_TEST = { dawn: 6.5, day: 12, dusk: 18, night: 23.5 }[new URLSearchParams(location.search).get('t')];
function istHour() {
  if (TIME_TEST !== undefined) return TIME_TEST;
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date());
  const get = t => +p.find(x => x.type === t).value;
  return (get('hour') % 24) + get('minute') / 60;
}
function updateMood() {
  const h = istHour();
  root.dataset.mood = h >= 23 || h < 6 ? 'sleepy' : 'awake';   // i'm asleep from 11pm to 6am (india time)
}
updateMood(); setInterval(updateMood, 60000);

/* ---------- Theme ---------- */
if (!root.dataset.theme) {
  root.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
$('themeBtn')?.addEventListener('click', () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  store.set('theme', root.dataset.theme);
});

/* ---------- Sound (synthesised with Web Audio — no files) ----------
   Everything runs through one quiet master bus with a compressor and a
   small generated "room" reverb, so sounds blend instead of clicking. */
const sfx = (() => {
  let ctx = null, noise = null, bus = null, master = null, voices = 0;
  // volume 0..10 (7 = the original loudness); remembered between visits
  let level = Math.min(10, Math.max(0, parseInt(store.get('volume') ?? '7', 10) || 0));
  const gainFor = l => l <= 0 ? 0 : 1.35 * Math.pow(l / 7, 1.6);
  const MAX_VOICES = 6;
  const enabled = () => root.dataset.sound !== 'off' && level > 0;

  // Browsers only allow sound after the visitor clicks, taps or presses a key
  // (scrolling doesn't count). We set the engine up straight away anyway, so
  // that browsers which already allow sound for this site play it from the
  // very first keystroke, and resume it on the first real interaction otherwise.
  function unlock() {
    if (ctx) { if (ctx.state !== 'running') ctx.resume().catch(() => {}); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { ctx = new AC(); } catch (e) { return; }
    if (ctx.state !== 'running') ctx.resume().catch(() => {});

    // white noise, reused for key taps
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // master: bus -> compressor -> volume -> speakers, plus a reverb send
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.ratio.value = 4;
    master = ctx.createGain(); master.gain.value = gainFor(level);
    bus = ctx.createGain();
    bus.connect(comp).connect(master).connect(ctx.destination);

    const len = ctx.sampleRate * 1.8, ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const b = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) b[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    const verb = ctx.createConvolver(); verb.buffer = ir;
    const wet = ctx.createGain(); wet.gain.value = 0.22;
    bus.connect(verb).connect(wet).connect(comp);
  }
  // every kind of interaction that browsers accept as "the visitor did something"
  ['pointerdown', 'pointerup', 'mousedown', 'keydown', 'touchstart', 'touchend', 'click'].forEach(e =>
    addEventListener(e, unlock, { passive: true, capture: true }));
  unlock();   // try right away

  const ready = () => enabled() && ctx && ctx.state === 'running';

  function burst({ freq, q = 1, dur = 0.03, gain = 0.1, type = 'bandpass' }) {
    const t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = noise;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(bus);
    src.start(t, Math.random() * 0.9, dur + 0.02);
  }
  function tone(freq, { to = freq, dur = 0.06, gain = 0.08, type = 'sine', delay = 0 } = {}) {
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(bus);
    o.start(t); o.stop(t + dur + 0.02);
  }
  // Soft marimba-like note: fundamental + a quiet 4th harmonic, fast attack, gentle decay.
  function mallet(freq, { gain = 0.09, dur = 1.4, delay = 0 } = {}) {
    if (voices >= MAX_VOICES) return;
    voices++;
    const t = ctx.currentTime + delay;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(bus);
    [[1, 1], [4, 0.12], [10, 0.02]].forEach(([mult, amp]) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = freq * mult;
      const og = ctx.createGain(); og.gain.value = amp;
      if (mult > 1) { og.gain.setValueAtTime(amp, t); og.gain.exponentialRampToValueAtTime(0.0001, t + dur / (mult * 0.8)); }
      o.connect(og).connect(g); o.start(t); o.stop(t + dur + 0.05);
    });
    setTimeout(() => voices--, (delay + dur) * 1000);
  }

  let drone = null;
  return {
    unlock,
    get volume() { return level; },
    get blocked() { return !ctx || ctx.state !== 'running'; },   // browser hasn't let us play yet
    setVolume(l) {
      level = Math.min(10, Math.max(0, Math.round(l)));
      store.set('volume', String(level));
      if (master) master.gain.setTargetAtTime(gainFor(level), ctx.currentTime, 0.02);
    },
    key() {
      if (!ready()) return;
      burst({ freq: 1800 + Math.random() * 1600, q: 2.5, dur: 0.022, gain: 0.06 });
      burst({ freq: 180 + Math.random() * 60, q: 1, dur: 0.03, gain: 0.04, type: 'lowpass' });
    },
    click() {
      if (!ready()) return;
      tone(1100, { to: 700, dur: 0.045, gain: 0.06 });
    },
    hover() {
      if (!ready()) return;
      burst({ freq: 4200, q: 3, dur: 0.012, gain: 0.02 });
    },
    // hover over items: a soft rising "bloop" sitting on a muted key thock.
    // `step` walks up a five-note scale, so moving down a list plays a little tune.
    bubble(step = 0, soft = false) {
      if (!ready()) return;
      const now = performance.now();
      if (now - (this._lastBubble || 0) < 45) return;   // no machine-gunning
      this._lastBubble = now;
      const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5];
      const f = scale[((step % scale.length) + scale.length) % scale.length];
      const k = soft ? 0.55 : 1;
      tone(f * 0.62, { to: f, dur: 0.09, gain: 0.055 * k });          // bloop
      burst({ freq: 520, q: 1.2, dur: 0.035, gain: 0.07 * k, type: 'lowpass' }); // thock
      burst({ freq: 2600, q: 3, dur: 0.01, gain: 0.015 * k });        // tiny key click
    },
    chime(up = true) {
      if (!ctx) return;
      const [a, b] = up ? [659.25, 987.77] : [987.77, 659.25];
      mallet(a, { gain: 0.07, dur: 0.8 });
      mallet(b, { gain: 0.07, dur: 1.0, delay: 0.08 });
    },
    // thocky mechanical key: a low felt "thock" + a soft upper click, a little different every time
    thock(space = false) {
      if (!ready()) return;
      const r = Math.random();
      burst({ freq: (space ? 260 : 420) + r * 160, q: 1.4, dur: space ? 0.07 : 0.05, gain: space ? 0.16 : 0.12, type: 'lowpass' });
      tone((space ? 110 : 150) + r * 40, { to: (space ? 70 : 90) + r * 20, dur: 0.05, gain: space ? 0.08 : 0.06 });
      burst({ freq: 2200 + r * 900, q: 3, dur: 0.012, gain: 0.025 });
    },
    // question button: a soft, round "pop"
    pop() {
      if (!ready()) return;
      tone(380, { to: 920, dur: 0.07, gain: 0.07 });
      mallet(1318.5, { gain: 0.035, dur: 0.35, delay: 0.05 });
    },
    // a cheerful little "hi!" — two quick rising notes
    hi() {
      if (!ready()) return;
      mallet(783.99, { gain: 0.07, dur: 0.5 });
      mallet(1174.66, { gain: 0.06, dur: 0.8, delay: 0.09 });
    },
    // pencil scratch: thin, bright, papery noise grains. `level` (0..1) follows pen speed.
    scratch(level) {
      if (!ready() || level <= 0.02) return;
      const grains = 1 + Math.round(level * 3);
      for (let i = 0; i < grains; i++)
        burst({ freq: 3200 + Math.random() * 4200, q: 0.9 + Math.random() * 1.4, dur: 0.008 + Math.random() * 0.02, gain: (0.012 + Math.random() * 0.03) * (0.35 + level) });
      if (Math.random() < 0.3) burst({ freq: 1400 + Math.random() * 600, q: 1.2, dur: 0.03, gain: 0.012 * (0.4 + level) });
    },
    // a loop closed: a small two-note chime that climbs a little with each loop
    loopChime(n = 1) {
      if (!ready()) return;
      const scale = [659.25, 783.99, 880, 1046.5, 1174.66];
      const f = scale[(n - 1) % scale.length];
      mallet(f, { gain: 0.06, dur: 0.9 });
      mallet(f * 1.5, { gain: 0.045, dur: 1.1, delay: 0.07 });
    },
    // balloon pop: a sharp snap of noise and a quick falling blip
    balloonPop() {
      if (!ready()) return;
      burst({ freq: 2400, q: 0.7, dur: 0.035, gain: 0.14 });
      burst({ freq: 300, q: 1, dur: 0.05, gain: 0.08, type: 'lowpass' });
      tone(900, { to: 260, dur: 0.06, gain: 0.05 });
    },
    // wiping the page clean: a soft eraser swish
    wipe() {
      if (!ready()) return;
      for (let i = 0; i < 6; i++)
        setTimeout(() => burst({ freq: 900 + Math.random() * 1800, q: 0.6, dur: 0.07, gain: 0.05 }), i * 35);
    },
    // rustle: a handful of tiny filtered-noise grains, like brushing through leaves.
    // `level` (0..1) follows how fast the cursor moves: faster = louder, denser, brighter.
    rustle(level) {
      if (!ready() || level <= 0.02) return;
      const grains = 1 + Math.round(level * 4);
      for (let i = 0; i < grains; i++) {
        burst({
          freq: 1600 + Math.random() * (2500 + level * 3500),
          q: 0.7 + Math.random() * 1.6,
          dur: 0.012 + Math.random() * 0.035,
          gain: (0.02 + Math.random() * 0.045) * level,
        });
      }
      // now and then a softer, lower swish under the crackle
      if (Math.random() < 0.25 + level * 0.4)
        burst({ freq: 650 + Math.random() * 500, q: 0.8, dur: 0.07 + Math.random() * 0.06, gain: 0.04 * level });
    },
  };
})();

// Click sound on anything marked data-sfx
document.addEventListener('pointerdown', e => {
  if (e.target.closest('[data-sfx]') && !e.target.closest('#soundBtn, #soundText')) sfx.click();
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && document.activeElement?.matches('[data-sfx]')) sfx.click();
});
// Soft tick when moving across projects / pills
// Avatar speech bubble: says "hi :)" on hover/tap, and types out answers to questions.
const avatarTalk = (() => {
  const av = $('avatar');
  if (!av) return { answer() {}, hide() {}, isAnswering: () => false };
  const bubble = av.querySelector('.bubble');
  let hideTimer, typeTimer, lastHi = 0, answering = false;

  const show = () => av.classList.add('say');
  const hide = () => { av.classList.remove('say'); answering = false; };

  function hi() {
    if (answering) return;                       // don't interrupt an answer
    clearTimeout(hideTimer);
    bubble.classList.remove('long');
    bubble.textContent = 'hi :)';
    if (!av.classList.contains('say') && performance.now() - lastHi > 600) { sfx.hi(); lastHi = performance.now(); }
    show();
  }
  av.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') hi(); });
  // click (or tap) the avatar several times quickly and it gets surprised
  let taps = [];
  av.addEventListener('pointerdown', () => {
    const now = performance.now();
    taps = taps.filter(t => now - t < 900).concat(now);
    if (taps.length >= 3) {
      taps = [];
      $('face')?.surprise?.();
      sfx.pop();
      answer(['woah, easy there!', 'hey! that tickles.', 'okay okay, i\'m awake!'][Math.floor(Math.random() * 3)]);
    }
  });
  av.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !answering) hide(); });

  // ---- pick the avatar up and throw it; it springs back home ----
  let drag = null, spring = null;
  const place = (x, y, r) => { av.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${r.toFixed(2)}deg)`; };
  av.addEventListener('pointerdown', e => {
    if (e.button) return;
    cancelAnimationFrame(spring);
    const cur = av._pos || { x: 0, y: 0, r: 0 };
    drag = { sx: e.clientX - cur.x, sy: e.clientY - cur.y, x: cur.x, y: cur.y, r: cur.r, vx: 0, vy: 0, t: performance.now(), moved: false, id: e.pointerId };
  });
  av.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const nx = e.clientX - drag.sx, ny = e.clientY - drag.sy;
    if (!drag.moved) {
      if (Math.hypot(nx - drag.x, ny - drag.y) < 6) return;     // still just a tap
      drag.moved = true;
      av.setPointerCapture(e.pointerId);
      av.classList.add('dragging'); hide();
      $('face')?.surprise?.(); sfx.pop();
    }
    const now = performance.now(), dt = Math.max(8, now - drag.t);
    drag.vx = (nx - drag.x) / dt * 16; drag.vy = (ny - drag.y) / dt * 16; drag.t = now;
    drag.x = nx; drag.y = ny;
    drag.r += (Math.max(-25, Math.min(25, drag.vx * 1.6)) - drag.r) * 0.3;   // swings with the movement
    av._pos = { x: drag.x, y: drag.y, r: drag.r };
    place(drag.x, drag.y, drag.r);
  });
  function letGo(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const d = drag; drag = null;
    if (!d.moved) return;
    av.classList.remove('dragging');
    sfx.bubble(4);
    if (reduceMotion) { av._pos = null; av.style.transform = ''; return; }
    // springy return home, keeping some of the throw
    let { x, y, r, vx, vy } = d, vr = 0;
    (function step() {
      vx = (vx - x * 0.09) * 0.8; vy = (vy - y * 0.09) * 0.8; vr = (vr - r * 0.12) * 0.75;
      x += vx; y += vy; r += vr;
      av._pos = { x, y, r };
      if (Math.abs(x) + Math.abs(y) + Math.abs(vx) + Math.abs(vy) + Math.abs(r) < 0.4) {
        av._pos = null; av.style.transform = '';
        answer(['hey! put me down!', 'whoa, where are we going?', 'okay… back home.', "that was fun. again?"][Math.floor(Math.random() * 4)]);
        return;
      }
      place(x, y, r);
      spring = requestAnimationFrame(step);
    })();
  }
  av.addEventListener('pointerup', letGo);
  av.addEventListener('pointercancel', letGo);
  av.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse') return;
    sfx.unlock(); hi();
    if (!answering) hideTimer = setTimeout(hide, 2200);
  });

  // Type `text` into the bubble with thocky key sounds.
  function answer(text) {
    clearTimeout(hideTimer); clearTimeout(typeTimer);
    answering = true;
    bubble.classList.add('long');
    bubble.textContent = '';
    show();
    // bring the avatar into view if the visitor has scrolled away
    const r = av.getBoundingClientRect();
    if (r.top < 60 || r.bottom > innerHeight) av.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });

    if (reduceMotion) { bubble.textContent = text; return done(); }
    const out = document.createTextNode(''), caret = document.createElement('span');
    caret.className = 'tcaret';
    bubble.append(out, caret);
    let i = 0;
    (function next() {
      const ch = text[i++];
      out.data += ch;
      if (ch !== ' ' || i % 2) sfx.thock(ch === ' ');
      if (i < text.length) {
        const pause = /[.,!?]/.test(ch) ? 140 : 26;   // little breath after punctuation
        typeTimer = setTimeout(next, pause + Math.random() * 30);
      } else { caret.remove(); done(); }
      keepVisible();
    })();
    // if the bubble grows up under the sticky nav, scroll just enough to show it
    function keepVisible() {
      const top = bubble.getBoundingClientRect().top, navH = 64;
      if (top < navH) scrollBy({ top: top - navH - 8, behavior: 'auto' });
    }
    function done() { hideTimer = setTimeout(hide, Math.max(5000, text.length * 90)); }
  }
  return { answer, hide, isAnswering: () => answering };
})();

/* ---------- "more about me" ----------
   Edit this list: each question appears as a button, and its answer is
   typed out in the speech bubble next to the avatar. */
const QUESTIONS = [
  { q: 'what are you working towards?',
    a: "jee 2028 is the big one right now. building things is the passion that runs alongside it." },
  { q: 'why math?',
    a: "it's the most logical thing there is. everything is rigorous, and if you're brave enough, you can derive it yourself. it doesn't always show up in real life, but i'm here for the love of the game." },
  { q: 'which project are you proudest of?',
    a: "problemset.in, no contest." },
  { q: 'what are you bad at?',
    a: "art, and i'll own it. drawing is not my strong suit." },
  { q: 'a book that changed how you think?',
    a: "the almanack of naval ravikant. one of the most eye-opening books out there, and somehow still overlooked." },
];
(() => {
  const btn = $('askBtn');
  if (!btn) return;
  const panel = document.getElementById('ask');
  const list = document.getElementById('questions');
  const live = document.getElementById('answerLive');

  QUESTIONS.forEach(({ q, a }) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'q'; b.textContent = q;
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      sfx.pop();
      list.querySelectorAll('.q').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      live.textContent = a;
      setTimeout(() => avatarTalk.answer(a), 120);   // let the pop finish before typing starts
    });
    list.appendChild(b);
  });

  btn.addEventListener('click', () => {
    sfx.click();
    const open = panel.hidden;
    panel.hidden = !open;
    panel.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
    if (!open) { avatarTalk.hide(); list.querySelectorAll('.q').forEach(x => x.setAttribute('aria-pressed', 'false')); }
  });
})();

// Bubble-thock when the cursor moves onto an item. Each list plays its own rising scale.
[['.projects a', 0], ['.pill', 2], ['.nav-links a', 4]].forEach(([sel, base]) =>
  document.querySelectorAll(sel).forEach((el, i) =>
    el.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') sfx.bubble(base + i); })));
// softer bubbles for the smaller things: icons, the logo, links in text and the terminal
const SOFT_HOVER = [['.icon-btn', 6], ['.logo', 3], ['.back, .prose a.dot, .ul, .term a, .linkish, .vol-mute', 1]];
document.addEventListener('pointerover', e => {
  if (e.pointerType !== 'mouse') return;
  for (const [sel, base] of SOFT_HOVER) {
    const el = e.target.closest(sel);
    if (el && !el.contains(e.relatedTarget)) {
      const sibs = el.parentNode ? [...el.parentNode.children] : [];
      return sfx.bubble(base + Math.max(0, sibs.indexOf(el)), true);
    }
  }
});
// question chips are created later, so listen on their container
$('questions')?.addEventListener('pointerover', e => {
  const q = e.target.closest('.q');
  if (!q || e.pointerType !== 'mouse' || q.contains(e.relatedTarget)) return;
  sfx.bubble(3 + [...q.parentNode.children].indexOf(q));
});

// On phones there's no hover, so project rows give a softer bubble as they scroll past the middle of the screen.
if (matchMedia('(hover: none)').matches && 'IntersectionObserver' in window) {
  let touched = false;
  addEventListener('touchstart', () => (touched = true), { passive: true, once: true });
  const rows = [...document.querySelectorAll('.projects li')];
  const mid = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting && touched) sfx.bubble(rows.indexOf(en.target), true);
  }), { rootMargin: '-50% 0px -50% 0px' });
  rows.forEach(r => mid.observe(r));
}

// Sound toggle (nav icon + footer text)
const soundText = document.getElementById('soundText');
function syncSoundLabel() { if (soundText) soundText.textContent = root.dataset.sound === 'off' ? 'sound off' : 'sound on'; }
function toggleSound() {
  sfx.unlock();
  const off = root.dataset.sound !== 'off';
  if (off) { sfx.chime(false); root.dataset.sound = 'off'; }
  else { delete root.dataset.sound; sfx.chime(true); }
  store.set('sound', off ? 'off' : 'on');
  syncSoundLabel();
}
soundText?.addEventListener('click', () => { toggleSound(); syncVolume(); });
syncSoundLabel();

/* ---------- Tab title when the visitor leaves ----------
   Switching to another tab changes this tab's title to "where'd you go?";
   coming back says "oh, you're back :)" for a moment, then restores it. */
(() => {
  const original = document.title;
  let back;
  document.addEventListener('visibilitychange', () => {
    clearTimeout(back);
    if (document.hidden) { document.title = "where'd you go?"; return; }
    document.title = "oh, you're back :)";
    back = setTimeout(() => { document.title = original; }, 1600);
  });
})();

/* ---------- Phone menu ----------
   On small screens the text links in the top bar fold into a "menu" button
   that opens a card listing every page. Built from the existing nav links,
   so it stays in sync on every page. */
(() => {
  const links = document.querySelector('.nav-links'), inner = document.querySelector('.nav-inner');
  if (!links || !inner) return;
  const pages = [...links.querySelectorAll(':scope > a:not(.icon-btn)')];
  const term = links.querySelector('a[href="/terminal"]');
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'menu-btn'; btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', 'menuCard');
  btn.innerHTML = '<i aria-hidden="true"></i>menu';
  links.insertBefore(btn, links.querySelector('.sep'));
  const card = document.createElement('div');
  card.className = 'menu-card'; card.id = 'menuCard'; card.hidden = true;
  const here = location.pathname.replace(/\/$/, '') || '/';
  const row = (a, n, hint) => {
    const el = document.createElement('a');
    el.href = a.getAttribute('href'); el.dataset.sfx = '';
    const path = el.getAttribute('href');
    if (path === here || a.getAttribute('aria-current') === 'page') el.setAttribute('aria-current', 'page');
    el.innerHTML = `<span class="mn">${n}</span><span class="mt"></span>${hint ? `<span class="mh">${hint}</span>` : ''}`;
    el.querySelector('.mt').textContent = a.textContent.trim() || hint;
    return el;
  };
  card.append(row({ getAttribute: k => k === 'href' ? '/' : null, textContent: 'home' }, '00'));
  pages.forEach((a, i) => card.append(row(a, String(i + 1).padStart(2, '0'))));
  if (term) { card.append(document.createElement('hr')); const t = row(term, '>_'); t.querySelector('.mt').textContent = 'terminal'; card.append(t); }
  inner.appendChild(card);

  function open(show) {
    card.hidden = !show; btn.setAttribute('aria-expanded', String(show));
    if (show) { card.classList.remove('in'); void card.offsetWidth; card.classList.add('in'); sfx.bubble(3); }
  }
  btn.addEventListener('click', e => { e.stopPropagation(); sfx.unlock(); open(card.hidden); });
  card.addEventListener('click', e => { if (e.target.closest('a')) open(false); });
  document.addEventListener('pointerdown', e => { if (!card.hidden && !card.contains(e.target) && !btn.contains(e.target)) open(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !card.hidden) { open(false); btn.focus(); } });
  addEventListener('resize', () => { if (innerWidth > 640 && !card.hidden) open(false); });
  addEventListener('scroll', () => { if (!card.hidden) open(false); }, { passive: true });
})();

/* ---------- "tap for sound" hint ----------
   Returning visitors skip the welcome screen, so after a reload the browser is
   still blocking audio. If sound is on but blocked, a small pill says so; the
   first click/tap/key hides it and retypes the subtitle so they hear it. */
(() => {
  const hint = $('soundHint');
  if (!hint) return;
  let shown = false;
  function dismiss() {
    if (!shown) return;
    shown = false;
    hint.classList.add('out');
    setTimeout(() => { hint.hidden = true; }, 320);
    const t = $('typed');
    if (t && t.getBoundingClientRect().bottom > 0 && t.getBoundingClientRect().top < innerHeight)
      setTimeout(() => retype(t, 60), 250);
  }
  setTimeout(() => {
    const welcome = $('welcome');
    if (welcome && !welcome.hidden) return;              // first visit: the welcome screen handles it
    if (root.dataset.sound === 'off' || sfx.volume === 0 || !sfx.blocked) return;
    hint.hidden = false; shown = true;
    ['pointerdown', 'keydown', 'touchstart'].forEach(e => addEventListener(e, () => setTimeout(dismiss, 50), { once: true, passive: true }));
    setTimeout(dismiss, 12000);                          // don't nag
  }, 1800);
})();

/* ---------- Volume card ----------
   The speaker icon opens a small card: ten ink strokes rising in height. Click or drag across them to set the volume;
   each step plays a bubble at that volume and pitch, so you hear it as you go. */
const STEPS = 10;
let syncVolume = () => {};
(() => {
  const btn = $('soundBtn');
  if (!btn) return;
  const wrap = document.createElement('span');
  wrap.className = 'vol-wrap';
  btn.replaceWith(wrap);
  wrap.appendChild(btn);
  btn.setAttribute('aria-haspopup', 'true');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-label', 'Sound volume');

  const card = document.createElement('div');
  card.className = 'vol-card';
  card.hidden = true;
  card.innerHTML = `
    <div class="vol-top"><span class="vol-label mono">volume</span><span class="vol-num" aria-hidden="true"></span></div>
    <div class="vol-bars" role="slider" tabindex="0" aria-label="volume" aria-valuemin="0" aria-valuemax="${STEPS}">
      ${Array.from({ length: STEPS }, (_, i) => `<i style="--h:${30 + i * 7}%"></i>`).join('')}
    </div>
    <div class="vol-foot"><button type="button" class="vol-mute mono"></button><span class="vol-hint mono">drag across</span></div>`;
  wrap.appendChild(card);
  const bars = card.querySelector('.vol-bars'), strokes = [...bars.children];
  const num = card.querySelector('.vol-num'), mute = card.querySelector('.vol-mute');

  syncVolume = () => {
    const muted = root.dataset.sound === 'off', v = sfx.volume;
    strokes.forEach((s, i) => s.classList.toggle('on', !muted && i < v));
    num.textContent = muted ? 'muted' : v === 0 ? 'silent' : `${v}/${STEPS}`;
    bars.setAttribute('aria-valuenow', v);
    bars.setAttribute('aria-valuetext', muted ? 'muted' : `${v} of ${STEPS}`);
    mute.textContent = muted ? 'unmute' : 'mute';
    root.dataset.vol = muted || v === 0 ? 'off' : 'on';   // speaker icon shows muted when silent
  };

  function set(v, sound = true) {
    v = Math.min(STEPS, Math.max(0, v));
    if (root.dataset.sound === 'off') { delete root.dataset.sound; store.set('sound', 'on'); syncSoundLabel(); }  // turning it up unmutes
    if (v === sfx.volume && sound) return;
    sfx.setVolume(v);
    syncVolume();
    const s = strokes[v - 1];
    if (s) { s.classList.remove('pop'); void s.offsetWidth; s.classList.add('pop'); }
    if (sound && v > 0) { sfx.unlock(); sfx.bubble(v - 1); }
  }
  const levelAt = x => {
    const r = bars.getBoundingClientRect();
    return Math.round(Math.min(1, Math.max(0, (x - r.left) / r.width)) * STEPS);
  };
  let dragging = false;
  bars.addEventListener('pointerdown', e => { dragging = true; bars.setPointerCapture(e.pointerId); set(levelAt(e.clientX)); });
  bars.addEventListener('pointermove', e => { if (dragging) set(levelAt(e.clientX)); });
  bars.addEventListener('pointerup', () => (dragging = false));
  bars.addEventListener('pointercancel', () => (dragging = false));
  bars.addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (d) { e.preventDefault(); set(sfx.volume + d); }
    if (e.key === 'Home') { e.preventDefault(); set(0); }
    if (e.key === 'End') { e.preventDefault(); set(STEPS); }
  });
  mute.addEventListener('click', () => { toggleSound(); syncVolume(); });

  function open(show) {
    card.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
    if (show) { syncVolume(); card.classList.remove('in'); void card.offsetWidth; card.classList.add('in'); }
  }
  btn.addEventListener('click', e => { e.stopPropagation(); sfx.unlock(); open(card.hidden); if (!card.hidden) bars.focus({ preventScroll: true }); });
  document.addEventListener('pointerdown', e => { if (!card.hidden && !wrap.contains(e.target)) open(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !card.hidden) { open(false); btn.focus(); } });
  syncVolume();
})();

/* ---------- Typing ---------- */
function typeInto(el, text, { speed = 55, onDone } = {}) {
  if (el._typing) return;                      // already typing this one
  if (reduceMotion) { el.textContent = text; onDone && onDone(); return; }
  el._typing = true;
  el.textContent = '';
  let i = 0;
  (function next() {
    el.textContent = text.slice(0, ++i);
    if (text[i - 1] !== ' ') sfx.key();
    if (i < text.length) setTimeout(next, speed * (0.6 + Math.random() * 0.9));
    else { el._typing = false; el._typedAt = performance.now(); onDone && onDone(); }
  })();
}
// Retype on demand, with a short cooldown so it doesn't stutter
function retype(el, speed) {
  if (el._typing || performance.now() - (el._typedAt || 0) < 400) return;
  typeInto(el, el.dataset.text, { speed });
}

/* ---------- Clean section addresses: /about, /projects, /reading ----------
   On the main page these scroll to the section and change the address bar
   without reloading. Opening one directly (or from the "me" page) loads the
   main page already scrolled there. The host rewrites these paths to index.html. */
(() => {
  const SECTIONS = ['about', 'projects', 'reading'];
  const onHome = SECTIONS.every(id => $(id));
  if (!onHome) return;
  const nameOf = path => path.replace(/^\/+|\/+$/g, '');
  function goTo(name, smooth) {
    const behavior = smooth && !reduceMotion ? 'smooth' : 'auto';
    if (SECTIONS.includes(name)) $(name).scrollIntoView({ behavior });
    else scrollTo({ top: 0, behavior });
  }
  // arrived at /projects etc. (or an old /#projects link): jump there once laid out
  const start = nameOf(location.pathname) || location.hash.slice(1);
  if (SECTIONS.includes(start)) {
    history.replaceState(null, '', '/' + start);
    requestAnimationFrame(() => goTo(start, false));
    addEventListener('load', () => goTo(start, false), { once: true });   // again after fonts settle
  }
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    const href = a.getAttribute('href');
    if (!href.startsWith('/') || href.startsWith('//')) return;
    const name = nameOf(href);
    if (name !== '' && !SECTIONS.includes(name)) return;     // e.g. /me: a real page, let it load
    e.preventDefault();
    if (location.pathname !== href) history.pushState(null, '', href);
    goTo(name, true);
  });
  addEventListener('popstate', () => goTo(nameOf(location.pathname), true));
})();

/* ---------- Welcome screen ----------
   First visit only. Browsers won't play any sound until the visitor clicks,
   taps or presses a key, so this screen asks for exactly that, then lets the
   page start typing with sound. Returning visitors never see it. */
const entered = new Promise(resolve => {
  const screen = $('welcome');
  if (!screen) return resolve();                // pages without a welcome screen
  if ('welcomed' in root.dataset) { screen.remove(); return resolve(); }
  // a second copy of the face, with its own clip-path ids, so its eyes can move too
  const face = document.getElementById('face').cloneNode(true);
  face.id = 'faceWelcome';
  face.setAttribute('aria-hidden', 'true');
  face.querySelectorAll('clipPath').forEach(cp => {
    const old = cp.id; cp.id = 'w' + old;
    face.querySelectorAll(`[clip-path="url(#${old})"]`).forEach(el => el.setAttribute('clip-path', `url(#w${old})`));
  });
  document.getElementById('wAvatar').appendChild(face);
  trackEyes(face);
  // the greeting types itself out (silently: sound isn't allowed yet)
  const wText = document.getElementById('wText');
  setTimeout(() => typeInto(wText, 'hi! welcome to my portfolio', { speed: 45 }), 700);
  screen.focus({ preventScroll: true });

  let done = false;
  function enter(e) {
    if (done) return;
    if (e.type === 'keydown' && ['Tab', 'Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) return;
    done = true;
    sfx.unlock();
    try { sessionStorage.setItem('welcomed', '1'); } catch (e) {}   // once per visit (per tab)
    setTimeout(() => sfx.hi(), 150);   // give the audio engine a moment to wake up
    screen.classList.add('leaving');
    setTimeout(() => { root.dataset.welcomed = ''; screen.remove(); resolve(); }, reduceMotion ? 0 : 480);
  }
  screen.addEventListener('click', enter);
  screen.addEventListener('keydown', enter);
});

// Hero subtitle
const typed = $('typed');
if (typed) entered.then(() => setTimeout(() => typeInto(typed, typed.dataset.text, { speed: 60 }), 350));

// Click (or tap) the name to retype the subtitle
$('nameBtn')?.addEventListener('click', () => retype(typed, 60));

// Section headings type themselves in as they scroll into view
const heads = document.querySelectorAll('[data-type]');
heads.forEach(h => { h.dataset.text = h.textContent; h.setAttribute('aria-label', h.textContent); if (!reduceMotion) h.textContent = ''; });
if (!reduceMotion && 'IntersectionObserver' in window) {
  const io = new IntersectionObserver(entries => entries.forEach(en => {
    if (!en.isIntersecting) return;
    io.unobserve(en.target);
    typeInto(en.target, en.target.dataset.text, { speed: 70 });
  }), { rootMargin: '0px 0px -15% 0px' });
  entered.then(() => heads.forEach(h => io.observe(h)));   // start after the welcome screen
} else {
  heads.forEach(h => (h.textContent = h.dataset.text));
}
// Rest the cursor on a heading for 0.75 seconds (or tap it on a phone) to watch it type again
const HOVER_DELAY = 750;
heads.forEach(h => {
  let hoverTimer;
  h.addEventListener('pointerenter', e => {
    if (e.pointerType !== 'mouse') return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => retype(h, 70), HOVER_DELAY);
  });
  h.addEventListener('pointerleave', () => clearTimeout(hoverTimer));
  h.addEventListener('click', () => retype(h, 70));   // taps on phones (scroll-drags don't count)
});

/* ---------- Eyes follow the cursor ----------
   Each pupil looks toward the pointer on its own (so they converge a little
   when it's close), eases there smoothly, looks down when the pointer is below,
   drifts back to the middle when idle, and blinks now and then. */
function trackEyes(face) {
  const eyes = [...face.querySelectorAll('.eye')].map(g => {
    const lid = g.querySelector('.lid');
    const [x0, y0, qx, qy, x1, y1] = lid.dataset.open.match(/-?\d+(?:\.\d+)?/g).map(Number);
    // a white "lid" that slides down over the pupil (sleepy / closed / blinking)
    const cover = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    cover.setAttribute('fill', '#fff'); cover.setAttribute('stroke', 'none');
    g.insertBefore(cover, lid);
    return { cx: +g.dataset.cx, cy: +g.dataset.cy, pupil: g.querySelector('.pupil'), glint: g.querySelector('.glint'),
             lid, cover, geo: { x0, y0, qx, qy, x1, y1 }, x: 0, y: 0, tx: 0, ty: 0, drop: 0, scale: 1 };
  });
  // how far a pupil may travel (SVG units) inside the almond
  const RX = 3.6, UP = 1.2, DOWN = 2.3;
  // where the eyes rest when nobody's moving (the 404 face looks up to one side, thinking)
  const [IDLE_X, IDLE_Y] = (face.dataset.idle || '0,0').split(',').map(Number);
  // how far the upper lid comes down for each mood (SVG units)
  const LID = { open: 0, wide: -2.6, sleepy: 5.2, closed: 9.5 };
  const touchOnly = matchMedia('(hover: none)').matches;
  const pointer = { x: 0, y: 0, active: false, last: 0 };
  let visible = true, running = false, blinkUntil = 0, surprisedUntil = 0;

  function aim(e) { pointer.x = e.clientX; pointer.y = e.clientY; pointer.active = true; pointer.last = performance.now(); kick(); }
  addEventListener('pointermove', aim, { passive: true });
  addEventListener('pointerdown', aim, { passive: true });
  document.addEventListener('mouseout', e => { if (!e.relatedTarget) { pointer.active = false; kick(); } });
  addEventListener('blur', () => { pointer.active = false; kick(); });
  addEventListener('scroll', kick, { passive: true });   // the face moves under a still cursor
  // moods: eyes close while sound is muted; sleepy late at night in India; wide when surprised
  new MutationObserver(kick).observe(root, { attributes: true, attributeFilter: ['data-sound', 'data-vol', 'data-mood'] });
  const mood = () => {
    const now = performance.now();
    if (now < blinkUntil) return 'closed';
    if (now < surprisedUntil) return 'wide';
    if (root.dataset.sound === 'off' || root.dataset.vol === 'off') return 'closed';
    if (root.dataset.mood === 'sleepy') return 'sleepy';
    return 'open';
  };

  function targets() {
    const m = face.getScreenCTM();
    const idle = performance.now() - pointer.last > (touchOnly ? 2500 : 6000);
    for (const e of eyes) {
      if (!m || !pointer.active || idle || reduceMotion) { e.tx = IDLE_X; e.ty = IDLE_Y; continue; }
      const sx = m.a * e.cx + m.c * e.cy + m.e, sy = m.b * e.cx + m.d * e.cy + m.f;
      const dx = pointer.x - sx, dy = pointer.y - sy, d = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, d / 160);                 // close to the face = look nearly straight
      e.tx = (dx / d) * reach * RX;
      e.ty = (dy / d) * reach * (dy > 0 ? DOWN : UP);
    }
    return idle;
  }
  function draw(e) {
    const { x0, y0, qx, qy, x1, y1 } = e.geo, ly = qy + e.drop;
    e.lid.setAttribute('d', `M${x0} ${y0} Q${qx} ${ly.toFixed(2)} ${x1} ${y1}`);
    e.cover.setAttribute('d', e.drop > 0.05 ? `M${x0} ${y0} Q${qx} ${qy} ${x1} ${y1} Q${qx} ${ly.toFixed(2)} ${x0} ${y0} Z` : '');
    const s = e.scale, c = `${e.cx} ${e.cy}`;
    e.pupil.setAttribute('transform', `translate(${e.x.toFixed(2)} ${e.y.toFixed(2)}) translate(${c}) scale(${s.toFixed(3)}) translate(${-e.cx} ${-e.cy})`);
    e.glint.setAttribute('transform', `translate(${(e.x * 0.85).toFixed(2)} ${(e.y * 0.85).toFixed(2)})`);
  }
  function frame() {
    const idle = targets(), m = mood(), lidTarget = LID[m], scaleTarget = m === 'wide' ? 0.72 : 1;
    const lidSpeed = m === 'closed' && performance.now() < blinkUntil ? 0.55 : 0.2;
    let moving = false;
    for (const e of eyes) {
      e.x += (e.tx - e.x) * 0.16; e.y += (e.ty - e.y) * 0.16;
      e.drop += (lidTarget - e.drop) * lidSpeed; e.scale += (scaleTarget - e.scale) * 0.2;
      if (Math.abs(e.tx - e.x) > 0.01 || Math.abs(e.ty - e.y) > 0.01 || Math.abs(lidTarget - e.drop) > 0.02 || Math.abs(scaleTarget - e.scale) > 0.003) moving = true;
      draw(e);
    }
    const timed = performance.now() < Math.max(blinkUntil, surprisedUntil) + 400;
    // keep going while easing, while a pointer is around, or while a blink/surprise is playing
    if (visible && (moving || timed || (pointer.active && !idle))) requestAnimationFrame(frame); else running = false;
  }
  function kick() { if (!running && visible) { running = true; requestAnimationFrame(frame); } }

  if ('IntersectionObserver' in window)
    new IntersectionObserver(([en]) => { visible = en.isIntersecting; kick(); }).observe(face);

  function blink() { blinkUntil = performance.now() + 120; kick(); }
  face.surprise = () => { surprisedUntil = performance.now() + 1500; kick(); };
  if (!reduceMotion) (function schedule() {
    const sleepy = root.dataset.mood === 'sleepy';
    setTimeout(() => {
      if (visible && !document.hidden && mood() !== 'closed') { blink(); if (Math.random() < 0.2) setTimeout(blink, 260); }
      schedule();
    }, (sleepy ? 1.8 : 1) * (2800 + Math.random() * 4200));   // sleepy eyes blink slower
  })();
  eyes.forEach(draw);
  kick();
}
if ($('face')) trackEyes($('face'));

/* ---------- Quotes that fill in as you scroll ----------
   Each word starts faint and darkens, left to right, as the quote moves up the
   screen: half-way through the screen it's completely filled. */
(() => {
  const quotes = [...document.querySelectorAll('.fill')];
  if (!quotes.length) return;
  quotes.forEach(q => {
    q.setAttribute('aria-label', q.textContent.trim());
    q.innerHTML = q.textContent.trim().split(/(\s+)/)
      .map(part => /^\s+$/.test(part) ? part : `<span class="w" aria-hidden="true">${part}</span>`).join('');
    q._words = [...q.querySelectorAll('.w')];
  });
  if (reduceMotion) { quotes.forEach(q => q._words.forEach(w => w.style.setProperty('--o', 1))); return; }
  let queued = false;
  function update() {
    queued = false;
    const vh = innerHeight, start = vh * 0.9, end = vh * 0.45;
    for (const q of quotes) {
      const top = q.getBoundingClientRect().top;
      const p = Math.min(1, Math.max(0, (start - top) / (start - end)));
      const n = q._words.length;
      q._words.forEach((w, i) => {
        const o = Math.min(1, Math.max(0, p * (n + 1.5) - i));   // each word fades in after the one before it
        w.style.setProperty('--o', (0.2 + 0.8 * o).toFixed(3));
      });
    }
  }
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue);
  update();
})();

/* ---------- Project previews ----------
   Hovering a project shows a small paper card with a real screenshot of the
   site (previews/<name>.webp), a mini browser bar and a handwritten caption.
   It follows the cursor and tilts with the movement. On phones, each row gets
   a small thumbnail instead. */
(() => {
  const rows = [...document.querySelectorAll('.projects a')];
  if (!rows.length) return;
  const info = a => {
    const url = new URL(a.href);
    const name = a.querySelector('.p-name').textContent.trim().replace(/\s+/g, '');
    return { name, label: a.querySelector('.p-name').textContent.trim(), host: url.host, src: `/previews/${name}.webp` };
  };
  // phones: thumbnail in each row
  rows.forEach(a => {
    const { name } = info(a);
    const t = document.createElement('img');
    t.className = 'p-thumb'; t.src = `/previews/thumbs/${name}.webp`; t.alt = ''; t.loading = 'lazy'; t.decoding = 'async';
    t.setAttribute('aria-hidden', 'true');
    a.appendChild(t);
  });
  if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return;

  const peek = document.createElement('div');
  peek.className = 'peek'; peek.setAttribute('aria-hidden', 'true');
  peek.innerHTML = '<div class="peek-bar"><i></i><i></i><i></i><span class="peek-url"></span></div><img alt=""><span class="peek-cap"></span>';
  document.body.appendChild(peek);
  const img = peek.querySelector('img'), urlEl = peek.querySelector('.peek-url'), cap = peek.querySelector('.peek-cap');
  rows.forEach(a => { const i = new Image(); i.src = info(a).src; });   // warm the cache

  let x = 0, y = 0, tx = 0, ty = 0, rot = 0, shown = false, raf = 0, lastX = 0;
  function frame() {
    x += (tx - x) * 0.18; y += (ty - y) * 0.18;
    const vx = tx - lastX; lastX = tx;
    rot += (Math.max(-7, Math.min(7, vx * 0.35)) - 2 - rot) * 0.12;   // leans into the movement, rests at -2°
    peek.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${rot.toFixed(2)}deg)`;
    raf = shown || Math.abs(tx - x) > .5 ? requestAnimationFrame(frame) : 0;
  }
  function place(e) {
    const w = peek.offsetWidth || 300, h = peek.offsetHeight || 220;
    let nx = e.clientX + 28, ny = e.clientY - h / 2;
    if (nx + w > innerWidth - 12) nx = e.clientX - w - 28;            // flip to the left near the edge
    ny = Math.max(12, Math.min(innerHeight - h - 12, ny));
    tx = nx; ty = ny;
  }
  rows.forEach(a => {
    a.addEventListener('pointerenter', e => {
      const d = info(a);
      img.src = d.src; urlEl.textContent = d.host; cap.textContent = d.label + ' ↗';
      peek.style.setProperty('--c', getComputedStyle(a).getPropertyValue('--c'));
      place(e);
      if (!shown) { x = tx; y = ty + 14; lastX = tx; }
      shown = true; peek.classList.add('on');
      if (!raf) raf = requestAnimationFrame(frame);
    });
    a.addEventListener('pointermove', place);
    a.addEventListener('pointerleave', () => { shown = false; peek.classList.remove('on'); });
  });
  addEventListener('scroll', () => { if (shown) { shown = false; peek.classList.remove('on'); } }, { passive: true });
})();

/* ---------- GitHub activity: a year of contributions as ink dots ----------
   Data comes from a free public service that reads the GitHub profile
   (github-contributions-api.jogruber.de). If it's unavailable, the section hides. */
(() => {
  const svg = $('ghGrid');
  if (!svg) return;
  const USER = 'madhupbhardwaj';
  const hideAll = () => document.querySelectorAll('.gh-only').forEach(el => (el.hidden = true));
  const tip = $('ghTip'), total = $('ghTotal');
  const fmt = d => new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).toLowerCase();
  const NS = 'http://www.w3.org/2000/svg';

  function draw(data) {
    const days = data.contributions;
    if (!Array.isArray(days) || !days.length) return hideAll();
    const n = data.total?.lastYear ?? days.reduce((s, d) => s + d.count, 0);
    total.innerHTML = `<b>${n.toLocaleString()}</b> contributions in the last year`;
    // weeks run sunday→saturday, oldest on the left
    const first = new Date(days[0].date + 'T00:00:00').getDay();
    const S = 12, R = 4, TOP = 14;
    const weeks = Math.ceil((days.length + first) / 7);
    svg.setAttribute('viewBox', `0 0 ${weeks * S} ${TOP + 7 * S}`);
    const frag = document.createDocumentFragment();
    let lastMonth = -1;
    days.forEach((d, i) => {
      const k = i + first, col = Math.floor(k / 7), row = k % 7;
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', col * S + S / 2); c.setAttribute('cy', TOP + row * S + S / 2); c.setAttribute('r', R);
      c.setAttribute('class', 'l' + Math.min(4, d.level));
      c.dataset.i = i;
      frag.appendChild(c);
      const m = new Date(d.date + 'T00:00:00').getMonth();
      if (row === 0 && m !== lastMonth && col < weeks - 1) {
        lastMonth = m;
        const t = document.createElementNS(NS, 'text');
        t.setAttribute('x', col * S + 1); t.setAttribute('y', 9); t.setAttribute('class', 'm');
        t.textContent = new Date(d.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short' }).toLowerCase();
        frag.appendChild(t);
      }
    });
    svg.replaceChildren(frag);
    svg.setAttribute('aria-label', `${n} GitHub contributions in the last year`);

    // hover (or tap): a tooltip and a soft tick
    let on = null, lastTick = 0;
    function show(c) {
      if (on === c) return;
      on?.classList.remove('on'); on = c;
      if (!c) { tip.hidden = true; return; }
      c.classList.add('on');
      const d = days[c.dataset.i];
      tip.textContent = `${d.count || 'no'} contribution${d.count === 1 ? '' : 's'} · ${fmt(d.date)}`;
      const wrap = svg.getBoundingClientRect(), r = c.getBoundingClientRect();
      tip.style.left = Math.min(wrap.width - 70, Math.max(70, r.left - wrap.left + r.width / 2)) + 'px';
      tip.style.top = (r.top - wrap.top) + 'px';
      tip.hidden = false;
      const now = performance.now();
      if (now - lastTick > 40) { lastTick = now; sfx.hover(); }
    }
    svg.addEventListener('pointermove', e => show(e.target.closest('circle')));
    svg.addEventListener('pointerdown', e => show(e.target.closest('circle')));
    svg.addEventListener('pointerleave', () => show(null));
  }

  // cache for an hour so reloads don't refetch
  const KEY = 'gh-contrib', cached = (() => { try { return JSON.parse(sessionStorage.getItem(KEY)); } catch (e) { return null; } })();
  if (cached && Date.now() - cached.t < 3600e3) return draw(cached.d);
  fetch(`https://github-contributions-api.jogruber.de/v4/${USER}?y=last`)
    .then(r => r.ok ? r.json() : Promise.reject(r.status))
    .then(d => { try { sessionStorage.setItem(KEY, JSON.stringify({ t: Date.now(), d })); } catch (e) {} draw(d); })
    .catch(hideAll);
})();

/* ---------- Local time in India ---------- */
const clock = document.getElementById('clock');
const offsetEl = document.getElementById('offset');
function tick() {
  const now = new Date();
  const opts = { timeZone: 'Asia/Kolkata' };
  const time = now.toLocaleTimeString('en-US', { ...opts, hour: 'numeric', minute: '2-digit' }).toLowerCase();
  const day = now.toLocaleDateString('en-US', { ...opts, weekday: 'long' }).toLowerCase();
  clock.textContent = `${time} · ${day}`;
  // Difference between India (UTC+5:30) and the visitor
  const diff = 330 + now.getTimezoneOffset(); // minutes
  if (diff === 0) offsetEl.textContent = '// same time as you';
  else {
    const a = Math.abs(diff), h = Math.floor(a / 60), m = a % 60;
    offsetEl.textContent = `// ${h ? h + 'h ' : ''}${m ? m + 'm ' : ''}${diff > 0 ? 'ahead' : 'behind'}`;
  }
}
if (clock) { tick(); setInterval(tick, 15000); }
if ($('year')) $('year').textContent = new Date().getFullYear();

/* ---------- Doodle banner ----------
   Move the cursor (or drag a finger) across the paper and it leaves a pen
   line that slowly fades. The pen scratches as it draws: faster = louder.
   Close a loop and it chimes, lifts off the page like a balloon and pops
   at the top. Shake the cursor quickly from side to side to wipe it clean. */
(() => {
  const canvas = $('field');
  if (!canvas) return;
  const g = canvas.getContext('2d');
  const note = document.querySelector('.banner .note');
  let W = 0, H = 0, dpr = 1, visible = true, last = 0;
  let ink = '#1a1a18', soft = '#6f6f69';
  const FADE = 1.8;                 // seconds a line stays before it's gone
  let pts = [];                     // the live trail: {x, y, t, w, gap}
  let shapes = [];                  // closed loops floating away
  let bits = [];                    // little ink specks from a pop
  let wipe = 0;                     // 1 → 0 while the page is being wiped
  let loops = 0;

  function readInk() {
    const cs = getComputedStyle(root);
    ink = cs.getPropertyValue('--text').trim() || ink;
    soft = cs.getPropertyValue('--muted').trim() || soft;
  }
  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    const r = canvas.getBoundingClientRect();
    W = r.width; H = r.height;
    canvas.width = W * dpr; canvas.height = H * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(performance.now() / 1000);
  }

  // ---- drawing ----
  const now = () => performance.now() / 1000;
  function addPoint(x, y, speed, gap) {
    // a real pen: slow strokes are thick, fast strokes thin out
    const w = Math.max(1.2, Math.min(3.6, 3.8 - speed * 1.6));
    const p = pts[pts.length - 1];
    if (p && !gap && Math.hypot(x - p.x, y - p.y) < 2) return;
    pts.push({ x, y, t: now(), w: p && !gap ? p.w * 0.6 + w * 0.4 : w, gap });
    findLoop();
  }

  // A loop: the newest point comes back near an earlier point of the same stroke.
  function findLoop() {
    const n = pts.length - 1, a = pts[n];
    if (n < 12) return;
    let len = 0;
    for (let i = n - 1; i >= 0; i--) {
      const p = pts[i], q = pts[i + 1];
      if (q.gap) return;                                   // only within one stroke
      len += Math.hypot(q.x - p.x, q.y - p.y);
      if (len > 90 && n - i > 10 && Math.hypot(a.x - p.x, a.y - p.y) < 14) {
        const ring = pts.slice(i, n + 1).map(({ x, y }) => ({ x, y }));
        if (Math.abs(area(ring)) > 900) { lift(ring); pts = pts.slice(n); pts[0].gap = true; }
        return;
      }
    }
  }
  function area(r) {
    let s = 0;
    for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; s += p.x * q.y - q.x * p.y; }
    return s / 2;
  }
  function lift(ring) {
    let cx = 0, cy = 0;
    ring.forEach(p => { cx += p.x; cy += p.y; });
    cx /= ring.length; cy /= ring.length;
    shapes.push({
      ring: ring.map(p => ({ x: p.x - cx, y: p.y - cy })),
      x: cx, y: cy, t: now(), vy: 0, spin: (Math.random() - 0.5) * 0.6, a: 0,
      sway: Math.random() * 6.3, top: -30 + Math.random() * 20,
    });
    loops++;
    sfx.loopChime(loops);
    if (note && loops === 1) note.innerHTML = note.dataset.after;
  }
  function pop(s) {
    sfx.balloonPop();
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * 6.3, v = 40 + Math.random() * 90;
      bits.push({ x: s.x, y: s.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: now() });
    }
  }

  // ---- each frame ----
  function step(dt, t) {
    pts = pts.filter(p => t - p.t < FADE);
    for (const s of shapes) {
      const age = t - s.t;
      if (age < 0.35) continue;                            // a little pause, then it lifts
      s.vy = Math.min(s.vy + 160 * dt, 140);
      s.y -= s.vy * dt;
      s.x += Math.sin(age * 2.4 + s.sway) * 18 * dt;
      s.a += s.spin * dt;
      if (s.y < s.top) { pop(s); s.done = true; }
    }
    shapes = shapes.filter(s => !s.done);
    bits = bits.filter(b => t - b.t < 0.5);
    bits.forEach(b => { b.x += b.vx * dt; b.y += b.vy * dt; b.vx *= 0.92; b.vy *= 0.92; });
    if (wipe > 0) wipe = Math.max(0, wipe - dt * 2.2);
  }
  function draw(t) {
    g.clearRect(0, 0, W, H);
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.strokeStyle = ink;
    // the trail, segment by segment so each part fades with its own age
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1], q = pts[i];
      if (q.gap) continue;
      const life = 1 - (t - q.t) / FADE;
      g.globalAlpha = Math.max(0, life) * 0.9;
      g.lineWidth = q.w * (0.55 + 0.45 * life);
      g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); g.stroke();
    }
    // floating loops: outlined in ink, filled with the site's hatch
    for (const s of shapes) {
      g.save();
      g.translate(s.x, s.y); g.rotate(s.a);
      const grow = Math.min(1, (t - s.t) / 0.25);
      g.scale(1 + 0.06 * Math.sin(grow * Math.PI), 1 + 0.06 * Math.sin(grow * Math.PI));
      g.beginPath();
      s.ring.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.closePath();
      g.globalAlpha = 0.9; g.lineWidth = 2; g.stroke();
      g.clip();
      g.globalAlpha = 0.35; g.lineWidth = 1; g.strokeStyle = soft;
      g.beginPath();
      for (let k = -400; k < 400; k += 6) { g.moveTo(k - 200, -200); g.lineTo(k + 200, 200); }
      g.stroke();
      g.restore();
      g.strokeStyle = ink;
    }
    // pop specks
    g.fillStyle = ink;
    for (const b of bits) {
      g.globalAlpha = Math.max(0, 1 - (t - b.t) / 0.5);
      g.beginPath(); g.arc(b.x, b.y, 1.4, 0, 7); g.fill();
    }
    // the wipe: a soft paper-coloured sweep across the page
    if (wipe > 0) {
      g.globalAlpha = wipe * 0.5; g.fillStyle = getComputedStyle(canvas).backgroundColor;
      g.fillRect(0, 0, W, H);
    }
    g.globalAlpha = 1;
  }
  function frame(ms) {
    const t = ms / 1000, dt = Math.min(t - (last || t), 0.05); last = t;
    if (visible) { step(dt, t); draw(t); }
    requestAnimationFrame(frame);
  }

  // ---- shake to clear: quick side-to-side swipes ----
  let turns = [], dir = 0;
  function shake(vx) {
    if (Math.abs(vx) < 1.2) return;                        // only fast moves count
    const d = Math.sign(vx), t = now();
    if (d !== dir) { dir = d; turns.push(t); }
    turns = turns.filter(x => t - x < 0.9);
    if (turns.length >= 5 && (pts.length || shapes.length)) {
      turns = [];
      pts = []; shapes = []; bits = []; wipe = 1;
      sfx.wipe();
      if (note) note.innerHTML = note.dataset.wiped;
    }
  }

  // ---- pointer: the cursor draws on hover; on phones a finger draws as it drags ----
  let prev = null, lastScratch = 0;
  function move(e) {
    if (e.pointerType === 'touch' && !e.isPrimary) return;
    const r = canvas.getBoundingClientRect(), ms = performance.now();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let speed = 0, vx = 0;
    if (prev) {
      const dt = Math.max(ms - prev.t, 8);
      speed = Math.hypot(x - prev.x, y - prev.y) / dt;     // px per ms
      vx = (x - prev.x) / dt;
    }
    addPoint(x, y, speed, !prev);
    prev = { x, y, t: ms };
    shake(vx);
    if (speed > 0.05 && ms - lastScratch > 30) { lastScratch = ms; sfx.scratch(Math.min(1, speed / 1.6)); }
  }
  const lift_ = () => { prev = null; };
  canvas.addEventListener('pointermove', e => { if (e.pointerType !== 'touch' || e.buttons || e.pressure) move(e); });
  canvas.addEventListener('pointerdown', e => { prev = null; move(e); });
  canvas.addEventListener('pointerup', lift_);
  canvas.addEventListener('pointerleave', lift_);
  canvas.addEventListener('pointercancel', lift_);

  new MutationObserver(readInk).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', readInk);
  if ('IntersectionObserver' in window)
    new IntersectionObserver(([en]) => (visible = en.isIntersecting)).observe(canvas);
  addEventListener('resize', () => { clearTimeout(resize.t); resize.t = setTimeout(resize, 150); });

  readInk(); resize();
  requestAnimationFrame(frame);
})();

/* ---------- Smooth page transitions ----------
   Browsers that support cross-page view transitions (Chrome, Edge, Safari)
   cross-fade via CSS (@view-transition in style.css). Others get a quick
   fade out before leaving and a fade in on arrival. */
(() => {
  if ('CSSViewTransitionRule' in window || reduceMotion) return;
  root.classList.add('fade-in');
  addEventListener('pageshow', () => root.classList.remove('leaving'));    // back/forward cache
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (a.target === '_blank' || a.hasAttribute('download')) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || (url.pathname === location.pathname && url.hash)) return;
    e.preventDefault();
    root.classList.add('leaving');
    setTimeout(() => { location.href = url.href; }, 170);
  });
})();

/* ---------- Visitor stats ----------
   Vercel Web Analytics: page views, countries, devices and where visitors came
   from, with no cookies. Only loaded on the Vercel site; turn it on in the
   Vercel dashboard (project → Analytics → Enable). */
if (location.hostname.endsWith('.vercel.app')) {
  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
  const s = document.createElement('script');
  s.defer = true; s.src = '/_vercel/insights/script.js';
  document.head.appendChild(s);
}
