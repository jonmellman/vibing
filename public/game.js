'use strict';

// ─── roundRect polyfill (iOS < 15.4, old Android) ────────────────────────────
if (!CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
    const rad = typeof r === 'number' ? r : (Array.isArray(r) ? r[0] : 0);
    this.beginPath();
    this.moveTo(x + rad, y);
    this.lineTo(x + w - rad, y);
    this.quadraticCurveTo(x + w, y, x + w, y + rad);
    this.lineTo(x + w, y + h - rad);
    this.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    this.lineTo(x + rad, y + h);
    this.quadraticCurveTo(x, y + h, x, y + h - rad);
    this.lineTo(x, y + rad);
    this.quadraticCurveTo(x, y, x + rad, y);
    this.closePath();
    return this;
  };
}

// ─── Constants (must match server) ───────────────────────────────────────────
const WORLD_W = 800;
const WORLD_H = 600;
const P_W = 28;
const P_H = 40;

// ─── Shared state ────────────────────────────────────────────────────────────
const socket    = io();
let myId        = null;
let roomCode    = null;
let isHost      = false;
let platforms   = [];

// Server state interpolation
let curState    = { players: [], t: 0 };
let prevState   = { players: [], t: 0 };

// Landing detection (for particles)
const onGroundPrev = {};

// Particles
const particles = [];

// Input
const keys = { left: false, right: false, jump: false };

// ─── DOM refs ────────────────────────────────────────────────────────────────
const ui              = document.getElementById('ui');
const welcomeScreen   = document.getElementById('welcome-screen');
const lobbyScreen     = document.getElementById('lobby-screen');
const gameWrap        = document.getElementById('game-wrap');
const hudEl           = document.getElementById('hud');
const controlsEl      = document.getElementById('controls');

const nameInput       = document.getElementById('name-input');
const codeInput       = document.getElementById('code-input');
const createBtn       = document.getElementById('create-btn');
const joinBtn         = document.getElementById('join-btn');
const startBtn        = document.getElementById('start-btn');
const errorMsg        = document.getElementById('error-msg');
const playerListEl    = document.getElementById('player-list');
const roomCodeText    = document.getElementById('room-code-text');
const waitingMsg      = document.getElementById('waiting-msg');
const hudCode         = document.getElementById('hud-code');

const canvas          = document.getElementById('game-canvas');
const ctx             = canvas.getContext('2d');

// ─── Static stars ────────────────────────────────────────────────────────────
const stars = Array.from({ length: 90 }, () => ({
  x: Math.random() * WORLD_W,
  y: Math.random() * WORLD_H * 0.85,
  r: Math.random() * 1.4 + 0.3,
  a: Math.random() * 0.6 + 0.2,
}));

// ─── Canvas resize ───────────────────────────────────────────────────────────
function resizeCanvas() {
  const aspect = WORLD_W / WORLD_H;
  const winW   = window.innerWidth;
  const winH   = window.innerHeight;

  let w, h;
  if (winW / winH > aspect) { h = winH; w = h * aspect; }
  else                      { w = winW; h = w / aspect; }

  canvas.width         = WORLD_W;
  canvas.height        = WORLD_H;
  canvas.style.width   = `${w}px`;
  canvas.style.height  = `${h}px`;
}
window.addEventListener('resize', resizeCanvas);

// ─── Screen transitions ───────────────────────────────────────────────────────
function showLobby(code, amHost) {
  roomCode = code;
  isHost   = amHost;
  welcomeScreen.style.display = 'none';
  lobbyScreen.style.display   = '';
  roomCodeText.textContent    = code;
  hudCode.textContent         = code;
  startBtn.style.display      = amHost ? '' : 'none';
  waitingMsg.style.display    = amHost ? 'none' : '';
}

function showGame() {
  ui.style.display       = 'none';
  gameWrap.style.display = 'flex';
  hudEl.style.display    = '';

  // Show on-screen controls only on touch-first devices
  if (navigator.maxTouchPoints > 0 || window.matchMedia('(hover: none)').matches) {
    controlsEl.style.display = '';
  }

  resizeCanvas();
  requestAnimationFrame(gameLoop);
}

// ─── Lobby rendering ─────────────────────────────────────────────────────────
function esc(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

function renderLobby(players, host) {
  playerListEl.innerHTML = players.map(p => `
    <div class="player-item">
      <div class="player-dot" style="background:${esc(p.color)}"></div>
      <div class="player-name">${esc(p.name)}</div>
      ${p.id === host   ? '<span class="badge badge-host">Host</span>' : ''}
      ${p.id === myId   ? '<span class="badge badge-you">You</span>'   : ''}
    </div>`).join('');
}

// ─── Socket events ───────────────────────────────────────────────────────────
socket.on('created', ({ code, myId: id, platforms: plats }) => {
  myId      = id;
  platforms = plats;
  showLobby(code, true);
});

socket.on('joined', ({ code, myId: id, platforms: plats }) => {
  myId      = id;
  platforms = plats;
  showLobby(code, false);
});

socket.on('lobby', ({ players, host }) => {
  isHost = (host === myId);
  renderLobby(players, host);
  startBtn.style.display = isHost ? '' : 'none';
  waitingMsg.style.display = isHost ? 'none' : '';
});

socket.on('go', () => { showGame(); });

socket.on('state', (data) => {
  // Detect landings for particles
  for (const p of data.players) {
    const wasOnGround = onGroundPrev[p.id];
    if (!wasOnGround && p.onGround) spawnLandingDust(p);
    onGroundPrev[p.id] = p.onGround;
  }

  prevState = curState;
  curState  = data;
});

socket.on('playerLeft', (id) => {
  curState.players  = curState.players.filter(p => p.id !== id);
  prevState.players = prevState.players.filter(p => p.id !== id);
  delete onGroundPrev[id];
});

socket.on('err', (msg) => {
  errorMsg.textContent = msg;
  setTimeout(() => { errorMsg.textContent = ''; }, 3000);
});

// ─── Particles ───────────────────────────────────────────────────────────────
function spawnLandingDust(p) {
  for (let i = 0; i < 6; i++) {
    particles.push({
      x:    p.x + P_W / 2 + (Math.random() - 0.5) * P_W * 0.8,
      y:    p.y + P_H,
      vx:   (Math.random() - 0.5) * 2.5,
      vy:  -Math.random() * 2.5 - 0.5,
      life: 1,
      col:  p.color,
    });
  }
}

function updateParticles() {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x  += p.vx;
    p.y  += p.vy;
    p.vy += 0.12;
    p.life -= 0.045;
    if (p.life <= 0) particles.splice(i, 1);
  }
}

function drawParticles() {
  for (const p of particles) {
    ctx.globalAlpha = p.life * 0.7;
    ctx.fillStyle   = p.col;
    ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
  }
  ctx.globalAlpha = 1;
}

// ─── Input ───────────────────────────────────────────────────────────────────
let inputDirty = false;

function sendInput() {
  socket.emit('input', { left: keys.left, right: keys.right, jump: keys.jump });
  inputDirty = false;
}

document.addEventListener('keydown', (e) => {
  switch (e.code) {
    case 'ArrowLeft':  case 'KeyA': if (!keys.left)  { keys.left  = true;  inputDirty = true; } break;
    case 'ArrowRight': case 'KeyD': if (!keys.right) { keys.right = true;  inputDirty = true; } break;
    case 'ArrowUp': case 'KeyW': case 'Space':
      if (!keys.jump) { keys.jump = true; inputDirty = true; e.preventDefault(); } break;
  }
});

document.addEventListener('keyup', (e) => {
  switch (e.code) {
    case 'ArrowLeft':  case 'KeyA': keys.left  = false; inputDirty = true; break;
    case 'ArrowRight': case 'KeyD': keys.right = false; inputDirty = true; break;
    case 'ArrowUp': case 'KeyW': case 'Space': keys.jump = false; inputDirty = true; break;
  }
});

// Flush dirty input each frame
function flushInput() {
  if (inputDirty) sendInput();
}

// ─── Mobile touch controls ───────────────────────────────────────────────────
function bindCtrl(id, key) {
  const el = document.getElementById(id);
  el.addEventListener('touchstart', (e) => {
    e.preventDefault();
    keys[key] = true;
    el.classList.add('pressed');
    sendInput();
  }, { passive: false });
  el.addEventListener('touchend', (e) => {
    e.preventDefault();
    keys[key] = false;
    el.classList.remove('pressed');
    sendInput();
  }, { passive: false });
  el.addEventListener('touchcancel', (e) => {
    e.preventDefault();
    keys[key] = false;
    el.classList.remove('pressed');
    sendInput();
  }, { passive: false });
}

bindCtrl('btn-left',  'left');
bindCtrl('btn-right', 'right');
bindCtrl('btn-jump',  'jump');

// ─── Lobby button actions ────────────────────────────────────────────────────
function getName() { return nameInput.value.trim() || 'Player'; }

createBtn.addEventListener('click', () => { socket.emit('create', { name: getName() }); });

joinBtn.addEventListener('click', () => {
  const code = codeInput.value.trim().toUpperCase();
  if (code.length !== 4) { errorMsg.textContent = 'Enter a 4-letter code'; return; }
  socket.emit('join', { name: getName(), code });
});

codeInput.addEventListener('input', () => { codeInput.value = codeInput.value.toUpperCase(); });

nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') createBtn.click(); });
codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinBtn.click(); });

startBtn.addEventListener('click', () => { socket.emit('start'); });

roomCodeText.addEventListener('click', () => {
  navigator.clipboard?.writeText(roomCode).then(() => {
    roomCodeText.textContent = 'COPIED!';
    setTimeout(() => { roomCodeText.textContent = roomCode; }, 1500);
  });
});

// ─── Interpolation ───────────────────────────────────────────────────────────
function lerp(a, b, t) { return a + (b - a) * t; }

function getInterpolated() {
  if (!prevState.t || !curState.t || prevState.t === curState.t) return curState.players;

  const delta = curState.t - prevState.t;           // ms between two server ticks
  const alpha = Math.min((Date.now() - curState.t) / delta + 1, 1.5);

  return curState.players.map(p => {
    const prev = prevState.players.find(pp => pp.id === p.id);
    if (!prev) return p;
    return { ...p, x: lerp(prev.x, p.x, alpha), y: lerp(prev.y, p.y, alpha) };
  });
}

// ─── Drawing helpers ─────────────────────────────────────────────────────────
function drawBackground() {
  const grad = ctx.createLinearGradient(0, 0, 0, WORLD_H);
  grad.addColorStop(0, '#080818');
  grad.addColorStop(1, '#14143a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);

  // Stars
  for (const s of stars) {
    ctx.globalAlpha = s.a;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawPlatforms() {
  platforms.forEach((p, i) => {
    const isGround = i === 0;

    // Drop shadow
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(p.x + 4, p.y + 6, p.w, p.h);

    // Body
    ctx.fillStyle = isGround ? '#1e4d2b' : '#1e3a5f';
    ctx.fillRect(p.x, p.y, p.w, p.h);

    // Top highlight strip
    ctx.fillStyle = isGround ? '#3a8f4f' : '#3a6faf';
    ctx.fillRect(p.x, p.y, p.w, 5);

    // Side shading
    ctx.fillStyle = isGround ? '#143320' : '#122840';
    ctx.fillRect(p.x, p.y + 5, 3, p.h - 5);
    ctx.fillRect(p.x + p.w - 3, p.y + 5, 3, p.h - 5);
  });
}

function drawPlayer(p) {
  const { x, y, color, name, id, vy, facing } = p;
  const isMe = id === myId;

  // Squash / stretch based on vertical velocity
  const stretch  = vy < -4 ? 1.15 : vy > 6 ? 0.88 : 1.0;
  const squash   = 1 / stretch;
  const drawH    = P_H * stretch;
  const drawW    = P_W * squash;
  const drawX    = x + (P_W - drawW) / 2;
  const drawY    = y + P_H - drawH;   // anchor to feet

  // Shadow ellipse
  ctx.fillStyle   = 'rgba(0,0,0,0.25)';
  ctx.beginPath();
  ctx.ellipse(x + P_W / 2, y + P_H + 3, P_W * 0.4, 5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Body
  ctx.fillStyle = color;
  ctx.roundRect(drawX, drawY, drawW, drawH, 6);
  ctx.fill();

  // Body sheen
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.roundRect(drawX + 3, drawY + 3, drawW - 6, drawH * 0.38, [6, 6, 0, 0]);
  ctx.fill();

  // Eyes
  const eyeBaseX = x + P_W / 2;
  const eyeBaseY = drawY + drawH * 0.32;
  const eyeShift = facing > 0 ? 2 : -2;
  const pupilDir = facing > 0 ? 1.5 : -1.5;

  [eyeBaseX - 6 + eyeShift, eyeBaseX + 6 + eyeShift].forEach(ex => {
    // White
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(ex, eyeBaseY, 4.5, 0, Math.PI * 2);
    ctx.fill();
    // Pupil
    ctx.fillStyle = '#1a1a2e';
    ctx.beginPath();
    ctx.arc(ex + pupilDir, eyeBaseY + 1, 2.2, 0, Math.PI * 2);
    ctx.fill();
  });

  // Name label
  ctx.font = `bold 11px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  const tw       = ctx.measureText(name).width;
  const lx       = x + P_W / 2;
  const ly       = drawY - 6;
  const lw       = tw + 12;
  const lh       = 16;

  ctx.fillStyle  = isMe ? 'rgba(77,150,255,0.85)' : 'rgba(0,0,0,0.65)';
  ctx.roundRect(lx - lw / 2, ly - lh, lw, lh, 4);
  ctx.fill();

  ctx.fillStyle  = '#fff';
  ctx.fillText(name, lx, ly - 3);
}

// ─── Game loop ───────────────────────────────────────────────────────────────
function gameLoop() {
  requestAnimationFrame(gameLoop);

  flushInput();
  updateParticles();
  draw();
}

function draw() {
  drawBackground();
  drawPlatforms();
  drawParticles();

  const players = getInterpolated();
  // Draw other players first, then self on top
  for (const p of players) { if (p.id !== myId) drawPlayer(p); }
  for (const p of players) { if (p.id === myId) drawPlayer(p); }

  // "Waiting for players" hint when alone
  if (players.length === 1 && players[0]?.id === myId) {
    ctx.font       = 'bold 14px system-ui, sans-serif';
    ctx.textAlign  = 'center';
    ctx.fillStyle  = 'rgba(255,255,255,0.25)';
    ctx.fillText('Waiting for friends to join...', WORLD_W / 2, 50);
  }
}
