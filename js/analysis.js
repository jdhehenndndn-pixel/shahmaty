// Шансы на победу, точность и разметка ходов (формулы как на Lichess).
import { Chess } from '../vendor/chess.js';

export const MATE = 10000;

// Шансы белых в % по оценке движка в сантипешках
export function winPct(cp) {
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

// Точность одного хода по падению шансов (в процентных пунктах)
export function moveAccuracy(drop) {
  const d = Math.max(0, drop);
  return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * d) - 3.1669));
}

export const CLASS_INFO = {
  best:       { label: 'Лучший ход',  color: 'var(--c-best)', sym: '★' },
  ok:         { label: 'Хороший ход', color: 'var(--c-ok)', sym: '' },
  inaccuracy: { label: 'Неточность',  color: 'var(--c-in)', sym: '?!' },
  mistake:    { label: 'Ошибка',      color: 'var(--c-mi)', sym: '?' },
  blunder:    { label: 'Зевок',       color: 'var(--c-bl)', sym: '??' },
};

export function classify(drop, isBest) {
  if (isBest) return 'best';
  if (drop >= 15) return 'blunder';
  if (drop >= 10) return 'mistake';
  if (drop >= 5) return 'inaccuracy';
  return 'ok';
}

// Оценка конца партии без движка (мат/ничья), в сантипешках за белых
export function terminalEval(chess) {
  if (chess.isCheckmate()) return chess.turn() === 'w' ? -MATE : MATE;
  if (chess.isDraw() || chess.isStalemate()) return 0;
  return null;
}

// Переводит оценку движка «за того, чей ход» в оценку за белых
export function toWhite(cp, fen) {
  return fen.split(' ')[1] === 'w' ? cp : -cp;
}

// Проигрывает партию по ходам, возвращает позиции и записи ходов
export function replay(uciMoves) {
  const c = new Chess();
  const fens = [c.fen()];
  const moves = [];
  for (const u of uciMoves) {
    const mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    moves.push(mv);
    fens.push(c.fen());
  }
  return { fens, moves, chess: c };
}

// Полный разбор партии: оценка каждой позиции и лучший ход в ней.
// state — уже посчитанное ({evals, bests}): разбор продолжается с того места, где остановился.
// Если shouldStop() сработал — возвращает null, а посчитанное остаётся в state.
export async function analyzeGame(engine, uciMoves, onProgress, shouldStop, state = { evals: [], bests: [] }) {
  const { fens } = replay(uciMoves);
  const { evals, bests } = state;
  for (let i = evals.length; i < fens.length; i++) {
    if (shouldStop?.()) return null;
    const c = new Chess(fens[i]);
    const term = terminalEval(c);
    if (term !== null) {
      evals.push(term);
      bests.push('');
    } else {
      const res = await engine.analyse(fens[i], { depth: 12 });
      const top = res.lines[0];
      evals.push(top ? Math.round(toWhite(top.cp, fens[i])) : 0);
      bests.push(res.best || '');
    }
    onProgress?.((i + 1) / fens.length);
  }
  return state;
}

// По оценкам считает точность, ошибки и главный момент
export function summarize(uciMoves, evals, bests, playerColor) {
  const { fens, moves } = replay(uciMoves);
  const perMove = moves.map((mv, i) => {
    const mover = mv.color;
    const sign = mover === 'w' ? 1 : -1;
    const before = winPct(sign * evals[i]);
    const after = winPct(sign * evals[i + 1]);
    const isBest = bests[i] && bests[i] === uciMoves[i];
    const drop = isBest ? 0 : Math.max(0, before - after);
    return {
      ply: i, mover, san: mv.san, uci: uciMoves[i],
      before, after, drop,
      cls: classify(drop, isBest),
      acc: moveAccuracy(drop),
      best: bests[i],
    };
  });
  const side = (color) => {
    const list = perMove.filter((m) => m.mover === color);
    const acc = list.length ? list.reduce((s, m) => s + m.acc, 0) / list.length : 0;
    const count = (k) => list.filter((m) => m.cls === k).length;
    return {
      accuracy: Math.round(acc),
      blunders: count('blunder'),
      mistakes: count('mistake'),
      inaccuracies: count('inaccuracy'),
      best: count('best'),
    };
  };
  const mine = perMove.filter((m) => m.mover === playerColor);
  // «Ты не заметил» — только настоящая ошибка (падение шансов от 10 пунктов)
  const key = mine.reduce((w, m) => (m.drop > (w?.drop ?? 9.99) ? m : w), null);
  let keyMoment = null;
  if (key && key.best) {
    const c = new Chess(fens[key.ply]);
    let bestSan = key.best;
    try { bestSan = c.move({ from: key.best.slice(0, 2), to: key.best.slice(2, 4), promotion: key.best[4] }).san; } catch {}
    keyMoment = { ...key, bestSan };
  }
  return { perMove, me: side(playerColor), opp: side(playerColor === 'w' ? 'b' : 'w'), keyMoment };
}
