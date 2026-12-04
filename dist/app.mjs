import { Engine, levels, whiteExpectation, resultExpectation, formatEval, gradeMove } from './engine.mjs';
import { Game, fromUci } from './game.mjs';

const $ = (id) => document.getElementById(id);
const app = document.querySelector('.app');
const board = $('board');

// Cancel WebKit's native pinch gestures within the play surface.
for (const type of ['gesturestart', 'gesturechange']) {
  app.addEventListener(type, (event) => event.preventDefault(), { passive: false });
}

const storageKey = 'pocket-chess.game.v1';
const settingsKey = 'pocket-chess.settings.v1';
const pieceNames = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };
const pieceOrder = 'qrbnp';
const playerNames = { w: 'White', b: 'Black' };
const drawReasons = {
  stalemate: 'Stalemate',
  material: 'Insufficient material',
  repetition: 'Threefold repetition',
  'fifty-move': 'Fifty-move rule'
};
const grades = {
  inaccuracy: { mark: '?!', label: 'Inaccuracies' },
  mistake: { mark: '?', label: 'Mistakes' },
  blunder: { mark: '??', label: 'Blunders' }
};
const timeControl = $('time-control');
const opponentSelect = $('opponent');
const colorSelect = $('player-color');
const levelSelect = $('level');
const promotionDialog = $('promotion');
const resetDialog = $('reset');
const historyDialog = $('history');
const installDialog = $('install-help');
const evalToggle = $('eval-toggle');
const reviewButton = $('review-start');
const seats = ['top', 'bottom'].map((position) => {
  const card = $('seat-template').content.firstElementChild.cloneNode(true);
  $(position + '-seat').append(card);
  const pause = card.querySelector('.pause-clock');
  const controls = Object.fromEntries([...card.querySelectorAll('[data-action]')].map((button) => [button.dataset.action, button]));
  pause.addEventListener('click', togglePause);
  controls.undo.addEventListener('click', undoMove);
  controls.redo.addEventListener('click', redoMove);
  controls.flip.addEventListener('click', flipBoard);
  controls.moves.addEventListener('click', () => showMoves(position));
  controls.hint.addEventListener('click', showHint);
  controls.new.addEventListener('click', () => showNewGame(position));
  controls.install.addEventListener('click', () => installApp(position));
  return {
    position, card, pause, controls,
    name: card.querySelector('.seat-name'),
    status: card.querySelector('.seat-status'),
    material: card.querySelector('.seat-material'),
    meter: card.querySelector('.seat-meter'),
    eval: card.querySelector('.seat-eval'),
    offline: card.querySelector('.offline'),
    timing: card.querySelector('.seat-timing'),
    clock: card.querySelector('.clock'),
    time: card.querySelector('.clock strong'),
    pauseIcon: pause.querySelector('.pause-icon'),
    resumeIcon: pause.querySelector('.resume-icon')
  };
});
let selected = null;
let candidates = [];
let keyboardIndex = 0;
let installPrompt;
let clockTimer;

function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    return;
  }
}

const modes = [...timeControl.options].map((option) => option.value).filter(Boolean);
const game = new Game(modes, levels.length, load(storageKey));
const settings = { showEval: load(settingsKey)?.showEval !== false };
levelSelect.append(...levels.map(({ name }, index) => new Option('Level ' + (index + 1) + ' · ' + name, index + 1)));
levelSelect.value = '4';

function save() {
  store(storageKey, game.serialize());
}

const engine = new Engine();
const analysis = new Map();
const minimumThink = 500;
const hintSearch = { depth: 20, movetime: 1000 };
const evalSearch = { depth: 20, movetime: 1500 };
const reviewSearch = { depth: 12, movetime: 600 };
const reviewReuseDepth = 10;
let thinking = null;
let hint = null;
let evaluation = null;
let evalKey = null;
let review = null;

function positionKey(moves = game.uciMoves) {
  return moves.join(' ');
}

function remember(key, result) {
  const known = analysis.get(key);
  if (result?.line && (!known || result.line.depth >= known.depth)) analysis.set(key, { ...result.line, best: result.best });
}

function computerToMove() {
  return Boolean(game.computer && game.canPlay && game.turn === game.computer.color);
}

function hintAvailable() {
  return game.canPlay && !computerToMove() && !hint;
}

function formatTime(milliseconds) {
  if (milliseconds < 10_000) return '0:' + (Math.ceil(milliseconds / 100) / 10).toFixed(1).padStart(4, '0');
  const seconds = Math.ceil(milliseconds / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function seatColor(position) {
  const isWhite = position === 'top' ? game.flipped : !game.flipped;
  return isWhite ? 'w' : 'b';
}

function openDialog(dialog, position) {
  dialog.dataset.seat = position;
  dialog.showModal();
}

function renderMaterial(seat, color, taken, lead, visible) {
  seat.material.hidden = !visible;
  const opponent = color === 'w' ? 'b' : 'w';
  const groups = [...pieceOrder].map((type) => taken.filter((piece) => piece === type)).filter((group) => group.length);
  const nodes = groups.map((group) => {
    const span = document.createElement('span');
    span.className = 'captured';
    for (const type of group) {
      const image = pieceImage();
      image.src = './pieces/' + opponent + type + '.png';
      image.alt = pieceNames[type];
      span.append(image);
    }
    return span;
  });
  if (lead > 0) nodes.push('+' + lead);
  seat.material.replaceChildren(...nodes);
}

function seatStatus(color, computer, title, detail, paused, checked) {
  const { turn, result } = game;
  if (result) return title + ' · ' + detail;
  if (paused) return detail;
  if (computer && color !== turn) return 'Level ' + computer.level + ' · ' + levels[computer.level - 1].name;
  if (color !== turn) return title;
  if (computer) return engine.failed ? 'Engine unavailable' : 'Thinking…';
  if (hint?.pending) return 'Finding a hint…';
  if (hint?.failed) return 'Hint unavailable';
  if (hint) return 'Hint · ' + hint.san;
  return checked ? 'In check' : 'Your move';
}

function renderSeats(title, detail, checked) {
  const { turn, mode, result, running, canUndo, canRedo } = game;
  const paused = Boolean(mode && !result && !running);
  const pauseLabel = paused ? 'Resume clocks' : 'Pause clocks';
  const canHint = hintAvailable();
  const taken = game.piecesTakenBy();
  const lead = game.whiteMaterialLead();
  const anyCaptures = taken.w.length + taken.b.length > 0;
  for (const seat of seats) {
    const color = seatColor(seat.position);
    const computer = game.computer?.color === color ? game.computer : null;
    const player = computer ? 'Computer' : playerNames[color];
    seat.card.dataset.color = color;
    seat.card.setAttribute('aria-label', player + ' seat');
    seat.card.classList.toggle('to-move', !result && !paused && color === turn);
    seat.name.textContent = player;
    seat.status.textContent = seatStatus(color, computer, title, detail, paused, checked);
    renderMaterial(seat, color, taken[color], color === 'w' ? lead : -lead, anyCaptures);
    seat.timing.hidden = !mode;
    seat.clock.hidden = !mode;
    seat.clock.setAttribute('aria-label', player + ' clock');
    seat.pause.hidden = !mode || Boolean(result);
    seat.pause.setAttribute('aria-label', pauseLabel);
    seat.pause.title = pauseLabel;
    seat.pauseIcon.toggleAttribute('hidden', paused);
    seat.resumeIcon.toggleAttribute('hidden', !paused);
    seat.controls.undo.disabled = !canUndo;
    seat.controls.redo.disabled = !canRedo;
    seat.controls.hint.disabled = !canHint;
  }
}

function renderClocks(now = Date.now()) {
  if (!game.mode) return;
  const { turn, running, flagged } = game;
  for (const seat of seats) {
    const color = seatColor(seat.position);
    const remaining = game.timeLeft(color, now);
    const text = formatTime(remaining);
    if (seat.time.textContent !== text) seat.time.textContent = text;
    const active = running && color === turn;
    seat.clock.classList.toggle('active', active);
    seat.clock.classList.toggle('low', (active && remaining < 10_000) || flagged === color);
  }
}

function checkFlag(now = Date.now()) {
  if (!game.flagIfExpired(now)) return false;
  commitGame();
  return true;
}

function tickClock() {
  const now = Date.now();
  if (!checkFlag(now)) renderClocks(now);
}

function pieceImage() {
  const image = new Image();
  image.alt = '';
  image.draggable = false;
  return image;
}

function coordinate(className) {
  const label = document.createElement('span');
  label.className = 'coord ' + className;
  label.setAttribute('aria-hidden', 'true');
  return label;
}

const squares = Array.from({ length: 64 }, (_, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'square';
  button.tabIndex = index === 0 ? 0 : -1;
  const row = Math.floor(index / 8);
  const column = index % 8;
  button.classList.toggle('dark', (row + column) % 2 === 1);
  const rank = column === 0 ? coordinate('rank') : column === 7 ? coordinate('rank far') : null;
  const file = row === 7 ? coordinate('file') : row === 0 ? coordinate('file far') : null;
  if (rank) button.append(rank);
  if (file) button.append(file);
  board.append(button);
  return { button, rank, file, image: null };
});

function renderBoard() {
  const { lastMove, turn, checked, flipped } = game;
  const top = seatColor('top');
  const targets = new Map(candidates.map((move) => [move.to, move]));
  const shownHint = hint?.san ? hint : null;
  const pieces = game.board().flat();
  squares.forEach((cell, index) => {
    const { button, rank, file } = cell;
    const position = flipped ? 63 - index : index;
    const fileName = 'abcdefgh'[position % 8];
    const rankNumber = 8 - Math.floor(position / 8);
    const square = fileName + rankNumber;
    if (button.dataset.square !== square) {
      button.dataset.square = square;
      if (rank) rank.textContent = rankNumber;
      if (file) file.textContent = fileName;
    }
    const piece = pieces[position];
    const target = targets.get(square);
    const capture = Boolean(target?.captured);
    const hinted = shownHint?.from === square ? ', hint: move this piece'
      : shownHint?.to === square ? ', hint: move here' : '';
    button.classList.toggle('last', lastMove?.from === square || lastMove?.to === square);
    const pressed = selected === square;
    button.classList.toggle('selected', pressed);
    button.classList.toggle('target', Boolean(target));
    button.classList.toggle('capture', capture);
    button.classList.toggle('hint', Boolean(hinted));
    button.classList.toggle('checked', checked && piece?.type === 'k' && piece.color === turn);
    if (button.getAttribute('aria-pressed') !== String(pressed)) button.setAttribute('aria-pressed', String(pressed));
    const name = piece ? playerNames[piece.color] + ' ' + pieceNames[piece.type] : 'empty';
    const legal = capture ? ', legal capture' : target ? ', legal move' : '';
    const label = square + ', ' + name + legal + hinted;
    if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);

    if (!piece) {
      cell.image?.remove();
      return;
    }
    const image = cell.image ??= pieceImage();
    const source = './pieces/' + piece.color + piece.type + '.png';
    if (image.getAttribute('src') !== source) image.src = source;
    image.classList.toggle('far', piece.color === top);
    if (!image.parentNode) button.append(image);
  });
}

function renderStatus() {
  const { turn, mode, running, checked, result, moveCount, computer } = game;
  const player = playerNames[turn];
  let title = player + ' to move';
  let detail = moveCount ? 'Move ' + (Math.floor(moveCount / 2) + 1)
    : computer ? 'Vs computer · Level ' + computer.level
    : 'Local two-player';
  if (result?.reason === 'checkmate') {
    title = playerNames[result.winner] + ' wins';
    detail = 'Checkmate';
  } else if (result?.reason === 'timeout') {
    title = result.winner ? playerNames[result.winner] + ' wins on time' : 'Draw';
    detail = player + ' ran out of time';
  } else if (result) {
    title = 'Draw';
    detail = drawReasons[result.reason];
  } else if (mode && !running) {
    detail = 'Clocks paused';
  } else if (checked) {
    detail = 'In check';
  }
  $('status').textContent = title;
  $('detail').textContent = ' · ' + detail;
  renderSeats(title, detail, checked);
}

function renderEval() {
  const { result } = game;
  const line = result ? null : evaluation;
  const white = result ? resultExpectation(result) : line ? whiteExpectation(line) : 0.5;
  for (const seat of seats) {
    const color = seatColor(seat.position);
    const share = Math.round((color === 'w' ? white : 1 - white) * 100);
    seat.meter.hidden = !settings.showEval;
    seat.meter.style.setProperty('--share', share + '%');
    seat.meter.setAttribute('aria-valuenow', share);
    seat.meter.setAttribute('aria-label', playerNames[color] + ' winning chances');
    const shown = settings.showEval && line && game.computer?.color !== color;
    seat.eval.textContent = shown ? formatEval(line, color === 'w' ? 1 : -1) : '';
  }
  evalToggle.checked = settings.showEval;
  $('eval-text').textContent = settings.showEval && line ? formatEval(line) : '';
}

function moveCell(ply, san, entry) {
  if (!entry) {
    const span = document.createElement('span');
    span.textContent = san;
    return span;
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'move';
  button.dataset.ply = ply;
  button.setAttribute('aria-pressed', 'false');
  button.textContent = san + (grades[entry.grade]?.mark ?? '');
  if (entry.grade) button.classList.add(entry.grade);
  return button;
}

function renderMoves() {
  const moves = game.notation();
  const reviewed = review?.key === positionKey() ? review.moves : null;
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < moves.length; i += 2) {
    const row = document.createElement('li');
    const number = document.createElement('span');
    number.className = 'move-number';
    number.textContent = (i / 2 + 1) + '.';
    const white = moveCell(i, moves[i], reviewed?.[i]);
    const black = moves[i + 1] ? moveCell(i + 1, moves[i + 1], reviewed?.[i + 1]) : document.createElement('span');
    row.append(number, white, black);
    fragment.append(row);
  }
  $('moves').replaceChildren(fragment);
  $('no-moves').hidden = moves.length > 0;
}

function renderReview() {
  const current = review?.key === positionKey() ? review : null;
  const status = $('review-status');
  const summary = $('review-summary');
  reviewButton.disabled = !game.moveCount || Boolean(current && !current.error);
  reviewButton.textContent = current?.moves ? 'Reviewed' : 'Review game';
  status.hidden = !current || Boolean(current.moves);
  status.textContent = current?.error ? 'The engine is unavailable.'
    : current ? 'Reviewing… ' + current.done + ' of ' + current.total + ' positions' : '';
  summary.hidden = !current?.moves;
  if (current?.moves) {
    const rows = [['Accuracy', (stats) => stats.moves ? Math.round(stats.accuracy / stats.moves) + '%' : '—']];
    for (const [grade, { label }] of Object.entries(grades)) rows.push([label, (stats) => String(stats[grade])]);
    summary.tBodies[0].replaceChildren(...rows.map(([label, value]) => {
      const row = document.createElement('tr');
      const heading = document.createElement('th');
      heading.scope = 'row';
      heading.textContent = label;
      row.append(heading, ...['w', 'b'].map((color) => {
        const cell = document.createElement('td');
        cell.textContent = value(current.stats[color]);
        return cell;
      }));
      return row;
    }));
  }
  if (!current?.moves) $('review-detail').hidden = true;
}

function renderGame() {
  document.documentElement.toggleAttribute('data-computer', Boolean(game.computer));
  renderStatus();
  renderBoard();
  renderClocks();
  renderEval();
  if (game.running) {
    clockTimer ??= setInterval(tickClock, 100);
  } else {
    clearInterval(clockTimer);
    clockTimer = undefined;
  }
}

async function playComputer() {
  const key = computerToMove() ? positionKey() : null;
  if (thinking === key) return;
  engine.cancel('move');
  thinking = key;
  if (key === null) return;
  engine.cancel('eval');
  const { skill, depth, movetime } = levels[game.computer.level - 1];
  const started = Date.now();
  const result = await engine.search({ moves: game.uciMoves, skill, depth, movetime, tag: 'move' });
  if (thinking !== key) return;
  await new Promise((resolve) => setTimeout(resolve, minimumThink - (Date.now() - started)));
  if (thinking !== key) return;
  thinking = null;
  if (result?.best) play(fromUci(result.best));
  else renderStatus();
}

function showEval(key, line) {
  if (key !== positionKey()) return;
  evaluation = line;
  renderEval();
}

function updateEval() {
  const key = positionKey();
  if (!settings.showEval) {
    engine.cancel('eval');
    evalKey = null;
  } else if (evalKey !== key && !game.result && !computerToMove()) {
    evalKey = key;
    engine.cancel('eval');
    const known = analysis.get(key);
    if (known) evaluation = known;
    if (!known || known.depth < evalSearch.depth) {
      engine.search({ moves: game.uciMoves, ...evalSearch, tag: 'eval', onInfo: (line) => showEval(key, line) })
        .then((result) => remember(key, result));
    }
  }
  renderEval();
}

async function showHint() {
  if (!hintAvailable()) return;
  const key = positionKey();
  hint = { key, pending: true };
  renderGame();
  engine.cancel('eval');
  const result = await engine.search({
    moves: game.uciMoves, ...hintSearch, tag: 'hint', onInfo: (line) => showEval(key, line)
  });
  if (hint?.key !== key) return;
  remember(key, result);
  hint = result?.best ? { key, ...fromUci(result.best), san: game.sanFor(result.best) } : { key, failed: true };
  renderGame();
}

async function startReview() {
  const moves = game.uciMoves;
  const sans = game.notation();
  const key = positionKey(moves);
  const final = game.result?.reason === 'timeout' ? null : game.result;
  const analysed = final ? moves.length : moves.length + 1;
  review = { key, done: 0, total: moves.length + 1 };
  renderReview();
  const expectations = [];
  const labels = [];
  const bests = [];
  for (let ply = 0; ply < analysed; ply++) {
    const prefixKey = positionKey(moves.slice(0, ply));
    if (!(analysis.get(prefixKey)?.depth >= reviewReuseDepth)) {
      const result = await engine.search({ moves: moves.slice(0, ply), ...reviewSearch, tag: 'review' });
      if (review?.key !== key) return;
      if (!result?.line) {
        review.error = true;
        renderReview();
        return;
      }
      remember(prefixKey, result);
    }
    const line = analysis.get(prefixKey);
    expectations.push(whiteExpectation(line));
    labels.push(formatEval(line));
    bests.push(line.best);
    review.done = ply + 1;
    renderReview();
  }
  if (final) {
    expectations.push(resultExpectation(final));
    labels.push(final.winner ? playerNames[final.winner] + ' won' : 'Draw');
    review.done = review.total;
  }
  if (review?.key !== key) return;
  if (positionKey() !== key) {
    review = null;
    return;
  }

  const stats = Object.fromEntries(['w', 'b'].map((color) => [color, { moves: 0, accuracy: 0, inaccuracy: 0, mistake: 0, blunder: 0 }]));
  review.moves = moves.map((uci, ply) => {
    const mover = ply % 2 ? 'b' : 'w';
    const own = (value) => mover === 'w' ? value : 1 - value;
    const { grade, accuracy } = gradeMove(own(expectations[ply]), own(expectations[ply + 1]));
    const best = grade && bests[ply] && bests[ply] !== uci ? game.sanFor(bests[ply], ply) : null;
    stats[mover].moves++;
    stats[mover].accuracy += accuracy;
    if (grade) stats[mover][grade]++;
    return { san: sans[ply], grade, best, before: labels[ply], after: labels[ply + 1] };
  });
  review.stats = stats;
  renderReview();
  renderMoves();
}

function showReviewDetail(ply) {
  const entry = review?.moves?.[ply];
  if (!entry) return;
  const number = Math.floor(ply / 2) + 1 + (ply % 2 ? '…' : '.');
  const grade = entry.grade ? ' is ' + (entry.grade === 'inaccuracy' ? 'an ' : 'a ') + entry.grade + '.' : '.';
  const best = entry.best ? ' Best was ' + entry.best + '.' : '';
  const detail = $('review-detail');
  detail.textContent = number + ' ' + entry.san + grade + best + ' Evaluation ' + entry.before + ' → ' + entry.after + '.';
  detail.hidden = false;
  for (const button of $('moves').querySelectorAll('.move')) {
    button.setAttribute('aria-pressed', String(button.dataset.ply === String(ply)));
  }
}

function clearSelection() {
  selected = null;
  candidates = [];
}

function commitGame() {
  if (game.flagged && promotionDialog.open) promotionDialog.close();
  clearSelection();
  if (hint && hint.key !== positionKey()) {
    engine.cancel('hint');
    hint = null;
  }
  save();
  renderGame();
  playComputer();
  updateEval();
}

function play(move) {
  if (game.play(move, Date.now())) commitGame();
}

function choosePromotion(moves) {
  const options = ['q', 'r', 'b', 'n'].map((type) => {
    const move = moves.find((candidate) => candidate.promotion === type);
    const button = document.createElement('button');
    button.type = 'button';
    const image = pieceImage();
    image.src = './pieces/' + game.turn + type + '.png';
    button.append(image, pieceNames[type]);
    button.addEventListener('click', () => {
      promotionDialog.close();
      play(move);
    });
    return button;
  });
  $('promotion-options').replaceChildren(...options);
  openDialog(promotionDialog, game.turn === seatColor('top') ? 'top' : 'bottom');
}

function selectSquare(square) {
  if (checkFlag() || !game.canPlay || computerToMove()) return;
  const matching = candidates.filter((move) => move.to === square);
  if (matching.length > 1) {
    choosePromotion(matching);
    return;
  }
  if (matching.length === 1) {
    play(matching[0]);
    return;
  }
  if (selected !== square && game.isCurrentPiece(square)) {
    selected = square;
    candidates = game.legalMoves(square);
  } else {
    clearSelection();
  }
  renderBoard();
}

board.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-square]');
  if (button) selectSquare(button.dataset.square);
});
board.addEventListener('focusin', (event) => {
  const index = squares.findIndex(({ button }) => button === event.target);
  if (index === -1) return;
  squares[keyboardIndex].button.tabIndex = -1;
  keyboardIndex = index;
  squares[index].button.tabIndex = 0;
});
board.addEventListener('keydown', (event) => {
  const row = Math.floor(keyboardIndex / 8);
  const column = keyboardIndex % 8;
  const neighbors = {
    ArrowDown: row < 7 ? 8 : 0,
    ArrowUp: row > 0 ? -8 : 0,
    ArrowLeft: column > 0 ? -1 : 0,
    ArrowRight: column < 7 ? 1 : 0
  };
  if (Object.hasOwn(neighbors, event.key)) {
    event.preventDefault();
    squares[keyboardIndex + neighbors[event.key]].button.focus();
  } else if (event.key === 'Escape') {
    clearSelection();
    renderBoard();
  }
});

function undoMove() {
  const now = Date.now();
  if (!game.undo(now)) return;
  if (game.computer && game.turn === game.computer.color && game.canUndo) game.undo(now);
  commitGame();
}

function redoMove() {
  const now = Date.now();
  if (!game.redo(now)) return;
  if (game.computer && game.turn === game.computer.color && game.canRedo) game.redo(now);
  commitGame();
}

function flipBoard() {
  game.flip();
  commitGame();
}

function togglePause() {
  if (game.togglePause(Date.now())) commitGame();
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) tickClock();
});

function showNewGame(position) {
  const { computer } = game;
  timeControl.value = game.mode;
  opponentSelect.value = computer ? 'computer' : '';
  if (computer) {
    colorSelect.value = computer.color === 'w' ? 'b' : 'w';
    levelSelect.value = String(computer.level);
  }
  $('computer-options').hidden = !opponentSelect.value;
  $('reset-note').hidden = !game.hasGame;
  $('timed-note').hidden = !timeControl.value;
  resetDialog.returnValue = 'cancel';
  openDialog(resetDialog, position);
}
opponentSelect.addEventListener('change', () => {
  $('computer-options').hidden = !opponentSelect.value;
});
timeControl.addEventListener('change', () => {
  $('timed-note').hidden = !timeControl.value;
});
resetDialog.addEventListener('close', () => {
  if (resetDialog.returnValue !== 'confirm') return;
  const human = colorSelect.value === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : colorSelect.value;
  const computer = opponentSelect.value ? { color: human === 'w' ? 'b' : 'w', level: Number(levelSelect.value) } : null;
  engine.cancel('move');
  engine.cancel('review');
  thinking = null;
  review = null;
  evaluation = null;
  game.start(timeControl.value, Date.now(), computer);
  commitGame();
});

function showMoves(position) {
  renderMoves();
  renderReview();
  openDialog(historyDialog, position);
  const content = $('history-content');
  content.scrollTop = content.scrollHeight;
}
evalToggle.addEventListener('change', () => {
  settings.showEval = evalToggle.checked;
  store(settingsKey, JSON.stringify(settings));
  updateEval();
});
reviewButton.addEventListener('click', startReview);
$('moves').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-ply]');
  if (button) showReviewDetail(Number(button.dataset.ply));
});

const standalone = matchMedia('(display-mode: standalone)');
function updateInstall() {
  const installed = standalone.matches || window.navigator.standalone === true;
  for (const seat of seats) seat.controls.install.hidden = installed;
}
standalone.addEventListener('change', updateInstall);
updateInstall();
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener('appinstalled', () => {
  installPrompt = undefined;
  for (const seat of seats) seat.controls.install.hidden = true;
});
function showInstallHelp(position) {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('install-text').textContent = ios
    ? 'Open this page in Safari. Tap Share, choose Add to Home Screen, then tap Add. Open PWA Chess from your Home Screen once while online.'
    : 'Open your browser menu and choose Install app or Add to Home screen. Open the installed app once while online.';
  openDialog(installDialog, position);
}

async function installApp(position) {
  const prompt = installPrompt;
  if (!prompt) {
    showInstallHelp(position);
    return;
  }
  installPrompt = undefined;
  try {
    await prompt.prompt();
  } catch {
    showInstallHelp(position);
  }
}

function fitBoard() {
  const styles = window.getComputedStyle(app);
  const edge = Number.parseFloat(styles.getPropertyValue('--edge-gap'));
  const minSideBoard = Number.parseFloat(styles.getPropertyValue('--side-board-min')) || 0;
  const gap = Number.parseFloat(styles.getPropertyValue('--seat-gap'));
  const seatHeight = Number.parseFloat(styles.getPropertyValue('--seat-height'));
  const railWidth = Number.parseFloat(styles.getPropertyValue('--rail-min'));
  const width = window.innerWidth - (Number.parseFloat(styles.paddingLeft) || edge) - (Number.parseFloat(styles.paddingRight) || edge);
  const height = window.innerHeight - (Number.parseFloat(styles.paddingTop) || edge) - (Number.parseFloat(styles.paddingBottom) || edge);
  const boardBetweenSeats = Math.min(width, height - 2 * (seatHeight + gap));
  const boardBesideSeats = Math.min(height, width - 2 * (railWidth + gap));
  const fitsSideSeats = boardBesideSeats >= minSideBoard && boardBesideSeats > boardBetweenSeats;
  app.toggleAttribute('data-side-seats', window.innerWidth > window.innerHeight && fitsSideSeats);
}

window.addEventListener('resize', fitBoard);
fitBoard();
if (!checkFlag()) commitGame();
if ('serviceWorker' in navigator) {
  const workers = navigator.serviceWorker;
  function checkOffline() {
    for (const seat of seats) seat.offline.hidden = true;
    workers.controller?.postMessage('pocket-chess:check-offline');
  }
  workers.addEventListener('message', (event) => {
    if (event.source === workers.controller && event.data === 'pocket-chess:offline-ready') {
      for (const seat of seats) seat.offline.hidden = false;
    }
  });
  workers.addEventListener('controllerchange', checkOffline);
  checkOffline();
  workers.register('./sw.js', { updateViaCache: 'none' }).catch(() => {});
}
