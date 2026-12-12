// Тренажёр дебюта за чёрных против 1.d4.
// Схема одна и простая: d5, e6, Nf6, Be7, рокировка, потом удар c5.
// Белые играют разные популярные продолжения, ответы чёрных в одной позиции всегда одинаковые.
import { Chess } from '../vendor/chess.js';

const LINES = [
  // Ферзевый гамбит
  'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 h6 Bh4 b6',
  'd4 d5 c4 e6 Nc3 Nf6 cxd5 exd5 Bg5 Be7 e3 O-O Bd3 Nbd7',
  'd4 d5 c4 e6 Nc3 Nf6 Nf3 Be7 Bf4 O-O e3 c5',
  'd4 d5 c4 e6 Nf3 Nf6 Nc3 Be7 Bg5 O-O e3 h6',
  'd4 d5 c4 e6 Nf3 Nf6 g3 Be7 Bg2 O-O O-O dxc4',
  'd4 d5 c4 e6 Nf3 Nf6 Bg5 Be7 e3 O-O Nc3 h6',
  'd4 d5 c4 e6 cxd5 exd5 Nc3 Nf6 Bg5 Be7 e3 O-O',
  // Лондонская система
  'd4 d5 Bf4 Nf6 e3 e6 Nf3 c5 c3 Nc6 Nbd2 Bd6',
  'd4 d5 Nf3 Nf6 Bf4 e6 e3 c5 c3 Nc6 Nbd2 Bd6',
  // Колле
  'd4 d5 Nf3 Nf6 e3 e6 Bd3 c5 c3 Nc6 Nbd2 Bd6 O-O O-O',
  // Торре
  'd4 d5 Nf3 Nf6 Bg5 e6 e3 Be7 Nbd2 O-O Bd3 c5',
  // Конь на c3 рано
  'd4 d5 Nc3 Nf6 Bf4 e6 e3 Be7 Nf3 O-O Bd3 c5',
  'd4 d5 Nc3 Nf6 Bg5 e6 e3 Be7 Nf3 O-O Bd3 c5',
];

// Почему так ходим — коротко и по делу
const WHY = {
  d5: 'занимаем центр пешкой и не пускаем белых на e4.',
  e6: 'держим пешку d5 и открываем дорогу слону f8.',
  Nf6: 'развиваем коня, он следит за центром и полем e4.',
  Be7: 'развиваем слона и готовим рокировку.',
  'O-O': 'король в безопасности. Не откладывай рокировку, король в центре — частая причина мата.',
  c5: 'бьём по центру белых — главный план в этой схеме.',
  Nc6: 'ещё одна фигура в игре и давление на d4.',
  Bd6: 'слон встаёт на активную диагональ.',
  h6: 'спрашиваем слона: разменяться или отступить.',
  b6: 'готовим слона на b7 — последнюю неразвитую фигуру.',
  Nbd7: 'развиваем коня, не мешая пешке c.',
  exd5: 'берём к центру и открываем линию слону c8.',
  dxc4: 'забираем пешку, следом будет удар c5.',
};

export const INTRO = 'Ты играешь чёрными. Бот начинает 1.d4 и выбирает разные продолжения, а ты строишь одну схему: d5, e6, Nf6, Be7, рокировка, потом c5.';

const key = (fen) => fen.split(' ').slice(0, 4).join(' ');

// Дерево: позиция → ходы белых или ответ чёрных
const TREE = new Map();
export const BOOK_ERRORS = [];
for (const line of LINES) {
  const c = new Chess();
  for (const san of line.split(' ')) {
    const k = key(c.fen());
    let mv;
    try { mv = c.move(san); } catch { BOOK_ERRORS.push(`${line}: ${san}`); break; }
    const node = TREE.get(k) || { white: new Set(), black: null };
    if (mv.color === 'w') node.white.add(mv.san);
    else if (node.black && node.black !== mv.san) BOOK_ERRORS.push(`${line}: ${mv.san} vs ${node.black}`);
    else node.black = mv.san;
    TREE.set(k, node);
  }
}

// Ходы белых из книги для этой позиции (или null — книга закончилась)
export function bookWhite(fen) {
  const n = TREE.get(key(fen));
  return n && n.white.size ? [...n.white] : null;
}

// Ответ чёрных по схеме: { san, why } или null
export function bookBlack(fen) {
  const n = TREE.get(key(fen));
  return n?.black ? { san: n.black, why: WHY[n.black] || '' } : null;
}
