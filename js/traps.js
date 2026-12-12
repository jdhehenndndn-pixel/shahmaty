import { Chess } from '../vendor/chess.js';

// Дебютные ловушки в его дебютах: e4 e5 (Итальянская, четыре коня, Петров, Филидор) и 1.d4.
// moves — ходы до позиции задачи, pct — шансы после правильного хода, sol — правильный ход, alts — правдоподобные неверные (для загадки в боте).
// Каждая позиция проверена Stockfish (глубина 16): решение — лучший ход, неверные варианты заметно хуже.

export const TRAPS = [
  { id: 'legal', pct: 71, open: 'Итальянская партия',
    moves: 'e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6', sol: 'Nxe5', alts: ['h3', 'O-O'],
    why: 'Если чёрные заберут ферзя, будет мат Легаля: Bxf7+ и Nd5#. А если не заберут — просто лишняя пешка.' },
  { id: 'legal2', pct: 69, open: 'Итальянская партия',
    moves: 'e4 e5 Nf3 Nc6 Bc4 d6 Nc3 Bg4 h3 Bh5', sol: 'Nxe5', alts: ['d3', 'O-O'],
    why: 'Связка мнимая: Bxd1 — и Bxf7+ Ke7 Nd5#. Слон на h5 слишком далеко ушёл от защиты.' },
  { id: 'blackburne', pct: 57, open: 'Итальянская партия',
    moves: 'e4 e5 Nf3 Nc6 Bc4 Nd4 Nxe5', sol: 'Qg5', alts: ['Nxc2+', 'd6'],
    why: 'Ферзь бьёт сразу конём e5 и пешкой g2. Белые, взявшие e5, часто теряют фигуру или получают мат.' },
  { id: 'forktrick', pct: 79, open: 'Итальянская партия',
    moves: 'e4 e5 Nf3 Nc6 Bc4 Bc5 Nxe5', sol: 'Nxe5', alts: ['Bxf2+', 'Qe7'],
    why: 'Белые взяли пешку конём, но конь на e5 не защищён. Nxe5 — и у чёрных лишняя фигура. На вилку d4 есть Bb4+ — слон уходит с шахом, а конь потом отступает.' },
  { id: 'scholar', pct: 100, open: 'Дебют слона',
    moves: 'e4 e5 Bc4 Nc6 Qh5 Nf6', sol: 'Qxf7#', alts: ['Qxe5+', 'Nf3'],
    why: 'Детский мат: f7 защищён только королём, а слон и ферзь бьют туда вдвоём.' },
  { id: 'petrov', pct: 58, open: 'Русская партия',
    moves: 'e4 e5 Nf3 Nf6 Nxe5 Nxe4', sol: 'Qe2', alts: ['d3', 'Bd3'],
    why: 'Связка по линии e: если конь e4 уйдёт, Nc6+ — открытый шах, и белые выигрывают ферзя.' },
  { id: 'philidor', pct: 72, open: 'Защита Филидора',
    moves: 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6', sol: 'Qb3', alts: ['O-O', 'Nc3'],
    why: 'Двойной удар: ферзь бьёт сразу f7 и b7. Обе пешки защитить нельзя.' },
  { id: 'elephant', pct: 85, open: 'Отказанный ферзевый гамбит',
    moves: 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Nbd7 cxd5 exd5 Nxd5', sol: 'Nxd5', alts: ['c6', 'Be7'],
    why: 'Слоновая ловушка: Bxd8 Bb4+ Qd2 Bxd2+ Kxd2 Kxd8 — чёрные выигрывают фигуру, связка мнимая.' },
  { id: 'qga', pct: 80, open: 'Принятый ферзевый гамбит',
    moves: 'd4 d5 c4 dxc4 e3 b5 a4 c6 axb5 cxb5', sol: 'Qf3', alts: ['b3', 'Nc3'],
    why: 'После cxb5 открылась диагональ на ладью a8, а уйти ей некуда: мешают конь b8 и пешка a7. Закрыться можно только Nc6 или Bb7 — и фигура теряется.' },
  { id: 'london', pct: 86, open: 'Лондонская система',
    moves: 'd4 d5 Bf4 c5 e3 Qb6 Nc3 Qxb2', sol: 'Nxd5', alts: ['Rb1', 'Qc1'],
    why: 'Жадный ферзь на b2: Nxd5 грозит Nc7+ с вилкой короля и ладьи, а ферзя ещё и гоняет Rb1.' },
  { id: 'englund', pct: 84, open: 'Гамбит Энглунда',
    moves: 'd4 e5 dxe5 Nc6 Nf3 Qe7 Bf4 Qb4+ Bd2 Qxb2 Bc3', sol: 'Bb4', alts: ['Qc1', 'Qb6'],
    why: 'Белые ошиблись ходом Bc3. Bb4 связывает слона: на Qd2 будет Bxc3 Qxc3 и мат Qc1#, а иначе белые теряют ладью a1.' },
  { id: 'fried', pct: 60, open: 'Защита двух коней',
    moves: 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5', sol: 'Nxf7', alts: ['O-O', 'd3'],
    why: '«Жареная печень»: Nxf7 Kxf7 Qf3+ — король выходит в центр, а конь d5 связан. Атака белых очень опасна.' },
];


// Ловушка как задача дня (тот же формат, что задачи из его партий)
export function trapPuzzle(t) {
  const c = new Chess();
  for (const san of t.moves.split(' ')) c.move(san);
  const fen = c.fen();
  const best = new Chess(fen).move(t.sol);
  return {
    pid: 'T:' + t.id, trap: t, fen, best: best.from + best.to + (best.promotion || ''), played: null, san: null,
    before: t.pct, color: c.turn(), date: 0, src: 'trap',
  };
}
