import { Game } from './game.mjs';

const $ = (id) => document.getElementById(id);
const app = document.querySelector('.app');
const board = $('board');

// Cancel WebKit's native pinch gestures within the play surface.
for (const type of ['gesturestart', 'gesturechange']) {
  app.addEventListener(type, (event) => event.preventDefault(), { passive: false });
}

const storageKey = 'pocket-chess.game.v1';
const pieceNames = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' };
const playerNames = { w: 'White', b: 'Black' };
const drawReasons = {
  stalemate: 'Stalemate',
  material: 'Insufficient material',
  repetition: 'Threefold repetition',
  'fifty-move': 'Fifty-move rule'
};
const timeControl = $('time-control');
const promotionDialog = $('promotion');
const resetDialog = $('reset');
const historyDialog = $('history');
const installDialog = $('install-help');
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
  controls.new.addEventListener('click', () => showNewGame(position));
  controls.install.addEventListener('click', () => installApp(position));
  return {
    position, card, pause, controls,
    name: card.querySelector('.seat-name'),
    status: card.querySelector('.seat-status'),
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

let saved;
try {
  saved = JSON.parse(localStorage.getItem(storageKey));
} catch {
  saved = null;
}
const modes = [...timeControl.options].map((option) => option.value).filter(Boolean);
const game = new Game(modes, saved);

function save() {
  try {
    localStorage.setItem(storageKey, game.serialize());
  } catch {
    return;
  }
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

function renderSeats(title, detail, checked) {
  const { turn, mode, result, running, canUndo, canRedo } = game;
  const paused = Boolean(mode && !result && !running);
  const pauseLabel = paused ? 'Resume clocks' : 'Pause clocks';
  for (const seat of seats) {
    const color = seatColor(seat.position);
    const player = playerNames[color];
    seat.card.dataset.color = color;
    seat.card.setAttribute('aria-label', player + ' seat');
    seat.card.classList.toggle('to-move', !result && !paused && color === turn);
    seat.name.textContent = player;
    seat.status.textContent = result ? title + ' · ' + detail
      : paused ? detail
      : color === turn ? (checked ? 'In check' : 'Your move')
      : title;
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
    button.classList.toggle('last', lastMove?.from === square || lastMove?.to === square);
    const pressed = selected === square;
    button.classList.toggle('selected', pressed);
    button.classList.toggle('target', Boolean(target));
    button.classList.toggle('capture', capture);
    button.classList.toggle('checked', checked && piece?.type === 'k' && piece.color === turn);
    if (button.getAttribute('aria-pressed') !== String(pressed)) button.setAttribute('aria-pressed', String(pressed));
    const name = piece ? playerNames[piece.color] + ' ' + pieceNames[piece.type] : 'empty';
    const hint = capture ? ', legal capture' : target ? ', legal move' : '';
    const label = square + ', ' + name + hint;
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
  const { turn, mode, running, checked, result, moveCount } = game;
  const player = playerNames[turn];
  let title = player + ' to move';
  let detail = moveCount ? 'Move ' + (Math.floor(moveCount / 2) + 1) : 'Local two-player';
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

function renderMoves() {
  const moves = game.notation();
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < moves.length; i += 2) {
    const row = document.createElement('li');
    const number = document.createElement('span');
    number.className = 'move-number';
    number.textContent = (i / 2 + 1) + '.';
    const white = document.createElement('span');
    white.textContent = moves[i];
    const black = document.createElement('span');
    black.textContent = moves[i + 1] ?? '';
    row.append(number, white, black);
    fragment.append(row);
  }
  $('moves').replaceChildren(fragment);
  $('no-moves').hidden = moves.length > 0;
}

function renderGame() {
  renderStatus();
  renderBoard();
  renderClocks();
  if (game.running) {
    clockTimer ??= setInterval(tickClock, 100);
  } else {
    clearInterval(clockTimer);
    clockTimer = undefined;
  }
}

function clearSelection() {
  selected = null;
  candidates = [];
}

function commitGame() {
  if (game.flagged && promotionDialog.open) promotionDialog.close();
  clearSelection();
  save();
  renderGame();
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
  if (checkFlag() || !game.canPlay) return;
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
  if (game.undo(Date.now())) commitGame();
}

function redoMove() {
  if (game.redo(Date.now())) commitGame();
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
  timeControl.value = game.mode;
  $('reset-note').hidden = !game.hasGame;
  $('timed-note').hidden = !timeControl.value;
  resetDialog.returnValue = 'cancel';
  openDialog(resetDialog, position);
}
timeControl.addEventListener('change', () => {
  $('timed-note').hidden = !timeControl.value;
});
resetDialog.addEventListener('close', () => {
  if (resetDialog.returnValue !== 'confirm') return;
  game.start(timeControl.value, Date.now());
  commitGame();
});

function showMoves(position) {
  renderMoves();
  openDialog(historyDialog, position);
  const content = $('history-content');
  content.scrollTop = content.scrollHeight;
}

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
if (!checkFlag()) renderGame();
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
