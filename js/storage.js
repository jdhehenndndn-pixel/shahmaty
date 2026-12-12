// Хранение: облачное хранилище Telegram (у каждого пользователя своё),
// а при открытии в обычном браузере — localStorage для проверки.

const tg = window.Telegram?.WebApp;
const cloud = tg && tg.initData && tg.isVersionAtLeast?.('6.9') ? tg.CloudStorage : null;

export async function get(key) {
  if (cloud) {
    return new Promise((res) => cloud.getItem(key, (err, val) => res(err ? null : val || null)));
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

export async function listGameIds() {
  return getJSON('games', []);
}

export async function saveGame(rec) {
  await set('g' + rec.id, pack(rec));
  const ids = await listGameIds();
  if (!ids.includes(rec.id)) {
    ids.unshift(rec.id);
    await setJSON('games', ids.slice(0, 280));
  }
}

export async function loadGame(id) {
  return getJSON('g' + id);
}

export async function loadGames(limit = 300) {
  const ids = (await listGameIds()).slice(0, limit);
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
