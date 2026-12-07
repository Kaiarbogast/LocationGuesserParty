const join = document.querySelector('#join');
const game = document.querySelector('#game');
const nameInput = document.querySelector('#name');
const passwordInput = document.querySelector('#password');
const joinError = document.querySelector('#join-error');
const lockButton = document.querySelector('#lock');
let playerId = localStorage.getItem('pinfall-id') || '';
let playerName = '';
const givenHost = new URLSearchParams(location.search).get('host') || '';
if (givenHost) localStorage.setItem('pinfall-host', givenHost.replace(/\/$/, ''));
const api = (localStorage.getItem('pinfall-host') || '').replace(/\/$/, '');

function endpoint(path) {
  if (api) return api + path;
  if (location.hostname === '127.0.0.1' || location.hostname === 'localhost') return path;
  return '';
}
let map;
let marker;
let revealLayer;
let phase = '';
let locked = false;
let shown = '';


document.querySelector('#join-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  joinError.textContent = '';
  if (!endpoint('/api/join')) {
    joinError.textContent = 'Open the website link from the host screen.';
    return;
  }
  const response = await fetch(endpoint('/api/join'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: nameInput.value, password: passwordInput.value })
  });
  const data = await response.json();
  if (!response.ok) {
    joinError.textContent = data.error || 'Could not join';
    return;
  }
  playerId = data.id;
  playerName = data.name;
  localStorage.setItem('pinfall-id', playerId);
  join.hidden = true;
  game.hidden = false;
  refresh();
});

lockButton.addEventListener('click', async () => {
  const path = locked ? '/api/unlock' : '/api/lock';
  const response = await fetch(endpoint(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: playerId, name: playerName })
  });
  const data = await response.json();
  if (!response.ok) joinError.textContent = data.error || '';
  refresh();
});

async function refresh() {
  if (!playerId) return;
  if (!endpoint('/api/state')) return;
  const response = await fetch(endpoint(`/api/state?id=${encodeURIComponent(playerId)}`));
  const data = await response.json();
  if (!data.you) {
    if (data.phase !== 'lobby') {
      join.hidden = false;
      game.hidden = true;
      joinError.textContent = 'Wait for the next game';
    }
    return;
  }
  join.hidden = true;
  game.hidden = false;
  playerName = data.you.name;
  render(data);
}

function render(data) {
  document.body.dataset.phase = data.phase;
  document.querySelector('#round').textContent = data.round ? `Round ${data.round} / ${data.rounds}` : 'In';
  const entered = phase !== data.phase || (data.phase === 'guess' && shown !== `guess:${data.round}`);
  phase = data.phase;
  locked = !!data.you.locked;

  const waiting = data.phase === 'lobby' || data.phase === 'searching';
  document.querySelector('#wait').hidden = !waiting;
  document.querySelector('#wait').textContent = data.phase === 'searching'
    ? 'Finding a street…'
    : "You're in. Eyes on the TV.";

  const photo = document.querySelector('#photo');
  const showPhoto = data.phase === 'guess' || data.phase === 'reveal' || data.phase === 'done';
  photo.hidden = !showPhoto;
  if (showPhoto && shown !== `${data.phase}:${data.round}`) {
    shown = `${data.phase}:${data.round}`;
    photo.src = endpoint(`/api/photo?round=${data.round}`);
  }

  const mapEl = document.querySelector('#map');
  mapEl.hidden = !showPhoto;
  lockButton.hidden = data.phase !== 'guess';
  lockButton.textContent = locked ? 'Move pin' : 'Lock in';

  if (showPhoto && entered) {
    ensureMap();
    if (data.phase === 'guess') prepareGuess(data);
    if (data.phase === 'reveal' || data.phase === 'done') showReveal(data);
  }

  const results = document.querySelector('#results');
  results.hidden = !data.guesses;
  results.innerHTML = '';
  for (const guess of data.guesses || []) {
    const item = document.createElement('li');
    item.textContent = guess.km == null
      ? `${guess.name} · no pin`
      : `${guess.name} · ${guess.km} km · ${guess.points.toLocaleString()}`;
    results.append(item);
  }
  tick(data);
}

function prepareGuess(data) {
  if (revealLayer) {
    revealLayer.remove();
    revealLayer = null;
  }
  if (marker) {
    map.removeLayer(marker);
    marker = null;
  }
  if (data.you.lat != null) setMarker(data.you.lat, data.you.lon);
  map.fitBounds([[41.95, -124.6], [46.3, -116.45]]);
  setTimeout(() => map.invalidateSize(), 60);
}

function showReveal(data) {
  if (marker) {
    map.removeLayer(marker);
    marker = null;
  }
  if (revealLayer) revealLayer.remove();
  revealLayer = L.layerGroup().addTo(map);
  const bounds = [];
  if (data.answer) {
    L.circleMarker([data.answer.lat, data.answer.lon], {
      radius: 9, color: '#1fa98a', weight: 3, fillColor: '#1fa98a', fillOpacity: 1
    }).addTo(revealLayer);
    bounds.push([data.answer.lat, data.answer.lon]);
  }
  for (const guess of data.guesses || []) {
    if (guess.lat == null) continue;
    const icon = L.divIcon({
      className: 'pin',
      html: `<span style="background:#ff4b3e">${guess.name.slice(0, 2)}</span>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13]
    });
    L.marker([guess.lat, guess.lon], { icon }).addTo(revealLayer);
    if (data.answer) {
      L.polyline([[guess.lat, guess.lon], [data.answer.lat, data.answer.lon]], { color: '#e2b15a', weight: 2 }).addTo(revealLayer);
    }
    bounds.push([guess.lat, guess.lon]);
  }
  if (bounds.length) map.fitBounds(bounds, { padding: [28, 28], maxZoom: 11 });
  setTimeout(() => map.invalidateSize(), 60);
}

function ensureMap() {
  if (map) return;
  map = L.map('map');
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; OpenStreetMap &copy; CARTO',
    subdomains: 'abcd',
    maxZoom: 19
  }).addTo(map);
  map.fitBounds([[41.95, -124.6], [46.3, -116.45]]);
  map.on('click', (event) => {
    if (phase !== 'guess' || locked) return;
    setMarker(event.latlng.lat, event.latlng.lng);
    postPin(event.latlng.lat, event.latlng.lng);
  });
}

function setMarker(lat, lon) {
  const icon = L.divIcon({
    className: 'pin',
    html: '<span style="background:#ff4b3e"></span>',
    iconSize: [26, 26],
    iconAnchor: [13, 13]
  });
  if (!marker) marker = L.marker([lat, lon], { icon, draggable: true }).addTo(map);
  else marker.setLatLng([lat, lon]);
  marker.dragging[locked ? 'disable' : 'enable']();
  marker.off('dragend');
  marker.on('dragend', () => {
    const spot = marker.getLatLng();
    postPin(spot.lat, spot.lng);
  });
}

async function postPin(lat, lon) {
  const response = await fetch(endpoint('/api/pin'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: playerId, name: playerName, lat, lon })
  });
  if (!response.ok) {
    const data = await response.json();
    document.querySelector('#wait').hidden = false;
    document.querySelector('#wait').textContent = data.error || 'Pin failed';
  }
}

function tick(data) {
  const timer = document.querySelector('#timer');
  if (data.phase !== 'guess') {
    timer.textContent = '';
    return;
  }
  timer.textContent = `${Math.max(0, Math.ceil((data.endsAt - Date.now()) / 1000))}s`;
}

if (playerId) refresh();
setInterval(refresh, 1000);
setInterval(() => {
  const timer = document.querySelector('#timer');
  const current = Number.parseInt(timer.textContent, 10);
  if (Number.isFinite(current) && current > 0) timer.textContent = `${current - 1}s`;
}, 1000);
