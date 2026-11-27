const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const FILES = 'abcdefgh';
const PROMOTIONS = ['q', 'r', 'b', 'n'];
const KNIGHT_STEPS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_STEPS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const QUEEN_DIRS = [...BISHOP_DIRS, ...ROOK_DIRS];

const WK = 1;
const WQ = 2;
const BK = 4;
const BQ = 8;

const CASTLING_MASK = new Uint8Array(64).fill(15);
CASTLING_MASK[0] &= ~BQ;
CASTLING_MASK[4] &= ~(BK | BQ);
CASTLING_MASK[7] &= ~BK;
CASTLING_MASK[56] &= ~WQ;
CASTLING_MASK[60] &= ~(WK | WQ);
CASTLING_MASK[63] &= ~WK;

const PIECES = {
  w: Object.fromEntries([...'pnbrqk'].map((type) => [type, Object.freeze({ color: 'w', type })])),
  b: Object.fromEntries([...'pnbrqk'].map((type) => [type, Object.freeze({ color: 'b', type })]))
};

const other = (color) => (color === 'w' ? 'b' : 'w');
const onBoard = (row, col) => row >= 0 && row < 8 && col >= 0 && col < 8;
const toSquare = (index) => FILES[index & 7] + (8 - (index >> 3));

function fromSquare(square) {
  if (typeof square !== 'string' || square.length !== 2) return -1;
  const col = square.charCodeAt(0) - 97;
  const row = 8 - Number(square[1]);
  return onBoard(row, col) ? (row << 3) | col : -1;
}

export class Chess {
  #board = new Array(64).fill(null);
  #turn = 'w';
  #castling = 15;
  #ep = -1;
  #halfMoves = 0;
  #fullMoves = 1;
  #history = [];
  #counts = new Map();

  constructor(fen = START_FEN) {
    this.#load(fen);
  }

  reset() {
    this.#load(START_FEN);
  }

  turn() {
    return this.#turn;
  }

  get(square) {
    const index = fromSquare(square);
    return index === -1 ? null : this.#board[index];
  }

  board() {
    const rows = [];
    for (let row = 0; row < 8; row++) {
      rows.push(this.#board.slice(row * 8, row * 8 + 8));
    }
    return rows;
  }

  fen() {
    const ranks = [];
    for (let row = 0; row < 8; row++) {
      let line = '';
      let empty = 0;
      for (let col = 0; col < 8; col++) {
        const piece = this.#board[(row << 3) | col];
        if (!piece) {
          empty++;
        } else {
          if (empty) {
            line += empty;
            empty = 0;
          }
          line += piece.color === 'w' ? piece.type.toUpperCase() : piece.type;
        }
      }
      if (empty) line += empty;
      ranks.push(line);
    }
    const castling = (
      (this.#castling & WK ? 'K' : '') +
      (this.#castling & WQ ? 'Q' : '') +
      (this.#castling & BK ? 'k' : '') +
      (this.#castling & BQ ? 'q' : '')
    ) || '-';
    const ep = this.#ep === -1 ? '-' : toSquare(this.#ep);
    return `${ranks.join('/')} ${this.#turn} ${castling} ${ep} ${this.#halfMoves} ${this.#fullMoves}`;
  }

  isCheck() {
    return this.#isKingAttacked(this.#turn);
  }

  isCheckmate() {
    return this.isCheck() && this.#legalMoves().length === 0;
  }

  isStalemate() {
    return !this.isCheck() && this.#legalMoves().length === 0;
  }

  isDrawByFiftyMoves() {
    return this.#halfMoves >= 100;
  }

  isThreefoldRepetition() {
    return (this.#counts.get(this.#positionKey()) ?? 0) >= 3;
  }

  isInsufficientMaterial() {
    let knights = 0;
    let bishops = 0;
    let bishopSquareColor = -1;
    for (let index = 0; index < 64; index++) {
      const piece = this.#board[index];
      if (!piece || piece.type === 'k') continue;
      if (piece.type === 'p' || piece.type === 'r' || piece.type === 'q') return false;
      if (piece.type === 'n') {
        knights++;
      } else {
        bishops++;
        const squareColor = ((index >> 3) + (index & 7)) & 1;
        if (bishopSquareColor === -1) bishopSquareColor = squareColor;
        else if (bishopSquareColor !== squareColor) return false;
      }
    }
    return knights + bishops <= 1 || knights === 0;
  }

  moves({ square, verbose = false } = {}) {
    const all = this.#legalMoves();
    let list = all;
    if (square !== undefined) {
      const from = fromSquare(square);
      if (from === -1) return [];
      list = all.filter((move) => move.from === from);
    }
    return list.map((move) => {
      const san = this.#toSan(move, all);
      return verbose ? this.#formatMove(move, san) : san;
    });
  }

  move(input) {
    const all = this.#legalMoves();
    let chosen = null;
    let chosenSan = null;

    if (typeof input === 'string') {
      for (const move of all) {
        const san = this.#toSan(move, all);
        if (san === input) {
          chosen = move;
          chosenSan = san;
          break;
        }
        if (!chosen && san.replace(/[+#]$/, '') === input) {
          chosen = move;
          chosenSan = san;
        }
      }
    } else if (input && typeof input === 'object') {
      const from = fromSquare(input.from);
      const to = fromSquare(input.to);
      chosen = all.find((move) => (
        move.from === from &&
        move.to === to &&
        (move.promotion ? move.promotion === input.promotion : !input.promotion)
      )) ?? null;
      if (chosen) chosenSan = this.#toSan(chosen, all);
    }

    if (!chosen) {
      throw new Error('Invalid move: ' + (typeof input === 'string' ? input : JSON.stringify(input)));
    }

    const result = this.#formatMove(chosen, chosenSan);
    const record = this.#apply(chosen);
    record.key = this.#positionKey();
    this.#history.push(record);
    this.#counts.set(record.key, (this.#counts.get(record.key) ?? 0) + 1);
    return result;
  }

  undo() {
    const record = this.#history.pop();
    if (!record) return null;
    const count = this.#counts.get(record.key) ?? 0;
    if (count <= 1) this.#counts.delete(record.key);
    else this.#counts.set(record.key, count - 1);
    this.#unapply(record);
    return record.move;
  }

  #load(fen) {
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 4) throw new Error('Invalid FEN');
    const [placement, turn, castling, ep, half = '0', full = '1'] = parts;
    const ranks = placement.split('/');
    if (ranks.length !== 8) throw new Error('Invalid FEN');

    const board = new Array(64).fill(null);
    for (let row = 0; row < 8; row++) {
      let col = 0;
      for (const ch of ranks[row]) {
        if (ch >= '1' && ch <= '8') {
          col += Number(ch);
        } else {
          const lower = ch.toLowerCase();
          const color = ch === lower ? 'b' : 'w';
          const piece = PIECES[color][lower];
          if (!piece || col >= 8) throw new Error('Invalid FEN');
          board[(row << 3) | col] = piece;
          col++;
        }
      }
      if (col !== 8) throw new Error('Invalid FEN');
    }

    let mask = 0;
    if (castling !== '-') {
      for (const ch of castling) {
        if (ch === 'K') mask |= WK;
        else if (ch === 'Q') mask |= WQ;
        else if (ch === 'k') mask |= BK;
        else if (ch === 'q') mask |= BQ;
        else throw new Error('Invalid FEN');
      }
    }
    if (turn !== 'w' && turn !== 'b') throw new Error('Invalid FEN');
    const epSquare = ep === '-' ? -1 : fromSquare(ep);
    if (ep !== '-' && epSquare === -1) throw new Error('Invalid FEN');

    this.#board = board;
    this.#turn = turn;
    this.#castling = mask;
    this.#ep = epSquare;
    this.#halfMoves = Number.parseInt(half, 10) || 0;
    this.#fullMoves = Number.parseInt(full, 10) || 1;
    this.#history = [];
    this.#counts = new Map([[this.#positionKey(), 1]]);
  }

  #formatMove(move, san) {
    const formatted = { from: toSquare(move.from), to: toSquare(move.to), san };
    if (move.captured) formatted.captured = move.captured;
    if (move.promotion) formatted.promotion = move.promotion;
    return formatted;
  }

  #kingSquare(color) {
    for (let index = 0; index < 64; index++) {
      const piece = this.#board[index];
      if (piece?.color === color && piece.type === 'k') return index;
    }
    return -1;
  }

  #isKingAttacked(color) {
    const king = this.#kingSquare(color);
    return king !== -1 && this.#isAttacked(king, other(color));
  }

  #isAttacked(square, byColor) {
    const row = square >> 3;
    const col = square & 7;

    const pawnRow = row + (byColor === 'w' ? 1 : -1);
    if (pawnRow >= 0 && pawnRow < 8) {
      for (const dc of [-1, 1]) {
        const pc = col + dc;
        if (pc >= 0 && pc < 8) {
          const piece = this.#board[(pawnRow << 3) | pc];
          if (piece?.color === byColor && piece.type === 'p') return true;
        }
      }
    }

    for (const [dr, dc] of KNIGHT_STEPS) {
      const r = row + dr;
      const c = col + dc;
      if (onBoard(r, c)) {
        const piece = this.#board[(r << 3) | c];
        if (piece?.color === byColor && piece.type === 'n') return true;
      }
    }

    for (const [dr, dc] of KING_STEPS) {
      const r = row + dr;
      const c = col + dc;
      if (onBoard(r, c)) {
        const piece = this.#board[(r << 3) | c];
        if (piece?.color === byColor && piece.type === 'k') return true;
      }
    }

    for (const [dirs, slider] of [[BISHOP_DIRS, 'b'], [ROOK_DIRS, 'r']]) {
      for (const [dr, dc] of dirs) {
        let r = row + dr;
        let c = col + dc;
        while (onBoard(r, c)) {
          const piece = this.#board[(r << 3) | c];
          if (piece) {
            if (piece.color === byColor && (piece.type === slider || piece.type === 'q')) return true;
            break;
          }
          r += dr;
          c += dc;
        }
      }
    }

    return false;
  }

  #legalMoves() {
    const us = this.#turn;
    const them = other(us);
    const pseudo = [];

    for (let from = 0; from < 64; from++) {
      const piece = this.#board[from];
      if (!piece || piece.color !== us) continue;
      const row = from >> 3;
      const col = from & 7;

      if (piece.type === 'p') {
        const dir = us === 'w' ? -1 : 1;
        const startRow = us === 'w' ? 6 : 1;
        const promoRow = us === 'w' ? 0 : 7;
        const nextRow = row + dir;

        if (onBoard(nextRow, col)) {
          const oneStep = (nextRow << 3) | col;
          if (!this.#board[oneStep]) {
            this.#addPawnMove(pseudo, from, oneStep, us, null, nextRow === promoRow);
            if (row === startRow) {
              const twoStep = ((row + 2 * dir) << 3) | col;
              if (!this.#board[twoStep]) {
                pseudo.push({ from, to: twoStep, piece: 'p', color: us, captured: null });
              }
            }
          }
        }

        for (const dc of [-1, 1]) {
          const targetCol = col + dc;
          if (!onBoard(nextRow, targetCol)) continue;
          const to = (nextRow << 3) | targetCol;
          const target = this.#board[to];
          if (target?.color === them) {
            this.#addPawnMove(pseudo, from, to, us, target.type, nextRow === promoRow);
          } else if (to === this.#ep) {
            pseudo.push({ from, to, piece: 'p', color: us, captured: 'p', enPassant: true });
          }
        }
      } else if (piece.type === 'n' || piece.type === 'k') {
        const steps = piece.type === 'n' ? KNIGHT_STEPS : KING_STEPS;
        for (const [dr, dc] of steps) {
          const r = row + dr;
          const c = col + dc;
          if (!onBoard(r, c)) continue;
          const to = (r << 3) | c;
          const target = this.#board[to];
          if (!target || target.color === them) {
            pseudo.push({ from, to, piece: piece.type, color: us, captured: target?.type ?? null });
          }
        }

        if (piece.type === 'k') {
          const home = us === 'w' ? 60 : 4;
          const kingSide = us === 'w' ? WK : BK;
          const queenSide = us === 'w' ? WQ : BQ;
          if (from === home && !this.#isAttacked(home, them)) {
            if (
              (this.#castling & kingSide) &&
              !this.#board[home + 1] &&
              !this.#board[home + 2] &&
              this.#board[home + 3]?.color === us &&
              this.#board[home + 3]?.type === 'r' &&
              !this.#isAttacked(home + 1, them) &&
              !this.#isAttacked(home + 2, them)
            ) {
              pseudo.push({ from, to: home + 2, piece: 'k', color: us, captured: null, castle: 1 });
            }
            if (
              (this.#castling & queenSide) &&
              !this.#board[home - 1] &&
              !this.#board[home - 2] &&
              !this.#board[home - 3] &&
              this.#board[home - 4]?.color === us &&
              this.#board[home - 4]?.type === 'r' &&
              !this.#isAttacked(home - 1, them) &&
              !this.#isAttacked(home - 2, them)
            ) {
              pseudo.push({ from, to: home - 2, piece: 'k', color: us, captured: null, castle: 2 });
            }
          }
        }
      } else {
        const dirs = piece.type === 'b' ? BISHOP_DIRS : piece.type === 'r' ? ROOK_DIRS : QUEEN_DIRS;
        for (const [dr, dc] of dirs) {
          let r = row + dr;
          let c = col + dc;
          while (onBoard(r, c)) {
            const to = (r << 3) | c;
            const target = this.#board[to];
            if (!target) {
              pseudo.push({ from, to, piece: piece.type, color: us, captured: null });
            } else {
              if (target.color === them) {
                pseudo.push({ from, to, piece: piece.type, color: us, captured: target.type });
              }
              break;
            }
            r += dr;
            c += dc;
          }
        }
      }
    }

    const legal = [];
    for (const move of pseudo) {
      const record = this.#apply(move);
      const safe = !this.#isKingAttacked(us);
      this.#unapply(record);
      if (safe) legal.push(move);
    }
    return legal;
  }

  #addPawnMove(list, from, to, color, captured, promotes) {
    if (promotes) {
      for (const promotion of PROMOTIONS) {
        list.push({ from, to, piece: 'p', color, captured, promotion });
      }
    } else {
      list.push({ from, to, piece: 'p', color, captured });
    }
  }

  #apply(move) {
    const epCaptureSq = move.enPassant ? (move.color === 'w' ? move.to + 8 : move.to - 8) : -1;
    const record = {
      move,
      capturedPiece: move.enPassant ? this.#board[epCaptureSq] : this.#board[move.to],
      castling: this.#castling,
      ep: this.#ep,
      halfMoves: this.#halfMoves,
      fullMoves: this.#fullMoves
    };

    this.#board[move.from] = null;
    if (move.enPassant) this.#board[epCaptureSq] = null;
    this.#board[move.to] = PIECES[move.color][move.promotion ?? move.piece];

    if (move.castle === 1) {
      this.#board[move.to - 1] = this.#board[move.to + 1];
      this.#board[move.to + 1] = null;
    } else if (move.castle === 2) {
      this.#board[move.to + 1] = this.#board[move.to - 2];
      this.#board[move.to - 2] = null;
    }

    this.#castling &= CASTLING_MASK[move.from] & CASTLING_MASK[move.to];
    this.#ep = move.piece === 'p' && Math.abs(move.to - move.from) === 16 ? (move.from + move.to) >> 1 : -1;
    this.#halfMoves = move.piece === 'p' || move.captured ? 0 : this.#halfMoves + 1;
    if (move.color === 'b') this.#fullMoves++;
    this.#turn = other(this.#turn);
    return record;
  }

  #unapply(record) {
    const { move } = record;
    this.#turn = move.color;
    this.#castling = record.castling;
    this.#ep = record.ep;
    this.#halfMoves = record.halfMoves;
    this.#fullMoves = record.fullMoves;

    this.#board[move.from] = PIECES[move.color][move.piece];
    if (move.enPassant) {
      this.#board[move.to] = null;
      this.#board[move.color === 'w' ? move.to + 8 : move.to - 8] = record.capturedPiece;
    } else {
      this.#board[move.to] = record.capturedPiece;
    }

    if (move.castle === 1) {
      this.#board[move.to + 1] = this.#board[move.to - 1];
      this.#board[move.to - 1] = null;
    } else if (move.castle === 2) {
      this.#board[move.to - 2] = this.#board[move.to + 1];
      this.#board[move.to + 1] = null;
    }
  }

  #toSan(move, allLegal) {
    let san;
    if (move.castle === 1) {
      san = 'O-O';
    } else if (move.castle === 2) {
      san = 'O-O-O';
    } else {
      san = move.piece === 'p' ? '' : move.piece.toUpperCase();
      if (move.piece !== 'p') {
        const ambiguous = allLegal.filter((otherMove) => (
          otherMove.from !== move.from && otherMove.piece === move.piece && otherMove.to === move.to
        ));
        if (ambiguous.length) {
          const sameFile = ambiguous.some((otherMove) => (otherMove.from & 7) === (move.from & 7));
          const sameRank = ambiguous.some((otherMove) => (otherMove.from >> 3) === (move.from >> 3));
          if (!sameFile) san += FILES[move.from & 7];
          else if (!sameRank) san += 8 - (move.from >> 3);
          else san += toSquare(move.from);
        }
      }
      if (move.captured) {
        if (move.piece === 'p') san += FILES[move.from & 7];
        san += 'x';
      }
      san += toSquare(move.to);
      if (move.promotion) san += '=' + move.promotion.toUpperCase();
    }

    const record = this.#apply(move);
    if (this.#isKingAttacked(this.#turn)) {
      san += this.#legalMoves().length === 0 ? '#' : '+';
    }
    this.#unapply(record);
    return san;
  }

  #hasLegalEnPassant() {
    if (this.#ep === -1) return false;
    const us = this.#turn;
    const pawnRow = (this.#ep >> 3) + (us === 'w' ? 1 : -1);
    const epCol = this.#ep & 7;
    if (pawnRow < 0 || pawnRow >= 8) return false;

    for (const dc of [-1, 1]) {
      const col = epCol + dc;
      if (col < 0 || col >= 8) continue;
      const from = (pawnRow << 3) | col;
      const piece = this.#board[from];
      if (piece?.color !== us || piece.type !== 'p') continue;
      const record = this.#apply({ from, to: this.#ep, piece: 'p', color: us, captured: 'p', enPassant: true });
      const legal = !this.#isKingAttacked(us);
      this.#unapply(record);
      if (legal) return true;
    }
    return false;
  }

  #positionKey() {
    let key = '';
    for (let index = 0; index < 64; index++) {
      const piece = this.#board[index];
      key += piece ? (piece.color === 'w' ? piece.type.toUpperCase() : piece.type) : '.';
    }
    return `${key} ${this.#turn} ${this.#castling} ${this.#hasLegalEnPassant() ? this.#ep : -1}`;
  }
}
