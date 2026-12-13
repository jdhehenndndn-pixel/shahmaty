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

// Строгое чтение: при сбое Telegram пробуем ещё раз; если так и не прочиталось — undefined
// (в отличие от «ключа нет» — тогда fallback). Нужно там, где пустота = «выдать всё заново».
export async function getJSONStrict(key, fallback = null) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = await get(key, true);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {}
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  return undefined;
}

export function setJSON(key, obj) {
  return set(key, JSON.stringify(obj));
}

// ---- Партии ----
// В одной ячейке хранилища не больше 4096 символов, поэтому
// каждая партия лежит отдельно, а список id — в ключе «games».

const LIMIT = 4000;
const MAX_PARTS = 6; // длинная партия делится на части: «g<id>» = {_parts:n}, «g<id>_1»… — куски текста

function chunks(rec) {
  const s = JSON.stringify(rec);
  if (s.length <= LIMIT) return [s];
  const parts = [];
  for (let i = 0; i < s.length; i += LIMIT) parts.push(s.slice(i, i + LIMIT));
  return parts;
}

async function writeGame(rec) {
  let parts = chunks(rec);
  if (parts.length > MAX_PARTS) parts = chunks({ ...rec, bests: undefined, evals: undefined }); // совсем огромная
  if (parts.length === 1) return set('g' + rec.id, parts[0]);
  let ok = true;
  for (let i = 0; i < parts.length; i++) ok = (await set(`g${rec.id}_${i + 1}`, parts[i])) && ok;
  // заголовок пишем последним: пока частей нет, старая запись остаётся целой
  return ok && set('g' + rec.id, JSON.stringify({ _parts: parts.length }));
}

function removeGame(id) {
  remove('g' + id);
  for (let i = 1; i <= MAX_PARTS; i++) remove(`g${id}_${i}`);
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
  if (!(await writeGame(rec))) return false;
  const list = listOf(rec);
  const ids = await readIdsStrict(list);
  if (!ids) return; // партия сохранена, а список не трогаем, чтобы не потерять историю
  if (!ids.includes(rec.id)) {
    ids.unshift(rec.id);
    const max = list === 'games' ? 280 : 80;
    for (const old of ids.slice(max)) removeGame(old); // старые разборы Lichess вытесняются
    await setJSON(list, ids.slice(0, max));
  }
  return true;
}

// Склеивает длинную партию из частей
async function joinParts(id, head, getMany) {
  if (!head || !head._parts) return head;
  const keys = Array.from({ length: head._parts }, (_, i) => `g${id}_${i + 1}`);
  const vals = await getMany(keys);
  if (keys.some((k) => !vals[k])) return null;
  try { return JSON.parse(keys.map((k) => vals[k]).join('')); } catch { return null; }
}

const getManyCloud = (keys) => new Promise((res) => cloud.getItems(keys, (err, v) => res(err ? {} : v || {})));
const getManyLocal = async (keys) => Object.fromEntries(keys.map((k) => [k, localStorage.getItem('chess_' + k)]));
const getMany = (keys) => (cloud ? getManyCloud(keys) : getManyLocal(keys));

export async function loadGame(id) {
  return joinParts(id, await getJSON('g' + id), getMany);
}

export async function loadGames(limit = 300, list = 'games') {
  const ids = (await listGameIds(list)).slice(0, limit);
  if (cloud && ids.length) {
    const keys = ids.map((id) => 'g' + id);
    const out = [];
    for (let i = 0; i < keys.length; i += 50) {
      const part = keys.slice(i, i + 50);
      const vals = await getManyCloud(part);
      for (const k of part) {
        let g = null;
        try { if (vals[k]) g = JSON.parse(vals[k]); } catch {}
        if (g?._parts) g = await joinParts(k.slice(1), g, getManyCloud);
        if (g) out.push(g);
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
