// Задачи дня: позиции из его партий, где он ошибся, а был ход сильнее
import { Chess } from '../vendor/chess.js';
import { winPct, toWhite, terminalEval, replay, summarize } from './analysis.js?v=r2';

export const PER_DAY = 3;

export const today = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const yesterday = () => today(new Date(Date.now() - 864e5));

// Все задачи из разобранных партий (свежие первыми)
export function buildPool(games) {
  const out = [];
  for (const g of games) {
    if (!g.evals || !g.bests || g.evals.length !== g.uci.length + 1) continue;
    let sum, fens;
    try { sum = summarize(g.uci, g.evals, g.bests, g.color); fens = replay(g.uci).fens; } catch { continue; }
    for (const m of sum.perMove) {
      // настоящая ошибка, и позиция ещё не была безнадёжной
      if (m.mover !== g.color || m.drop < 10 || !m.best || m.best === m.uci || m.before < 30) continue;
      out.push({
        pid: `${g.id}:${m.ply}`, gid: g.id, fen: fens[m.ply], best: m.best, played: m.uci, san: m.san,
        before: m.before, after: m.after, color: g.color, date: g.date, src: g.src || 'bot',
        opp: g.opp || null, level: g.level || null, ply: m.ply,
      });
    }
  }
  return out.sort((a, b) => b.date - a.date);
}

// Состояние: { day, set, res: {pid: 'ok'|'peek'}, streak, last, count }
// Решённые хранятся отдельно (ключ pzs), чтобы не повторять их
// Ходы 6–15 — его опасная зона: такие ошибки идут в задачи первыми
const inZone = (p) => p.ply >= 10 && p.ply <= 29;

// pool — задачи из его партий, traps — дебютные ловушки (тоже в формате задач)
export function ensureDaily(state, solved, pool, traps = []) {
  const d = today();
  if (state.day === d && state.set?.length >= PER_DAY) return state;
  if (state.day === d && state.set?.length) {
    // днём разобрали новые партии — добираем задачи до трёх
    const have = new Set([...state.set, ...solved]);
    const add = pool.filter((p) => !have.has(p.pid)).slice(0, PER_DAY - state.set.length).map((p) => p.pid);
    return add.length ? { ...state, set: [...state.set, ...add] } : state;
  }
  const done = new Set(solved);
  const shuffle = (a) => {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  // из последних ошибок, сначала — из опасной зоны
  const recent = shuffle(pool.filter((p) => !done.has(p.pid)).slice(0, 15));
  const own = [...recent.filter(inZone), ...recent.filter((p) => !inZone(p))];
  // сначала нерешённые ловушки; когда все решены — по второму кругу, чтобы задачи дня не кончались
  const yest = new Set(state.set || []);
  const tr = [...shuffle(traps.filter((p) => !done.has(p.pid))),
    ...shuffle(traps.filter((p) => done.has(p.pid) && !yest.has(p.pid)))];
  // обычно две свои ошибки и одна ловушка; если своих мало — больше ловушек
  const nOwn = Math.min(own.length, tr.length ? PER_DAY - 1 : PER_DAY);
  const fresh = [...own.slice(0, nOwn), ...tr].slice(0, PER_DAY);
  // серия сгорает, если вчера задачи не решены
  const streak = state.last === d || state.last === yesterday() ? state.streak || 0 : 0;
  return { ...state, day: d, set: fresh.slice(0, PER_DAY).map((p) => p.pid), res: {}, streak };
}

// Отметить результат задачи; возвращает новое состояние
export function markResult(state, pid, kind) {
  const s = { ...state, res: { ...state.res } };
  if (s.res[pid]) return s;
  s.res[pid] = kind;
  if (kind === 'ok' && !pid.startsWith('T:')) s.count = (s.count || 0) + 1; // ловушки в медальки не идут
  const allDone = s.set.every((p) => s.res[p]);
  if (allDone && s.last !== s.day) {
    s.streak = s.last === yesterday() ? (s.streak || 0) + 1 : 1;
    s.last = s.day;
  }
  return s;
}

// Проверка хода: точный лучший, тоже хороший (шансы почти не падают), ход из партии или слабый
export async function judgeMove(engine, p, from, to) {
  const c = new Chess(p.fen);
  const piece = c.get(from);
  const promotion = piece?.type === 'p' && (to[1] === '8' || to[1] === '1') ? 'q' : undefined;
  let mv = null;
  try { mv = c.move({ from, to, promotion }); } catch {}
  if (!mv) return { kind: 'illegal' };
  const uci = mv.from + mv.to + (mv.promotion || '');
  if (uci.slice(0, 4) === p.best.slice(0, 4)) return { kind: 'exact', san: mv.san };
  if (uci === p.played) return { kind: 'played', san: mv.san };
  let cp = terminalEval(c);
  if (cp === null) {
    const r = await engine.analyse(c.fen(), { depth: 12 });
    cp = r.lines[0] ? toWhite(r.lines[0].cp, c.fen()) : 0;
  }
  const after = winPct((p.color === 'w' ? 1 : -1) * cp);
  return { kind: after >= p.before - 3 ? 'good' : 'bad', san: mv.san, after };
}

export function sanOfUci(fen, uci) {
  try { return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san; } catch { return uci; }
}
