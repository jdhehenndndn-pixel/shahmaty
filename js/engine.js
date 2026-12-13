// Обёртка над движком Stockfish, который работает прямо в телефоне (Web Worker).
// Если движок завис или упал, расчёт прерывается по таймауту, а сам движок перезапускается.

const INIT_MS = 20000; // сколько ждём загрузку движка

export class Engine {
  constructor(path = 'vendor/stockfish-19-lite-single.js') {
    this.path = path;
    this.queue = Promise.resolve();
    this.latest = {};
    this._start();
  }

  _start() {
    this.listeners = [];
    this.dead = false;
    try {
      this.worker = new Worker(this.path);
    } catch (e) {
      this.dead = true;
      this.ready = Promise.reject(e);
      this.ready.catch(() => {});
      return;
    }
    this.worker.onmessage = (e) => {
      const line = typeof e.data === 'string' ? e.data : String(e.data);
      for (const l of [...this.listeners]) l(line);
    };
    this.worker.onerror = () => { this.dead = true; this.listeners = []; };
    this.ready = withTimeout(this._init(), INIT_MS, 'engine init');
    this.ready.catch(() => { this.dead = true; });
  }

  // Перезапуск после сбоя: старый воркер убиваем, очередь начинается заново
  restart() {
    try { this.worker?.terminate(); } catch {}
    this.queue = Promise.resolve();
    this._start();
  }

  send(cmd) { this.worker.postMessage(cmd); }

  waitFor(pred) {
    return new Promise((resolve) => {
      const f = (line) => {
        if (pred(line)) {
          this.listeners = this.listeners.filter((x) => x !== f);
          resolve(line);
        }
      };
      this.listeners.push(f);
    });
  }

  async _init() {
    const ok = this.waitFor((l) => l === 'uciok');
    this.send('uci');
    await ok;
    await this.isReady();
  }

  async isReady() {
    const ok = this.waitFor((l) => l === 'readyok');
    this.send('isready');
    await withTimeout(ok, 8000, 'isready');
  }

  // Команды выполняются строго по очереди
  run(fn) {
    const r = this.queue.then(() => this.ready).then(fn);
    this.queue = r.catch(() => {});
    return r;
  }

  newGame() {
    return this.run(async () => {
      this.send('ucinewgame');
      await this.isReady();
    }).catch(() => this.restart());
  }

  // Анализ позиции. Оценки в ответе — с точки зрения того, чей ход.
  // latest: ключ «только самый свежий запрос» — если пока ждали очереди, пришёл новый
  // запрос с тем же ключом, старый пропускается и возвращает null.
  // При сбое движка промис отклоняется, а движок перезапускается.
  analyse(fen, { depth = 12, multipv = 1, movetime = 0, options = {}, latest = null } = {}) {
    const tok = latest ? (this.latest[latest] = (this.latest[latest] || 0) + 1) : 0;
    const r = this.run(async () => {
      if (latest && this.latest[latest] !== tok) return null;
      if (this.dead) throw new Error('engine dead');
      for (const [k, v] of Object.entries({ MultiPV: multipv, ...options })) {
        this.send(`setoption name ${k} value ${v}`);
      }
      await this.isReady();
      const lines = new Map();
      const collect = (l) => {
        if (l.startsWith('info') && l.includes(' pv ')) {
          const info = parseInfo(l);
          if (info) lines.set(info.multipv, info);
        }
      };
      this.listeners.push(collect);
      const done = this.waitFor((l) => l.startsWith('bestmove'));
      this.send(`position fen ${fen}`);
      this.send(movetime ? `go movetime ${movetime}` : `go depth ${depth}`);
      // слишком долго — просим движок остановиться и отдать то, что успел
      const soft = setTimeout(() => this.send('stop'), movetime ? movetime + 4000 : 15000);
      let bm;
      try {
        bm = await withTimeout(done, movetime ? movetime + 10000 : 22000, 'bestmove');
      } finally {
        clearTimeout(soft);
        this.listeners = this.listeners.filter((x) => x !== collect);
      }
      const best = bm.split(' ')[1];
      return {
        best: best && best !== '(none)' ? best : null,
        lines: [...lines.values()].sort((a, b) => a.multipv - b.multipv),
      };
    });
    r.catch(() => this.restart());
    return r;
  }
}

function withTimeout(p, ms, what) {
  let t;
  return Promise.race([
    p,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout: ' + what)), ms); }),
  ]).finally(() => clearTimeout(t));
}

function parseInfo(line) {
  const t = line.split(' ');
  const o = { multipv: 1 };
  for (let i = 0; i < t.length; i++) {
    const k = t[i];
    if (k === 'depth') o.depth = +t[i + 1];
    else if (k === 'multipv') o.multipv = +t[i + 1];
    else if (k === 'score') { o.type = t[i + 1]; o.value = +t[i + 2]; }
    else if (k === 'pv') { o.pv = t.slice(i + 1); break; }
  }
  if (o.type == null || !o.pv || !o.pv.length) return null;
  o.cp = o.type === 'mate'
    ? (o.value > 0 ? 10000 - o.value * 10 : -10000 - o.value * 10)
    : o.value;
  return o;
}
