// Медальки: факты о каждой партии → общая сводка → какие медальки получены.
import { Chess } from '../vendor/chess.js';
import { winPct, toWhite, replay } from './analysis.js?v=r2';
import { LEVELS, TIME_CONTROLS, LICHESS_BASE } from './config.js?v=r2';

export function plural(n, one, few, many) {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}

const MIN_MOVES = 10; // партия короче 10 его ходов в медальки не идёт
export const TIER_NAMES = ['бронза', 'серебро', 'золото'];

// ---------- Факты о партии ----------

const ownCount = (rec) => rec.uci.filter((_, i) => (i % 2 === 0) === (rec.color === 'w')).length;

export function isEndgame(fen) {
  const placement = fen.split(' ')[0];
  const queens = (placement.match(/[qQ]/g) || []).length;
  const pieces = (placement.match(/[rnbRNB]/g) || []).length;
  return queens === 0 && pieces <= 6;
}

// sum — результат summarize(); onlyMoves — сколько «единственных ходов» нашёл движок
export function gameFacts(rec, sum, onlyMoves = 0) {
  const { fens, moves } = replay(rec.uci);
  const mine = moves.filter((m) => m.color === rec.color);
  const own = mine.length;
  const myTimes = rec.times.filter((_, i) => (i % 2 === 0) === (rec.color === 'w'));
  const last = moves.at(-1);
  const f = {
    own,
    castle10: mine.slice(0, 10).some((m) => m.san.startsWith('O-O')),
    endgame: fens.some(isEndgame),
    mateBy: rec.result === 'win' && rec.reason === 'мат' && last ? last.piece : null,
    timeUsed: myTimes.reduce((a, b) => a + b, 0),
    clockEnd: rec.clock ? Math.round(rec.clock[rec.color]) : null,
  };
  if (sum && rec.evals) {
    const sign = rec.color === 'w' ? 1 : -1;
    const pcts = rec.evals.map((cp) => winPct(sign * cp));
    let reached = false, kept = true;
    for (const p of pcts) {
      if (reached && p < 65) kept = false;
      if (p >= 80) reached = true;
    }
    const myPer = sum.perMove.filter((m) => m.mover === rec.color);
    Object.assign(f, {
      acc: sum.me.accuracy,
      bl: sum.me.blunders,
      mi: sum.me.mistakes,
      minP: Math.round(Math.min(...pcts)),
      maxP: Math.round(Math.max(...pcts)),
      held: reached && kept,
      openingClean: myPer.length >= 10 && myPer.slice(0, 10).every((m) => m.cls === 'best' || m.cls === 'ok'),
      onlyMoves,
    });
  }
  return f;
}

// Ходы, где он нашёл лучший ход, а второй по силе сильно хуже (без очевидных взятий в ответ)
export async function findOnlyMoves(engine, rec, sum, shouldStop) {
  const { fens, moves } = replay(rec.uci);
  let count = 0;
  for (const m of sum.perMove) {
    if (shouldStop?.()) return null;
    if (m.mover !== rec.color || m.cls !== 'best') continue;
    const i = m.ply;
    const c = new Chess(fens[i]);
    if (c.moves().length < 2) continue;
    const prev = moves[i - 1];
    const cur = moves[i];
    if (prev?.captured && cur.captured && prev.to === cur.to) continue; // просто взял в ответ
    const res = await engine.analyse(fens[i], { depth: 10, multipv: 2 });
    if (res.lines.length < 2) continue;
    const sign = rec.color === 'w' ? 1 : -1;
    const p1 = winPct(sign * toWhite(res.lines[0].cp, fens[i]));
    const p2 = winPct(sign * toWhite(res.lines[1].cp, fens[i]));
    if (p1 >= 35 && p1 - p2 >= 25) count++;
  }
  return count;
}

// ---------- Сводка по всем партиям ----------

export function aggregate(games, { hisLevel, lichessRapid, puzzles = 0 }) {
  const list = [...games].sort((a, b) => a.date - b.date);
  const honest = list.filter((g) => g.mode === 'honest' && (g.f?.own ?? ownCount(g)) >= MIN_MOVES);
  const analysed = honest.filter((g) => g.f && g.f.acc != null);
  const wins = honest.filter((g) => g.result === 'win');
  const draws = honest.filter((g) => g.result === 'draw');
  const any = (arr, fn) => (arr.some(fn) ? 1 : 0);
  const count = (arr, fn) => arr.filter(fn).length;

  // серии: считаем по всем честным партиям, короткое поражение или ничья тоже прерывает
  const allHonest = list.filter((g) => g.mode === 'honest');
  const isShort = (g) => (g.f?.own ?? ownCount(g)) < MIN_MOVES;
  let winStreak = 0, cur = 0;
  for (const g of allHonest) {
    if (g.result !== 'win') { cur = 0; continue; }
    if (isShort(g) || g.level < 3) continue; // такая победа серию не рвёт, но и не добавляет
    cur++;
    winStreak = Math.max(winStreak, cur);
  }
  let attention = 0; cur = 0;
  for (const g of allHonest) {
    if (isShort(g)) { if (g.result !== 'win') cur = 0; continue; }
    // неразобранная партия серию прерывает: без разбора не знаем, были ли зевки
    cur = g.f?.acc != null && g.f.bl === 0 ? cur + 1 : 0;
    attention = Math.max(attention, cur);
  }
  // дни подряд
  const days = [...new Set(honest.map((g) => new Date(g.date).toDateString()))].map((d) => new Date(d).getTime()).sort((a, b) => a - b);
  let dayStreak = days.length ? 1 : 0; cur = days.length ? 1 : 0;
  for (let i = 1; i < days.length; i++) {
    cur = Math.round((days[i] - days[i - 1]) / 864e5) === 1 ? cur + 1 : 1;
    dayStreak = Math.max(dayStreak, cur);
  }
  // рост точности
  let accGrowth = 0;
  const accs = analysed.map((g) => g.f.acc);
  for (let i = 19; i < accs.length; i++) {
    const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
    if (avg(accs.slice(i - 9, i + 1)) >= avg(accs.slice(i - 19, i - 9)) + 5) accGrowth = 1;
  }
  const maxBeaten = Math.max(0, ...wins.map((g) => g.level));
  const tcBase = (g) => (TIME_CONTROLS.find((t) => t.id === g.tc)?.base || 0) * 1000;

  return {
    n: honest.length,
    wins: wins.length,
    solved: count(list, (g) => g.solved) + puzzles, // задачи из разборов + задачи дня
    bestAcc: Math.max(0, ...analysed.map((g) => g.f.acc)),
    noBlunder20: any(analysed, (g) => g.f.own >= 20 && g.f.bl === 0),
    comeback: any(wins, (g) => g.f?.minP != null && g.f.minP <= 20),
    cool: any(wins, (g) => g.f?.clockEnd != null && g.f.clockEnd < 10000),
    matePawn: any(wins, (g) => g.f?.mateBy === 'p'),
    mateKnight: any(wins, (g) => g.f?.mateBy === 'n'),
    fortress: any(draws, (g) => g.level >= hisLevel + 2),
    conquer: Math.min(3, Math.max(0, maxBeaten - 4)),
    master: maxBeaten >= 8 ? 1 : 0,
    above: any(wins, (g) => g.level >= hisLevel + 2),
    winStreak,
    castle: count(honest, (g) => g.f?.castle10),
    calm: any(analysed, (g) => tcBase(g) > 0 && g.f.timeUsed >= tcBase(g) / 2 && g.f.bl === 0),
    attention,
    convert: any(wins, (g) => g.f?.held),
    saver: any(draws, (g) => g.f?.minP != null && g.f.minP <= 15),
    opening: count(analysed, (g) => g.f.openingClean),
    endgame: any(wins, (g) => g.f?.endgame),
    only: analysed.reduce((s, g) => s + (g.f.onlyMoves || 0), 0),
    accGrowth,
    lichessGain: lichessRapid ? Math.max(0, lichessRapid - LICHESS_BASE) : 0,
    dayStreak,
  };
}

// ---------- Список медалек ----------

export const GROUPS = [
  ['start', 'Первые шаги'],
  ['habits', 'Полезные привычки'],
  ['skill', 'Мастерство'],
  ['growth', 'Рост'],
  ['steady', 'Постоянство'],
  ['special', 'Особые'],
];

const lvlName = (n) => `${LEVELS[n - 1].name} (≈${LEVELS[n - 1].elo})`;

// t — пороги ступеней (одно число = обычная медалька, три = бронза/серебро/золото)
// desc(i) — условие ступени i; prog(v, next) — прогресс до следующей ступени (только для счётных)
export const MEDALS = [
  { id: 'first_game', g: 'start', icon: '♙', name: 'Первая партия', t: [1], v: (A) => A.n,
    desc: () => 'Сыграть первую честную партию.' },
  { id: 'first_win', g: 'start', icon: '♔', name: 'Первая победа', t: [1], v: (A) => A.wins,
    desc: () => 'Выиграть честную партию на любом уровне.' },
  { id: 'pupil', g: 'start', icon: '✦', name: 'Ученик', t: [1], v: (A) => A.solved,
    desc: () => 'Решить первую задачу из своих ошибок: в разборе партии или в задачах дня.' },

  { id: 'castle', g: 'habits', icon: '♜', name: 'Король в безопасности', t: [5, 15, 30], v: (A) => A.castle,
    desc: (i) => `Сделать рокировку до 10-го хода в ${[5, 15, 30][i]} партиях.`,
    prog: (v, n) => `${v} из ${n} партий с ранней рокировкой` },
  { id: 'calm', g: 'habits', icon: '⧖', name: 'Не торопись', t: [1], v: (A) => A.calm,
    desc: () => 'Потратить больше половины времени на часах и не сделать ни одного зевка.' },
  { id: 'attention', g: 'habits', icon: '◉', name: 'Внимательность', t: [3, 5, 10], v: (A) => A.attention,
    desc: (i) => { const n = [3, 5, 10][i]; return `${n} ${plural(n, 'партия', 'партии', 'партий')} подряд без зевков.`; },
    prog: (v, n) => `рекорд: ${v} из ${n} партий подряд без зевков` },
  { id: 'convert', g: 'habits', icon: '➚', name: 'Дожал', t: [1], v: (A) => A.convert,
    desc: () => 'Выиграть партию с большим перевесом (шансы от 80%) и ни разу не упустить его ниже 65%.' },
  { id: 'saver', g: 'habits', icon: '⛨', name: 'Спасатель', t: [1], v: (A) => A.saver,
    desc: () => 'Сделать ничью из почти проигранной позиции (шансы ниже 15%).' },
  { id: 'opening', g: 'habits', icon: '♗', name: 'Сильный дебют', t: [5], v: (A) => A.opening,
    desc: () => 'Первые 10 ходов без единой неточности — в 5 партиях.',
    prog: (v, n) => `${v} из ${n} партий` },
  { id: 'endgame', g: 'habits', icon: '♖', name: 'Эндшпиль', t: [1], v: (A) => A.endgame,
    desc: () => 'Выиграть партию, которая дошла до окончания: ферзи разменяны, фигур мало.' },
  { id: 'only', g: 'habits', icon: '!', name: 'Единственный ход', t: [1], v: (A) => A.only,
    desc: () => 'Найти ход, когда все остальные ходы сильно ухудшали позицию.' },
  { id: 'acc_growth', g: 'habits', icon: '↗', name: 'Рост точности', t: [1], v: (A) => A.accGrowth,
    desc: () => 'Средняя точность последних 10 партий выше, чем у предыдущих 10, на 5 пунктов.' },
  { id: 'lichess', g: 'habits', icon: '♞', name: 'Рейтинг на Lichess', t: [50, 100, 200], v: (A) => A.lichessGain,
    desc: (i) => { const x = [50, 100, 200][i]; return `Поднять рапид на Lichess на ${x}: с ${LICHESS_BASE} до ${LICHESS_BASE + x}.`; },
    prog: (v, n) => `сейчас +${v} из +${n}` },

  { id: 'sniper', g: 'skill', icon: '◎', name: 'Снайпер', t: [80, 85, 90], v: (A) => A.bestAcc,
    near: (v, n) => Math.max(0, (v - 60) / (n - 60)), // 75 из 80 — это ещё не «почти»
    desc: (i) => `Точность ${[80, 85, 90][i]}% в одной честной партии.`,
    prog: (v, n) => `рекорд ${v}% из ${n}%` },
  { id: 'no_blunder', g: 'skill', icon: '✓', name: 'Без зевков', t: [1], v: (A) => A.noBlunder20,
    desc: () => 'Партия от 20 ходов без единого зевка.' },
  { id: 'comeback', g: 'skill', icon: '↺', name: 'Камбэк', t: [1], v: (A) => A.comeback,
    desc: () => 'Выиграть партию, в которой шансы падали ниже 20%.' },
  { id: 'cool', g: 'skill', icon: '⧗', name: 'Хладнокровие', t: [1], v: (A) => A.cool,
    desc: () => 'Выиграть, когда на часах осталось меньше 10 секунд.' },
  { id: 'mate_pawn', g: 'skill', icon: '♟', name: 'Мат пешкой', t: [1], v: (A) => A.matePawn,
    desc: () => 'Поставить мат ходом пешки. Редкая и красивая.' },
  { id: 'mate_knight', g: 'skill', icon: '♘', name: 'Мат конём', t: [1], v: (A) => A.mateKnight,
    desc: () => 'Поставить мат ходом коня.' },
  { id: 'fortress', g: 'skill', icon: '▣', name: 'Крепость', t: [1], v: (A) => A.fortress,
    desc: () => 'Сделать ничью с соперником на 2 уровня и больше сильнее твоего.' },

  { id: 'conquer', g: 'growth', icon: '♛', name: 'Покоритель', t: [1, 2, 3], v: (A) => A.conquer,
    desc: (i) => `Победить соперника «${lvlName(5 + i)}».` },
  { id: 'master', g: 'growth', icon: '♚', name: 'Победа над Мастером', t: [1], v: (A) => A.master,
    desc: () => `Победить соперника «${lvlName(8)}».` },
  { id: 'above', g: 'growth', icon: '⇧', name: 'Выше головы', t: [1], v: (A) => A.above,
    desc: () => 'Победить соперника на 2 уровня и больше сильнее твоего.' },
  { id: 'streak', g: 'growth', icon: '≡', name: 'Серия', t: [3, 5, 7], v: (A) => A.winStreak,
    desc: (i) => `${[3, 5, 7][i]} побед подряд (соперники с 3-го уровня).`,
    prog: (v, n) => `рекорд: ${v} из ${n} побед подряд` },
  { id: 'detective', g: 'growth', icon: '✧', name: 'Детектив', t: [10, 25, 50], v: (A) => A.solved,
    desc: (i) => `Решить ${[10, 25, 50][i]} задач из своих ошибок.`,
    prog: (v, n) => `${v} из ${n} задач` },

  { id: 'week', g: 'steady', icon: '7', name: 'Неделя', t: [7], v: (A) => A.dayStreak,
    desc: () => 'Играть 7 дней подряд, хотя бы одну честную партию в день.',
    prog: (v, n) => `рекорд: ${v} из ${n} дней подряд` },
  { id: 'fifty', g: 'steady', icon: '50', name: 'Полсотни', t: [50], v: (A) => A.n,
    desc: () => 'Сыграть 50 честных партий.', prog: (v, n) => `${v} из ${n} партий` },
  { id: 'hundred', g: 'steady', icon: '100', name: 'Сотня', t: [100], v: (A) => A.n,
    desc: () => 'Сыграть 100 честных партий.', prog: (v, n) => `${v} из ${n} партий` },

  // Особые: выдаются вручную (special.js), видны только Руслану
  { id: 'shawarma', g: 'special', art: 'shawarma', special: true, icon: 'XL', name: 'Шаурма XL', t: [1], v: () => 0,
    desc: () => 'Осилил XL-шаурму с сыром до последнего кусочка.' },
  { id: 'park', g: 'special', art: 'park', special: true, icon: '♥', name: 'Свидание в парке', t: [1], v: () => 0,
    desc: () => 'Самая приятная партия — прогулка с Сашей.' },
];

// Сколько ступеней медальки получено при данном значении
export function tierOf(m, value) {
  return m.t.filter((x) => value >= x).length;
}

// Класс оформления: tier — сколько ступеней получено
export function medalClass(m, tier) {
  if (!tier) return 'locked';
  if (m.t.length === 1) return 'plain';
  return ['bronze', 'silver', 'gold'][tier - 1];
}

export function tierLabel(m, tier) {
  return m.t.length > 1 && tier ? ' · ' + TIER_NAMES[tier - 1] : '';
}
