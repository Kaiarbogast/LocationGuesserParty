const gate = document.querySelector('#host-gate');
const lobby = document.querySelector('#lobby');
const stage = document.querySelector('#stage');
const hostForm = document.querySelector('#host-form');
const hostError = document.querySelector('#host-error');
let hostKey = sessionStorage.getItem('pinfall-host-key') || '';
let map;
let revealLayer;
let shown = '';
let lastUrl = '';

hostForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  hostError.textContent = '';
  const response = await fetch('/api/host-auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: document.querySelector('#host-password').value })
  });
  const data = await response.json();
  if (!response.ok) {
    hostError.textContent = data.error || 'Wrong password';
    return;
  }
  hostKey = data.token;
  sessionStorage.setItem('pinfall-host-key', hostKey);
  document.querySelector('#host-password').value = '';
  refresh();
});

document.querySelector('#start').addEventListener('click', () => hostPost('/api/start'));
document.querySelector('#wipe').addEventListener('click', () => hostPost('/api/wipe'));
document.querySelector('#reveal').addEventListener('click', () => hostPost('/api/reveal'));
document.querySelector('#next').addEventListener('click', () => hostPost('/api/next'));

async function hostPost(path) {
  await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Host-Key': hostKey }, body: '{}' });
  refresh();
}

async function refresh() {
  if (!hostKey) return;
  const response = await fetch('/api/lobby', { headers: { 'X-Host-Key': hostKey } });
  if (response.status === 403) {
    hostKey = '';
    sessionStorage.removeItem('pinfall-host-key');
    gate.hidden = false;
    lobby.hidden = true;
    stage.hidden = true;
    return;
  }
  if (!response.ok) return;
  gate.hidden = true;
  render(await response.json());
}

function render(data) {
  const guessing = data.phase === 'guess' || data.phase === 'searching' || data.phase === 'reveal' || data.phase === 'done';
  lobby.hidden = guessing;
  stage.hidden = !guessing;
  document.body.dataset.phase = data.phase;
  document.querySelector('#round').textContent = data.round ? `Round ${data.round} of ${data.rounds}` : 'Lobby';
  document.querySelector('#error').textContent = data.error || '';
  document.querySelector('#start').disabled = data.players.length === 0 || data.phase === 'searching';
  document.querySelector('#reveal').hidden = data.phase !== 'guess';
  document.querySelector('#next').hidden = data.phase !== 'reveal' && data.phase !== 'done';
  document.querySelector('#next').textContent = data.phase === 'done' ? 'Play again' : data.round >= data.rounds ? 'Final scores' : 'Next round';
  paintRoster(document.querySelector('#roster'), data.players);
  paintRoster(document.querySelector('#live'), data.players);

  if (!guessing) {
    document.querySelector('#join-url').textContent = data.joinUrl || 'Connecting the public link…';
    drawQr(data.joinUrl);
  }

  const photo = document.querySelector('#photo');
  const token = `${data.phase}:${data.round}`;
  if (data.phase === 'guess' || data.phase === 'reveal' || data.phase === 'done') {
    if (shown !== token) {
      shown = token;
      photo.src = `/photo.jpg?round=${data.round}`;
    }
    photo.hidden = false;
  } else {
    photo.hidden = true;
  }
  document.querySelector('#copyright').textContent = data.copyright || '';

  const locked = data.players.filter((player) => player.locked).length;
  const status = document.querySelector('#status');
  if (data.phase === 'searching') status.textContent = 'Picking a random spot in Oregon and grabbing the nearest Street View…';
  if (data.phase === 'guess') status.textContent = `${locked} of ${data.players.length} locked in`;
  if (data.phase === 'reveal') status.textContent = 'Pins are on the map.';
  if (data.phase === 'done') status.textContent = 'That is the game.';
  tick(data);

  const results = document.querySelector('#results');
  results.innerHTML = '';
  if (data.guesses) {
    for (const guess of data.guesses) {
      const item = document.createElement('li');
      const left = document.createElement('span');
      const right = document.createElement('span');
      left.textContent = guess.name;
      right.textContent = guess.km == null ? 'no pin' : `${guess.km} km · ${guess.points.toLocaleString()} pts`;
      item.append(left, right);
      results.append(item);
    }
    drawReveal(data);
  }
}

function paintRoster(list, players) {
  list.innerHTML = '';
  for (const player of players) {
    const item = document.createElement('li');
    item.textContent = `${player.name} ${player.score.toLocaleString()}${player.locked ? ' · in' : ''}`;
    list.append(item);
  }
  if (!players.length) {
    const item = document.createElement('li');
    item.textContent = 'Waiting for phones';
    list.append(item);
  }
}

function drawQr(url) {
  if (!url || url === lastUrl || !window.QRCode) return;
  lastUrl = url;
  const canvas = document.querySelector('#qr');
  QRCode.toCanvas(canvas, url, { width: 168, margin: 1, color: { dark: '#14120e', light: '#f4ead8' } });
}

function ensureMap() {
  if (map) return;
  map = L.map('map', { zoomControl: true });
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; OpenStreetMap &copy; CARTO',
    subdomains: 'abcd',
    maxZoom: 19
  }).addTo(map);
  map.fitBounds([[41.95, -124.6], [46.3, -116.45]]);
}

function drawReveal(data) {
  ensureMap();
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
  if (bounds.length) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 11 });
  setTimeout(() => map.invalidateSize(), 50);
}

function tick(data) {
  const timer = document.querySelector('#timer');
  if (data.phase !== 'guess') {
    timer.textContent = '';
    return;
  }
  const left = Math.max(0, Math.ceil((data.endsAt - Date.now()) / 1000));
  timer.textContent = `${left}s`;
}

refresh();
setInterval(refresh, 1000);
setInterval(() => {
  const timer = document.querySelector('#timer');
  if (!timer.textContent.endsWith('s')) return;
  const current = Number.parseInt(timer.textContent, 10);
  if (current > 0) timer.textContent = `${current - 1}s`;
}, 1000);
