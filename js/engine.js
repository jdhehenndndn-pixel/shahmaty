// Обёртка над движком Stockfish, который работает прямо в телефоне (Web Worker).

export class Engine {
  constructor(path = 'vendor/stockfish-19-lite-single.js') {
    this.worker = new Worker(path);
    this.listeners = [];
    this.worker.onmessage = (e) => {
      const line = typeof e.data === 'string' ? e.data : String(e.data);
      for (const l of [...this.listeners]) l(line);
    };
    this.queue = Promise.resolve();
    this.ready = this._init();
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
    await ok;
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
    });
  }

  // Анализ позиции. Оценки в ответе — с точки зрения того, чей ход.
  analyse(fen, { depth = 12, multipv = 1, movetime = 0, options = {} } = {}) {
    return this.run(async () => {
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
      const bm = await done;
      this.listeners = this.listeners.filter((x) => x !== collect);
      const best = bm.split(' ')[1];
      return {
        best: best && best !== '(none)' ? best : null,
        lines: [...lines.values()].sort((a, b) => a.multipv - b.multipv),
      };
    });
  }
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
