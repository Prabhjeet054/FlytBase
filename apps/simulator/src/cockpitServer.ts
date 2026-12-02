import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { DroneSimulatorService } from './csiClient.js';

export interface CockpitServerOptions {
  port: number;
  host?: string;
  service: DroneSimulatorService;
}

export interface CockpitServerHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 16_384;

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('JSON body must be an object');
  }
  return parsed as Record<string, unknown>;
}

function asOptionalFiniteNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : undefined;
}

function asRequiredCoords(body: Record<string, unknown>): { lat: number; lng: number } | null {
  const lat = asOptionalFiniteNumber(body.lat);
  const lng = asOptionalFiniteNumber(body.lng);
  if (lat === undefined || lng === undefined) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

function buildStatePayload(service: DroneSimulatorService) {
  const drones = service.listDroneSnapshots().map((snapshot) => {
    const drone = service.getDrone(snapshot.droneId);
    return {
      ...snapshot,
      fieldKeys: drone ? [...drone.profile.fieldKeys] : Object.keys(snapshot.telemetryFields),
    };
  });

  return {
    status: service.getStatus(),
    docks: service.listDocks(),
    drones,
    incomingRequests: service.getIncomingRequests(),
  };
}

function renderCockpitHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Cockpit Stand-In — Drone Flight Console</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0f172a;
      --panel: #1e293b;
      --border: #334155;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --ok: #22c55e;
      --warn: #f59e0b;
      --danger: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--text);
      font-size: 14px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding: 12px 18px;
      background: #020617;
      border-bottom: 1px solid var(--border);
    }
    header h1 {
      margin: 0;
      font-size: 16px;
      letter-spacing: 0.01em;
    }
    .subtitle {
      color: var(--muted);
      font-size: 12px;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 10px;
      border-radius: 999px;
      background: var(--panel);
      border: 1px solid var(--border);
      font-size: 12px;
    }
    .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--danger);
    }
    .dot.connected { background: var(--ok); }
    main {
      display: grid;
      grid-template-columns: 300px minmax(360px, 1fr) 360px;
      gap: 14px;
      padding: 14px;
      min-height: calc(100vh - 58px);
    }
    @media (max-width: 1120px) {
      main { grid-template-columns: 1fr; }
    }
    .panel {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .panel h2 {
      margin: 0;
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
    }
    .drone-card {
      border: 1px solid var(--border);
      background: #0f172a;
      border-radius: 8px;
      padding: 10px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .drone-card.selected {
      border-color: var(--accent);
      box-shadow: 0 0 0 1px var(--accent);
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .badge {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 999px;
      background: #334155;
      color: var(--text);
    }
    .badge.warn { background: #78350f; color: #fde68a; }
    .badge.danger { background: #7f1d1d; color: #fecaca; }
    .badge.ok { background: #14532d; color: #bbf7d0; }
    #siteMap {
      width: 100%;
      height: 430px;
      background: #09111f;
      border: 1px solid var(--border);
      border-radius: 8px;
      cursor: crosshair;
      display: block;
    }
    .controls-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    button {
      background: #1d4ed8;
      color: white;
      border: 1px solid #2563eb;
      border-radius: 6px;
      padding: 7px 10px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    button.secondary {
      background: #0f172a;
      border-color: var(--border);
      color: var(--text);
    }
    button.warn {
      background: #b45309;
      border-color: #d97706;
    }
    button.danger {
      background: #b91c1c;
      border-color: #dc2626;
    }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    label {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
      color: var(--muted);
    }
    input, select {
      width: 100%;
      background: #0f172a;
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 13px;
    }
    .fields-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .field-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 6px;
      background: #0f172a;
      border: 1px solid var(--border);
      font-size: 12px;
    }
    .request-item {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px;
      background: #0f172a;
      font-size: 12px;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    #actionStatus {
      min-height: 18px;
      font-size: 12px;
      color: var(--accent);
    }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Cockpit Stand-In — Flight &amp; Simulator Console</h1>
      <div class="subtitle">
        External flight authority (non-goal of LIR): command drones here and inspect incoming requests from field commanders.
      </div>
    </div>
    <div class="status-pill">
      <span id="connDot" class="dot"></span>
      <span id="connText">Connecting...</span>
      <span class="mono" id="countersText">tx:0 vid:0</span>
    </div>
  </header>

  <main>
    <section class="panel">
      <h2>Simulated Fleet (Chemical Site Docks)</h2>
      <div id="droneList"></div>
      <h2>Incoming Drone Requests (server.request.notify)</h2>
      <div id="requestList" style="display:flex;flex-direction:column;gap:8px;max-height:280px;overflow:auto;">
        <div class="subtitle">No incoming requests yet.</div>
      </div>
    </section>

    <section class="panel">
      <div class="row">
        <h2>Site Map &amp; Target Picker (Click to Go / Pick)</h2>
        <select id="mapClickMode" style="width:auto;">
          <option value="goto">On click: Go To point</option>
          <option value="orbit">On click: Orbit point</option>
          <option value="pick">On click: Fill coordinates only</option>
        </select>
      </div>
      <svg id="siteMap" viewBox="0 0 600 430" aria-label="Chemical Site Simulator Map"></svg>
      <div class="controls-grid">
        <label>Target Lat
          <input id="targetLat" type="number" step="0.00001" value="37.40010" />
        </label>
        <label>Target Lng
          <input id="targetLng" type="number" step="0.00001" value="-121.89990" />
        </label>
        <label>Orbit Radius (m)
          <input id="orbitRadius" type="number" min="5" max="250" value="35" />
        </label>
        <label>Orbit Speed (m/s)
          <input id="orbitSpeed" type="number" min="1" max="15" value="8" />
        </label>
      </div>
      <div id="actionStatus"></div>
    </section>

    <section class="panel">
      <h2 id="selectedHeading">Selected Drone Controls</h2>
      <div class="controls-grid">
        <button id="btnTakeOff">Take Off</button>
        <button id="btnHover" class="secondary">Hover</button>
        <button id="btnGoTo">Go To Point</button>
        <button id="btnOrbit">Orbit Point</button>
        <button id="btnRth" class="warn">Return To Dock</button>
        <button id="btnToggleStream" class="secondary">Toggle RGB/Thermal</button>
      </div>

      <h2>Gimbal &amp; Zoom</h2>
      <div class="controls-grid">
        <label>Pitch (-90..30 deg)
          <input id="gimbalPitch" type="number" min="-90" max="30" value="-35" />
        </label>
        <label>Yaw (-180..180 deg)
          <input id="gimbalYaw" type="number" min="-180" max="180" value="0" />
        </label>
        <label>Zoom (1..20x)
          <input id="gimbalZoom" type="number" min="1" max="20" step="0.5" value="1" />
        </label>
        <div style="display:flex;align-items:flex-end;">
          <button id="btnApplyGimbal" style="width:100%;">Apply Gimbal</button>
        </div>
      </div>

      <h2>Fault &amp; Freshness Injection</h2>
      <div class="controls-grid">
        <label>Link Loss Duration (s)
          <input id="linkLossSec" type="number" min="1" max="120" value="8" />
        </label>
        <div style="display:flex;align-items:flex-end;">
          <button id="btnLinkLoss" class="danger" style="width:100%;">Force Link Loss</button>
        </div>
        <button id="btnDrainBattery" class="warn">Drain Battery Fast</button>
        <button id="btnRecharge" class="secondary">Recharge 100%</button>
      </div>

      <h2>Telemetry Fields (Stop Individual Fields Mid-Flight)</h2>
      <div id="fieldsList" class="fields-list"></div>
    </section>
  </main>

  <script>
    const BOUNDS = { minLng: -121.901, maxLng: -121.899, minLat: 37.399, maxLat: 37.401 };
    const LANDMARKS = [
      { name: 'Warehouse W1', lat: 37.40045, lng: -121.90045, w: 46, h: 30 },
      { name: 'Warehouse W2', lat: 37.40045, lng: -121.89995, w: 46, h: 30 },
      { name: 'Warehouse W3', lat: 37.40045, lng: -121.89945, w: 46, h: 30 },
      { name: 'Tank Farm', lat: 37.39965, lng: -121.90015, w: 96, h: 40 },
      { name: 'Solvent Store', lat: 37.39995, lng: -121.90045, w: 44, h: 24 },
      { name: 'Main Gate', lat: 37.39925, lng: -121.89985, w: 34, h: 16 }
    ];

    let state = { status: null, docks: [], drones: [], incomingRequests: [] };
    let selectedDroneId = null;

    function project(lat, lng) {
      const x = ((lng - BOUNDS.minLng) / (BOUNDS.maxLng - BOUNDS.minLng)) * 540 + 30;
      const y = ((BOUNDS.maxLat - lat) / (BOUNDS.maxLat - BOUNDS.minLat)) * 370 + 30;
      return { x, y };
    }

    function unproject(x, y) {
      const lng = BOUNDS.minLng + ((x - 30) / 540) * (BOUNDS.maxLng - BOUNDS.minLng);
      const lat = BOUNDS.maxLat - ((y - 30) / 370) * (BOUNDS.maxLat - BOUNDS.minLat);
      return {
        lat: Number(Math.min(BOUNDS.maxLat + 0.0005, Math.max(BOUNDS.minLat - 0.0005, lat)).toFixed(6)),
        lng: Number(Math.min(BOUNDS.maxLng + 0.0005, Math.max(BOUNDS.minLng - 0.0005, lng)).toFixed(6)),
      };
    }

    function selectedDrone() {
      return state.drones.find((d) => d.droneId === selectedDroneId) || state.drones[0] || null;
    }

    async function postCommand(path, body = {}) {
      const el = document.getElementById('actionStatus');
      try {
        const res = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok) {
          el.textContent = 'Error: ' + (data.error || res.status);
          el.style.color = '#f87171';
        } else {
          el.textContent = 'Command sent: ' + path.split('/').slice(-1)[0];
          el.style.color = '#38bdf8';
          await refreshState();
        }
      } catch (err) {
        el.textContent = 'Request failed: ' + err.message;
        el.style.color = '#f87171';
      }
    }

    function renderMap() {
      const svg = document.getElementById('siteMap');
      const parts = [];
      parts.push('<rect x="30" y="30" width="540" height="370" fill="#0b1528" stroke="#1e293b" />');
      for (const lm of LANDMARKS) {
        const pt = project(lm.lat, lm.lng);
        parts.push(\`<rect x="\${pt.x - lm.w/2}" y="\${pt.y - lm.h/2}" width="\${lm.w}" height="\${lm.h}" rx="3" fill="#1e293b" stroke="#475569" />\`);
        parts.push(\`<text x="\${pt.x}" y="\${pt.y + 4}" text-anchor="middle" fill="#94a3b8" font-size="10">\${lm.name}</text>\`);
      }

      const targetLat = Number(document.getElementById('targetLat').value);
      const targetLng = Number(document.getElementById('targetLng').value);
      if (Number.isFinite(targetLat) && Number.isFinite(targetLng)) {
        const tp = project(targetLat, targetLng);
        parts.push(\`<circle cx="\${tp.x}" cy="\${tp.y}" r="6" fill="none" stroke="#38bdf8" stroke-dasharray="3 2" />\`);
      }

      for (const dock of state.docks) {
        const dp = project(dock.lat, dock.lng);
        parts.push(\`<rect x="\${dp.x - 6}" y="\${dp.y - 6}" width="12" height="12" fill="#0ea5e9" opacity="0.35" stroke="#38bdf8" />\`);
        parts.push(\`<text x="\${dp.x}" y="\${dp.y + 18}" text-anchor="middle" fill="#7dd3fc" font-size="9">\${dock.name}</text>\`);
      }

      for (const drone of state.drones) {
        const pt = project(drone.position.lat, drone.position.lng);
        const isSelected = selectedDrone() && selectedDrone().droneId === drone.droneId;
        const fill = drone.linkLost ? '#ef4444' : isSelected ? '#22c55e' : '#f59e0b';
        if (drone.waypoint) {
          const wp = project(drone.waypoint.lat, drone.waypoint.lng);
          parts.push(\`<line x1="\${pt.x}" y1="\${pt.y}" x2="\${wp.x}" y2="\${wp.y}" stroke="#22c55e" stroke-dasharray="4 3" />\`);
        }
        parts.push(\`<circle cx="\${pt.x}" cy="\${pt.y}" r="\${isSelected ? 8 : 6}" fill="\${fill}" stroke="#ffffff" stroke-width="\${isSelected ? 2 : 1}" />\`);
        parts.push(\`<text x="\${pt.x}" y="\${pt.y - 12}" text-anchor="middle" fill="#f8fafc" font-size="10" font-weight="600">\${drone.name} (\${Math.round(drone.position.altM)}m)</text>\`);
      }
      svg.innerHTML = parts.join('');
    }

    function render() {
      const dot = document.getElementById('connDot');
      const connText = document.getElementById('connText');
      const counters = document.getElementById('countersText');
      if (state.status) {
        dot.className = 'dot' + (state.status.connected ? ' connected' : '');
        connText.textContent = state.status.connected ? 'CSI Connected (' + state.status.telemetryHz + ' Hz)' : 'CSI Disconnected';
        counters.textContent = 'tx:' + state.status.telemetrySentCount + ' vid:' + state.status.videoFramesSentCount;
      }

      if (!selectedDroneId && state.drones.length > 0) {
        selectedDroneId = state.drones[0].droneId;
      }

      const listEl = document.getElementById('droneList');
      listEl.innerHTML = '';
      for (const d of state.drones) {
        const card = document.createElement('div');
        card.className = 'drone-card' + (d.droneId === selectedDroneId ? ' selected' : '');
        card.onclick = () => {
          selectedDroneId = d.droneId;
          render();
        };
        const batText = d.batteryPct === null ? 'Tether AC' : d.batteryPct.toFixed(1) + '%';
        const statusBadge = d.linkLost
          ? '<span class="badge danger">LINK LOST</span>'
          : '<span class="badge ' + (d.flightMode === 'rth' ? 'warn' : 'ok') + '">' + d.flightMode + '</span>';
        card.innerHTML = \`
          <div class="row">
            <strong>\${d.name}</strong>
            \${statusBadge}
          </div>
          <div class="row subtitle">
            <span>\${d.model}</span>
            <span class="mono">\${batText} · \${d.activeStreamId}</span>
          </div>
          <div class="subtitle mono">
            \${d.position.lat.toFixed(5)}, \${d.position.lng.toFixed(5)} · \${d.position.altM.toFixed(1)}m · \${d.speedMps.toFixed(1)}m/s
          </div>
        \`;
        listEl.appendChild(card);
      }

      const active = selectedDrone();
      document.getElementById('selectedHeading').textContent = active
        ? 'Controls: ' + active.name + ' (' + active.model + ')'
        : 'Selected Drone Controls';
      document.getElementById('btnDrainBattery').disabled = !active || active.tethered;
      document.getElementById('btnRecharge').disabled = !active || active.tethered;

      const fieldsEl = document.getElementById('fieldsList');
      fieldsEl.innerHTML = '';
      if (active) {
        for (const key of active.fieldKeys) {
          const isMuted = active.mutedFields.includes(key);
          const field = active.telemetryFields[key];
          const valText = field ? String(field.value) + (field.unit ? ' ' + field.unit : '') : 'MUTED';
          const row = document.createElement('div');
          row.className = 'field-item';
          row.innerHTML = \`
            <div>
              <strong class="mono">\${key}</strong>
              <div class="subtitle mono">\${valText}</div>
            </div>
          \`;
          const btn = document.createElement('button');
          btn.className = isMuted ? 'warn' : 'secondary';
          btn.textContent = isMuted ? 'Resume Field' : 'Stop Field';
          btn.onclick = () => postCommand('/api/drones/' + active.droneId + '/fields/' + encodeURIComponent(key) + '/mute', { muted: !isMuted });
          row.appendChild(btn);
          fieldsEl.appendChild(row);
        }
      }

      const reqEl = document.getElementById('requestList');
      if (state.incomingRequests.length === 0) {
        reqEl.innerHTML = '<div class="subtitle">No incoming requests yet.</div>';
      } else {
        reqEl.innerHTML = '';
        for (const req of state.incomingRequests.slice(-20).reverse()) {
          const item = document.createElement('div');
          item.className = 'request-item';
          item.innerHTML = \`
            <div class="row">
              <strong>\${req.kind}</strong>
              <span class="subtitle mono">\${new Date(req.receivedAt).toLocaleTimeString()}</span>
            </div>
            <div class="subtitle mono">\${JSON.stringify(req.target)}</div>
          \`;
          reqEl.appendChild(item);
        }
      }

      renderMap();
    }

    async function refreshState() {
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (!res.ok) return;
        state = await res.json();
        render();
      } catch {
        // Retry on next poll tick
      }
    }

    document.getElementById('siteMap').addEventListener('click', (event) => {
      const svg = event.currentTarget;
      const rect = svg.getBoundingClientRect();
      const x = ((event.clientX - rect.left) / rect.width) * 600;
      const y = ((event.clientY - rect.top) / rect.height) * 430;
      const coords = unproject(x, y);
      document.getElementById('targetLat').value = coords.lat;
      document.getElementById('targetLng').value = coords.lng;
      const active = selectedDrone();
      if (!active) return;
      const mode = document.getElementById('mapClickMode').value;
      if (mode === 'goto') {
        postCommand('/api/drones/' + active.droneId + '/goto', coords);
      } else if (mode === 'orbit') {
        postCommand('/api/drones/' + active.droneId + '/orbit', {
          ...coords,
          radiusM: Number(document.getElementById('orbitRadius').value),
          speedMps: Number(document.getElementById('orbitSpeed').value),
        });
      } else {
        renderMap();
      }
    });

    document.getElementById('btnTakeOff').onclick = () => {
      const d = selectedDrone();
      if (d) postCommand('/api/drones/' + d.droneId + '/takeoff');
    };
    document.getElementById('btnHover').onclick = () => {
      const d = selectedDrone();
      if (d) postCommand('/api/drones/' + d.droneId + '/hover');
    };
    document.getElementById('btnGoTo').onclick = () => {
      const d = selectedDrone();
      if (!d) return;
      postCommand('/api/drones/' + d.droneId + '/goto', {
        lat: Number(document.getElementById('targetLat').value),
        lng: Number(document.getElementById('targetLng').value),
      });
    };
    document.getElementById('btnOrbit').onclick = () => {
      const d = selectedDrone();
      if (!d) return;
      postCommand('/api/drones/' + d.droneId + '/orbit', {
        lat: Number(document.getElementById('targetLat').value),
        lng: Number(document.getElementById('targetLng').value),
        radiusM: Number(document.getElementById('orbitRadius').value),
        speedMps: Number(document.getElementById('orbitSpeed').value),
      });
    };
    document.getElementById('btnRth').onclick = () => {
      const d = selectedDrone();
      if (d) postCommand('/api/drones/' + d.droneId + '/rth');
    };
    document.getElementById('btnToggleStream').onclick = () => {
      const d = selectedDrone();
      if (d) postCommand('/api/drones/' + d.droneId + '/stream');
    };
    document.getElementById('btnApplyGimbal').onclick = () => {
      const d = selectedDrone();
      if (!d) return;
      postCommand('/api/drones/' + d.droneId + '/gimbal', {
        gimbalPitchDeg: Number(document.getElementById('gimbalPitch').value),
        gimbalYawDeg: Number(document.getElementById('gimbalYaw').value),
        zoom: Number(document.getElementById('gimbalZoom').value),
      });
    };
    document.getElementById('btnLinkLoss').onclick = () => {
      const d = selectedDrone();
      if (!d) return;
      postCommand('/api/drones/' + d.droneId + '/link-loss', {
        durationSec: Number(document.getElementById('linkLossSec').value),
      });
    };
    document.getElementById('btnDrainBattery').onclick = () => {
      const d = selectedDrone();
      if (d) postCommand('/api/drones/' + d.droneId + '/drain-battery', { ratePctPerSec: 6 });
    };
    document.getElementById('btnRecharge').onclick = () => {
      const d = selectedDrone();
      if (d) postCommand('/api/drones/' + d.droneId + '/recharge');
    };

    refreshState();
    setInterval(refreshState, 500);
  </script>
</body>
</html>`;
}

function applyStreamHook(
  service: DroneSimulatorService,
  droneId: string,
  action: string,
  body: Record<string, unknown>,
): void {
  const streamId =
    typeof body.streamId === 'string' && body.streamId.length > 0 ? body.streamId : 'rgb';
  if (action === 'freeze') {
    service.freezeStream(droneId, streamId);
    return;
  }
  if (action === 'resume') {
    service.resumeStream(droneId, streamId);
    return;
  }
  if (action === 'encode') {
    service.setStreamEncode(droneId, streamId, {
      ...(typeof body.width === 'number' ? { width: body.width } : {}),
      ...(typeof body.height === 'number' ? { height: body.height } : {}),
      ...(typeof body.jpegQuality === 'number' ? { jpegQuality: body.jpegQuality } : {}),
    });
    return;
  }
  const lat = body.lat;
  const lng = body.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number') {
    throw new Error('Detection needs lat and lng');
  }
  const confidence = typeof body.confidence === 'number' ? body.confidence : 0.9;
  service.publishCsi({
    type: 'drone.detection',
    droneId,
    capturedAt: Date.now(),
    streamId,
    label: typeof body.label === 'string' && body.label.length > 0 ? body.label : 'person',
    confidence,
    lat,
    lng,
  });
}

export async function startCockpitServer(
  options: CockpitServerOptions,
): Promise<CockpitServerHandle> {
  const host = options.host ?? '127.0.0.1';
  const html = renderCockpitHtml();

  const server = http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const rawUrl = req.url ?? '/';
    const pathname = new URL(rawUrl, 'http://localhost').pathname;

    if (method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (method === 'GET' && pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, buildStatePayload(options.service));
      return;
    }

    const fieldMuteMatch = /^\/api\/drones\/([^/]+)\/fields\/([^/]+)\/mute$/.exec(pathname);
    if (method === 'POST' && fieldMuteMatch) {
      const droneId = decodeURIComponent(fieldMuteMatch[1]!);
      const fieldKey = decodeURIComponent(fieldMuteMatch[2]!);
      const drone = options.service.getDrone(droneId);
      if (!drone) {
        sendJson(res, 404, { error: 'Drone not found' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const muted = typeof body.muted === 'boolean' ? body.muted : true;
        drone.setFieldMuted(fieldKey, muted);
        sendJson(res, 200, { ok: true, drone: drone.getSnapshot() });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    const streamHookMatch = /^\/api\/drones\/([^/]+)\/(freeze|resume|encode|detection)$/.exec(
      pathname,
    );
    if (method === 'POST' && streamHookMatch) {
      const droneId = decodeURIComponent(streamHookMatch[1]!);
      const action = streamHookMatch[2]!;
      if (!options.service.getDrone(droneId)) {
        sendJson(res, 404, { error: 'Drone not found' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        applyStreamHook(options.service, droneId, action, body);
        sendJson(res, 200, { ok: true });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    const commandMatch =
      /^\/api\/drones\/([^/]+)\/(takeoff|hover|rth|goto|orbit|gimbal|stream|link-loss|drain-battery|recharge)$/.exec(
        pathname,
      );
    if (method === 'POST' && commandMatch) {
      const droneId = decodeURIComponent(commandMatch[1]!);
      const action = commandMatch[2]!;
      const drone = options.service.getDrone(droneId);
      if (!drone) {
        sendJson(res, 404, { error: 'Drone not found' });
        return;
      }

      try {
        const body = await readJsonBody(req);
        const nowMs = Date.now();
        switch (action) {
          case 'takeoff':
            drone.takeOff(asOptionalFiniteNumber(body.altM), nowMs);
            break;
          case 'hover':
            drone.hover(nowMs);
            break;
          case 'rth':
            drone.returnToDock('operator_command', nowMs);
            break;
          case 'goto': {
            const coords = asRequiredCoords(body);
            if (!coords) {
              sendJson(res, 400, { error: 'Valid lat and lng are required' });
              return;
            }
            drone.goToWaypoint(coords.lat, coords.lng, asOptionalFiniteNumber(body.altM), nowMs);
            break;
          }
          case 'orbit': {
            const coords = asRequiredCoords(body);
            if (!coords) {
              sendJson(res, 400, { error: 'Valid lat and lng are required' });
              return;
            }
            drone.orbitPoint(
              coords.lat,
              coords.lng,
              asOptionalFiniteNumber(body.radiusM),
              asOptionalFiniteNumber(body.speedMps),
              asOptionalFiniteNumber(body.altM),
              nowMs,
            );
            break;
          }
          case 'gimbal':
            drone.setGimbal({
              gimbalPitchDeg: asOptionalFiniteNumber(body.gimbalPitchDeg),
              gimbalYawDeg: asOptionalFiniteNumber(body.gimbalYawDeg),
              zoom: asOptionalFiniteNumber(body.zoom),
              streamId: typeof body.streamId === 'string' ? body.streamId : undefined,
            });
            break;
          case 'stream': {
            const kind = body.kind === 'rgb' || body.kind === 'thermal' ? body.kind : undefined;
            drone.toggleStream(kind);
            break;
          }
          case 'link-loss': {
            const durationSec = Math.max(
              1,
              Math.min(300, asOptionalFiniteNumber(body.durationSec) ?? 6),
            );
            drone.forceLinkLoss(durationSec * 1_000, nowMs);
            break;
          }
          case 'drain-battery': {
            const rate = Math.max(
              0.1,
              Math.min(50, asOptionalFiniteNumber(body.ratePctPerSec) ?? 5),
            );
            drone.setFastDrain(rate);
            break;
          }
          case 'recharge':
            drone.recharge();
            break;
        }
        sendJson(res, 200, { ok: true, drone: drone.getSnapshot(nowMs) });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('error', onError);
      reject(error);
    };
    server.once('error', onError);
    server.listen(options.port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address !== null ? address.port : options.port;
  return {
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    async close(): Promise<void> {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
