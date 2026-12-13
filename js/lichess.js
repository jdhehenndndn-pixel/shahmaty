// Его партии с Lichess через открытый API (сервер не нужен)
import { Chess } from '../vendor/chess.js';
import { LICHESS_NICK } from './config.js?v=r2';

const REASONS = {
  mate: 'мат', resign: 'сдача', outoftime: 'время', timeout: 'соперник вышел',
  stalemate: 'пат', draw: 'ничья', insufficientMaterialClaim: 'мало фигур',
};

// Последние партии (обычные шахматы, без вариантов). Бросает ошибку, если Lichess недоступен.
export async function fetchGames(max = 100) {
  const url = `https://lichess.org/api/games/user/${encodeURIComponent(LICHESS_NICK)}`
    + `?max=${max}&moves=true&opening=true&clocks=true&perfType=bullet,blitz,rapid,classical`;
  const r = await fetch(url, { headers: { Accept: 'application/x-ndjson' } });
  if (!r.ok) throw new Error('lichess ' + r.status);
  const text = await r.text();
  return text.split('\n').filter(Boolean)
    .map((l) => { try { return toRec(JSON.parse(l)); } catch { return null; } })
    .filter(Boolean);
}

// Одна партия по id — для кнопки «Разобрать партию» из бота
export async function fetchGame(id) {
  const r = await fetch(`https://lichess.org/game/export/${encodeURIComponent(id)}?moves=true&clocks=true&opening=true`,
    { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error('lichess ' + r.status);
  return toRec(await r.json());
}

function toRec(j) {
  if (j.variant && j.variant !== 'standard') return null;
  const nick = LICHESS_NICK.toLowerCase();
  const color = (j.players?.white?.user?.name || '').toLowerCase() === nick ? 'w' : 'b';
  const me = j.players[color === 'w' ? 'white' : 'black'];
  const op = j.players[color === 'w' ? 'black' : 'white'];
  const c = new Chess();
  const uci = [];
  for (const san of (j.moves || '').split(' ').filter(Boolean)) {
    const mv = c.move(san);
    uci.push(mv.from + mv.to + (mv.promotion || ''));
  }
  if (uci.length < 4) return null; // отменённые и пустые партии
  const base = j.clock?.initial ?? null;
  const inc = j.clock?.increment ?? 0;
  // время на ход из остатка на часах (в сотых секунды)
  const times = [];
  if (j.clocks && base != null) {
    for (let i = 0; i < uci.length; i++) {
      const before = i >= 2 ? j.clocks[i - 2] : base * 100;
      times.push(Math.max(0, Math.round(((before ?? 0) - (j.clocks[i] ?? 0)) * 10 + inc * 1000)));
    }
  }
  const won = j.winner ? (j.winner === (color === 'w' ? 'white' : 'black') ? 'win' : 'loss') : 'draw';
  return {
    id: 'L' + j.id, lid: j.id, src: 'lichess', mode: 'lichess',
    date: j.createdAt, color, uci, times,
    result: won,
    // timeout на Lichess — кто-то ушёл из партии: соперник, если победа у него (Руслана)
    reason: j.status === 'timeout' ? (won === 'win' ? 'соперник вышел' : 'вышел из партии') : REASONS[j.status] || 'конец партии',
    opp: { name: op?.user?.name || (op?.aiLevel ? `Компьютер ${op.aiLevel}` : 'Аноним'), rating: op?.rating || null },
    myRating: me?.rating || null,
    base, inc, speed: j.speed,
    tcLabel: base != null ? `${base >= 60 ? base / 60 : base + ' с'}+${inc}` : 'без часов',
    opening: j.opening?.name || '',
  };
}

// Русские названия самых частых дебютов (остальные — как на Lichess)
const RU = {
  'Italian Game': 'Итальянская партия', 'Giuoco Piano': 'Итальянская партия',
  'Sicilian Defense': 'Сицилианская защита', 'French Defense': 'Французская защита',
  'Caro-Kann Defense': 'Защита Каро — Канн', "Queen's Pawn Game": 'Дебют ферзевой пешки',
  "Queen's Gambit Declined": 'Отказанный ферзевый гамбит', "Queen's Gambit Accepted": 'Принятый ферзевый гамбит',
  "Queen's Gambit": 'Ферзевый гамбит', 'Four Knights Game': 'Партия четырёх коней',
  'Three Knights Opening': 'Партия трёх коней', 'Two Knights Defense': 'Защита двух коней',
  'Scotch Game': 'Шотландская партия', 'Ruy Lopez': 'Испанская партия',
  "King's Pawn Game": 'Дебют королевской пешки', "King's Pawn Opening": 'Дебют королевской пешки',
  "Queen's Pawn Opening": 'Дебют ферзевой пешки', 'Philidor Defense': 'Защита Филидора',
  "Petrov's Defense": 'Русская партия', 'Russian Game': 'Русская партия',
  'London System': 'Лондонская система', 'English Opening': 'Английское начало',
  'Scandinavian Defense': 'Скандинавская защита', 'Pirc Defense': 'Защита Пирца',
  'Modern Defense': 'Современная защита', "King's Indian Defense": 'Староиндийская защита',
  'Indian Defense': 'Индийская защита', 'Slav Defense': 'Славянская защита',
  'Dutch Defense': 'Голландская защита', "Bishop's Opening": 'Дебют слона',
  'Vienna Game': 'Венская партия', "King's Gambit": 'Королевский гамбит',
  'Center Game': 'Центральный дебют', 'Alekhine Defense': 'Защита Алёхина',
  'Zukertort Opening': 'Дебют Цукерторта', 'Englund Gambit': 'Гамбит Энглунда',
  'Nimzo-Larsen Attack': 'Дебют Нимцовича — Ларсена', 'Owen Defense': 'Защита Оуэна',
  'Ponziani Opening': 'Дебют Понциани', 'Elephant Gambit': 'Гамбит слона',
  'Latvian Gambit': 'Латышский гамбит', 'Nimzo-Indian Defense': 'Защита Нимцовича',
  'Grünfeld Defense': 'Защита Грюнфельда', 'Benoni Defense': 'Защита Бенони',
  'Catalan Opening': 'Каталонское начало', 'Colle System': 'Система Колле',
  'Horwitz Defense': 'Защита Горвица', 'Van Geet Opening': 'Дебют Ван Геета',
  "Van't Kruijs Opening": 'Дебют Ван Кройса', 'Mieses Opening': 'Дебют Мизеса',
  'Hungarian Opening': 'Венгерское начало', 'Bird Opening': 'Дебют Берда',
  'Réti Opening': 'Дебют Рети', 'Rat Defense': 'Защита «Крыса»',
  'Blackmar-Diemer Gambit': 'Гамбит Блэкмара — Димера', 'Trompowsky Attack': 'Атака Тромповского',
  'Danish Gambit': 'Датский гамбит', 'Semi-Slav Defense': 'Полуславянская защита',
};

export function openingFamily(name) {
  const fam = (name || 'Неизвестный дебют').split(':')[0].trim();
  return RU[fam] || fam;
}
