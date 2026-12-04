import { Chess } from './chess.mjs';

const pieceValues = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function validTimes(times) {
  return times && ['w', 'b'].every((color) => Number.isFinite(times[color]) && times[color] >= 0);
}

function toUci({ from, to, promotion }) {
  return from + to + (promotion ?? '');
}

export function fromUci(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] };
}

export class Game {
  #chess = new Chess();
  #history = [];
  #redo = [];
  #clock = null;
  #result = null;
  #controls;
  #flipped = false;
  #computer = null;
  #levelCount;

  constructor(modes, levelCount, saved) {
    this.#levelCount = levelCount;
    this.#controls = new Map(modes.map((mode) => {
      const [minutes, seconds] = mode.split('+').map(Number);
      return [mode, { initial: minutes * 60_000, increment: seconds * 1000 }];
    }));
    if (!Array.isArray(saved?.moves)) return;

    this.#flipped = saved.flipped === true;
    this.#computer = this.#validComputer(saved.computer);
    try {
      this.#history = saved.moves.map((move) => this.#chess.move(move));
    } catch {
      this.#chess.reset();
      return;
    }

    const clock = saved.clock;
    if (this.#controls.has(clock?.mode) && validTimes(clock.remaining)) {
      this.#clock = {
        mode: clock.mode,
        remaining: { ...clock.remaining },
        startedAt: Number.isFinite(clock.startedAt) ? clock.startedAt : null,
        flagged: clock.flagged === this.turn ? clock.flagged : null,
        undo: Array.isArray(clock.undo) && clock.undo.length <= this.#history.length && clock.undo.every(validTimes)
          ? clock.undo.map((times) => ({ ...times })) : []
      };
    }
    this.#updateResult();

    if (Array.isArray(saved.redo) && saved.redo.length && saved.redo.every((entry) => (
      typeof entry?.san === 'string' && (!this.#clock || (validTimes(entry.before) && validTimes(entry.after)))
    ))) {
      const replay = new Chess(this.#chess.fen());
      try {
        for (let i = saved.redo.length - 1; i >= 0; i--) replay.move(saved.redo[i].san);
        this.#redo = saved.redo.map(({ san, before, after }) => this.#clock
          ? { san, before: { ...before }, after: { ...after } }
          : { san });
      } catch {
        return;
      }
    }
  }

  get turn() { return this.#chess.turn(); }
  get checked() { return this.#chess.isCheck(); }
  get flipped() { return this.#flipped; }
  get result() { return this.#result; }
  get mode() { return this.#clock?.mode ?? ''; }
  get flagged() { return this.#clock?.flagged ?? null; }
  get running() { return !this.result && this.#clock !== null && this.#clock.startedAt !== null; }
  get canPlay() { return !this.result && (!this.#clock || this.running); }
  get canUndo() { return this.#clock ? !this.flagged && this.#clock.undo.length > 0 : this.#history.length > 0; }
  get canRedo() { return !this.result && this.#redo.length > 0; }
  get computer() { return this.#computer; }
  get uciMoves() { return this.#history.map(toUci); }
  get hasGame() { return this.#history.length > 0 || this.#redo.length > 0 || this.#clock !== null; }
  get moveCount() { return this.#history.length; }
  get lastMove() {
    const move = this.#history.at(-1);
    return move && { from: move.from, to: move.to };
  }

  board() { return this.#chess.board(); }
  isCurrentPiece(square) { return this.#chess.get(square)?.color === this.turn; }
  legalMoves(square) { return this.#chess.moves({ square, verbose: true }); }
  notation() { return this.#history.map((move) => move.san); }
  flip() { this.#flipped = !this.#flipped; }

  piecesTakenBy() {
    const taken = { w: [], b: [] };
    this.#history.forEach((move, ply) => {
      if (move.captured) taken[ply % 2 ? 'b' : 'w'].push(move.captured);
    });
    return taken;
  }

  whiteMaterialLead() {
    return this.board().flat().reduce((sum, piece) => (
      piece ? sum + (piece.color === 'w' ? 1 : -1) * pieceValues[piece.type] : sum
    ), 0);
  }

  sanFor(uci, ply = this.#history.length) {
    const chess = new Chess();
    for (const move of this.#history.slice(0, ply)) chess.move(move.san);
    return chess.move(fromUci(uci)).san;
  }

  serialize() {
    return JSON.stringify({
      moves: this.notation(), flipped: this.flipped, clock: this.#clock, redo: this.#redo, computer: this.#computer
    });
  }

  start(mode, now, computer = null) {
    this.#chess.reset();
    this.#history = [];
    this.#redo = [];
    this.#result = null;
    this.#computer = this.#validComputer(computer);
    if (this.#computer) this.#flipped = this.#computer.color === 'w';
    const control = this.#controls.get(mode);
    this.#clock = control ? {
      mode, remaining: { w: control.initial, b: control.initial }, startedAt: now, flagged: null, undo: []
    } : null;
  }

  timeLeft(color, now) {
    const { remaining, startedAt } = this.#clock;
    const elapsed = color === this.turn && startedAt !== null ? Math.max(0, now - startedAt) : 0;
    return Math.max(0, remaining[color] - elapsed);
  }

  flagIfExpired(now) {
    if (!this.running || this.timeLeft(this.turn, now) > 0) return false;
    this.#clock.remaining[this.turn] = 0;
    this.#clock.flagged = this.turn;
    this.#updateResult();
    return true;
  }

  togglePause(now) {
    if (this.flagIfExpired(now)) return true;
    if (!this.#clock || this.result) return false;
    if (this.running) {
      this.#clock.remaining[this.turn] = this.timeLeft(this.turn, now);
      this.#clock.startedAt = null;
    } else {
      this.#clock.startedAt = now;
    }
    return true;
  }

  play({ from, to, promotion }, now) {
    if (this.flagIfExpired(now)) return true;
    if (!this.canPlay) return false;
    const mover = this.turn;
    const remaining = this.#clock ? this.timeLeft(mover, now) : null;
    this.#history.push(this.#chess.move({ from, to, promotion }));
    this.#redo = [];
    if (this.#clock) {
      this.#clock.remaining[mover] = remaining;
      this.#clock.undo.push({ ...this.#clock.remaining });
      this.#clock.remaining[mover] += this.#controls.get(this.mode).increment;
      this.#clock.startedAt = now;
    }
    this.#updateResult();
    return true;
  }

  undo(now) {
    if (this.flagIfExpired(now)) return true;
    if (!this.canUndo) return false;
    const entry = { san: this.#history.at(-1).san };
    if (this.#clock) {
      entry.after = { w: this.timeLeft('w', now), b: this.timeLeft('b', now) };
      entry.before = this.#clock.undo.pop();
      this.#clock.remaining = { ...entry.before };
      if (this.running) this.#clock.startedAt = now;
    }
    this.#chess.undo();
    this.#history.pop();
    this.#redo.push(entry);
    this.#updateResult();
    return true;
  }

  redo(now) {
    if (this.flagIfExpired(now)) return true;
    if (!this.canRedo) return false;
    const entry = this.#redo.at(-1);
    this.#history.push(this.#chess.move(entry.san));
    this.#redo.pop();
    if (this.#clock) {
      this.#clock.undo.push(entry.before);
      this.#clock.remaining = { ...entry.after };
      if (this.running) this.#clock.startedAt = now;
    }
    this.#updateResult();
    return true;
  }

  #validComputer(computer) {
    const { color, level } = computer ?? {};
    return (color === 'w' || color === 'b') && Number.isInteger(level) && level >= 1 && level <= this.#levelCount
      ? Object.freeze({ color, level }) : null;
  }

  #updateResult() {
    const opponent = this.turn === 'w' ? 'b' : 'w';
    let result = null;
    if (this.#chess.isCheckmate()) {
      result = { winner: opponent, reason: 'checkmate' };
    } else if (this.flagged) {
      const hasMatingPiece = this.board().some((row) => row.some((piece) => piece?.color === opponent && piece.type !== 'k'));
      result = { winner: hasMatingPiece ? opponent : null, reason: 'timeout' };
    } else if (this.#chess.isStalemate()) {
      result = { reason: 'stalemate' };
    } else if (this.#chess.isInsufficientMaterial()) {
      result = { reason: 'material' };
    } else if (this.#chess.isThreefoldRepetition()) {
      result = { reason: 'repetition' };
    } else if (this.#chess.isDrawByFiftyMoves()) {
      result = { reason: 'fifty-move' };
    }
    this.#result = result && Object.freeze(result);
    if (this.#clock && result) this.#clock.startedAt = null;
  }
}
