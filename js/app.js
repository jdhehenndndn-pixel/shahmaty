import { Chess } from '../vendor/chess.js';
import { Chessground } from '../vendor/chessground.min.js';
import { Engine } from './engine.js';
import * as store from './storage.js';
import { WELCOME, LEVELS, HIS_LEVEL, TIME_CONTROLS, LICHESS_NICK, DEFAULT_TC } from './config.js';
import { winPct, toWhite, terminalEval, replay, analyzeGame, summarize, CLASS_INFO } from './analysis.js';
import { MEDALS, GROUPS, aggregate, gameFacts, findOnlyMoves, tierOf, medalClass, tierLabel } from './medals.js';

const tg = window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null;
const $ = (s, r = document) => r.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const S = { setup: null, game: null, review: null, games: [], lichess: null, medals: null, agg: null };
let opp, analyst, cgGame, cgReview, tickTimer, liveTok = 0, currentScreen = '';

// ---------- Telegram и навигация ----------

function initTelegram() {
  if (!tg) return;
  tg.ready();
  tg.expand();
  tg.disableVerticalSwipes?.();
  paintTelegram();
  tg.BackButton?.onClick(onBack);
}

// Шапка и фон Telegram под цвет текущей темы
function paintTelegram() {
  try {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    tg?.setHeaderColor(bg);
    tg?.setBackgroundColor(bg);
  } catch {}
}

// ---------- Тумблер темы: Туман (светлая) ↔ Графит (тёмная) ----------

const isDark = () => document.documentElement.dataset.theme === 'graphite';

function syncThemeToggle() {
  $('#h-theme').setAttribute('aria-checked', String(isDark()));
}

function toggleTheme() {
  const root = document.documentElement;
  root.classList.add('theme-anim');
  root.dataset.theme = isDark() ? 'fog' : 'graphite';
  localStorage.setItem('chess_theme', root.dataset.theme);
  syncThemeToggle();
  paintTelegram();
  haptic('light');
  if (currentScreen === 'review' && S.review?.sum) renderChart();
  setTimeout(() => root.classList.remove('theme-anim'), 350);
}

const haptic = (t = 'light') => tg?.HapticFeedback?.impactOccurred?.(t);
const notify = (t) => tg?.HapticFeedback?.notificationOccurred?.(t);

function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  currentScreen = id;
  window.scrollTo(0, 0);
  if (tg?.BackButton) (id === 'home' || id === 'welcome') ? tg.BackButton.hide() : tg.BackButton.show();
  requestAnimationFrame(() => document.body.dispatchEvent(new Event('chessground.resize')));
}

function onBack() {
  if (!$('#m-sheet').hidden) { $('#m-sheet').hidden = true; return; }
  if (currentScreen === 'game') leaveGame();
  else goHome();
}

function confirmDialog(text) {
  if (tg?.showConfirm && tg.isVersionAtLeast?.('6.2')) return new Promise((res) => tg.showConfirm(text, res));
  return Promise.resolve(window.confirm(text));
}

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2200);
}

// ---------- Lichess ----------

async function loadLichess() {
  S.lichess = await store.getJSON('lichess');
  refreshLichess(); // свежий рейтинг подтягиваем в фоне, не задерживая запуск
}

async function refreshLichess() {
  if (!LICHESS_NICK) return;
  if (S.lichess && Date.now() - S.lichess.ts < 6 * 3600e3) return;
  try {
    const r = await fetch(`https://lichess.org/api/user/${encodeURIComponent(LICHESS_NICK)}`);
    if (!r.ok) return;
    const p = (await r.json()).perfs || {};
    S.lichess = {
      rapid: p.rapid?.rating, rapidGames: p.rapid?.games,
      blitz: p.blitz?.rating, puzzle: p.puzzle?.rating, ts: Date.now(),
    };
    store.setJSON('lichess', S.lichess);
    if (currentScreen === 'home') {
      renderStats();
      const fresh = await checkMedals(null); // вдруг вырос рейтинг
      renderMedalCard();
      deliverAwards(fresh);
    }
  } catch {}
}

function hisLevel() {
  const r = S.lichess?.rapid;
  if (!r) return HIS_LEVEL;
  return LEVELS.reduce((best, l) => (Math.abs(l.elo - r) < Math.abs(best.elo - r) ? l : best)).n;
}

const levelOf = (n) => LEVELS[n - 1];
const tcOf = (id) => TIME_CONTROLS.find((t) => t.id === id) || TIME_CONTROLS[0];

// ---------- Приветствие ----------

function showWelcome() {
  $('#w-title').textContent = WELCOME.title;
  $('#w-text').textContent = WELCOME.text;
  $('#w-sign').textContent = WELCOME.sign ? '— ' + WELCOME.sign : '';
  $('#w-go').textContent = WELCOME.button;
  show('welcome');
}

// ---------- Главная ----------

async function goHome() {
  S.review = null;
  if (S.game && !S.game.rt.over) leaveGame();
  show('home');
  const name = tg?.initDataUnsafe?.user?.first_name;
  $('#h-hello').textContent = name ? `Привет, ${name}!` : 'Привет!';
  const cur = await store.getJSON('current');
  $('#h-continue').hidden = !cur;
  S.games = await store.loadGames();
  renderStats();
  renderList();
  // у старых партий досчитываем факты для медалек (без движка, это быстро)
  for (const g of S.games) {
    if (g.f) continue;
    const sum = g.evals && g.bests && g.evals.length === g.uci.length + 1 ? summarize(g.uci, g.evals, g.bests, g.color) : null;
    g.f = gameFacts(g, sum, 0);
    store.saveGame(g);
  }
  const fresh = await checkMedals(null);
  renderMedalCard();
  deliverAwards(fresh, true);
  flushAwards();
}

function statsFor(list) {
  const accs = list.filter((g) => g.acc != null).map((g) => g.acc);
  return {
    n: list.length,
    w: list.filter((g) => g.result === 'win').length,
    d: list.filter((g) => g.result === 'draw').length,
    l: list.filter((g) => g.result === 'loss').length,
    acc: accs.length ? Math.round(accs.reduce((a, b) => a + b, 0) / accs.length) : null,
  };
}

function renderStats() {
  const honest = S.games.filter((g) => g.mode === 'honest');
  const all = statsFor(honest);
  const blitz = statsFor(honest.filter((g) => tcOf(g.tc).kind === 'blitz'));
  const long = statsFor(honest.filter((g) => tcOf(g.tc).kind !== 'blitz'));
  const row = (title, s) => s.n
    ? `<div class="srow"><span>${title}</span><b>${s.w} / ${s.d} / ${s.l}</b><span class="muted">${s.acc != null ? 'точность ' + s.acc + '%' : ''}</span></div>`
    : '';
  const li = S.lichess?.rapid
    ? `<div class="lichess muted small">Lichess: рапид ${S.lichess.rapid}${S.lichess.puzzle ? ' · задачи ' + S.lichess.puzzle : ''}</div>`
    : '';
  $('#h-stats').innerHTML = all.n
    ? `<div class="big-stats">
        <div><b>${all.n}</b><span>${plural(all.n, 'партия', 'партии', 'партий')}</span></div>
        <div class="win"><b>${all.w}</b><span>${plural(all.w, 'победа', 'победы', 'побед')}</span></div>
        <div><b>${all.d}</b><span>${plural(all.d, 'ничья', 'ничьи', 'ничьих')}</span></div>
        <div class="loss"><b>${all.l}</b><span>${plural(all.l, 'поражение', 'поражения', 'поражений')}</span></div>
      </div>
      ${row('Блиц', blitz)}${row('Долгие', long)}
      ${all.acc != null ? `<div class="srow"><span>Средняя точность</span><b>${all.acc}%</b><span></span></div>` : ''}
      ${li}`
    : `<p class="muted">Сыграй первую честную партию, и здесь появится твоя статистика.</p>${li}`;
}

function renderList() {
  const list = S.games.slice(0, 15);
  if (!list.length) { $('#h-list').innerHTML = '<p class="muted small">Пока пусто.</p>'; return; }
  $('#h-list').innerHTML = list.map((g) => {
    const r = { win: ['В', 'win'], loss: ['П', 'loss'], draw: ['Н', 'draw'] }[g.result] || ['?', ''];
    const d = new Date(g.date);
    const date = d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
    return `<button class="game-item" data-id="${g.id}">
      <span class="res ${r[1]}">${r[0]}</span>
      <span class="gi-main"><span><b>${esc(levelOf(g.level).name)}</b> · ${tcOf(g.tc).label}${g.mode === 'train' ? ' · <i>трен.</i>' : ''}</span>
        <span class="muted small">${date}${g.acc != null ? ' · точность ' + g.acc + '%' : ''}</span></span>
      <span class="chev">›</span></button>`;
  }).join('');
  document.querySelectorAll('.game-item').forEach((b) => {
    b.onclick = () => {
      const g = S.games.find((x) => x.id === b.dataset.id);
      if (g) openReview(g);
    };
  });
}

// ---------- Новая партия ----------

async function goSetup() {
  const saved = await store.getJSON('setup', {});
  S.setup = { level: hisLevel(), tc: DEFAULT_TC, color: 'w', mode: 'honest', ...saved };
  renderSetup();
  show('setup');
}

function renderSetup() {
  const s = S.setup;
  const mine = hisLevel();
  $('#s-levels').innerHTML = LEVELS.map((l) => `
    <button class="level ${s.level === l.n ? 'sel' : ''}" data-v="${l.n}">
      <span class="lnum">${l.n}</span>
      <span class="lname">${l.name}${l.n === mine ? ' <em>≈ твой уровень</em>' : ''}</span>
      <span class="lelo">≈${l.elo}</span>
    </button>`).join('');
  $('#s-tc').innerHTML = TIME_CONTROLS.map((t) =>
    `<button class="chip ${s.tc === t.id ? 'sel' : ''}" data-v="${t.id}">${t.label}</button>`).join('');
  $('#s-color').innerHTML = [['w', 'Белые'], ['r', 'Случайно'], ['b', 'Чёрные']].map(([v, l]) =>
    `<button class="chip ${s.color === v ? 'sel' : ''}" data-v="${v}">${l}</button>`).join('');
  $('#s-mode').innerHTML = [
    ['honest', 'Честная партия', 'Шансы скрыты до конца. Идёт в статистику.'],
    ['train', 'Тренировка', 'Видно шансы, можно взять ход назад и попросить подсказку.'],
  ].map(([v, t, d]) => `<button class="mode ${s.mode === v ? 'sel' : ''}" data-v="${v}"><b>${t}</b><span>${d}</span></button>`).join('');

  const bind = (sel, key, conv = (x) => x) => document.querySelectorAll(sel + ' [data-v]').forEach((b) => {
    b.onclick = () => { S.setup[key] = conv(b.dataset.v); haptic(); renderSetup(); };
  });
  bind('#s-levels', 'level', Number);
  bind('#s-tc', 'tc');
  bind('#s-color', 'color');
  bind('#s-mode', 'mode');
}

// ---------- Партия ----------

function newGameObj(setup) {
  const tc = tcOf(setup.tc);
  const color = setup.color === 'r' ? (Math.random() < 0.5 ? 'w' : 'b') : setup.color;
  return {
    id: Date.now().toString(36), date: Date.now(),
    level: setup.level, tc: tc.id, color, mode: setup.mode,
    uci: [], times: [],
    clock: tc.base ? { w: tc.base * 1000, b: tc.base * 1000, inc: tc.inc * 1000 } : null,
    undos: 0, hints: 0,
  };
}

function plain(g) {
  const { rt, ...rest } = g;
  return JSON.parse(JSON.stringify(rest));
}

function saveCurrent() {
  const g = S.game;
  if (!g || g.rt.over) return;
  if (g.clock) {
    const w = remaining(g, 'w');
    const b = remaining(g, 'b');
    g.clock.w = w;
    g.clock.b = b;
    g.rt.last = performance.now();
  }
  store.setJSON('current', plain(g));
}

// Новая партия: если есть незаконченная, сначала спрашиваем
async function startNew(setup) {
  const cur = await store.getJSON('current');
  if (cur && cur.uci?.length && !(await confirmDialog('У тебя есть незаконченная партия. Начать новую? Старая не сохранится.'))) return;
  startGame(setup);
}

async function startGame(setup, saved = null) {
  S.review = null; // останавливает разбор, если он ещё идёт
  const g = saved || newGameObj(setup);
  const { chess } = replay(g.uci);
  const now = performance.now();
  g.rt = { chess, last: now, turnStart: now, over: false, token: 0 };
  S.game = g;
  show('game');
  setupGameUI(g);
  await opp.newGame();
  saveCurrent();
  startTick();
  tg?.enableClosingConfirmation?.();
  maybeEngineMove();
  if (g.mode === 'train') liveEval();
}

function setupGameUI(g) {
  const lvl = levelOf(g.level);
  $('#g-opp-name').innerHTML = `<b>${esc(lvl.name)}</b> <span class="muted">≈${lvl.elo}</span>`;
  const me = tg?.initDataUnsafe?.user?.first_name || 'Ты';
  $('#g-me-name').innerHTML = `<b>${esc(me)}</b>`;
  const train = g.mode === 'train';
  $('#g-undo').hidden = !train;
  $('#g-hint').hidden = !train;
  $('#g-evalbar').hidden = !train;
  $('#g-clock-top').hidden = $('#g-clock-bottom').hidden = !g.clock;
  const cfg = {
    orientation: g.color === 'w' ? 'white' : 'black',
    coordinates: true,
    movable: { free: false, showDests: true, events: { after: onUserMove } },
    premovable: { enabled: false },
    draggable: { enabled: true, showGhost: true },
    animation: { enabled: true, duration: 180 },
    highlight: { lastMove: true, check: true },
  };
  if (!cgGame) cgGame = Chessground($('#g-board'), cfg);
  else cgGame.set(cfg);
  syncBoard();
}

function dests(chess) {
  const m = new Map();
  for (const mv of chess.moves({ verbose: true })) {
    if (!m.has(mv.from)) m.set(mv.from, []);
    m.get(mv.from).push(mv.to);
  }
  return m;
}

const cgColor = (c) => (c === 'w' ? 'white' : 'black');

function syncBoard() {
  const g = S.game;
  const c = g.rt.chess;
  const last = g.uci.at(-1);
  const myTurn = c.turn() === g.color && !g.rt.over;
  if (!last) cgGame.state.lastMove = undefined;
  cgGame.set({
    fen: c.fen(),
    turnColor: cgColor(c.turn()),
    lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : undefined,
    check: c.inCheck() ? cgColor(c.turn()) : false,
    movable: { color: myTurn ? cgColor(g.color) : undefined, dests: myTurn ? dests(c) : new Map() },
  });
  cgGame.setAutoShapes([]);
  $('#g-resign').hidden = g.rt.over;
  renderClocks();
  renderStatus();
}

async function onUserMove(orig, dest) {
  const g = S.game;
  if (!g || g.rt.over) return;
  const p = g.rt.chess.get(orig);
  let promotion;
  if (p?.type === 'p' && (dest[1] === '8' || dest[1] === '1')) {
    promotion = await askPromotion(g.color);
    if (S.game !== g || g.rt.over) return; // пока выбирал фигуру, партия закончилась
  }
  applyMove(g, { from: orig, to: dest, promotion });
}

function applyMove(g, m) {
  const c = g.rt.chess;
  let mv = null;
  try { mv = c.move(m); } catch {}
  if (!mv) { syncBoard(); return false; }
  const now = performance.now();
  if (g.clock && g.uci.length >= 1) {
    g.clock[mv.color] -= now - g.rt.last;
    g.clock[mv.color] += g.clock.inc;
  }
  g.rt.last = now;
  g.times.push(Math.round(now - g.rt.turnStart));
  g.rt.turnStart = now;
  g.uci.push(mv.from + mv.to + (mv.promotion || ''));
  g.rt.token++;
  syncBoard();
  haptic(mv.captured ? 'medium' : 'light');
  saveCurrent();
  if (checkEnd()) return true;
  maybeEngineMove();
  if (g.mode === 'train') liveEval();
  return true;
}

async function maybeEngineMove() {
  const g = S.game;
  if (!g || g.rt.over) return;
  const c = g.rt.chess;
  if (c.turn() === g.color) return;
  const token = g.rt.token;
  const fen = c.fen();
  const lvl = levelOf(g.level);
  renderStatus('Соперник думает…');
  const t0 = performance.now();
  const opts = lvl.limitElo
    ? { multipv: 1, movetime: lvl.movetime, options: { UCI_LimitStrength: 'true', UCI_Elo: lvl.limitElo } }
    : { depth: lvl.depth, multipv: lvl.mpv, options: { UCI_LimitStrength: 'false' } };
  const res = await opp.analyse(fen, opts);
  const stale = () => S.game !== g || g.rt.token !== token || g.rt.over;
  if (stale()) return;
  const pick = pickMove(res, lvl.temp);
  if (!pick) return;
  let delay = 350 + Math.random() * 900;
  if (g.clock) delay = Math.min(delay, remaining(g, c.turn()) / 40);
  const spent = performance.now() - t0;
  if (spent < delay) await sleep(delay - spent);
  if (stale()) return;
  applyMove(g, { from: pick.slice(0, 2), to: pick.slice(2, 4), promotion: pick[4] || undefined });
}

// Слабые уровни иногда выбирают не лучший ход: чем хуже ход, тем реже
function pickMove(res, temp) {
  const lines = res.lines.filter((l) => l.pv?.[0]);
  if (!lines.length) return res.best;
  if (!temp || lines.length === 1) return lines[0].pv[0];
  const top = lines[0].cp;
  const w = lines.map((l) => Math.exp(-(top - l.cp) / temp));
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < lines.length; i++) {
    r -= w[i];
    if (r <= 0) return lines[i].pv[0];
  }
  return lines[0].pv[0];
}

function checkEnd() {
  const g = S.game;
  const c = g.rt.chess;
  if (!c.isGameOver()) return false;
  if (c.isCheckmate()) {
    const winner = c.turn() === 'w' ? 'b' : 'w';
    finish(winner === g.color ? 'win' : 'loss', 'мат');
  } else {
    const reason = c.isStalemate() ? 'пат'
      : c.isThreefoldRepetition() ? 'троекратное повторение'
      : c.isInsufficientMaterial() ? 'недостаточно фигур для мата'
      : 'правило 50 ходов';
    finish('draw', reason);
  }
  return true;
}

// ---------- Часы ----------

const clockActive = (g) => g.clock && g.uci.length >= 1 && !g.rt.over;

function remaining(g, side) {
  let t = g.clock[side];
  if (clockActive(g) && g.rt.chess.turn() === side) t -= performance.now() - g.rt.last;
  return Math.max(0, t);
}

function fmtClock(ms) {
  if (ms < 10000) return (ms / 1000).toFixed(1);
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} с` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function renderClocks() {
  const g = S.game;
  if (!g?.clock) return;
  const me = g.color;
  const op = me === 'w' ? 'b' : 'w';
  const turn = g.rt.chess.turn();
  for (const [elId, side] of [['#g-clock-bottom', me], ['#g-clock-top', op]]) {
    const el = $(elId);
    const t = remaining(g, side);
    el.textContent = fmtClock(t);
    el.classList.toggle('active', !g.rt.over && turn === side && g.uci.length >= 1);
    el.classList.toggle('low', t < 20000);
  }
}

// Только король или король с одним слоном/конём — поставить мат нельзя
function cannotMate(chess, color) {
  const pieces = chess.board().flat().filter((p) => p && p.color === color && p.type !== 'k');
  return pieces.length === 0 || (pieces.length === 1 && (pieces[0].type === 'b' || pieces[0].type === 'n'));
}

function startTick() {
  clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    const g = S.game;
    if (!g || g.rt.over || !g.clock) return;
    renderClocks();
    const side = g.rt.chess.turn();
    if (clockActive(g) && remaining(g, side) <= 0) {
      g.clock[side] = 0;
      const winner = side === 'w' ? 'b' : 'w';
      // по правилам: если у соперника не хватает фигур для мата, флаг — это ничья
      if (cannotMate(g.rt.chess, winner)) finish('draw', 'время, но матовать нечем');
      else finish(side === g.color ? 'loss' : 'win', 'время');
    }
  }, 100);
}

function renderStatus(text) {
  const g = S.game;
  if (!g) return;
  if (!text) {
    const c = g.rt.chess;
    text = g.rt.over ? '' : c.turn() === g.color ? 'Твой ход' : 'Ход соперника';
    if (!g.rt.over && c.inCheck()) text += ' · шах!';
  }
  $('#g-status').textContent = text;
}

// ---------- Тренировка: шансы, ход назад, подсказка ----------

async function liveEval() {
  const g = S.game;
  if (!g || g.mode !== 'train') return;
  const c = g.rt.chess;
  const fen = c.fen();
  const tok = ++liveTok;
  let cp = terminalEval(c);
  let line = null;
  if (cp === null) {
    const r = await analyst.analyse(fen, { depth: 12 });
    if (tok !== liveTok || S.game !== g) return;
    line = r.lines[0];
    cp = line ? toWhite(line.cp, fen) : 0;
  }
  const pct = winPct(g.color === 'w' ? cp : -cp);
  const bar = $('#g-evalbar');
  bar.querySelector('.fill').style.width = pct + '%';
  let txt = `Твои шансы: ${Math.round(pct)}%`;
  if (line?.type === 'mate') {
    const mateForMe = (toWhite(line.value, fen) > 0) === (g.color === 'w');
    txt = mateForMe ? `Есть мат в ${Math.abs(line.value)}!` : `Угроза мата в ${Math.abs(line.value)}`;
  }
  bar.querySelector('.evaltext').textContent = txt;
}

function undo() {
  const g = S.game;
  if (!g || g.rt.over || g.mode !== 'train' || !g.uci.length) return;
  const c = g.rt.chess;
  g.rt.token++;
  let undoneMine = false;
  while (g.uci.length && (!undoneMine || c.turn() !== g.color)) {
    const mv = c.undo();
    g.uci.pop();
    g.times.pop();
    if (mv.color === g.color) undoneMine = true;
  }
  g.undos++;
  g.rt.turnStart = g.rt.last = performance.now();
  syncBoard();
  saveCurrent();
  maybeEngineMove();
  liveEval();
}

async function hint() {
  const g = S.game;
  if (!g || g.rt.over || g.rt.chess.turn() !== g.color) return;
  const fen = g.rt.chess.fen();
  $('#g-hint').disabled = true;
  const res = await analyst.analyse(fen, { depth: 14 });
  $('#g-hint').disabled = false;
  if (S.game !== g || g.rt.chess.fen() !== fen || !res.best) return;
  cgGame.setAutoShapes([{ orig: res.best.slice(0, 2), dest: res.best.slice(2, 4), brush: 'green' }]);
  g.hints++;
  saveCurrent();
}

// ---------- Конец партии ----------

function leaveGame() {
  const g = S.game;
  if (g && !g.rt.over) saveCurrent();
  if (g) g.rt.token++;
  $('#promo').hidden = true;
  clearInterval(tickTimer);
  tg?.disableClosingConfirmation?.();
  S.game = null;
  goHome();
}

async function resign() {
  const g = S.game;
  if (!g || g.rt.over) return;
  if (await confirmDialog('Сдаться в этой партии?')) finish('loss', 'сдача');
}

async function finish(result, reason) {
  const g = S.game;
  if (!g || g.rt.over) return;
  if (g.clock) for (const side of ['w', 'b']) g.clock[side] = remaining(g, side);
  g.rt.over = true;
  g.rt.token++;
  $('#promo').hidden = true;
  clearInterval(tickTimer);
  tg?.disableClosingConfirmation?.();
  syncBoard();
  renderStatus({ win: 'Победа!', loss: 'Поражение', draw: 'Ничья' }[result] + ' · ' + reason);
  notify(result === 'win' ? 'success' : result === 'loss' ? 'error' : 'warning');
  await store.remove('current');
  // Партию, где он сделал меньше двух ходов, не считаем: это не игра, а отмена
  const myMoves = g.uci.filter((_, i) => (i % 2 === 0) === (g.color === 'w')).length;
  if (myMoves < 2) {
    toast('Партия слишком короткая, в статистику не идёт');
    await sleep(1300);
    if (S.game === g) { S.game = null; goHome(); }
    return;
  }
  const rec = { ...plain(g), result, reason };
  await store.saveGame(rec);
  await sleep(1300);
  if (S.game === g) {
    S.game = null;
    openReview(rec);
  }
}

// ---------- Разбор партии ----------

async function openReview(rec) {
  const { fens, moves } = replay(rec.uci);
  const R = { rec, fens, moves, ply: fens.length - 1, sum: null, puzzle: false };
  S.review = R;
  show('review');
  if (!cgReview) {
    cgReview = Chessground($('#r-board'), {
      coordinates: true, animation: { duration: 150 },
      movable: { color: undefined, free: false }, premovable: { enabled: false },
      drawable: { enabled: false, visible: true },
    });
  }
  cgReview.set({ orientation: rec.color === 'w' ? 'white' : 'black' });
  renderReviewHead();
  renderTiles();
  $('#r-key').hidden = true;
  $('#r-progress').hidden = true;
  $('#r-chart').innerHTML = '';
  renderMoves();
  renderReviewPos();
  if (!rec.evals || !rec.bests || rec.evals.length !== fens.length) await runAnalysis(R);
  else computeSummary(R);
}

async function runAnalysis(R) {
  const rec = R.rec;
  const prog = $('#r-progress');
  prog.hidden = false;
  const setP = (p) => {
    if (S.review !== R) return;
    prog.querySelector('.bar div').style.width = p * 100 + '%';
    prog.querySelector('span').textContent = `Разбираю партию… ${Math.round(p * 100)}%`;
  };
  setP(0);
  // разбор останавливается, если он ушёл с этого экрана; при следующем открытии начнётся заново
  const res = await analyzeGame(analyst, rec.uci, setP, () => S.review !== R);
  if (!res) return;
  const { evals, bests } = res;
  rec.evals = evals;
  rec.bests = bests;
  const sum = summarize(rec.uci, evals, bests, rec.color);
  rec.acc = sum.me.accuracy;
  rec.oppAcc = sum.opp.accuracy;
  rec.errors = [sum.me.blunders, sum.me.mistakes, sum.me.inaccuracies];
  // сначала сохраняем разбор, чтобы он не пропал, если уйти с экрана
  rec.f = gameFacts(rec, sum, 0);
  await store.saveGame(rec);
  const i = S.games.findIndex((g) => g.id === rec.id);
  if (i >= 0) S.games[i] = rec;
  else S.games.unshift(rec);
  // для медальки «Единственный ход» движок ещё раз смотрит его лучшие ходы
  if (rec.mode === 'honest' && S.review === R) {
    prog.querySelector('span').textContent = 'Ищу сильные ходы…';
    const only = await findOnlyMoves(analyst, rec, sum, () => S.review !== R);
    if (only) { rec.f.onlyMoves = only; await store.saveGame(rec); }
  }
  if (S.review !== R) return;
  prog.hidden = true;
  computeSummary(R);
  deliverAwards(await checkMedals(rec.id));
}

function computeSummary(R) {
  R.sum = summarize(R.rec.uci, R.rec.evals, R.rec.bests, R.rec.color);
  renderTiles();
  renderKey();
  renderChart();
  renderMoves();
  renderReviewPos();
}

function renderReviewHead() {
  const rec = S.review.rec;
  const t = { win: 'Победа!', loss: 'Поражение', draw: 'Ничья' }[rec.result];
  const lvl = levelOf(rec.level);
  const date = new Date(rec.date).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  $('#r-head').innerHTML = `
    <div class="rh-title ${rec.result}">${t}</div>
    <div class="muted small">${esc(rec.reason)} · ${esc(lvl.name)} (≈${lvl.elo}) · ${tcOf(rec.tc).label} · ${rec.mode === 'train' ? 'тренировка' : 'честная партия'}</div>
    <div class="muted small">${date}</div>`;
}

function plural(n, one, few, many) {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}

const moveLabel = (ply) => `${Math.floor(ply / 2) + 1}${ply % 2 ? '…' : '.'}`;

function renderTiles() {
  const R = S.review;
  const rec = R.rec;
  const myIdx = rec.times.map((t, i) => [t, i]).filter(([, i]) => (i % 2 === 0) === (rec.color === 'w'));
  const myTotal = myIdx.reduce((s, [t]) => s + t, 0);
  const longest = myIdx.reduce((m, x) => (x[0] > (m?.[0] ?? -1) ? x : m), null);
  const tiles = [];
  if (R.sum) {
    tiles.push(`<div class="tile"><b>${R.sum.me.accuracy}%</b><span>твоя точность</span><i>соперник ${R.sum.opp.accuracy}%</i></div>`);
    tiles.push(`<div class="tile"><b><em class="c-bl">${R.sum.me.blunders}</em> · <em class="c-mi">${R.sum.me.mistakes}</em> · <em class="c-in">${R.sum.me.inaccuracies}</em></b><span>зевки · ошибки · неточности</span></div>`);
  }
  const nMoves = Math.ceil(rec.uci.length / 2);
  tiles.push(`<div class="tile"><b>${nMoves}</b><span>${plural(nMoves, 'ход', 'хода', 'ходов')}</span><i>на все ушло ${fmtDur(myTotal)}</i></div>`);
  if (longest && longest[0] > 0) {
    tiles.push(`<div class="tile clickable" data-ply="${longest[1]}"><b>${fmtDur(longest[0])}</b><span>дольше всего думал</span><i>ход ${moveLabel(longest[1])} ${esc(R.moves[longest[1]].san)}</i></div>`);
  }
  $('#r-tiles').innerHTML = tiles.join('');
  document.querySelectorAll('#r-tiles [data-ply]').forEach((t) => {
    t.onclick = () => { goPly(+t.dataset.ply + 1); ensureBoardVisible(); };
  });
}

function renderKey() {
  const R = S.review;
  const box = $('#r-key');
  box.hidden = false;
  const k = R.sum.keyMoment;
  if (!k) {
    box.innerHTML = `<div class="key-title">Главный момент</div><p>За партию ни одной заметной ошибки. Чистая игра!</p>`;
    return;
  }
  box.innerHTML = `
    <div class="key-title">Ты не заметил</div>
    <p>Ход ${moveLabel(k.ply)} ${esc(k.san)}: шансы упали с ${Math.round(k.before)}% до ${Math.round(k.after)}%.
    В этой позиции был ход сильнее. Найдёшь?</p>
    <div class="row"><button class="btn primary" id="k-try">Решить задачу</button><button class="btn" id="k-show">Показать ответ</button></div>`;
  const open = (mode) => {
    R.puzzle = mode;
    if (mode === 'show') R.peeked = true; // после подсказки задача в медальки не идёт
    R.feedback = '';
    goPly(k.ply);
    $('#r-board').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  $('#k-try').onclick = () => open('ask');
  $('#k-show').onclick = () => open('show');
}

// «Найдёшь?» — он делает ход прямо на доске, приложение проверяет
async function onPuzzleMove(orig, dest) {
  const R = S.review;
  const k = R?.sum?.keyMoment;
  if (!R || !k || R.puzzle !== 'ask' || R.ply !== k.ply) return;
  const c = new Chess(R.fens[k.ply]);
  const p = c.get(orig);
  const promotion = p?.type === 'p' && (dest[1] === '8' || dest[1] === '1') ? 'q' : undefined;
  let mv = null;
  try { mv = c.move({ from: orig, to: dest, promotion }); } catch {}
  if (!mv) { renderReviewPos(); return; }
  const uci = mv.from + mv.to + (mv.promotion || '');
  const retry = (text) => {
    R.feedback = text;
    notify('error');
    $('#r-info').innerHTML = `<b>${esc(text)}</b>`;
    setTimeout(() => { if (S.review === R && R.puzzle === 'ask') renderReviewPos(); }, 1000);
  };
  if (uci.slice(0, 4) === k.best.slice(0, 4)) return puzzleSolved(R, mv.san, true);
  if (uci === k.uci) return retry(`${mv.san} — это ход из партии. Попробуй другой.`);
  cgReview.set({ movable: { color: undefined, dests: new Map() } });
  $('#r-info').innerHTML = 'Проверяю…';
  let cp = terminalEval(c);
  if (cp === null) {
    const r = await analyst.analyse(c.fen(), { depth: 12 });
    cp = r.lines[0] ? toWhite(r.lines[0].cp, c.fen()) : 0;
  }
  if (S.review !== R || R.puzzle !== 'ask') return;
  const after = winPct((R.rec.color === 'w' ? 1 : -1) * cp);
  if (after >= k.before - 3) return puzzleSolved(R, mv.san, false);
  retry(`${mv.san} — не то, шансы были бы ${Math.round(after)}%. Попробуй ещё.`);
}

function puzzleSolved(R, san, exact) {
  R.puzzle = 'solved';
  R.solvedSan = san;
  R.solvedExact = exact;
  notify('success');
  if (R.peeked) { renderReviewPos(); return; }
  const first = !R.rec.solved;
  R.rec.solved = true; // для медалек «Ученик» и «Детектив»
  store.saveGame(R.rec);
  renderReviewPos();
  if (first) {
    if (!S.games.some((g) => g.id === R.rec.id)) S.games.unshift(R.rec);
    checkMedals(R.rec.id).then((fresh) => setTimeout(() => deliverAwards(fresh), 900));
  }
}

// Если доска уехала за экран — возвращаем её в поле зрения
function ensureBoardVisible() {
  const r = $('#r-board').getBoundingClientRect();
  if (r.top < 0 || r.bottom > window.innerHeight) $('#r-board').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function sanOf(fen, uci) {
  try { return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san; } catch { return uci; }
}

function goPly(i) {
  const R = S.review;
  if (!R) return;
  const prev = R.ply;
  R.ply = Math.max(0, Math.min(R.fens.length - 1, i));
  if (R.puzzle && R.sum?.keyMoment && R.ply !== R.sum.keyMoment.ply) { R.puzzle = false; R.feedback = ''; }
  if (prev !== R.ply) haptic('light');
  renderReviewPos();
}

function renderReviewPos() {
  const R = S.review;
  const i = R.ply;
  const fen = R.fens[i];
  const c = new Chess(fen);
  const last = i > 0 ? R.rec.uci[i - 1] : null;
  if (!last) cgReview.state.lastMove = undefined;
  cgReview.set({
    fen,
    turnColor: cgColor(c.turn()),
    lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : undefined,
    check: c.inCheck() ? cgColor(c.turn()) : false,
  });
  const shapes = [];
  const sign = R.rec.color === 'w' ? 1 : -1;
  let info = '';
  const k = R.sum?.keyMoment;
  const puzzleHere = R.puzzle && k && i === k.ply;
  const canMove = puzzleHere && R.puzzle === 'ask';
  cgReview.set({
    movable: canMove
      ? { color: cgColor(R.rec.color), dests: dests(c), free: false, showDests: true, events: { after: onPuzzleMove } }
      : { color: undefined, dests: new Map() },
  });
  if (puzzleHere) {
    if (R.puzzle === 'show') {
      shapes.push({ orig: k.best.slice(0, 2), dest: k.best.slice(2, 4), brush: 'green' });
      shapes.push({ orig: k.uci.slice(0, 2), dest: k.uci.slice(2, 4), brush: 'red' });
      info = `<b>Сильнее было ${esc(k.bestSan)}</b> (зелёная стрелка). Ты сыграл ${esc(k.san)} (красная).`;
    } else if (R.puzzle === 'solved') {
      shapes.push({ orig: k.best.slice(0, 2), dest: k.best.slice(2, 4), brush: 'green' });
      info = R.solvedExact
        ? `<b class="ok">Верно!</b> ${esc(R.solvedSan)} — сильнейший ход здесь. С ним шансы были бы ${Math.round(k.before)}%, а не ${Math.round(k.after)}%.`
        : `<b class="ok">Тоже отличный ход!</b> ${esc(R.solvedSan)} сохраняет позицию. Движок предпочёл бы ${esc(k.bestSan)} (зелёная стрелка).`;
    } else {
      info = `<b>Твой ход.</b> Найди ход сильнее, чем ${esc(k.san)}, и сделай его прямо на доске.`;
    }
  } else if (i === 0) {
    info = 'Начальная позиция';
  } else {
    const mv = R.moves[i - 1];
    const who = mv.color === R.rec.color ? 'ты' : 'соперник';
    info = `<b>${moveLabel(i - 1)} ${esc(mv.san)}</b> <span class="muted">(${who})</span>`;
    const pm = R.sum?.perMove[i - 1];
    if (pm) {
      const ci = CLASS_INFO[pm.cls];
      info += ` <span class="cls" style="color:${ci.color}">${ci.label}</span>`;
      if (['inaccuracy', 'mistake', 'blunder'].includes(pm.cls) && pm.best) {
        shapes.push({ orig: pm.best.slice(0, 2), dest: pm.best.slice(2, 4), brush: 'green' });
        info += `<br>Лучше было: <b>${esc(sanOf(R.fens[i - 1], pm.best))}</b>`;
      }
    }
    if (R.rec.evals) info += `<br>Твои шансы: <b>${Math.round(winPct(sign * R.rec.evals[i]))}%</b>`;
    const t = R.rec.times[i - 1];
    if (t != null) info += ` <span class="muted">· на ход ${fmtDur(t)}</span>`;
  }
  cgReview.setAutoShapes(shapes);
  $('#r-info').innerHTML = info;
  document.querySelectorAll('#r-moves .mv').forEach((m) => m.classList.toggle('cur', +m.dataset.ply === i - 1));
  const cur = document.querySelector('#r-moves .mv.cur');
  const box = $('#r-moves');
  if (cur) { // прокручиваем только список ходов, а не всю страницу
    const top = cur.offsetTop - box.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + cur.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + cur.offsetHeight - box.clientHeight;
  }
  const cursor = $('#r-chart .cursor');
  if (cursor && R.chartX) cursor.setAttribute('x1', R.chartX(i)), cursor.setAttribute('x2', R.chartX(i));
}

function renderMoves() {
  const R = S.review;
  const rows = [];
  for (let i = 0; i < R.moves.length; i += 2) {
    const cell = (j) => {
      if (j >= R.moves.length) return '<span></span>';
      const pm = R.sum?.perMove[j];
      const ci = pm ? CLASS_INFO[pm.cls] : null;
      const mark = ci?.sym && pm.cls !== 'best' ? `<sup style="color:${ci.color}">${ci.sym}</sup>` : '';
      const dot = ci && pm.cls !== 'ok' ? `<i class="dot" style="background:${ci.color}"></i>` : '';
      const t = R.rec.times[j];
      return `<button class="mv" data-ply="${j}">${dot}${esc(R.moves[j].san)}${mark}<small>${t != null ? fmtDur(t) : ''}</small></button>`;
    };
    rows.push(`<div class="mrow"><span class="mnum">${i / 2 + 1}.</span>${cell(i)}${cell(i + 1)}</div>`);
  }
  $('#r-moves').innerHTML = rows.join('');
  document.querySelectorAll('#r-moves .mv').forEach((b) => (b.onclick = () => { goPly(+b.dataset.ply + 1); ensureBoardVisible(); }));
}

function renderChart() {
  const R = S.review;
  const svg = $('#r-chart');
  const W = svg.clientWidth || 340;
  const H = 120;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const ev = R.rec.evals;
  const n = ev.length;
  const sign = R.rec.color === 'w' ? 1 : -1;
  const x = (i) => (n <= 1 ? 0 : (i / (n - 1)) * W);
  const y = (i) => H - (winPct(sign * ev[i]) / 100) * H;
  R.chartX = x;
  let line = '';
  for (let i = 0; i < n; i++) line += `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(i).toFixed(1)}`;
  const area = `${line}L${W},${H}L0,${H}Z`;
  const dots = R.sum.perMove
    .filter((m) => m.mover === R.rec.color && ['mistake', 'blunder'].includes(m.cls))
    .map((m) => `<circle cx="${x(m.ply + 1)}" cy="${y(m.ply + 1)}" r="4" style="fill:${CLASS_INFO[m.cls].color};stroke:var(--bg)" stroke-width="1.5"/>`)
    .join('');
  svg.innerHTML = `
    <rect x="0" y="0" width="${W}" height="${H}" style="fill:var(--card)"/>
    <path d="${area}" style="fill:var(--accent-mid)"/>
    <line x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}" style="stroke:var(--line)" stroke-dasharray="3 4"/>
    <path d="${line}" fill="none" style="stroke:var(--accent)" stroke-width="2"/>
    ${dots}
    <line class="cursor" x1="${x(R.ply)}" y1="0" x2="${x(R.ply)}" y2="${H}" style="stroke:var(--text)" stroke-width="1.5"/>`;
  svg.onclick = (e) => {
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    goPly(Math.round((px / W) * (n - 1)));
  };
}

// ---------- Медальки ----------

// Пересчитывает медальки по всем партиям; возвращает только что полученные
// Вызовы идут по очереди, чтобы одна и та же медалька не выдалась дважды
let medalQueue = Promise.resolve([]);
function checkMedals(gameId) {
  medalQueue = medalQueue.then(() => doCheckMedals(gameId), () => doCheckMedals(gameId));
  return medalQueue;
}

// Во время партии окно не показываем — оно дождётся главной или разбора
const pendingAwards = [];
function deliverAwards(fresh, retro = false) {
  if (!fresh.length) return;
  fresh.forEach((a) => { a.retro = retro; });
  if (currentScreen === 'game' || currentScreen === 'setup') { pendingAwards.push(...fresh); return; }
  showAwards(fresh);
}
function flushAwards() {
  if (pendingAwards.length) showAwards(pendingAwards.splice(0));
}

async function doCheckMedals(gameId) {
  if (!S.medals) S.medals = await store.getJSON('medals', {});
  S.agg = aggregate(S.games, { hisLevel: hisLevel(), lichessRapid: S.lichess?.rapid });
  const fresh = [];
  for (const m of MEDALS) {
    const tier = tierOf(m, m.v(S.agg));
    const had = S.medals[m.id]?.tier || 0;
    if (tier > had) {
      S.medals[m.id] = { tier, date: Date.now(), game: gameId };
      fresh.push({ m, tier });
    }
  }
  if (fresh.length) await store.setJSON('medals', S.medals);
  return fresh;
}

const earnedTier = (m) => S.medals?.[m.id]?.tier || 0;
const medalHtml = (m, tier, size = '') =>
  `<div class="medal ${size} ${medalClass(m, tier)} ${m.icon.length > 1 ? 'txt' : ''}">${esc(m.icon)}</div>`;
const tierDots = (m, tier) => m.t.length > 1
  ? `<div class="tiers">${m.t.map((_, i) => `<i class="${i < tier ? ['b', 's', 'g'][i] : ''}"></i>`).join('')}</div>`
  : '';
const earnedCount = () => MEDALS.filter((m) => earnedTier(m) > 0).length;

// Медалька, до которой ближе всего (по счётным медалькам)
function nearestMedal() {
  if (!S.agg) return null;
  let best = null;
  for (const m of MEDALS) {
    const tier = earnedTier(m);
    if (!m.prog || tier >= m.t.length) continue;
    const v = m.v(S.agg);
    const next = m.t[tier];
    const ratio = m.near ? m.near(v, next) : v / next;
    if (v > 0 && (!best || ratio > best.ratio)) best = { m, v, next, ratio };
  }
  return best;
}

function renderMedalCard() {
  const box = $('#h-medals');
  const got = MEDALS.filter((m) => earnedTier(m) > 0)
    .sort((a, b) => S.medals[b.id].date - S.medals[a.id].date).slice(0, 4);
  const n = earnedCount();
  const near = nearestMedal();
  const hint = near
    ? `Ближе всего: <b>«${esc(near.m.name)}»</b> — ${esc(near.m.prog(near.v, near.next))}.`
    : n ? 'Загляни, какие ещё можно получить.' : 'Сыграй первую честную партию, и придёт первая медалька.';
  box.innerHTML = `
    <div class="medal-strip">
      <div class="icons">${got.length ? got.map((m) => medalHtml(m, earnedTier(m), 'sm')).join('') : medalHtml(MEDALS[0], 0, 'sm')}</div>
      <div class="txt"><b>Медальки · ${n} из ${MEDALS.length}</b>
        <div class="pbar"><div style="width:${(n / MEDALS.length) * 100}%"></div></div></div>
      <span class="chev">›</span>
    </div>
    <div class="next-hint">${hint}</div>`;
}

function goMedals() {
  const n = earnedCount();
  $('#m-count').textContent = `${n} из ${MEDALS.length}`;
  $('#m-bar').style.width = (n / MEDALS.length) * 100 + '%';
  $('#m-groups').innerHTML = GROUPS.map(([g, title]) => `
    <div class="m-group"><h2>${title}</h2><div class="m-grid">
      ${MEDALS.filter((m) => m.g === g).map((m) => {
        const tier = earnedTier(m);
        const v = S.agg ? m.v(S.agg) : 0;
        let ds;
        if (tier) {
          ds = tier < m.t.length && m.prog ? esc(m.prog(v, m.t[tier])) : new Date(S.medals[m.id].date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
        } else if (m.prog && v > 0) {
          ds = `<div class="pbar"><div style="width:${Math.min(100, (v / m.t[0]) * 100)}%"></div></div>${esc(m.prog(v, m.t[0]))}`;
        } else {
          ds = esc(m.desc(0));
        }
        return `<button class="m-card ${tier ? '' : 'locked'}" data-id="${m.id}">
          ${medalHtml(m, tier)}<div class="nm">${esc(m.name)}</div>${tierDots(m, tier)}<div class="ds">${ds}</div></button>`;
      }).join('')}
    </div></div>`).join('');
  document.querySelectorAll('#m-groups .m-card').forEach((b) => {
    b.onclick = () => openMedalSheet(MEDALS.find((m) => m.id === b.dataset.id));
  });
  show('medals');
}

function openMedalSheet(m) {
  const tier = earnedTier(m);
  const info = S.medals?.[m.id];
  const v = S.agg ? m.v(S.agg) : 0;
  const game = info?.game && S.games.find((g) => g.id === info.game);
  let html = `${medalHtml(m, tier, 'lg')}<h3>${esc(m.name)}${tierLabel(m, tier)}</h3>
    <p>${esc(m.desc(Math.max(0, tier - 1)))}</p>${tierDots(m, tier)}`;
  if (tier) {
    const date = new Date(info.date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
    html += `<p class="when">Получена ${date}${game ? ' · <a href="#" id="ms-game">открыть партию</a>' : ''}</p>`;
  }
  if (tier < m.t.length && tier > 0) html += `<p class="when">Дальше: ${esc(m.desc(tier))}</p>`;
  if (tier < m.t.length && m.prog && v > 0) html += `<p class="when">${esc(m.prog(v, m.t[tier]))}</p>`;
  $('#m-sheet .sheet').innerHTML = html;
  $('#m-sheet').hidden = false;
  haptic('light');
  const link = $('#ms-game');
  if (link) link.onclick = (e) => { e.preventDefault(); $('#m-sheet').hidden = true; openReview(game); };
}

// ----- Окно «Новая медалька» -----

const awardQueue = [];
let awardShowing = false;

function showAwards(list) {
  if (list.length > 3) awardQueue.push({ combo: list });
  else awardQueue.push(...list);
  if (!awardShowing) nextAward();
}

function nextAward() {
  const a = awardQueue.shift();
  const box = $('#award');
  if (!a) { awardShowing = false; box.hidden = true; return; }
  awardShowing = true;
  const card = box.querySelector('.award-card');
  const more = awardQueue.reduce((s, x) => s + (x.combo ? x.combo.length : 1), 0);
  if (a.combo) {
    card.querySelector('.kicker').textContent = 'Новые медальки';
    card.querySelector('.award-stage').innerHTML = `<div class="rays"></div><div class="combo">${a.combo.slice(0, 6).map(({ m, tier }, i) =>
      `<span style="animation-delay:${0.1 + i * 0.12}s">${medalHtml(m, tier)}</span>`).join('')}</div>`;
    card.querySelector('h2').textContent = `Сразу ${a.combo.length} ${plural(a.combo.length, 'медалька', 'медальки', 'медалек')}!`;
    const names = a.combo.map(({ m, tier }) => m.name + tierLabel(m, tier)).join(', ');
    card.querySelector('p').textContent = (a.combo.every((x) => x.retro) ? 'За уже сыгранные партии: ' : 'За эту партию: ') + names + '.';
    card.querySelector('.btn').textContent = 'Посмотреть';
    card.querySelector('.btn').onclick = () => { box.hidden = true; awardShowing = false; awardQueue.length = 0; goMedals(); };
  } else {
    const { m, tier } = a;
    card.querySelector('.kicker').textContent = 'Новая медалька';
    card.querySelector('.award-stage').innerHTML = `<div class="rays"></div>${medalHtml(m, tier, 'xl shine')}`;
    card.querySelector('h2').textContent = m.name + tierLabel(m, tier);
    card.querySelector('p').textContent = m.desc(tier - 1);
    card.querySelector('.btn').textContent = 'Ура!';
    card.querySelector('.btn').onclick = nextAward;
  }
  card.querySelector('.count').textContent = more ? `и ещё ${more} →` : '';
  card.classList.remove('play');
  void card.offsetWidth; // перезапуск анимации
  card.classList.add('play');
  const conf = card.querySelector('.confetti');
  conf.innerHTML = '';
  const colors = ['#BE9A48', '#EBD394', '#A8AEB3', '#A0704A', '#8FAE8A', '#C2B49A'];
  for (let i = 0; i < 26; i++) {
    const s = document.createElement('i');
    s.style.left = Math.random() * 100 + '%';
    s.style.background = colors[i % colors.length];
    s.style.animationDelay = 0.5 + Math.random() * 0.6 + 's';
    s.style.animationDuration = 1.4 + Math.random() * 0.9 + 's';
    conf.appendChild(s);
  }
  box.hidden = false;
  notify('success');
}

// ---------- Превращение пешки ----------

function askPromotion(color) {
  return new Promise((res) => {
    const box = $('#promo');
    const row = box.querySelector('.promo-row');
    row.innerHTML = '';
    for (const [p, name] of [['q', 'queen'], ['r', 'rook'], ['b', 'bishop'], ['n', 'knight']]) {
      const b = document.createElement('button');
      b.className = 'promo-btn cg-wrap';
      b.innerHTML = `<piece class="${name} ${cgColor(color)}"></piece>`;
      b.onclick = () => { box.hidden = true; res(p); };
      row.append(b);
    }
    box.hidden = false;
  });
}

// ---------- Запуск ----------

async function main() {
  initTelegram();
  opp = new Engine();
  analyst = new Engine();

  $('#w-go').onclick = async () => { await store.set('welcomed', '1'); goHome(); };
  $('#h-letter').onclick = showWelcome;
  $('#h-theme').onclick = toggleTheme;
  $('#h-medals').onclick = goMedals;
  $('#m-sheet').onclick = (e) => { if (e.target.id === 'm-sheet') $('#m-sheet').hidden = true; };
  syncThemeToggle();
  $('#h-new').onclick = goSetup;
  $('#h-continue').onclick = async () => {
    const cur = await store.getJSON('current');
    if (cur) startGame(null, cur);
  };
  $('#s-play').onclick = () => { store.setJSON('setup', S.setup); startNew(S.setup); };
  $('#g-undo').onclick = undo;
  $('#g-hint').onclick = hint;
  $('#g-resign').onclick = resign;
  document.querySelectorAll('[data-nav]').forEach((b) => {
    b.onclick = () => {
      const R = S.review;
      if (!R) return;
      const to = { first: 0, prev: R.ply - 1, next: R.ply + 1, last: R.fens.length - 1 }[b.dataset.nav];
      goPly(to);
    };
  });
  document.addEventListener('keydown', (e) => {
    if (currentScreen !== 'review') return;
    if (e.key === 'ArrowLeft') goPly(S.review.ply - 1);
    if (e.key === 'ArrowRight') goPly(S.review.ply + 1);
  });
  $('#r-home').onclick = goHome;
  $('#r-rematch').onclick = async () => {
    const rec = S.review.rec;
    // реванш — другим цветом
    startNew({ color: rec.color === 'w' ? 'b' : 'w', level: rec.level, tc: rec.tc, mode: rec.mode });
  };
  window.addEventListener('resize', () => {
    if (currentScreen === 'review' && S.review?.sum) renderChart();
  });
  // Свернул или закрыл приложение — сразу сохраняем часы, чтобы время не «возвращалось»
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveCurrent(); });
  window.addEventListener('pagehide', saveCurrent);

  await loadLichess().catch(() => {});
  const welcomed = await store.get('welcomed');
  if (!welcomed) showWelcome();
  else goHome();
}

main();
