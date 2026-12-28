// server.js - rooms, computer players, online matchmaking, timers.
// The server is the single source of truth (nobody can cheat from the browser).
const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");
const G = require("./game");

const app = express();
const PUBLIC_DIR = path.join(__dirname, "public");
app.use(express.static(PUBLIC_DIR));
app.get("/", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "index.html"), err => {
  if (err) res.status(500).send("index.html not found. Put it inside a folder named 'public' next to server.js: " + PUBLIC_DIR);
}));
const server = http.createServer(app);
const io = new Server(server);

const SPEED = Number(process.env.BOT_SPEED) || 1;   // >1 makes computers faster (for testing)
const CALL_WINDOW = 10000;      // ms others get to press "Me too" after the first Set
const passDelay = room => (800 + room.players.length * 150) / SPEED;   // time the "passing" animation takes
const PUBLIC_MAX = 6;           // players in an online match
const PUBLIC_WAIT = 15000;      // countdown once 3 players are waiting
const PUBLIC_NEXT = 12000;      // pause between rounds in online matches
const BOT_NAMES = ["Robo","Pixel","Byte","Chip","Nova","Zed","Echo","Bolt","Luna","Rex","Orbit","Sparky"];

const rooms = {};
let botSeq = 0;
const rand = (a, b) => (a + Math.random() * (b - a)) / SPEED;

function makeCode() {
  let c;
  do { c = Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ"[Math.floor(Math.random() * 24)]).join(""); }
  while (rooms[c]);
  return c;
}

const ids = room => room.players.map(p => p.id);
const humans = room => room.players.filter(p => !p.bot);
const nameOf = (room, id) => (room.players.find(p => p.id === id) || {}).name || "?";
const cleanName = n => String(n || "").trim().slice(0, 16);

// ---- timers: everything is tracked so it can be cancelled when a round ends / room closes
function track(room, t) { room.timers.push(t); return t; }
function clearTimers(room) { room.timers.forEach(clearTimeout); room.timers = []; room.passing = false; room.deadline = null; room.startAt = null; room.nextAt = null; }
function later(room, ms, fn) {                       // runs only if the same round is still going
  const tok = room.roundNo;
  return track(room, setTimeout(() => { if (rooms[room.code] === room && room.roundNo === tok && room.round) fn(); }, ms));
}

// ---- what one player is allowed to see (only their own hand!)
function view(room, pid) {
  const r = room.round;
  const live = r && (room.phase === "playing" || room.phase === "calling");
  const v = {
    code: room.code, phase: room.phase, host: room.host, you: pid, public: room.public,
    category: room.roundCategory || room.category, roundNo: room.roundNo, notice: room.notice,
    categories: Object.keys(G.CATEGORIES),
    players: room.players.map(p => ({
      id: p.id, name: p.name, bot: !!p.bot, total: room.totals[p.id] || 0,
      picked: !!live && r.picks[p.id] !== undefined,
      called: !!live && r.callOrder.includes(p.id),
    })),
  };
  if (live) {
    v.hand = r.hands[pid];
    v.passRounds = r.passRounds;
    v.passing = !!room.passing;
    v.callOrder = r.callOrder.map(id => nameOf(room, id));
    if (room.deadline) v.msLeft = Math.max(0, room.deadline - Date.now());
  }
  if (room.startAt && room.phase === "lobby") v.startMs = Math.max(0, room.startAt - Date.now());
  if (room.nextAt && room.phase === "roundEnd") v.nextMs = Math.max(0, room.nextAt - Date.now());
  if (room.phase === "roundEnd") v.result = room.result;
  if (room.phase === "ended")
    v.final = G.finalRanking(room.players.map(p => ({ id: p.id, name: p.name, total: room.totals[p.id] || 0 })));
  return v;
}

function broadcast(room) {
  humans(room).forEach(p => io.to(p.id).emit("state", view(room, p.id)));
}

// ---- rounds
function begin(room) {                                // start a new round and wake the computers
  clearTimers(room);
  room.roundCategory = room.category === "random"
    ? Object.keys(G.CATEGORIES)[Math.floor(Math.random() * Object.keys(G.CATEGORIES).length)]
    : room.category;
  room.round = G.newRound(ids(room), room.roundCategory);
  room.roundNo++;
  room.phase = "playing";
  room.result = null;
  room.notice = "";
  broadcast(room);
  scheduleBots(room);
}

function finishRound(room) {
  clearTimers(room);
  const r = room.round;
  const scores = G.scoreRound(r, ids(room));
  room.players.forEach(p => { room.totals[p.id] = (room.totals[p.id] || 0) + scores[p.id]; });
  room.result = room.players
    .map(p => ({ name: p.name, bot: !!p.bot, gain: scores[p.id], hand: r.hands[p.id], called: r.callOrder.includes(p.id) }))
    .sort((a, b) => b.gain - a.gain);
  room.phase = "roundEnd";
  if (room.public) scheduleAutoNext(room, PUBLIC_NEXT);
  broadcast(room);
}

function scheduleAutoNext(room, ms) {                 // online matches continue by themselves
  room.nextAt = Date.now() + ms;
  track(room, setTimeout(() => {
    if (rooms[room.code] !== room || room.phase !== "roundEnd") return;
    if (room.players.length >= 3) begin(room); else { scheduleAutoNext(room, 5000); broadcast(room); }
  }, ms));
}

// ---- computer players
function scheduleBots(room) {
  room.players.filter(p => p.bot && room.round.picks[p.id] === undefined).forEach(p => {
    later(room, rand(700, 2000), () => {
      if (room.phase === "playing" && room.round.picks[p.id] === undefined)
        doPick(room, p.id, G.botChoice(room.round.hands[p.id]));
    });
  });
}

function scheduleBotsMeToo(room) {
  room.players.filter(p => p.bot).forEach(p =>
    later(room, rand(1200, 8000), () => { if (room.phase === "calling") doCall(room, p.id); }));
}

// ---- actions (same code path for humans and computers)
function doPick(room, id, index) {
  if (room.phase !== "playing" || room.passing) return false;
  if (!G.pickCard(room.round, ids(room), id, index)) return false;
  if (G.allPicked(room.round, ids(room))) {           // everyone chose: show the cards travelling, then deliver
    room.passing = true;
    broadcast(room);
    later(room, passDelay(room), () => {
      room.passing = false;
      G.applyPass(room.round, ids(room));
      broadcast(room);
      room.players.filter(p => p.bot && G.isSet(room.round.hands[p.id])).forEach(p =>
        later(room, rand(600, 1800), () => { if (room.phase === "playing") doCall(room, p.id); }));
      scheduleBots(room);
    });
  } else broadcast(room);
  return true;
}

function doCall(room, id) {
  if (!room.round || room.passing || !(room.phase === "playing" || room.phase === "calling")) return { ok: false };
  const res = G.callSet(room.round, id);
  if (!res.ok) return res;
  if (room.phase === "playing") {                     // first caller opens the "me too" window
    room.phase = "calling";
    room.deadline = Date.now() + CALL_WINDOW;
    track(room, setTimeout(() => { if (rooms[room.code] === room && room.phase === "calling") finishRound(room); }, CALL_WINDOW));
    scheduleBotsMeToo(room);
  }
  if (room.round.callOrder.length === room.players.length) finishRound(room);
  else broadcast(room);
  return res;
}

function addBot(room) {
  const used = new Set(room.players.map(p => p.name));
  const name = BOT_NAMES.find(n => !used.has(n)) || "Bot" + botSeq;
  room.players.push({ id: "bot-" + (++botSeq), name, bot: true });
}

function newRoom(socket, name, isPublic) {
  const code = makeCode();
  const room = rooms[code] = {
    code, host: socket.id, players: [{ id: socket.id, name }], totals: {}, public: !!isPublic,
    category: "random", roundCategory: null, phase: "lobby", roundNo: 0, round: null, result: null,
    deadline: null, startAt: null, nextAt: null, timers: [], passing: false, notice: "",
  };
  socket.join(code); socket.roomCode = code;
  return room;
}

// Online matches: the 3rd player starts a 15 s countdown; a full room (6) starts at once.
function maybeStartPublic(room) {
  if (!room.public || room.phase !== "lobby") return;
  if (room.players.length >= PUBLIC_MAX) return begin(room);
  if (room.players.length >= 3 && !room.startAt) {
    room.startAt = Date.now() + PUBLIC_WAIT;
    track(room, setTimeout(() => {
      room.startAt = null;
      if (rooms[room.code] === room && room.phase === "lobby" && room.players.length >= 3) begin(room);
      else if (rooms[room.code] === room) broadcast(room);
    }, PUBLIC_WAIT));
  }
}

io.on("connection", socket => {
  const getRoom = () => rooms[socket.roomCode];
  const isHost = room => room && room.host === socket.id;

  function removePlayer() {
    const room = getRoom();
    if (!room) return;
    socket.leave(room.code); socket.roomCode = null;
    room.players = room.players.filter(p => p.id !== socket.id);
    delete room.totals[socket.id];
    if (humans(room).length === 0) { clearTimers(room); delete rooms[room.code]; return; }
    if (room.host === socket.id) room.host = humans(room)[0].id;
    if (room.phase === "playing" || room.phase === "calling") {      // cancel the round, no points
      clearTimers(room);
      room.round = null; room.result = null; room.phase = "roundEnd";
      room.notice = "A player left, so that round was cancelled (no points).";
      if (room.public) scheduleAutoNext(room, PUBLIC_NEXT);
    } else if (room.public && room.phase === "lobby" && room.players.length < 3 && room.startAt) {
      clearTimers(room);                                              // not enough players any more
    }
    broadcast(room);
  }

  // ---- entering games
  socket.on("createRoom", ({ name }, ack) => {
    name = cleanName(name);
    if (!name) return ack({ error: "Enter your name." });
    removePlayer();
    broadcast(newRoom(socket, name, false));
    ack({ ok: true });
  });

  socket.on("joinRoom", ({ name, code }, ack) => {
    name = cleanName(name);
    const room = rooms[String(code || "").toUpperCase().trim()];
    if (!name) return ack({ error: "Enter your name." });
    if (!room || room.public) return ack({ error: "Room not found." });
    if (room.phase !== "lobby") return ack({ error: "Game already started." });
    if (room.players.length >= G.MAX_PLAYERS) return ack({ error: "Room is full." });
    if (room.players.some(p => p.name.toLowerCase() === name.toLowerCase())) return ack({ error: "That name is taken." });
    removePlayer();
    room.players.push({ id: socket.id, name });
    socket.join(room.code); socket.roomCode = room.code;
    ack({ ok: true });
    broadcast(room);
  });

  // Play against computers: you + 2..5 bots, starts immediately.
  socket.on("playSolo", ({ name, bots }, ack) => {
    name = cleanName(name);
    if (!name) return ack({ error: "Enter your name." });
    removePlayer();
    const room = newRoom(socket, name, false);
    const n = Math.min(5, Math.max(2, parseInt(bots, 10) || 3));
    for (let i = 0; i < n; i++) addBot(room);
    ack({ ok: true });
    begin(room);
  });

  // Play online with anyone: join an open online match or open a new one.
  socket.on("quickMatch", ({ name }, ack) => {
    name = cleanName(name);
    if (!name) return ack({ error: "Enter your name." });
    removePlayer();
    let room = Object.values(rooms).find(r => r.public && r.players.length < PUBLIC_MAX && (r.phase === "lobby" || r.phase === "roundEnd"));
    if (!room) room = newRoom(socket, name, true);
    else { socket.join(room.code); socket.roomCode = room.code; }
    if (!room.players.some(p => p.id === socket.id)) {
      let n = name, k = 2;
      while (room.players.some(p => p.name.toLowerCase() === n.toLowerCase())) n = name.slice(0, 13) + " " + k++;
      room.players.push({ id: socket.id, name: n });
    }
    ack({ ok: true });
    maybeStartPublic(room);   // sets the countdown first, so the broadcast includes it
    broadcast(room);
  });

  socket.on("leaveRoom", removePlayer);
  socket.on("disconnect", removePlayer);

  // ---- host controls (private rooms)
  socket.on("setCategory", cat => {
    const room = getRoom();
    if (!isHost(room) || room.phase === "playing" || room.phase === "calling") return;
    if (cat === "random" || G.CATEGORIES[cat]) { room.category = cat; broadcast(room); }
  });

  socket.on("addBot", () => {
    const room = getRoom();
    if (!isHost(room) || room.public || room.phase !== "lobby" || room.players.length >= G.MAX_PLAYERS) return;
    addBot(room); broadcast(room);
  });

  socket.on("removeBot", () => {
    const room = getRoom();
    if (!isHost(room) || room.public || room.phase !== "lobby") return;
    const i = room.players.map(p => !!p.bot).lastIndexOf(true);
    if (i >= 0) { room.players.splice(i, 1); broadcast(room); }
  });

  socket.on("startGame", () => {
    const room = getRoom();
    if (!isHost(room) || room.phase !== "lobby" || room.players.length < 3) return;
    begin(room);
  });

  socket.on("nextRound", () => {
    const room = getRoom();
    if (!isHost(room) || room.phase !== "roundEnd" || room.players.length < 3) return;
    begin(room);
  });

  socket.on("endGame", () => {
    const room = getRoom();
    if (!isHost(room) || room.phase === "lobby" || room.phase === "ended") return;
    clearTimers(room);
    room.round = null; room.phase = "ended"; broadcast(room);
  });

  // ---- gameplay
  socket.on("pickCard", index => {
    const room = getRoom();
    if (room) doPick(room, socket.id, index);
  });

  socket.on("callSet", () => {
    const room = getRoom();
    if (!room) return;
    const res = doCall(room, socket.id);
    if (!res.ok && res.reason) socket.emit("err", res.reason);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Set game running on http://localhost:${PORT}`));
