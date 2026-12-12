// Хранение: облачное хранилище Telegram (у каждого пользователя своё),
// а при открытии в обычном браузере — localStorage для проверки.

const tg = window.Telegram?.WebApp;
const cloud = tg && tg.initData && tg.isVersionAtLeast?.('6.9') ? tg.CloudStorage : null;

// strict: при ошибке Telegram бросаем исключение, а не притворяемся, что ключа нет
export async function get(key, strict = false) {
  if (cloud) {
    return new Promise((res, rej) => cloud.getItem(key, (err, val) => {
      if (err && strict) rej(new Error(String(err)));
      else res(err ? null : val || null);
    }));
  }
  return localStorage.getItem('chess_' + key);
}

export async function set(key, value) {
  if (cloud) {
    return new Promise((res) => cloud.setItem(key, value, (err) => res(!err)));
  }
  localStorage.setItem('chess_' + key, value);
  return true;
}

export async function remove(key) {
  if (cloud) {
    return new Promise((res) => cloud.removeItem(key, (err) => res(!err)));
  }
  localStorage.removeItem('chess_' + key);
  return true;
}

export async function getJSON(key, fallback = null) {
  const raw = await get(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

export function setJSON(key, obj) {
  return set(key, JSON.stringify(obj));
}

// ---- Партии ----
// В одной ячейке хранилища не больше 4096 символов, поэтому
// каждая партия лежит отдельно, а список id — в ключе «games».

const LIMIT = 4000;

function pack(rec) {
  let s = JSON.stringify(rec);
  if (s.length > LIMIT) { // очень длинная партия — лучшие ходы пересчитаем при разборе
    const r = { ...rec, bests: undefined };
    s = JSON.stringify(r);
  }
  if (s.length > LIMIT) {
    const r = { ...rec, bests: undefined, evals: undefined };
    s = JSON.stringify(r);
  }
  return s;
}

// Партии с Lichess (только разобранные) лежат в отдельном списке «lgames»
const listOf = (rec) => (rec.src === 'lichess' ? 'lgames' : 'games');

export async function listGameIds(list = 'games') {
  return getJSON(list, []);
}

// Список партий читаем строго: если Telegram не ответил, пробуем ещё раз,
// и ни за что не перезаписываем список пустым
async function readIdsStrict(list) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = await get(list, true);
      if (!raw) return [];
      const ids = JSON.parse(raw);
      if (Array.isArray(ids)) return ids;
    } catch {}
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  return null;
}

export async function saveGame(rec) {
  await set('g' + rec.id, pack(rec));
  const list = listOf(rec);
  const ids = await readIdsStrict(list);
  if (!ids) return; // партия сохранена, а список не трогаем, чтобы не потерять историю
  if (!ids.includes(rec.id)) {
    ids.unshift(rec.id);
    const max = list === 'games' ? 280 : 80;
    for (const old of ids.slice(max)) remove('g' + old); // старые разборы Lichess вытесняются
    await setJSON(list, ids.slice(0, max));
  }
}

export async function loadGame(id) {
  return getJSON('g' + id);
}

export async function loadGames(limit = 300, list = 'games') {
  const ids = (await listGameIds(list)).slice(0, limit);
  if (cloud && ids.length) {
    const keys = ids.map((id) => 'g' + id);
    const out = [];
    for (let i = 0; i < keys.length; i += 50) {
      const part = keys.slice(i, i + 50);
      const vals = await new Promise((res) => cloud.getItems(part, (err, v) => res(err ? {} : v)));
      for (const k of part) {
        try { if (vals[k]) out.push(JSON.parse(vals[k])); } catch {}
      }
    }
    return out;
  }
  const out = [];
  for (const id of ids) {
    const g = await loadGame(id);
    if (g) out.push(g);
  }
  return out;
}
