import { Chess } from '../vendor/chess.js';
import { Chessground } from '../vendor/chessground.min.js';
import { Engine } from './engine.js';
import * as store from './storage.js';
import { WELCOME, LEVELS, HIS_LEVEL, TIME_CONTROLS, LICHESS_NICK, DEFAULT_TC } from './config.js';
import { winPct, toWhite, terminalEval, replay, analyzeGame, summarize, CLASS_INFO } from './analysis.js';
import { MEDALS, GROUPS, aggregate, gameFacts, findOnlyMoves, tierOf, medalClass, tierLabel } from './medals.js?v=sp1';
import { isOwner, specialArt, SPECIAL_IDS, SPECIAL_CONFETTI } from './special.js?v=sp1';
import { bookWhite, bookBlack, INTRO as BOOK_INTRO } from './book.js';
import { fetchGames, fetchGame, openingFamily } from './lichess.js';
import { buildPool, ensureDaily, markResult, judgeMove, sanOfUci } from './puzzles.js';
import { phaseStats, castleStats, openingStats, clockLeft } from './insights.js';
import { TRAPS, trapPuzzle } from './traps.js';

const tg = window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null;
const $ = (s, r = document) => r.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const S = {
  setup: null, game: null, review: null, games: [], lichess: null, medals: null, agg: null,
  lgames: [], lgList: null, pz: {}, pzs: [], pool: new Map(), P: null, batch: null,
};
let opp, analyst, cgGame, cgReview, cgPuzzle, tickTimer, liveTok = 0, currentScreen = '';

// Тренировка и тренажёр дебюта: видно шансы, можно ход назад и подсказку
const isTrain = (g) => g.mode === 'train' || g.mode === 'opening';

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
  else if (currentScreen === 'review' && S.review?.rec.src === 'lichess') goLichess();
  else if (currentScreen === 'rep' && S.rep) goRepertoire();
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
  S.lgames = await store.loadGames(80, 'lgames');
  renderStats();
  renderList();
  await initPuzzles();
  renderTools();
  if (!S.lgList) ensureLgList().catch(() => {}); // партии с Lichess подгружаем заранее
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
      <span class="gi-main"><span><b>${esc(levelOf(g.level).name)}</b> · ${tcOf(g.tc).label}${g.mode === 'train' ? ' · <i>трен.</i>' : g.mode === 'opening' ? ' · <i>дебют</i>' : ''}</span>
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
  if (isTrain(g)) liveEval();
}

function setupGameUI(g) {
  const lvl = levelOf(g.level);
  $('#g-opp-name').innerHTML = `<b>${esc(lvl.name)}</b> <span class="muted">≈${lvl.elo}</span>`;
  const me = tg?.initDataUnsafe?.user?.first_name || 'Ты';
  $('#g-me-name').innerHTML = `<b>${esc(me)}</b>`;
  const train = isTrain(g);
  showTip(g.mode === 'opening' && !g.uci.length ? BOOK_INTRO : '');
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
  if (g.mode === 'opening' && !bookCheck(g, orig, dest, promotion)) return;
  applyMove(g, { from: orig, to: dest, promotion });
}

// ---------- Тренажёр дебюта ----------

function showTip(html, kind = '') {
  const t = $('#g-tip');
  t.innerHTML = html;
  t.className = 'tip ' + kind;
  t.hidden = !html;
}

// Ход по схеме — проходит, не по схеме — возвращаем и показываем нужный ход
function bookCheck(g, orig, dest, promotion) {
  const fen = g.rt.chess.fen();
  const exp = bookBlack(fen);
  if (!exp || g.color !== 'b') return true;
  const c = new Chess(fen);
  let mv = null;
  try { mv = c.move({ from: orig, to: dest, promotion }); } catch {}
  if (!mv) return true;
  if (mv.san === exp.san) {
    showTip(`<b>✓ ${esc(exp.san)}</b> — ${esc(exp.why)}`, 'good');
    return true;
  }
  g.bookErr = (g.bookErr || 0) + 1;
  const want = new Chess(fen).move(exp.san);
  syncBoard();
  cgGame.setAutoShapes([{ orig: want.from, dest: want.to, brush: 'green' }]);
  showTip(`<b>Не по схеме.</b> Здесь играем ${esc(exp.san)}: ${esc(exp.why)}`, 'warn');
  notify('error');
  return false;
}

async function startOpening() {
  await startNew({ color: 'b', level: hisLevel(), tc: 'none', mode: 'opening' });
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
  castleNudge(g, mv);
  maybeEngineMove();
  if (isTrain(g)) liveEval();
  return true;
}

// В тренировке: если к 10-му ходу король всё ещё в центре — одно напоминание
function castleNudge(g, mv) {
  if (!isTrain(g) || mv.color !== g.color || g.rt.castleTip) return;
  const mine = g.uci.filter((_, i) => (i % 2 === 0) === (g.color === 'w')).length;
  const rights = g.rt.chess.fen().split(' ')[2];
  const can = g.color === 'w' ? /[KQ]/.test(rights) : /[kq]/.test(rights);
  if (mine >= 10 && can) {
    g.rt.castleTip = true;
    showTip('<b>Король ещё в центре.</b> Подумай о рокировке: король в центре — частая причина мата.', 'warn');
  }
}

async function maybeEngineMove() {
  const g = S.game;
  if (!g || g.rt.over) return;
  const c = g.rt.chess;
  if (c.turn() === g.color) return;
  const token = g.rt.token;
  const fen = c.fen();
  if (g.mode === 'opening') {
    const book = bookWhite(fen);
    if (book) {
      renderStatus('Соперник думает…');
      await sleep(400 + Math.random() * 500);
      if (S.game !== g || g.rt.token !== token || g.rt.over) return;
      const san = book[Math.floor(Math.random() * book.length)];
      const mv = new Chess(fen).move(san);
      applyMove(g, { from: mv.from, to: mv.to, promotion: mv.promotion });
      return;
    }
    if (!g.rt.bookDone && g.uci.length) {
      g.rt.bookDone = true;
      const err = g.bookErr || 0;
      showTip(`<b>Схема построена!</b> ${err ? `Подсказок по схеме: ${err}.` : 'Без единой подсказки.'} Дальше играй сам, шансы видно сверху.`, 'good');
    }
  }
  const lvl = levelOf(g.level);
  renderStatus('Соперник думает…');
  const t0 = performance.now();
  const opts = lvl.limitElo
    ? { multipv: 1, movetime: lvl.movetime, options: { UCI_LimitStrength: 'true', UCI_Elo: lvl.limitElo } }
    : { depth: lvl.depth, multipv: lvl.mpv, options: { UCI_LimitStrength: 'false' } };
  const res = await opp.analyse(fen, opts);
  const stale = () => S.game !== g || g.rt.token !== token || g.rt.over;
  if (stale()) return;
  const pick = lvl.limitElo ? pickMove(res, 0) : humanMove(res, lvl, g.uci.length);
  if (!pick) return;
  let delay = 350 + Math.random() * 900;
  if (g.clock) delay = Math.min(delay, remaining(g, c.turn()) / 40);
  const spent = performance.now() - t0;
  if (spent < delay) await sleep(delay - spent);
  if (stale()) return;
  applyMove(g, { from: pick.slice(0, 2), to: pick.slice(2, 4), promotion: pick[4] || undefined });
}

// Ход «как у человека»: обычно один из разумных ходов (чем хуже, тем реже),
// а иногда — ошибка: лёгкая (0,8–2 пешки) или грубая (2–6 пешек, например подставить фигуру).
// Мат себе в один ход не ставит: такие ходы стоят больше 6 пешек и в ошибки не попадают.
function humanMove(res, lvl, ply) {
  const lines = res.lines.filter((l) => l.pv?.[0]);
  if (!lines.length) return res.best;
  const top = lines[0].cp;
  if (ply >= 10 && Math.random() < lvl.err) {
    const big = Math.random() < (lvl.n <= 4 ? 0.55 : 0.4);
    const [lo, hi] = big ? [200, 600] : [80, 200];
    const bad = lines.filter((l) => top - l.cp >= lo && top - l.cp <= hi);
    if (bad.length) return bad[Math.floor(Math.random() * bad.length)].pv[0];
  }
  const ok = lines.filter((l) => top - l.cp <= 150);
  const w = ok.map((l) => Math.exp(-(top - l.cp) / lvl.temp));
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < ok.length; i++) {
    r -= w[i];
    if (r <= 0) return ok[i].pv[0];
  }
  return ok[0].pv[0];
}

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
  if (!g || !isTrain(g)) return;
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
  if (!g || g.rt.over || !isTrain(g) || !g.uci.length) return;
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
  const exp = g.mode === 'opening' && bookBlack(fen);
  if (exp) {
    const mv = new Chess(fen).move(exp.san);
    cgGame.setAutoShapes([{ orig: mv.from, dest: mv.to, brush: 'green' }]);
    showTip(`По схеме: <b>${esc(exp.san)}</b> — ${esc(exp.why)}`);
    return;
  }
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
  $('#r-rematch').hidden = rec.src === 'lichess';
  $('#r-home').textContent = rec.src === 'lichess' ? 'К партиям Lichess' : 'На главную';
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
  upsertRec(rec);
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

// Партия в памяти: наши — в S.games, разобранные с Lichess — в S.lgames
function upsertRec(rec) {
  const arr = rec.src === 'lichess' ? S.lgames : S.games;
  const i = arr.findIndex((g) => g.id === rec.id);
  if (i >= 0) arr[i] = rec;
  else arr.unshift(rec);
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
  const date = new Date(rec.date).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  let sub;
  if (rec.src === 'lichess') {
    sub = `${esc(rec.reason)} · против ${esc(rec.opp.name)}${rec.opp.rating ? ' (' + rec.opp.rating + ')' : ''} · ${esc(rec.tcLabel)} · Lichess`;
  } else {
    const lvl = levelOf(rec.level);
    const mode = { train: 'тренировка', opening: 'тренажёр дебюта' }[rec.mode] || 'честная партия';
    sub = `${esc(rec.reason)} · ${esc(lvl.name)} (≈${lvl.elo}) · ${tcOf(rec.tc).label} · ${mode}`;
  }
  $('#r-head').innerHTML = `
    <div class="rh-title ${rec.result}">${t}</div>
    <div class="muted small">${sub}</div>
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
    upsertRec(R.rec);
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
  S.agg = aggregate(S.games, { hisLevel: hisLevel(), lichessRapid: S.lichess?.rapid, puzzles: S.pz?.count || 0 });
  const fresh = [];
  for (const m of MEDALS) {
    if (m.special) continue; // особые выдаются отдельно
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
const medalHtml = (m, tier, size = '') => m.art
  ? `<div class="medal art ${size}">${specialArt(m.art)}</div>`
  : `<div class="medal ${size} ${medalClass(m, tier)} ${m.icon.length > 1 ? 'txt' : ''}">${esc(m.icon)}</div>`;
// Особые медальки видны, только когда уже выданы
const shownMedals = () => MEDALS.filter((m) => !m.special || earnedTier(m) > 0);
const tierDots = (m, tier) => m.t.length > 1
  ? `<div class="tiers">${m.t.map((_, i) => `<i class="${i < tier ? ['b', 's', 'g'][i] : ''}"></i>`).join('')}</div>`
  : '';
const earnedCount = () => shownMedals().filter((m) => earnedTier(m) > 0).length;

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
      <div class="txt"><b>Медальки · ${n} из ${shownMedals().length}</b>
        <div class="pbar"><div style="width:${(n / shownMedals().length) * 100}%"></div></div></div>
      <span class="chev">›</span>
    </div>
    <div class="next-hint">${hint}</div>`;
}

function goMedals() {
  const n = earnedCount();
  const list = shownMedals();
  $('#m-count').textContent = `${n} из ${list.length}`;
  $('#m-bar').style.width = (n / list.length) * 100 + '%';
  $('#m-groups').innerHTML = GROUPS.filter(([g]) => list.some((m) => m.g === g)).map(([g, title]) => `
    <div class="m-group"><h2>${title}</h2><div class="m-grid">
      ${list.filter((m) => m.g === g).map((m) => {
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
    card.querySelector('.kicker').textContent = m.special ? 'Особая медалька' : 'Новая медалька';
    card.querySelector('.award-stage').innerHTML = `<div class="rays"></div>${medalHtml(m, tier, 'xl shine')}`;
    card.querySelector('h2').textContent = m.name + tierLabel(m, tier);
    card.querySelector('p').textContent = m.desc(tier - 1);
    const last = m.special && !awardQueue.length;
    card.querySelector('.btn').textContent = m.special ? (last ? 'В коллекцию' : 'Дальше') : 'Ура!';
    card.querySelector('.btn').onclick = last ? () => { box.hidden = true; awardShowing = false; goMedals(); } : nextAward;
  }
  card.querySelector('.count').textContent = more ? `и ещё ${more} →` : '';
  card.classList.remove('play');
  void card.offsetWidth; // перезапуск анимации
  card.classList.add('play');
  const conf = card.querySelector('.confetti');
  conf.innerHTML = '';
  const sp = !a.combo && a.m.special ? SPECIAL_CONFETTI[a.m.id] : null;
  const colors = sp ? sp.colors : ['#BE9A48', '#EBD394', '#A8AEB3', '#A0704A', '#8FAE8A', '#C2B49A'];
  for (let i = 0; i < (sp ? 34 : 26); i++) {
    const s = document.createElement('i');
    s.style.left = Math.random() * 100 + '%';
    if (sp?.hearts) { s.className = 'heart'; s.textContent = '♥'; s.style.color = colors[i % colors.length]; }
    else s.style.background = colors[i % colors.length];
    s.style.animationDelay = 0.5 + Math.random() * 0.6 + 's';
    s.style.animationDuration = 1.4 + Math.random() * 0.9 + 's';
    conf.appendChild(s);
  }
  box.hidden = false;
  notify('success');
}

// ---------- Плитки на главной ----------

function renderTools() {
  const set = (S.pz.set || []).filter((pid) => S.pool.has(pid));
  const done = set.filter((p) => S.pz.res?.[p]).length;
  const streak = S.pz.last === S.pz.day || isYesterday(S.pz.last) ? S.pz.streak || 0 : 0;
  const days = streak ? ` · серия ${streak} ${plural(streak, 'день', 'дня', 'дней')}` : '';
  $('#h-pz-sub').textContent = !set.length ? 'появятся после разборов'
    : done === set.length ? `на сегодня всё ✓${days}` : `решено ${done} из ${set.length}${days}`;
  $('#h-puzzles').classList.toggle('hot', set.length > 0 && done < set.length);
}

const isYesterday = (d) => {
  const y = new Date(Date.now() - 864e5);
  return d === `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
};

// ---------- Задачи дня ----------

async function initPuzzles() {
  S.pz = (await store.getJSON('pz', {})) || {};
  S.pzs = (await store.getJSON('pzs', [])) || [];
  const pool = buildPool([...S.games, ...S.lgames]);
  const traps = TRAPS.map(trapPuzzle);
  S.pool = new Map([...pool, ...traps].map((p) => [p.pid, p]));
  const next = ensureDaily(S.pz, S.pzs, pool, traps);
  if (next !== S.pz) { S.pz = next; await store.setJSON('pz', S.pz); }
}

function puzzleSet() {
  return (S.pz.set || []).filter((pid) => S.pool.has(pid));
}

async function goPuzzles() {
  const set = puzzleSet();
  if (!set.length) {
    toast('Задачи появятся, когда в разобранных партиях найдутся ошибки');
    return;
  }
  show('puzzle');
  if (!cgPuzzle) {
    cgPuzzle = Chessground($('#p-board'), {
      coordinates: true, animation: { duration: 150 },
      movable: { color: undefined, free: false }, premovable: { enabled: false },
      drawable: { enabled: false, visible: true },
    });
  }
  const first = set.findIndex((pid) => !S.pz.res?.[pid]);
  openPuzzle(first < 0 ? 0 : first);
}

function openPuzzle(i) {
  const set = puzzleSet();
  const pid = set[i];
  const p = S.pool.get(pid);
  const r = S.pz.res?.[pid];
  S.P = { i, n: set.length, pid, p, state: r ? 'done' : 'ask', sol: null };
  $('#p-done').hidden = true;
  $('#p-main').hidden = false;
  cgPuzzle.set({ orientation: p.color === 'w' ? 'white' : 'black' });
  renderPuzzle();
}

function renderPuzzle() {
  const P = S.P;
  const { p } = P;
  $('#p-count').hidden = false;
  $('#p-count').textContent = `${P.i + 1} из ${P.n}`;
  const date = new Date(p.date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  $('#p-src').textContent = p.trap ? `Ловушка в дебюте «${p.trap.open}»` : p.src === 'lichess'
    ? `Из твоей партии на Lichess против ${p.opp?.name || 'соперника'}${p.opp?.rating ? ' (' + p.opp.rating + ')' : ''}, ${date}`
    : `Из твоей партии с ботом «${levelOf(p.level || 1).name}», ${date}`;
  const c = new Chess(p.fen);
  const ask = P.state === 'ask';
  let lm = p.trap ? lastMoveOf(p.trap.moves) : undefined;
  let fen = p.fen;
  if (P.state === 'solved' && P.sol?.san) { // решённая задача: ход остаётся на доске
    const after = new Chess(p.fen);
    const m = after.move(P.sol.san);
    fen = after.fen();
    lm = [m.from, m.to];
  }
  cgPuzzle.set({
    fen,
    turnColor: cgColor(c.turn()),
    lastMove: lm,
    check: c.inCheck() ? cgColor(c.turn()) : false,
    movable: ask
      ? { color: cgColor(p.color), dests: dests(c), free: false, showDests: true, events: { after: onPuzzleBoardMove } }
      : { color: undefined, dests: new Map() },
  });
  const best = sanOfUci(p.fen, p.best);
  const arrow = (u, brush) => ({ orig: u.slice(0, 2), dest: u.slice(2, 4), brush });
  let info = '';
  const shapes = [];
  if (ask && p.trap) {
    info = `<b>Твой ход.</b> Соперник только что ошибся. Найди ход, который это наказывает.`;
  } else if (ask) {
    info = `<b>Твой ход.</b> В партии здесь было ${esc(p.san)}, и шансы упали с ${Math.round(p.before)}% до ${Math.round(p.after)}%. Найди ход сильнее.`;
  } else if (p.trap) {
    shapes.push(arrow(p.best, 'green'));
    const ok = P.state === 'solved' || S.pz.res?.[P.pid] === 'ok';
    info = `${ok ? `<b class="ok">Верно!</b> ${esc(P.sol?.san || best)}. ` : `Правильный ход — <b>${esc(best)}</b>. `}${esc(p.trap.why)}`;
  } else if (P.state === 'solved') {
    shapes.push(arrow(p.best, 'green'));
    info = P.sol.kind === 'exact'
      ? `<b class="ok">Верно!</b> ${esc(P.sol.san)} — сильнейший ход. Шансы остались бы ${Math.round(p.before)}%.`
      : `<b class="ok">Тоже отличный ход!</b> ${esc(P.sol.san)} сохраняет позицию. Движок предпочёл бы ${esc(best)}.`;
  } else {
    shapes.push(arrow(p.best, 'green'), arrow(p.played, 'red'));
    const r = S.pz.res?.[P.pid];
    info = `${r === 'ok' ? '<b class="ok">Решена.</b> ' : ''}Сильнее было <b>${esc(best)}</b> (зелёная стрелка), в партии — ${esc(p.san)} (красная).`;
  }
  cgPuzzle.setAutoShapes(shapes);
  $('#p-info').innerHTML = info;
  $('#p-show').hidden = !ask;
  $('#p-next').textContent = ask ? 'Пропустить' : P.i + 1 < P.n ? 'Следующая' : 'Готово';
}

// Последний ход ловушки — подсвечиваем, чтобы было видно, чем ошибся соперник
function lastMoveOf(moves) {
  const c = new Chess();
  let mv = null;
  for (const san of moves.split(' ')) mv = c.move(san);
  return mv ? [mv.from, mv.to] : undefined;
}

async function onPuzzleBoardMove(orig, dest) {
  const P = S.P;
  if (!P || P.state !== 'ask') return;
  cgPuzzle.set({ movable: { color: undefined, dests: new Map() } });
  $('#p-info').innerHTML = 'Проверяю…';
  const r = await judgeMove(analyst, P.p, orig, dest);
  if (S.P !== P || P.state !== 'ask') return;
  if (r.kind === 'exact' || r.kind === 'good') {
    P.state = 'solved';
    P.sol = r;
    notify('success');
    recordPuzzle(P.pid, 'ok');
    renderPuzzle();
    return;
  }
  const text = r.kind === 'played' ? `${r.san} — это ход из партии. Попробуй другой.`
    : r.kind === 'bad' ? (P.p.trap
      ? `${r.san} — не то, ошибку соперника так не наказать. Попробуй ещё.`
      : `${r.san} — не то: шансы упали бы с ${Math.round(P.p.before)}% до ${Math.round(r.after)}%. Попробуй ещё.`) : '';
  if (text) { notify('error'); $('#p-info').innerHTML = `<b>${esc(text)}</b>`; }
  setTimeout(() => { if (S.P === P && P.state === 'ask') renderPuzzle(); }, text ? 1100 : 0);
}

function showPuzzleAnswer() {
  const P = S.P;
  if (!P || P.state !== 'ask') return;
  P.state = 'done';
  recordPuzzle(P.pid, 'peek');
  renderPuzzle();
}

async function recordPuzzle(pid, kind) {
  S.pz = markResult(S.pz, pid, kind);
  if (kind === 'ok' && !S.pzs.includes(pid)) S.pzs = [pid, ...S.pzs].slice(0, 200);
  await store.setJSON('pz', S.pz);
  if (kind === 'ok') {
    await store.setJSON('pzs', S.pzs);
    deliverAwards(await checkMedals(null));
  }
}

function nextPuzzle() {
  const P = S.P;
  if (!P) return;
  if (P.i + 1 < P.n) { openPuzzle(P.i + 1); return; }
  // итог дня
  const set = puzzleSet();
  const ok = set.filter((pid) => S.pz.res?.[pid] === 'ok').length;
  const left = set.filter((pid) => !S.pz.res?.[pid]).length;
  const streak = S.pz.streak || 0;
  $('#p-main').hidden = true;
  $('#p-count').hidden = true;
  $('#p-done').hidden = false;
  $('#p-done').innerHTML = left
    ? `<div class="card"><b>Осталось задач: ${left}.</b><p class="muted">Вернись к ${left > 1 ? 'ним' : 'ней'}, когда будет минутка.</p></div>
       <button class="btn primary big" id="p-again">К нерешённым</button><button class="btn big" id="p-home">На главную</button>`
    : `<div class="card center"><div class="done-mark">✓</div><b>На сегодня всё!</b>
       <p class="muted">Решено самостоятельно: ${ok} из ${set.length}. Серия: ${streak} ${plural(streak, 'день', 'дня', 'дней')}.<br>Завтра будут новые задачи.</p></div>
       <button class="btn primary big" id="p-home">На главную</button>`;
  $('#p-home').onclick = goHome;
  if ($('#p-again')) $('#p-again').onclick = () => openPuzzle(set.findIndex((pid) => !S.pz.res?.[pid]));
}

// ---------- Партии с Lichess ----------

async function ensureLgList() {
  if (!S.lgList) S.lgList = await fetchGames(100);
  return S.lgList;
}

async function goLichess() {
  S.review = null;
  show('lichess');
  $('#l-note').textContent = `Ник ${LICHESS_NICK}. Нажми на партию, и приложение её разберёт, как партии с ботом.`;
  if (!S.lgList) $('#l-list').innerHTML = '<p class="muted">Загружаю партии с Lichess, это до 10 секунд…</p>';
  try { await ensureLgList(); } catch {
    $('#l-list').innerHTML = '<p class="muted">Не получилось загрузить партии с Lichess. Проверь интернет и попробуй ещё раз.</p>';
    return;
  }
  if (currentScreen !== 'lichess') return;
  const list = S.lgList.slice(0, 40);
  if (!list.length) { $('#l-list').innerHTML = '<p class="muted">На Lichess пока нет партий.</p>'; return; }
  $('#l-list').innerHTML = list.map((g) => {
    const r = { win: ['В', 'win'], loss: ['П', 'loss'], draw: ['Н', 'draw'] }[g.result];
    const done = S.lgames.find((x) => x.id === g.id);
    const date = new Date(g.date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
    return `<button class="game-item" data-id="${g.id}">
      <span class="res ${r[1]}">${r[0]}</span>
      <span class="gi-main"><span><b>${esc(g.opp.name)}</b>${g.opp.rating ? ' · ' + g.opp.rating : ''} · ${esc(g.tcLabel)}</span>
        <span class="muted small">${date} · ${g.color === 'w' ? 'белыми' : 'чёрными'} · ${esc(openingFamily(g.opening))}${done?.acc != null ? ' · <b>точность ' + done.acc + '%</b>' : ''}</span></span>
      <span class="chev">›</span></button>`;
  }).join('');
  document.querySelectorAll('#l-list .game-item').forEach((b) => {
    b.onclick = () => {
      const g = S.lgames.find((x) => x.id === b.dataset.id) || S.lgList.find((x) => x.id === b.dataset.id);
      if (g) openReview(g);
    };
  });
}

async function openLichessGame(lid) {
  const saved = S.lgames.find((x) => x.lid === lid);
  if (saved) { openReview(saved); return; }
  toast('Загружаю партию с Lichess…');
  try {
    const rec = await fetchGame(lid);
    if (rec && currentScreen === 'home') openReview(rec);
  } catch { toast('Не получилось загрузить партию с Lichess'); }
}

// ---------- Моя игра ----------

const tcBase = (rec) => (rec.src === 'lichess' ? [rec.base, rec.inc || 0] : [tcOf(rec.tc).base, tcOf(rec.tc).inc]);
const pct = (x) => Math.round(x * 100);
const num = (x) => String(x).replace('.', ',');

async function goInsights() {
  S.review = null;
  show('insights');
  $('#i-body').innerHTML = '<p class="muted">Собираю картину…</p>';
  try { await ensureLgList(); } catch {}
  if (currentScreen === 'insights') renderInsights();
}

function renderInsights() {
  const honest = S.games.filter((g) => g.mode === 'honest');
  const analysed = [...honest, ...S.lgames];
  const ph = phaseStats(analysed, tcBase);
  const lg = S.lgList || [];
  const cs = castleStats([...lg, ...honest]);
  const op = openingStats(lg);
  const cl = clockLeft([...lg.filter((g) => g.speed === 'rapid' || g.speed === 'classical'), ...honest], tcBase);
  const out = [];

  // Главное — до трёх выводов
  const tips = [];
  const phases = [['open', 'дебюте'], ['mid', 'середине партии'], ['end', 'эндшпиле']].filter(([k]) => ph[k].moves >= 30);
  if (phases.length >= 2) {
    const worst = phases.reduce((a, b) => (ph[b[0]].err10 > ph[a[0]].err10 ? b : a));
    tips.push(`Больше всего ошибок в ${worst[1]}: в среднем ${num(ph[worst[0]].err10)} ошибки или зевка на каждые 10 ходов.`);
  }
  if (ph.low.moves >= 15 && ph.norm.moves >= 15 && ph.low.err10 > ph.norm.err10 * 1.4) {
    tips.push(`Когда на часах меньше минуты, ошибок становится в ${(ph.low.err10 / Math.max(0.1, ph.norm.err10)).toFixed(1)} раза больше.`);
  }
  if (cl && cl.share > 0.3) {
    tips.push(`В долгих партиях у тебя в конце остаётся в среднем ${pct(cl.share)}% времени. Его можно потратить на проверку ходов.`);
  }
  if (cs.nNo >= 5 && cs.nYes >= 5 && cs.scoreYes - cs.scoreNo >= 0.1) {
    tips.push(`С рокировкой до 10-го хода ты набираешь ${pct(cs.scoreYes)}% очков, без неё — ${pct(cs.scoreNo)}%.`);
  }
  const vsD4 = op.b.find((r) => /ферзев|Queen|Лондон|Колле|Индийск/i.test(r.name) && r.n >= 3 && r.score < 0.5);
  const weakB = op.b.find((r) => r.n >= 4 && r.score <= 0.45 && r !== vsD4);
  if (vsD4) tips.push(`Чёрными против 1.d4 (${vsD4.name}) ты набираешь ${pct(vsD4.score)}% очков: ${vsD4.w} ${plural(vsD4.w, 'победа', 'победы', 'побед')}, ${vsD4.d} ${plural(vsD4.d, 'ничья', 'ничьи', 'ничьих')}, ${vsD4.l} ${plural(vsD4.l, 'поражение', 'поражения', 'поражений')}.`);
  if (weakB) tips.push(`Ещё чёрными слабее всего: ${weakB.name} — ${pct(weakB.score)}% очков.`);
  if (tips.length) {
    out.push(`<div class="card"><div class="key-title">Главное</div><ul class="tips">${tips.slice(0, 4).map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      ${vsD4 ? '<button class="btn primary big" id="i-train">Потренировать дебют против 1.d4</button>' : ''}</div>`);
  }

  // Фазы
  const enough = (b) => b.moves >= 20;
  const prow = (t, b) => `<div class="srow"><span>${t}</span><b>${enough(b) ? b.acc + '%' : '—'}</b><span class="muted">${enough(b) ? num(b.err10) + ' на 10 ходов' : 'мало данных'}</span></div>`;
  if (ph.games) {
    out.push(`<div class="card"><div class="key-title">По этапам партии</div>
      <div class="srow head"><span></span><span>точность</span><span>ошибки и зевки</span></div>
      ${prow('Дебют (1–10)', ph.open)}${prow('Середина', ph.mid)}${prow('Эндшпиль', ph.end)}
      <p class="muted small">По ${ph.games} ${plural(ph.games, 'разобранной партии', 'разобранным партиям', 'разобранным партиям')}: честные с ботом и с Lichess.</p></div>`);
    if (ph.low.moves || ph.norm.moves) {
      out.push(`<div class="card"><div class="key-title">Время на часах</div>
        <div class="srow head"><span></span><span>точность</span><span>ошибки и зевки</span></div>
        ${prow('Больше минуты', ph.norm)}${prow('Меньше минуты', ph.low)}
        ${cl ? `<p class="muted small">В конце долгой партии в среднем остаётся ${pct(cl.share)}% времени.</p>` : ''}</div>`);
    }
  }

  // Рокировка
  if (cs.n) {
    out.push(`<div class="card"><div class="key-title">Рокировка</div>
      <p>До 10-го хода — в ${cs.yes} из ${cs.n} партий (${pct(cs.yes / cs.n)}%).</p>
      ${cs.nYes && cs.nNo ? `<div class="srow"><span>С рокировкой</span><b>${pct(cs.scoreYes)}%</b><span class="muted">очков</span></div>
      <div class="srow"><span>Без неё</span><b>${pct(cs.scoreNo)}%</b><span class="muted">очков</span></div>` : ''}</div>`);
  }

  // Дебюты
  const orow = (r) => `<div class="orow"><span class="on">${esc(r.name)}</span><span class="muted small">${r.w} / ${r.d} / ${r.l}</span>
    <span class="obar"><i style="width:${pct(r.score)}%"></i></span><b>${pct(r.score)}%</b></div>`;
  if (lg.length) {
    out.push(`<div class="card"><div class="key-title">Дебюты на Lichess</div>
      <p class="muted small">Последние ${lg.length} ${plural(lg.length, 'партия', 'партии', 'партий')}: победы / ничьи / поражения и процент очков.</p>
      ${op.w.length ? `<h3>Белыми</h3>${op.w.slice(0, 6).map(orow).join('')}` : ''}
      ${op.b.length ? `<h3>Чёрными</h3>${op.b.slice(0, 6).map(orow).join('')}` : ''}</div>`);
  }

  // Разобрать ещё
  const todo = lg.filter((g) => !S.lgames.some((x) => x.id === g.id) && g.speed !== 'bullet');
  if (todo.length) {
    out.push(`<div class="card"><div class="key-title">Больше данных</div>
      <p class="muted small">Этапы партии и задачи дня считаются по разобранным партиям. Можно разобрать сразу несколько последних партий с Lichess — это займёт пару минут, экран не закрывай.</p>
      <button class="btn big" id="i-batch">${S.batch ? 'Разбираю…' : 'Разобрать 5 партий с Lichess'}</button>
      <div class="progress" id="i-prog" ${S.batch ? '' : 'hidden'}><div class="bar"><div></div></div><span></span></div></div>`);
  }
  if (!out.length) out.push('<p class="muted">Пока мало данных. Сыграй и разбери несколько партий — здесь появится картина твоей игры.</p>');
  $('#i-body').innerHTML = out.join('');
  if ($('#i-train')) $('#i-train').onclick = startOpening;
  if ($('#i-batch')) $('#i-batch').onclick = () => batchAnalyse(todo.slice(0, 5));
}

// Разбирает несколько партий с Lichess подряд, пока открыт экран «Моя игра»
async function batchAnalyse(list) {
  if (S.batch || !list.length) return;
  const B = (S.batch = { done: 0 });
  $('#i-batch').textContent = 'Разбираю…';
  $('#i-batch').disabled = true;
  const prog = $('#i-prog');
  prog.hidden = false;
  const stop = () => currentScreen !== 'insights' || S.batch !== B;
  for (let k = 0; k < list.length; k++) {
    const rec = { ...list[k] };
    const setP = (p) => {
      if (stop()) return;
      $('#i-prog .bar div').style.width = ((k + p) / list.length) * 100 + '%';
      $('#i-prog span').textContent = `Партия ${k + 1} из ${list.length}…`;
    };
    const res = await analyzeGame(analyst, rec.uci, setP, stop);
    if (!res) break;
    rec.evals = res.evals;
    rec.bests = res.bests;
    const sum = summarize(rec.uci, res.evals, res.bests, rec.color);
    rec.acc = sum.me.accuracy;
    rec.oppAcc = sum.opp.accuracy;
    rec.errors = [sum.me.blunders, sum.me.mistakes, sum.me.inaccuracies];
    await store.saveGame(rec);
    upsertRec(rec);
  }
  S.batch = null;
  await initPuzzles(); // новые ошибки — новые задачи
  if (currentScreen === 'insights') renderInsights();
}

// ---------- Мои дебюты: тренажёр по его собственным партиям ----------

const REP_MOVES = 15; // тренируем до его 15-го хода — до конца опасной зоны
let cgRep;
const fenKey = (fen) => fen.split(' ').slice(0, 4).join(' ');

// Дебюты из его партий с Lichess: цвет + название, где сыграно хотя бы 3 партии
function repGroups() {
  const m = new Map();
  for (const g of S.lgList || []) {
    const name = openingFamily(g.opening);
    const k = g.color + '|' + name;
    if (!m.has(k)) m.set(k, { key: k, color: g.color, name, games: [] });
    m.get(k).games.push(g);
  }
  const score = (gs) => (gs.filter((g) => g.result === 'win').length + 0.5 * gs.filter((g) => g.result === 'draw').length) / gs.length;
  return [...m.values()].filter((x) => x.games.length >= 3)
    .map((x) => ({ ...x, n: x.games.length, score: score(x.games) }))
    .sort((a, b) => b.n - a.n).slice(0, 8);
}

// Какие ходы встречались в его партиях этой группы: ходы соперников и его собственные
function repTree(group) {
  const opp = new Map(), mine = new Map();
  for (const g of group.games) {
    const c = new Chess();
    for (let i = 0; i < Math.min(g.uci.length, REP_MOVES * 2 + 2); i++) {
      const k = fenKey(c.fen());
      const u = g.uci[i];
      let mv;
      try { mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; }
      const t = mv.color === g.color ? mine : opp;
      if (!t.has(k)) t.set(k, new Map());
      t.get(k).set(mv.san, (t.get(k).get(mv.san) || 0) + 1);
    }
  }
  return { opp, mine };
}

async function goRepertoire() {
  S.review = null;
  S.rep = null;
  show('rep');
  $('#rep-play').hidden = true;
  $('#rep-list').hidden = false;
  if (!S.lgList) $('#rep-groups').innerHTML = '<p class="muted">Загружаю твои партии с Lichess…</p>';
  try { await ensureLgList(); } catch {}
  if (currentScreen !== 'rep') return;
  const groups = repGroups();
  const pctS = (x) => Math.round(x * 100) + '%';
  $('#rep-groups').innerHTML = `
    <button class="rep-item" id="rep-d4"><b>Схема против 1.d4</b><span class="muted small">чёрными · готовая схема: d5, e6, Nf6, Be7, рокировка</span></button>
    ${groups.map((g, i) => `<button class="rep-item" data-i="${i}">
      <b>${esc(g.name)}</b>
      <span class="muted small">${g.color === 'w' ? 'белыми' : 'чёрными'} · ${g.n} ${plural(g.n, 'партия', 'партии', 'партий')} · ${pctS(g.score)} очков</span>
      <span class="obar"><i style="width:${pctS(g.score)}"></i></span></button>`).join('')}
    ${S.lgList ? '' : '<p class="muted small">Партии с Lichess не загрузились — пока доступна только схема против 1.d4.</p>'}`;
  $('#rep-d4').onclick = startOpening;
  document.querySelectorAll('#rep-groups [data-i]').forEach((b) => (b.onclick = () => startRep(groups[+b.dataset.i])));
}

function startRep(group) {
  const R = {
    group, tree: repTree(group), chess: new Chess(), uci: [],
    stats: { strong: 0, ok: 0, err: 0 }, errAt: [], tries: 0, before: null, busy: false, done: false,
  };
  S.rep = R;
  $('#rep-list').hidden = true;
  $('#rep-play').hidden = false;
  $('#rep-title').textContent = `${group.name} · ${group.color === 'w' ? 'белыми' : 'чёрными'}`;
  $('#rep-end').hidden = true;
  if (!cgRep) {
    cgRep = Chessground($('#rep-board'), {
      coordinates: true, animation: { duration: 180 },
      movable: { free: false, showDests: true, events: { after: onRepMove } },
      premovable: { enabled: false }, drawable: { enabled: false, visible: true },
      highlight: { lastMove: true, check: true },
    });
  }
  cgRep.set({ orientation: group.color === 'w' ? 'white' : 'black' });
  cgRep.setAutoShapes([]);
  repInfo(group.color === 'w'
    ? 'Ты играешь белыми, как в своих партиях. Соперник отвечает так, как тебе отвечали на Lichess.'
    : 'Ты играешь чёрными. Соперник ходит так, как с тобой играли на Lichess.');
  repSync();
  repNext();
}

const myMoveNo = (R) => Math.floor(R.uci.length / 2) + 1;

function repSync() {
  const R = S.rep;
  const c = R.chess;
  const myTurn = c.turn() === R.group.color && !R.done && !R.busy;
  const last = R.uci.at(-1);
  cgRep.set({
    fen: c.fen(), turnColor: cgColor(c.turn()),
    lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : undefined,
    check: c.inCheck() ? cgColor(c.turn()) : false,
    movable: { color: myTurn ? cgColor(R.group.color) : undefined, dests: myTurn ? dests(c) : new Map() },
  });
  const n = myMoveNo(R);
  const zone = n >= 6 && n <= 15;
  $('#rep-move').innerHTML = R.done ? '' : `Ход ${n} из ${REP_MOVES}${zone ? ' · <b class="zone">опасная зона</b>' : ''}`;
  $('#rep-score').textContent = `сильных ${R.stats.strong} · нормальных ${R.stats.ok} · ошибок ${R.stats.err}`;
}

function repInfo(html) { $('#rep-info').innerHTML = html; }

async function repNext() {
  const R = S.rep;
  if (!R || R.done) return;
  const c = R.chess;
  if (c.isGameOver() || (c.turn() === R.group.color && myMoveNo(R) > REP_MOVES)) return repFinish();
  if (c.turn() !== R.group.color) {
    R.busy = true;
    repSync();
    const fen = c.fen();
    const seen = R.tree.opp.get(fenKey(fen));
    let san = null;
    if (seen) { // как ему отвечали в его партиях
      const arr = [...seen.entries()];
      let r = Math.random() * arr.reduce((s, [, n]) => s + n, 0);
      for (const [m, n] of arr) { r -= n; if (r <= 0) { san = m; break; } }
    }
    let mv;
    if (san) mv = new Chess(fen).move(san);
    else { // дальше его партий — соперник его уровня, тоже иногда ошибается
      const lvl = levelOf(hisLevel()); // соперник его уровня, как на Lichess
      const res = await analyst.analyse(fen, { depth: lvl.depth, multipv: lvl.mpv });
      const u = humanMove(res, lvl, R.uci.length);
      mv = u && new Chess(fen).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    }
    await sleep(350);
    if (S.rep !== R) return;
    R.busy = false;
    if (!mv) return repFinish(); // бот не нашёл ход — заканчиваем, а не зависаем
    c.move(mv.san);
    R.uci.push(mv.from + mv.to + (mv.promotion || ''));
    cgRep.setAutoShapes([]); // стрелки относились к прошлой позиции
    repSync();
    return repNext();
  }
  // его ход: заранее считаем позицию, пока он думает
  R.tries = 0;
  R.before = null;
  const fen = c.fen();
  const res = await analyst.analyse(fen, { depth: 12 });
  if (S.rep !== R || c.fen() !== fen) return;
  const sign = R.group.color === 'w' ? 1 : -1;
  R.before = { fen, best: res.best, pct: winPct(sign * (res.lines[0] ? toWhite(res.lines[0].cp, fen) : 0)) };
}

async function onRepMove(orig, dest) {
  const R = S.rep;
  if (!R || R.done) return;
  const c = R.chess;
  const fen = c.fen();
  const p = c.get(orig);
  const promotion = p?.type === 'p' && (dest[1] === '8' || dest[1] === '1') ? 'q' : undefined;
  const test = new Chess(fen);
  let mv = null;
  try { mv = test.move({ from: orig, to: dest, promotion }); } catch {}
  if (!mv) return repSync();
  R.busy = true;
  repSync();
  repInfo('Проверяю…');
  while (!R.before || R.before.fen !== fen) { // ждём оценку позиции
    await sleep(100);
    if (S.rep !== R) return;
  }
  const uci = mv.from + mv.to + (mv.promotion || '');
  const sign = R.group.color === 'w' ? 1 : -1;
  let after = R.before.pct;
  if (uci !== R.before.best) {
    let cp = terminalEval(test);
    if (cp === null) {
      const r = await analyst.analyse(test.fen(), { depth: 12 });
      cp = r.lines[0] ? toWhite(r.lines[0].cp, test.fen()) : 0;
    }
    after = winPct(sign * cp);
  }
  if (S.rep !== R) return;
  const drop = R.before.pct - after;
  const bestSan = sanOfUci(fen, R.before.best);
  const habit = [...(R.tree.mine.get(fenKey(fen)) || new Map()).entries()].sort((a, b) => b[1] - a[1])[0];
  const first = R.tries === 0;
  R.busy = false;
  if (drop >= 6) { // ошибка — ход возвращается
    R.tries++;
    if (first) { R.stats.err++; R.errAt.push(myMoveNo(R)); }
    notify('error');
    let txt = `<b>${esc(mv.san)} — ошибка:</b> шансы упали бы с ${Math.round(R.before.pct)}% до ${Math.round(after)}%. Попробуй ещё.`;
    if (habit && habit[0] === mv.san) txt += `<br>Ты так играл в своих партиях (${habit[1]} ${plural(habit[1], 'раз', 'раза', 'раз')}) — вот где теряются очки.`;
    repSync();
    if (R.tries >= 2) {
      cgRep.setAutoShapes([{ orig: R.before.best.slice(0, 2), dest: R.before.best.slice(2, 4), brush: 'green' }]);
      txt += `<br>Подсказка: <b>${esc(bestSan)}</b> (зелёная стрелка).`;
    }
    repInfo(txt);
    return;
  }
  c.move(mv.san);
  R.uci.push(uci);
  cgRep.setAutoShapes([]);
  const own = habit && habit[0] === mv.san; // его обычный ход в этом дебюте
  if (drop < 2 || (own && drop < 4)) {
    if (first) R.stats.strong++;
    repInfo(drop < 2
      ? `<b class="ok">✓ ${esc(mv.san)} — сильный ход.</b>${habit && !own ? ` В партиях ты здесь чаще играл ${esc(habit[0])}.` : ''}`
      : `<b class="ok">✓ ${esc(mv.san)} — твой обычный ход в этом дебюте, всё по плану.</b>`);
  } else {
    if (first) R.stats.ok++;
    cgRep.setAutoShapes([{ orig: R.before.best.slice(0, 2), dest: R.before.best.slice(2, 4), brush: 'green' }]);
    repInfo(`<b>${esc(mv.san)} — нормально.</b> Чуть сильнее было ${esc(bestSan)}.`);
  }
  haptic('light');
  repSync();
  repNext();
}

function repFinish() {
  const R = S.rep;
  R.done = true;
  repSync();
  const { strong, ok, err } = R.stats;
  const total = strong + ok + err;
  const at = R.errAt;
  const inZone = at.filter((n) => n >= 6).length;
  let tail;
  if (!err) tail = total >= 15 ? ' Опасную зону 6–15 прошёл чисто!' : ' Ни одной ошибки!';
  else {
    tail = ` Ошибки на ${at.join(', ')}-м ${at.length > 1 ? 'ходах' : 'ходу'}.`;
    tail += inZone ? ' Это опасная зона, где в партиях чаще всего уходят очки. Повтори завтра ещё раз.' : ' Повтори завтра ещё раз.';
  }
  repInfo(`<b>Готово!</b> ${total} ${plural(total, 'ход', 'хода', 'ходов')}: сильных ${strong}, нормальных ${ok}, ошибок ${err}.${tail}`);
  $('#rep-score').textContent = '';
  $('#rep-end').hidden = false;
}

async function repPlayOn() {
  const R = S.rep;
  if (!R) return;
  const cur = await store.getJSON('current');
  if (cur?.uci?.length && !(await confirmDialog('У тебя есть незаконченная партия. Начать новую? Старая не сохранится.'))) return;
  const g = newGameObj({ level: hisLevel(), tc: 'none', color: R.group.color, mode: 'train' });
  g.uci = [...R.uci];
  g.times = R.uci.map(() => 0);
  startGame(null, g);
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
  $('#r-home').onclick = () => (S.review?.rec.src === 'lichess' ? goLichess() : goHome());
  $('#h-puzzles').onclick = goPuzzles;
  $('#h-lichess').onclick = goLichess;
  $('#h-opening').onclick = goRepertoire;
  $('#rep-again').onclick = () => S.rep && startRep(S.rep.group);
  $('#rep-other').onclick = goRepertoire;
  $('#rep-play-on').onclick = repPlayOn;
  $('#h-insights').onclick = goInsights;
  $('#p-show').onclick = showPuzzleAnswer;
  $('#p-next').onclick = nextPuzzle;
  $('#r-rematch').onclick = async () => {
    const rec = S.review.rec;
    if (rec.mode === 'opening') return startOpening();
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
  else {
    await goHome();
    await giveSpecial();
    // бот прислал кнопку «Разобрать партию»: открываем сразу её
    const gid = new URLSearchParams(location.search).get('game');
    if (gid && /^[A-Za-z0-9]{8}$/.test(gid)) openLichessGame(gid);
  }
}

// Особые медальки Руслану: выдаются один раз при первом открытии после обновления
async function giveSpecial() {
  if (!(await isOwner(tg))) return;
  if (!S.medals) S.medals = await store.getJSON('medals', {});
  const fresh = SPECIAL_IDS.filter((id) => !S.medals[id]).map((id) => MEDALS.find((m) => m.id === id));
  if (!fresh.length) return;
  fresh.forEach((m) => { S.medals[m.id] = { tier: 1, date: Date.now() }; });
  await store.setJSON('medals', S.medals);
  renderMedalCard();
  setTimeout(() => showAwards(fresh.map((m) => ({ m, tier: 1 }))), 400);
}

main();
