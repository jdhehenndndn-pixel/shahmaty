// «Моя игра»: где он теряет очки — по фазам, времени, дебютам и рокировке
import { replay, summarize } from './analysis.js?v=r2';
import { isEndgame } from './medals.js?v=r2';
import { openingFamily } from './lichess.js?v=r2';

const score = (list) => (list.length ? (list.filter((g) => g.result === 'win').length + 0.5 * list.filter((g) => g.result === 'draw').length) / list.length : 0);

// Остаток на его часах перед каждым его ходом (мс); null — партия без часов
function clockBefore(rec, baseSec, incSec) {
  if (!baseSec || !rec.times?.length) return null;
  let rem = baseSec * 1000;
  const out = [];
  rec.uci.forEach((_, i) => {
    const mine = (i % 2 === 0) === (rec.color === 'w');
    if (mine) { out[i] = rem; rem = rem - (rec.times[i] || 0) + incSec * 1000; }
  });
  return out;
}

// recs — разобранные партии; tcBase(rec) → [база в секундах, добавка]
export function phaseStats(recs, tcBase) {
  const blank = () => ({ moves: 0, acc: 0, err: 0, bl: 0 });
  const ph = { open: blank(), mid: blank(), end: blank() };
  const tm = { low: blank(), norm: blank() };
  let games = 0;
  for (const rec of recs) {
    if (!rec.evals || !rec.bests || rec.evals.length !== rec.uci.length + 1) continue;
    let sum, fens;
    try { sum = summarize(rec.uci, rec.evals, rec.bests, rec.color); fens = replay(rec.uci).fens; } catch { continue; }
    games++;
    const [base, inc] = tcBase(rec);
    const clk = clockBefore(rec, base, inc);
    for (const m of sum.perMove) {
      if (m.mover !== rec.color) continue;
      const phase = m.ply < 20 ? 'open' : isEndgame(fens[m.ply]) ? 'end' : 'mid';
      const add = (b) => {
        b.moves++; b.acc += m.acc;
        if (m.cls === 'mistake' || m.cls === 'blunder') b.err++;
        if (m.cls === 'blunder') b.bl++;
      };
      add(ph[phase]);
      if (clk && clk[m.ply] != null) add(clk[m.ply] < 60000 ? tm.low : tm.norm);
    }
  }
  const fin = (b) => ({ moves: b.moves, acc: b.moves ? Math.round(b.acc / b.moves) : null, err10: b.moves ? +(b.err / b.moves * 10).toFixed(1) : null, bl10: b.moves ? +(b.bl / b.moves * 10).toFixed(1) : null });
  return { games, open: fin(ph.open), mid: fin(ph.mid), end: fin(ph.end), low: fin(tm.low), norm: fin(tm.norm) };
}

// Рокировка до 10-го хода и результат
export function castleStats(recs) {
  const yes = [], no = [];
  for (const rec of recs) {
    if (!rec.uci || rec.uci.length < 20) continue;
    let moves;
    try { moves = replay(rec.uci).moves; } catch { continue; }
    const mine = moves.filter((m) => m.color === rec.color).slice(0, 10);
    (mine.some((m) => m.san.startsWith('O-O')) ? yes : no).push(rec);
  }
  return { n: yes.length + no.length, yes: yes.length, scoreYes: score(yes), scoreNo: score(no), nYes: yes.length, nNo: no.length };
}

// Дебюты по цвету (по партиям с Lichess, там есть названия)
export function openingStats(list) {
  const groups = { w: new Map(), b: new Map() };
  for (const g of list) {
    const name = openingFamily(g.opening);
    const m = groups[g.color];
    if (!m.has(name)) m.set(name, []);
    m.get(name).push(g);
  }
  const rows = (m) => [...m.entries()]
    .map(([name, gs]) => ({
      name, n: gs.length, score: score(gs),
      w: gs.filter((g) => g.result === 'win').length,
      d: gs.filter((g) => g.result === 'draw').length,
      l: gs.filter((g) => g.result === 'loss').length,
    }))
    .sort((a, b) => b.n - a.n);
  return { w: rows(groups.w), b: rows(groups.b) };
}

// Сколько в среднем остаётся на часах в конце партии (мс) — по партиям с часами
export function clockLeft(list, tcBase) {
  const left = [];
  for (const rec of list) {
    const [base, inc] = tcBase(rec);
    const clk = clockBefore(rec, base, inc);
    if (!clk) continue;
    let rem = base * 1000;
    rec.uci.forEach((_, i) => { if (clk[i] != null) rem = clk[i] - (rec.times[i] || 0) + inc * 1000; });
    left.push({ rem: Math.max(0, rem), base: base * 1000 });
  }
  if (!left.length) return null;
  const avg = left.reduce((s, x) => s + x.rem / x.base, 0) / left.length;
  return { n: left.length, share: avg };
}
