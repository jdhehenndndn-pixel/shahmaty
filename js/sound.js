// Звуки партии. Синтезируются прямо в браузере (Web Audio), без файлов.
// Два набора: «wood» — деревянный стук, как фигура о доску; «soft» — мягкие короткие тоны.

let ctx = null;
let noiseBuf = null;

export const sound = {
  on: localStorage.getItem('chess_sound') !== '0',
  set: localStorage.getItem('chess_sound_set') || 'wood',
};

export function setSoundOn(on) {
  sound.on = on;
  localStorage.setItem('chess_sound', on ? '1' : '0');
  if (on) unlockSound();
}

export function setSoundSet(name) {
  sound.set = name;
  localStorage.setItem('chess_sound_set', name);
}

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.25, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// Телефоны разрешают звук только после касания экрана — «будим» его на первом касании
export function unlockSound() {
  try { ac(); } catch {}
}

// Короткий шумовой щелчок через полосовой фильтр — основа «деревянного» стука
function knock(t, { freq = 1800, q = 1.4, dur = 0.05, gain = 0.6 } = {}) {
  const c = ctx;
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  const f = c.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = freq;
  f.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(c.destination);
  src.start(t);
  src.stop(t + dur + 0.02);
}

function tone(t, freq, { dur = 0.12, gain = 0.2, type = 'sine', to = null } = {}) {
  const c = ctx;
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

const SETS = {
  wood: {
    move: (t) => { knock(t, { freq: 1900, dur: 0.045, gain: 0.55 }); tone(t, 210, { dur: 0.06, gain: 0.22, to: 150 }); },
    capture: (t) => {
      knock(t, { freq: 1500, dur: 0.06, gain: 0.75 });
      tone(t, 170, { dur: 0.09, gain: 0.3, to: 110 });
      knock(t + 0.05, { freq: 2300, dur: 0.035, gain: 0.35 });
    },
    check: (t) => { knock(t, { freq: 1900, dur: 0.045, gain: 0.5 }); tone(t + 0.03, 880, { dur: 0.16, gain: 0.12, type: 'triangle' }); tone(t + 0.1, 1320, { dur: 0.18, gain: 0.1, type: 'triangle' }); },
    low: (t) => { tone(t, 1040, { dur: 0.07, gain: 0.13, type: 'square' }); tone(t + 0.14, 1040, { dur: 0.07, gain: 0.13, type: 'square' }); },
    end: (t) => { [523, 659, 784].forEach((f, i) => tone(t + i * 0.11, f, { dur: 0.45, gain: 0.13, type: 'triangle' })); },
  },
  soft: {
    move: (t) => { tone(t, 620, { dur: 0.07, gain: 0.16, to: 520 }); },
    capture: (t) => { tone(t, 520, { dur: 0.08, gain: 0.2, to: 380 }); tone(t + 0.06, 390, { dur: 0.1, gain: 0.16, to: 300 }); },
    check: (t) => { tone(t, 740, { dur: 0.14, gain: 0.14 }); tone(t + 0.09, 988, { dur: 0.18, gain: 0.12 }); },
    low: (t) => { tone(t, 880, { dur: 0.09, gain: 0.12 }); tone(t + 0.15, 880, { dur: 0.09, gain: 0.12 }); },
    end: (t) => { [392, 494, 587, 784].forEach((f, i) => tone(t + i * 0.1, f, { dur: 0.5, gain: 0.1 })); },
  },
};

// kind: move | capture | check | low | end. force — сыграть, даже если звук выключен (для проверки)
export function play(kind, { set = sound.set, force = false } = {}) {
  if (!sound.on && !force) return;
  try {
    ac();
    SETS[set]?.[kind]?.(ctx.currentTime + 0.005);
  } catch {}
}
