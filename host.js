import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 8787;
const FIXTURE = process.env.PINFAIL_FIXTURE === '1';
const SITE = 'https://kaiarbogast.github.io/LocationGuesserParty/';
const ROUNDS = 5;
const ROUND_MS = 45000;
const MAX_PLAYERS = 8;
const SEARCH_RADIUS = 25000;

const gatePath = path.join(DATA, 'gate.json');
const playersPath = path.join(DATA, 'players.json');
const pinsPath = path.join(DATA, 'pins.json');
const gamePath = path.join(DATA, 'game.json');

fs.mkdirSync(DATA, { recursive: true });

const oregon = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'oregon.json'), 'utf8')).ring;
const apiKey = readEnv('GOOGLE_MAPS_STREET_VIEW_API_KEY');
if (!apiKey && !FIXTURE) {
  console.error('Missing GOOGLE_MAPS_STREET_VIEW_API_KEY in .env');
  process.exit(1);
}

if (!inside(-122.68, 45.52) || inside(-122.33, 47.61) || inside(-116.2, 43.62)) {
  console.error('Oregon outline failed its sanity check');
  process.exit(1);
}

const hostTokens = new Set();
let tunnelUrl = '';
loadPassword();

let players = sanitizePlayers(readJson(playersPath, { players: [] }).players);
let pins = sanitizePins(readJson(pinsPath, { pins: [] }).pins);
let game = freshGame();
let photo = null;
let busy = false;

writePlayers(players);
writePins([]);
writeGame(game);

const server = http.createServer(async (req, res) => {
  applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/host')) {
      return sendHostPage(res);
    }
    if (req.method === 'GET' && (url.pathname === '/play' || url.pathname === '/play.html')) {
      return sendNamedFile(res, path.join(ROOT, 'docs', 'index.html'));
    }
    if (req.method === 'GET' && url.pathname === '/styles.css') {
      return sendNamedFile(res, path.join(ROOT, 'docs', 'styles.css'));
    }
    if (req.method === 'GET' && url.pathname === '/tv.js') return sendNamedFile(res, path.join(PUBLIC, 'tv.js'));
    if (req.method === 'GET' && url.pathname === '/phone.js') {
      return sendNamedFile(res, path.join(ROOT, 'docs', 'phone.js'));
    }
    if (req.method === 'GET' && url.pathname === '/api/photo') return sendPhoto(res);
    if (req.method === 'GET' && url.pathname === '/api/state') {
      return send(res, 200, publicState(url.searchParams.get('id') || ''));
    }
    if (req.method === 'GET' && url.pathname === '/api/lobby') {
      if (!hostOk(req)) return send(res, 403, { error: 'Enter the party password on the host screen' });
      return send(res, 200, lobbyPayload());
    }
    if (req.method === 'POST' && url.pathname === '/api/host-auth') return hostAuth(req, res);
    if (req.method === 'POST' && url.pathname === '/api/join') return join(req, res);
    if (req.method === 'POST' && url.pathname === '/api/pin') return dropPin(req, res);
    if (req.method === 'POST' && url.pathname === '/api/lock') return setLock(req, res, true);
    if (req.method === 'POST' && url.pathname === '/api/unlock') return setLock(req, res, false);
    if (req.method === 'POST' && url.pathname === '/api/start') return start(req, res);
    if (req.method === 'POST' && url.pathname === '/api/reveal') return revealNow(req, res);
    if (req.method === 'POST' && url.pathname === '/api/next') return next(req, res);
    if (req.method === 'POST' && url.pathname === '/api/wipe') return wipe(req, res);
    send(res, 404, { error: 'Not found' });
  } catch (error) {
    send(res, 400, { error: error.message || 'Bad request' });
  }
});

setInterval(() => {
  if (game.phase !== 'guess') return;
  const allLocked = players.length > 0 && players.every((player) => pinFor(player.id)?.locked);
  if (allLocked || Date.now() >= game.endsAt) reveal();
}, 400);

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Pinfall host   http://127.0.0.1:${PORT}`);
  console.log('Host and phones both enter the party password.');
  startTunnel();
});

function readEnv(name) {
  const fromProcess = process.env[name];
  if (fromProcess && fromProcess.trim()) return fromProcess.trim();
  try {
    const text = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
    const match = text.match(new RegExp(`^${name}=(.*)$`, 'm'));
    return match?.[1]?.trim() || '';
  } catch {
    return '';
  }
}

function loadPassword() {
  const fromEnv = readEnv('PARTY_PASSWORD');
  if (fromEnv) {
    writeJson(gatePath, hashPassword(fromEnv));
    return;
  }
  if (fs.existsSync(gatePath)) return;
  const created = randomCode(6);
  writeJson(gatePath, hashPassword(created));
  console.log(`Party password created: ${created}`);
  console.log('It is stored only as a scrypt hash in data/gate.json.');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return { kdf: 'scrypt', salt: salt.toString('hex'), hash: hash.toString('hex'), n: 16384, r: 8, p: 1 };
}

function passwordMatches(password) {
  const record = readJson(gatePath, null);
  if (!record?.salt || !record?.hash) return false;
  const actual = crypto.scryptSync(password, Buffer.from(record.salt, 'hex'), 32, {
    N: record.n || 16384,
    r: record.r || 8,
    p: record.p || 1
  });
  const expected = Buffer.from(record.hash, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function randomCode(length) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function freshGame() {
  return {
    phase: 'lobby',
    round: 0,
    rounds: ROUNDS,
    endsAt: 0,
    scored: false,
    error: '',
    copyright: '',
    seed: null,
    answer: null
  };
}

function inside(lon, lat) {
  let hit = false;
  for (let i = 0, j = oregon.length - 1; i < oregon.length; j = i, i += 1) {
    const [xi, yi] = oregon[i];
    const [xj, yj] = oregon[j];
    const crosses = (yi > lat) !== (yj > lat);
    const at = ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (crosses && lon < at) hit = !hit;
  }
  return hit;
}

function randomOregon() {
  const lons = oregon.map((point) => point[0]);
  const lats = oregon.map((point) => point[1]);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  for (let i = 0; i < 2000; i += 1) {
    const lon = minLon + Math.random() * (maxLon - minLon);
    const lat = minLat + Math.random() * (maxLat - minLat);
    if (inside(lon, lat)) return { lat, lon };
  }
  throw new Error('Could not place a point in Oregon');
}

const FIXTURE_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCfAAH/2Q==',
  'base64'
);

async function findPanorama() {
  if (FIXTURE) {
    return {
      ok: true,
      seed: { lat: 45.52, lon: -122.68 },
      lat: 45.5152,
      lon: -122.6784,
      pano: 'fixture',
      copyright: '© Fixture'
    };
  }
  for (let wave = 0; wave < 8; wave += 1) {
    const seeds = Array.from({ length: 5 }, () => randomOregon());
    const found = await Promise.all(seeds.map((seed) => metadata(seed)));
    const denied = found.find((item) => item.denied);
    if (denied) throw new Error(denied.error);
    const hit = found.find((item) => item.ok);
    if (hit) return hit;
  }
  throw new Error('No Street View within range. Try again.');
}

async function metadata(seed) {
  const url = new URL('https://maps.googleapis.com/maps/api/streetview/metadata');
  url.searchParams.set('location', `${seed.lat},${seed.lon}`);
  url.searchParams.set('radius', String(SEARCH_RADIUS));
  url.searchParams.set('source', 'outdoor');
  url.searchParams.set('key', apiKey);
  const response = await fetch(url, { headers: { 'User-Agent': 'Pinfall/1.0 (local party game)' } });
  const body = await response.json();
  if (body.status === 'REQUEST_DENIED') {
    return { denied: true, error: 'Street View rejected the key. Enable Street View Static API and billing.' };
  }
  if (body.status !== 'OK' || !body.location || !body.pano_id) return { ok: false };
  return {
    ok: true,
    seed,
    lat: Number(body.location.lat),
    lon: Number(body.location.lng),
    pano: body.pano_id,
    copyright: body.copyright || '© Google'
  };
}

async function downloadPanorama(pano) {
  if (FIXTURE) return { bytes: FIXTURE_JPEG, type: 'image/jpeg' };
  const url = new URL('https://maps.googleapis.com/maps/api/streetview');
  url.searchParams.set('size', '640x480');
  url.searchParams.set('pano', pano);
  url.searchParams.set('heading', String(Math.floor(Math.random() * 360)));
  url.searchParams.set('fov', '90');
  url.searchParams.set('pitch', '5');
  url.searchParams.set('return_error_code', 'true');
  url.searchParams.set('key', apiKey);
  const response = await fetch(url, { headers: { 'User-Agent': 'Pinfall/1.0 (local party game)' } });
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !type.startsWith('image/')) throw new Error('Street View image did not load');
  return { bytes: Buffer.from(await response.arrayBuffer()), type };
}

function startSearch(round) {
  if (busy) return;
  busy = true;
  photo = null;
  pins = [];
  writePins(pins);
  game.phase = 'searching';
  game.round = round;
  game.rounds = ROUNDS;
  game.answer = null;
  game.seed = null;
  game.scored = false;
  game.error = '';
  game.endsAt = 0;
  game.copyright = '';
  writeGame(game);
  findAndBegin().finally(() => {
    busy = false;
  });
}

async function findAndBegin() {
  try {
    const spot = await findPanorama();
    photo = await downloadPanorama(spot.pano);
    game.seed = { lat: round6(spot.seed.lat), lon: round6(spot.seed.lon) };
    game.answer = { lat: round6(spot.lat), lon: round6(spot.lon) };
    game.copyright = spot.copyright;
    game.phase = 'guess';
    game.endsAt = Date.now() + ROUND_MS;
    writeGame(game);
  } catch (error) {
    photo = null;
    game.phase = 'lobby';
    game.answer = null;
    game.seed = null;
    game.error = error.message || 'Could not start the round';
    writeGame(game);
  }
}

function reveal() {
  if (game.phase !== 'guess' || game.scored || !game.answer) return;
  for (const player of players) {
    const pin = pinFor(player.id);
    player.score += pin ? scoreKm(distanceKm(pin, game.answer)) : 0;
  }
  game.scored = true;
  game.phase = 'reveal';
  writePlayers(players);
  writeGame(game);
}

async function join(req, res) {
  const body = await readBody(req);
  const name = cleanName(body.name);
  if (!name) return send(res, 400, { error: 'Use 1–6 letters or numbers' });
  if (!passwordMatches(String(body.password || ''))) return send(res, 401, { error: 'Wrong password' });
  if (game.phase !== 'lobby') return send(res, 409, { error: 'Wait for the next game' });
  if (players.some((player) => player.name === name)) return send(res, 409, { error: 'That name is taken' });
  if (players.length >= MAX_PLAYERS) return send(res, 409, { error: 'The room is full' });
  const player = { id: crypto.randomBytes(16).toString('hex'), name, score: 0 };
  players.push(player);
  writePlayers(players);
  send(res, 200, { id: player.id, name });
}

async function dropPin(req, res) {
  const body = await readBody(req);
  const player = playerById(body.id);
  if (!player) return send(res, 404, { error: 'Join again' });
  if (cleanName(body.name) !== player.name) return send(res, 400, { error: 'Say which player sent the pin' });
  if (game.phase !== 'guess') return send(res, 409, { error: 'No round in progress' });
  const current = pinFor(player.id);
  if (current?.locked) return send(res, 409, { error: 'Unlock to move your pin' });
  const lat = clip(body.lat, -90, 90);
  const lon = clip(body.lon, -180, 180);
  if (lat == null || lon == null) return send(res, 400, { error: 'Drop the pin on the map' });
  pins = pins.filter((pin) => pin.id !== player.id);
  pins.push({ id: player.id, name: player.name, lat, lon, locked: false });
  writePins(pins);
  send(res, 200, { ok: true });
}

async function setLock(req, res, locked) {
  const body = await readBody(req);
  const player = playerById(body.id);
  if (!player) return send(res, 404, { error: 'Join again' });
  if (cleanName(body.name) !== player.name) return send(res, 400, { error: 'Say which player sent the pin' });
  if (game.phase !== 'guess') return send(res, 409, { error: 'No round in progress' });
  const pin = pinFor(player.id);
  if (!pin) return send(res, 400, { error: 'Drop a pin first' });
  pin.locked = locked;
  writePins(pins);
  send(res, 200, { ok: true });
}

function start(req, res) {
  if (!hostOk(req)) return send(res, 403, { error: 'Open the host screen on this computer' });
  if (busy || game.phase !== 'lobby') return send(res, 409, { error: 'Not ready to start' });
  if (!players.length) return send(res, 409, { error: 'Need at least one player' });
  for (const player of players) player.score = 0;
  writePlayers(players);
  startSearch(1);
  send(res, 200, { ok: true });
}

function revealNow(req, res) {
  if (!hostOk(req)) return send(res, 403, { error: 'Open the host screen on this computer' });
  if (game.phase !== 'guess') return send(res, 409, { error: 'Nothing to reveal' });
  reveal();
  send(res, 200, { ok: true });
}

function next(req, res) {
  if (!hostOk(req)) return send(res, 403, { error: 'Open the host screen on this computer' });
  if (game.phase === 'done') {
    for (const player of players) player.score = 0;
    writePlayers(players);
    pins = [];
    photo = null;
    game = freshGame();
    writePins(pins);
    writeGame(game);
    return send(res, 200, { ok: true });
  }
  if (game.phase !== 'reveal') return send(res, 409, { error: 'Finish the round first' });
  if (game.round >= ROUNDS) {
    game.phase = 'done';
    writeGame(game);
    return send(res, 200, { ok: true });
  }
  startSearch(game.round + 1);
  send(res, 200, { ok: true });
}

function wipe(req, res) {
  if (!hostOk(req)) return send(res, 403, { error: 'Open the host screen on this computer' });
  players = [];
  pins = [];
  photo = null;
  game = freshGame();
  writePlayers(players);
  writePins(pins);
  writeGame(game);
  send(res, 200, { ok: true });
}

function publicState(playerId) {
  const you = playerById(playerId);
  const ranked = [...players].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const payload = {
    phase: game.phase,
    round: game.round,
    rounds: game.rounds,
    endsAt: game.endsAt,
    copyright: game.copyright || '',
    error: game.error || '',
    players: ranked.map((player) => ({
      name: player.name,
      score: player.score,
      locked: !!pinFor(player.id)?.locked
    }))
  };
  if (you) {
    const pin = pinFor(you.id);
    payload.you = {
      name: you.name,
      score: you.score,
      locked: !!pin?.locked,
      lat: pin?.lat ?? null,
      lon: pin?.lon ?? null
    };
  }
  if ((game.phase === 'reveal' || game.phase === 'done') && game.answer) {
    payload.answer = { lat: game.answer.lat, lon: game.answer.lon };
    payload.guesses = ranked.map((player) => {
      const pin = pinFor(player.id);
      const km = pin ? distanceKm(pin, game.answer) : null;
      return {
        name: player.name,
        lat: pin?.lat ?? null,
        lon: pin?.lon ?? null,
        km: km == null ? null : Math.round(km * 10) / 10,
        points: pin ? scoreKm(km) : 0,
        score: player.score
      };
    });
  }
  return payload;
}

function lobbyPayload() {
  return {
    ...publicState(''),
    joinUrl: websiteLink()
  };
}

function websiteLink() {
  if (!tunnelUrl) return '';
  const url = new URL(SITE);
  url.searchParams.set('host', tunnelUrl);
  return url.toString();
}

async function hostAuth(req, res) {
  const body = await readBody(req);
  if (!passwordMatches(String(body.password || ''))) return send(res, 401, { error: 'Wrong password' });
  const token = crypto.randomBytes(24).toString('hex');
  hostTokens.add(token);
  send(res, 200, { token });
}

function scoreKm(km) {
  if (km < 0.25) return 5000;
  return Math.max(0, Math.round(5000 * Math.exp(-km / 40)));
}

function distanceKm(a, b) {
  const radius = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
}

function pinFor(id) {
  return pins.find((pin) => pin.id === id);
}

function playerById(id) {
  return players.find((player) => player.id === id);
}

function cleanName(value) {
  const name = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (name.length < 1 || name.length > 6) return '';
  return name;
}

function clip(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) return null;
  return round6(number);
}

function round6(number) {
  return Math.round(number * 1e6) / 1e6;
}

function sanitizePlayers(list) {
  const used = new Set();
  const clean = [];
  for (const item of Array.isArray(list) ? list : []) {
    const name = cleanName(item?.name);
    if (!name || used.has(name) || clean.length >= MAX_PLAYERS) continue;
    used.add(name);
    clean.push({
      id: typeof item.id === 'string' && item.id.length >= 8 ? item.id : crypto.randomBytes(16).toString('hex'),
      name,
      score: Math.max(0, Math.round(Number(item.score) || 0))
    });
  }
  return clean;
}

function sanitizePins(list) {
  const clean = [];
  for (const item of Array.isArray(list) ? list : []) {
    const player = players.find((entry) => entry.id === item?.id);
    if (!player) continue;
    const lat = clip(item.lat, -90, 90);
    const lon = clip(item.lon, -180, 180);
    if (lat == null || lon == null) continue;
    clean.push({ id: player.id, name: player.name, lat, lon, locked: !!item.locked });
  }
  return clean;
}

function writePlayers(list) {
  players = sanitizePlayers(list);
  writeJson(playersPath, {
    players: players.map((player) => ({ id: player.id, name: player.name, score: player.score }))
  });
}

function writePins(list) {
  pins = sanitizePins(list);
  writeJson(pinsPath, {
    pins: pins.map((pin) => ({ name: pin.name, lat: pin.lat, lon: pin.lon, locked: pin.locked, id: pin.id }))
  });
}

function writeGame(nextGame) {
  const phase = ['lobby', 'searching', 'guess', 'reveal', 'done'].includes(nextGame.phase) ? nextGame.phase : 'lobby';
  game = {
    phase,
    round: Math.max(0, Math.min(ROUNDS, Math.round(Number(nextGame.round) || 0))),
    rounds: ROUNDS,
    endsAt: Math.max(0, Math.round(Number(nextGame.endsAt) || 0)),
    scored: !!nextGame.scored,
    error: String(nextGame.error || '').slice(0, 180),
    copyright: String(nextGame.copyright || '').slice(0, 80),
    seed: coordPair(nextGame.seed),
    answer: coordPair(nextGame.answer)
  };
  writeJson(gamePath, game);
}

function coordPair(value) {
  if (!value) return null;
  const lat = clip(value.lat, -90, 90);
  const lon = clip(value.lon, -180, 180);
  if (lat == null || lon == null) return null;
  return { lat, lon };
}

function hostOk(req) {
  const header = req.headers['x-host-key'];
  return typeof header === 'string' && hostTokens.has(header);
}

function sendHostPage(res) {
  sendNamedFile(res, path.join(PUBLIC, 'index.html'));
}

function startTunnel() {
  if (FIXTURE || process.env.PINFAIL_NO_TUNNEL === '1') return;
  const bin = path.join(ROOT, 'bin', 'cloudflared');
  if (!fs.existsSync(bin)) return;
  const child = spawn(bin, ['tunnel', '--url', `http://127.0.0.1:${PORT}`, '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const watch = (chunk) => {
    const match = chunk.toString().match(/https:\/\/[-a-z0-9]+\.trycloudflare\.com/);
    if (!match || tunnelUrl === match[0]) return;
    tunnelUrl = match[0];
    console.log(`Public host   ${tunnelUrl}`);
    console.log(`Website       ${websiteLink()}`);
  };
  child.stdout.on('data', watch);
  child.stderr.on('data', watch);
}

function applyCors(req, res) {
  const origin = req.headers.origin || '';
  const allowed = origin === 'https://kaiarbogast.github.io'
    || origin === 'http://127.0.0.1:8787'
    || origin === 'http://localhost:8787';
  if (!allowed) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Host-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}

function sendPhoto(res) {
  if (!photo) {
    res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end('No photo');
    return;
  }
  res.writeHead(200, {
    'Content-Type': photo.type,
    'Content-Length': photo.bytes.length,
    'Cache-Control': 'no-store'
  });
  res.end(photo.bytes);
}

function sendNamedFile(res, file) {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': types[path.extname(file)] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function send(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2048) {
        reject(new Error('Request is too big'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Bad JSON'));
      }
    });
    req.on('error', reject);
  });
}

