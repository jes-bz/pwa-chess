const engineUrl = new URL('./engine/stockfish-19-lite-single.js', import.meta.url);
const winningChancesScale = 0.00368208;

export const levels = [
  { name: 'Beginner', skill: 0, depth: 1, movetime: 50 },
  { name: 'Novice', skill: 3, depth: 2, movetime: 100 },
  { name: 'Casual', skill: 6, depth: 3, movetime: 150 },
  { name: 'Intermediate', skill: 9, depth: 5, movetime: 250 },
  { name: 'Club', skill: 12, depth: 8, movetime: 400 },
  { name: 'Advanced', skill: 15, depth: 12, movetime: 600 },
  { name: 'Expert', skill: 18, depth: 16, movetime: 900 },
  { name: 'Maximum', skill: 20, depth: 24, movetime: 1500 }
];

export function whiteExpectation(line) {
  if (line.mate !== undefined) return line.mate > 0 ? 1 : 0;
  const cp = Math.max(-1000, Math.min(1000, line.cp));
  return 1 / (1 + Math.exp(-winningChancesScale * cp));
}

export function resultExpectation({ winner }) {
  return winner === 'w' ? 1 : winner === 'b' ? 0 : 0.5;
}

export function formatEval(line, sign = 1) {
  if (line.mate !== undefined) return '#' + line.mate * sign;
  const pawns = line.cp * sign / 100;
  return (pawns > 0 ? '+' : '') + pawns.toFixed(1);
}

export function gradeMove(moverBefore, moverAfter) {
  const loss = Math.max(0, moverBefore - moverAfter);
  return {
    grade: loss >= 0.15 ? 'blunder' : loss >= 0.1 ? 'mistake' : loss >= 0.05 ? 'inaccuracy' : null,
    accuracy: Math.min(100, Math.max(0, 103.1668 * Math.exp(-4.354 * loss) - 3.1669))
  };
}

function parseInfo(line, sign) {
  const tokens = line.split(' ');
  const pv = tokens.indexOf('pv');
  const score = tokens.indexOf('score');
  if (pv === -1 || score === -1 || tokens.includes('lowerbound') || tokens.includes('upperbound')) return null;
  const value = Number(tokens[score + 2]) * sign;
  return {
    depth: Number(tokens[tokens.indexOf('depth') + 1]),
    ...(tokens[score + 1] === 'mate' ? { mate: value } : { cp: value })
  };
}

export class Engine {
  #worker = null;
  #ready = null;
  #onReady = null;
  #queue = [];
  #current = null;
  #skill = null;
  #failed = false;

  get failed() { return this.#failed; }

  // Resolves with { best, line } for the position after `moves`, or null when cancelled or unavailable.
  search({ moves, depth, movetime, skill = 20, tag, onInfo }) {
    return new Promise((resolve) => {
      this.#queue.push({ moves, depth, movetime, skill, tag, onInfo, resolve, line: null, cancelled: false });
      this.#pump();
    });
  }

  cancel(tag) {
    this.#queue = this.#queue.filter((job) => {
      if (job.tag !== tag) return true;
      job.resolve(null);
      return false;
    });
    const job = this.#current;
    if (job?.tag === tag && !job.cancelled) {
      job.cancelled = true;
      if (job.started) this.#worker.postMessage('stop');
    }
  }

  #start() {
    this.#ready ??= new Promise((resolve, reject) => {
      const worker = new Worker(engineUrl);
      const fail = () => {
        clearTimeout(timeout);
        this.#fail(reject);
      };
      const timeout = setTimeout(fail, 20_000);
      worker.addEventListener('message', (event) => this.#receive(String(event.data)));
      worker.addEventListener('error', (event) => {
        event.preventDefault();
        fail();
      });
      this.#worker = worker;
      this.#onReady = () => {
        clearTimeout(timeout);
        this.#failed = false;
        resolve();
      };
      worker.postMessage('uci');
    });
    return this.#ready;
  }

  #fail(reject) {
    this.#worker?.terminate();
    this.#worker = null;
    this.#ready = null;
    this.#onReady = null;
    this.#skill = null;
    this.#failed = true;
    reject(new Error('Engine unavailable'));
    const job = this.#current;
    this.#current = null;
    job?.resolve(null);
    for (const queued of this.#queue.splice(0)) queued.resolve(null);
  }

  async #pump() {
    if (this.#current || !this.#queue.length) return;
    const job = this.#current = this.#queue.shift();
    try {
      await this.#start();
    } catch {
      return;
    }
    if (job.cancelled) {
      this.#finish(null);
      return;
    }
    if (this.#skill !== job.skill) {
      this.#skill = job.skill;
      this.#worker.postMessage('setoption name Skill Level value ' + job.skill);
    }
    this.#worker.postMessage('position startpos' + (job.moves.length ? ' moves ' + job.moves.join(' ') : ''));
    this.#worker.postMessage('go depth ' + job.depth + ' movetime ' + job.movetime);
    job.started = true;
  }

  #finish(best) {
    const job = this.#current;
    this.#current = null;
    job.resolve(job.cancelled ? null : { best, line: job.line });
    this.#pump();
  }

  #receive(line) {
    if (line === 'uciok') {
      this.#worker.postMessage('isready');
      return;
    }
    if (line === 'readyok') {
      this.#onReady?.();
      this.#onReady = null;
      return;
    }
    const job = this.#current;
    if (!job?.started) return;
    if (line.startsWith('info ')) {
      const info = parseInfo(line, job.moves.length % 2 ? -1 : 1);
      if (!info) return;
      job.line = info;
      if (!job.cancelled) job.onInfo?.(info);
    } else if (line.startsWith('bestmove ')) {
      const best = line.split(' ')[1];
      this.#finish(best === '(none)' ? null : best);
    }
  }
}
