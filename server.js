'use strict';

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ─── Game Constants ───────────────────────────────────────────────────────────
const TICK_RATE = 20;       // server ticks per second
const WORLD_W   = 800;
const WORLD_H   = 600;
const GRAVITY   = 0.55;
const JUMP_FORCE = -13.5;
const MOVE_SPEED = 5;
const P_W = 28;
const P_H = 40;

// Level layout – shared with client
const PLATFORMS = [
  { x: 0,   y: 552, w: 800, h: 48 }, // ground
  { x: 80,  y: 430, w: 180, h: 18 },
  { x: 550, y: 430, w: 180, h: 18 },
  { x: 320, y: 358, w: 160, h: 18 },
  { x: 150, y: 272, w: 140, h: 18 },
  { x: 510, y: 272, w: 140, h: 18 },
  { x: 330, y: 188, w: 140, h: 18 },
  { x: 362, y: 108, w:  76, h: 18 }, // top platform
];

const PLAYER_COLORS = [
  '#FF6B6B', '#4ECDC4', '#FFE66D',
  '#A8E6CF', '#FF8B94', '#B19CD9',
];

// ─── State ───────────────────────────────────────────────────────────────────
const rooms = new Map(); // code → room

// ─── Helpers ─────────────────────────────────────────────────────────────────
function genCode() {
  let code;
  do { code = Math.random().toString(36).substring(2, 6).toUpperCase(); }
  while (rooms.has(code));
  return code;
}

function createPlayer(id, name, colorIdx) {
  return {
    id, name,
    color: PLAYER_COLORS[colorIdx % PLAYER_COLORS.length],
    x: 60 + Math.random() * 680,
    y: 500,
    vx: 0, vy: 0,
    onGround: false,
    facing: 1,
    input: { left: false, right: false, jump: false },
    prevJump: false,
  };
}

// ─── Physics ─────────────────────────────────────────────────────────────────
function tickPlayer(p) {
  const { input } = p;

  // Horizontal movement
  if (input.left)       { p.vx = -MOVE_SPEED; p.facing = -1; }
  else if (input.right) { p.vx =  MOVE_SPEED; p.facing =  1; }
  else                  { p.vx *= 0.72; } // friction

  // Jump – trigger only on fresh press while grounded
  if (input.jump && p.onGround && !p.prevJump) {
    p.vy = JUMP_FORCE;
  }
  p.prevJump = input.jump;

  // Gravity + terminal velocity
  p.vy = Math.min(p.vy + GRAVITY, 20);

  // Integrate
  p.x += p.vx;
  p.y += p.vy;

  // Horizontal world bounds
  p.x = Math.max(0, Math.min(p.x, WORLD_W - P_W));

  // Platform collision (simple top-only)
  p.onGround = false;
  for (const plat of PLATFORMS) {
    const prevBottom = p.y + P_H - p.vy;
    if (
      p.x + P_W > plat.x &&
      p.x       < plat.x + plat.w &&
      p.vy >= 0 &&
      prevBottom <= plat.y + 2 &&
      p.y  + P_H >= plat.y
    ) {
      p.y = plat.y - P_H;
      p.vy = 0;
      p.onGround = true;
    }
  }

  // Respawn if fell off world
  if (p.y > WORLD_H + 120) {
    p.x = 60 + Math.random() * 680;
    p.y = 80;
    p.vx = 0;
    p.vy = 0;
  }
}

function tickRoom(code) {
  const room = rooms.get(code);
  if (!room?.started) return;

  for (const p of Object.values(room.players)) {
    tickPlayer(p);
  }

  io.to(code).emit('state', {
    t: Date.now(),
    players: Object.values(room.players).map(p => ({
      id: p.id, name: p.name, color: p.color,
      x: p.x, y: p.y,
      vx: p.vx, vy: p.vy,
      onGround: p.onGround,
      facing: p.facing,
    })),
  });
}

// ─── Lobby helpers ────────────────────────────────────────────────────────────
function lobbyPayload(room) {
  return {
    players: Object.values(room.players).map(p => ({
      id: p.id, name: p.name, color: p.color,
    })),
    host: room.host,
  };
}

// ─── Socket.io ────────────────────────────────────────────────────────────────
io.on('connection', (socket) => {

  socket.on('create', ({ name }) => {
    const code   = genCode();
    const room   = { code, host: socket.id, players: {}, started: false, interval: null };
    rooms.set(code, room);

    const player = createPlayer(socket.id, name || 'Player', 0);
    room.players[socket.id] = player;

    socket.join(code);
    socket.data.room = code;

    socket.emit('created', { code, myId: socket.id, platforms: PLATFORMS });
    io.to(code).emit('lobby', lobbyPayload(room));
  });

  socket.on('join', ({ name, code }) => {
    const c    = (code || '').toUpperCase().trim();
    const room = rooms.get(c);
    if (!room)                                        return socket.emit('err', 'Room not found');
    if (room.started)                                 return socket.emit('err', 'Game already started');
    if (Object.keys(room.players).length >= 6)        return socket.emit('err', 'Room is full (max 6)');

    const colorIdx = Object.keys(room.players).length;
    const player   = createPlayer(socket.id, name || 'Player', colorIdx);
    room.players[socket.id] = player;

    socket.join(c);
    socket.data.room = c;

    socket.emit('joined', { code: c, myId: socket.id, platforms: PLATFORMS });
    io.to(c).emit('lobby', lobbyPayload(room));
  });

  socket.on('start', () => {
    const code = socket.data.room;
    const room = rooms.get(code);
    if (!room || room.host !== socket.id || room.started) return;

    room.started = true;
    io.to(code).emit('go');
    room.interval = setInterval(() => tickRoom(code), 1000 / TICK_RATE);
  });

  socket.on('input', (input) => {
    const room = rooms.get(socket.data.room);
    if (!room?.started) return;
    const player = room.players[socket.id];
    if (!player) return;
    player.input = {
      left:  !!input.left,
      right: !!input.right,
      jump:  !!input.jump,
    };
  });

  socket.on('disconnect', () => {
    const code = socket.data.room;
    const room = rooms.get(code);
    if (!room) return;

    delete room.players[socket.id];
    io.to(code).emit('playerLeft', socket.id);

    if (Object.keys(room.players).length === 0) {
      clearInterval(room.interval);
      rooms.delete(code);
    } else {
      if (room.host === socket.id) {
        room.host = Object.keys(room.players)[0];
      }
      if (!room.started) {
        io.to(code).emit('lobby', lobbyPayload(room));
      }
    }
  });
});

// ─── Start ───────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Game server running → http://localhost:${PORT}`);
});
