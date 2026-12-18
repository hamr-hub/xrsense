// XRSense web console — vanilla ES module, no external dependencies.
import {
  drawTimeChart, drawSparkline, drawWaterfall, drawRoomMap, drawEmpty, fmtClock, hexA,
} from './charts.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, opts = {}) {
  const init = { ...opts, headers: { ...(opts.headers || {}) } };
  if (opts.body && typeof opts.body !== 'string') {
    init.body = JSON.stringify(opts.body);
    init.headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, init);
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) {
    const msg = (data && (data.detail || data.error)) || `请求失败 (${res.status})`;
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
  return data;
}

function toast(msg, type = 'ok') {
  const root = $('#toast-root');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 320); }, 3600);
}

const EVENT_LABEL = {
  presence_start: '检测到有人', presence_end: '人员离开', zone_change: '区域切换',
  model_trained: '模型已训练', source_changed: '数据源切换', zones_updated: '区域配置更新',
};
const SOURCE_LABEL = { live: '实时采集', synthetic: '合成模拟', replay: '回放', idle: '空闲' };
const SOURCE_BADGE = { live: 'badge-live', synthetic: 'badge-syn', replay: 'badge-replay', idle: 'badge-idle' };
const STATION_COLORS = ['#22d3ee', '#a78bfa', '#f59e0b', '#34d399', '#fb7185', '#60a5fa'];
const MAX_PTS = 1500;

const state = {
  snapshot: null, status: null, model: null, zones: null, events: [],
  stationsBuf: {}, motionBuf: [], wsConnected: false, view: 'overview',
  viewCtx: null, stationColors: {}, lastHistoryLoad: 0, cal: null,
};

function stationColor(mac) {
  if (!state.stationColors[mac]) {
    const n = Object.keys(state.stationColors).length;
    state.stationColors[mac] = STATION_COLORS[n % STATION_COLORS.length];
  }
  return state.stationColors[mac];
}
function stationShort(mac) { return mac ? mac.slice(-5).replace(':', '') : '—'; }
function fmtNum(v, digits = 1, suffix = '') { return (v === null || v === undefined || !Number.isFinite(Number(v))) ? '—' : `${Number(v).toFixed(digits)}${suffix}`; }
function fmtDur(s) {
  s = Math.max(0, Math.round(s || 0));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
  return `${Math.floor(s / 3600)} 时 ${Math.floor((s % 3600) / 60)} 分`;
}
function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts * 1000), p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function zoneName(id) {
  if (!id) return '—';
  const z = (state.zones?.zones || []).find((x) => x.id === id);
  return z ? z.name : id;
}
function eventText(ev) {
  const base = EVENT_LABEL[ev.kind] || ev.kind;
  if (ev.kind === 'zone_change') {
    const prev = ev.meta?.previous ? zoneName(ev.meta.previous) : null;
    if (!ev.zone) return prev ? `离开 ${prev} · 定位失效` : '定位失效（无法判定区域）';
    return `${prev ? prev + ' → ' : ''}${zoneName(ev.zone)}${ev.confidence ? `（置信 ${(ev.confidence * 100).toFixed(0)}%）` : ''}`;
  }
  if (ev.kind === 'presence_start') return `检测到有人${ev.zone ? ' · ' + zoneName(ev.zone) : ''}`;
  if (ev.kind === 'presence_end') return `人员离开${ev.meta?.duration_s ? ' · 停留 ' + fmtDur(ev.meta.duration_s) : ''}`;
  if (ev.kind === 'source_changed') return `数据源切换为 ${SOURCE_LABEL[ev.meta?.source] || ev.meta?.source || '—'}`;
  if (ev.kind === 'model_trained') return `模型已训练 · 留出准确率 ${ev.meta?.accuracy ?? '—'} · 样本 ${ev.meta?.n_total ?? '—'}`;
  return base;
}

// ------------------------------------------------------------------ buffers
function pushCap(arr, v, max = MAX_PTS) { arr.push(v); if (arr.length > max) arr.splice(0, arr.length - max); }

function ingestSnapshot(snap) {
  if (!snap) return;
  const t = snap.t;
  if (t && (!state.motionBuf.length || state.motionBuf[state.motionBuf.length - 1][0] !== t)) {
    pushCap(state.motionBuf, [t, snap.motion ?? 0]);
  }
  for (const [mac, st] of Object.entries(snap.stations || {})) {
    const b = state.stationsBuf[mac] || (state.stationsBuf[mac] = { t: [], ack: [], sig: [], rx: [], tx: [], inactive: [], z: [] });
    if (b.t.length && b.t[b.t.length - 1] === t) continue;
    pushCap(b.t, t); pushCap(b.ack, st.ack_avg); pushCap(b.sig, st.signal_avg);
    pushCap(b.rx, st.rx_kbps); pushCap(b.tx, st.tx_kbps); pushCap(b.inactive, st.inactive_ms);
    pushCap(b.z, st.z ?? 0);
  }
}

async function loadZones() {
  try { state.zones = await api('/api/zones'); } catch (e) { console.warn('loadZones failed', e); }
  return state.zones;
}

async function loadHistory(seconds = 600) {
  try {
    const h = await api(`/api/history?seconds=${seconds}`);
    const states = h.states || [];
    if (states.length >= 2) {
      state.motionBuf = states.map((s) => [s.ts, s.motion]);
    }
    const sb = {};
    for (const [mac, st] of Object.entries(h.stations || {})) {
      const b = { t: st.ts.slice(), ack: [], sig: [], rx: [], tx: [], inactive: [], z: [] };
      b.ack = st.ts.map((_, i) => (st.ack_avg ? st.ack_avg[i] : null));
      b.sig = st.ts.map((_, i) => (st.signal ? st.signal[i] : null));
      b.rx = st.rx_kbps.slice(); b.tx = st.tx_kbps.slice(); b.inactive = st.inactive_ms.slice();
      b.z = st.ts.map(() => 0);
      if (!state.stationsBuf[mac]) sb[mac] = b;
    }
    // keep live buffers if they are fresher than history for that station
    for (const [mac, b] of Object.entries(sb)) state.stationsBuf[mac] = b;
    state.lastHistoryLoad = Date.now();
  } catch (e) { console.warn('loadHistory failed', e); }
}

function seriesOf(metric) {
  // returns [{label, color, data:[[t,v]]}] per station
  return Object.keys(state.stationsBuf).sort().map((mac) => {
    const b = state.stationsBuf[mac];
    const data = [];
    for (let i = 0; i < b.t.length; i++) if (b[metric][i] !== null && b[metric][i] !== undefined) data.push([b.t[i], b[metric][i]]);
    return { label: stationShort(mac), mac, color: stationColor(mac), data };
  });
}

// ------------------------------------------------------------------ top-level
function applySnapshot(snap) {
  state.snapshot = snap;
  ingestSnapshot(snap);
  updateChrome();
  if (state.viewCtx && state.viewCtx.onSnapshot) state.viewCtx.onSnapshot(snap);
}

async function stopCalibration() {
  try {
    const r = await api('/api/calibration/stop', { method: 'POST' });
    toast(`已保存校准：${r.result.label}（${r.result.windows} 个窗口）`);
    await refreshStatus();
    if (state.viewCtx?.refreshCal) await state.viewCtx.refreshCal();
  } catch (e) { toast(e.message, 'err'); }
}

function updateChrome() {
  const snap = state.snapshot, status = state.status;
  const src = snap?.source || status?.source || 'idle';
  const badge = $('#source-badge');
  badge.textContent = src === 'synthetic' ? 'SYNTHETIC 模拟' : (SOURCE_LABEL[src] || src).toUpperCase();
  badge.className = `badge ${SOURCE_BADGE[src] || 'badge-idle'}`;
  const wsb = $('#ws-badge');
  wsb.textContent = state.wsConnected ? '实时连接' : '未连接';
  wsb.className = `badge ${state.wsConnected ? 'badge-ok' : 'badge-err'}`;
  $('#synthetic-banner').classList.toggle('hidden', !(snap?.synthetic || src === 'synthetic'));
  const router = status?.router || {};
  $('#sb-router').textContent = `路由器 ${router.host || '—'}${router.port ? ':' + router.port : ''} · ${router.iface || '—'}`;
  $('#sb-uptime').textContent = status ? `运行 ${fmtDur(status.uptime_s)} · 站点 ${status.stations ?? 0}` : '运行 —';
  const dot = $('#sb-dot');
  const conn = snap?.source_status?.connected ?? status?.source_status?.connected;
  dot.className = `dot ${conn ? 'ok' : (src === 'idle' ? '' : 'warn')} ${src !== 'idle' ? 'pulse' : ''}`;
  $('#sb-source').textContent = `${SOURCE_LABEL[src] || src}${conn ? '' : (src === 'idle' ? '' : ' · 连接中')}`;
  // calibration banner (built once per calibration; text updated in place so
  // the stop button is never replaced while the user is clicking it)
  const calEl = $('#cal-banner');
  const cal = snap?.calibration;
  if (cal && cal.active) {
    const key = `${cal.label || ''}|${cal.zone || ''}`;
    if (calEl.dataset.key !== key) {
      calEl.dataset.key = key;
      calEl.innerHTML = `<span class="dot ok pulse"></span><b>正在采集校准样本：</b>${esc(cal.label || '')}
        ${cal.zone ? '· ' + esc(zoneName(cal.zone)) : '· 空白基线'} · <span id="cal-banner-text"></span>
        <button class="btn btn-sm btn-danger" id="cal-banner-stop">停止并保存</button>`;
      $('#cal-banner-stop').onclick = stopCalibration;
    }
    const t = $('#cal-banner-text');
    if (t) t.textContent = `已用 ${cal.elapsed_s}s · 已采集 ${cal.windows} 个窗口`;
    calEl.classList.remove('hidden');
  } else {
    if (calEl.dataset.key !== 'off') { calEl.dataset.key = 'off'; calEl.classList.add('hidden'); }
  }
  const { model } = state;
  if (status?.model && (!model || status.model.created !== model.created)) state.model = status.model;
}

async function refreshStatus() {
  try {
    const st = await api('/api/status');
    state.status = st;
    if (st.model) state.model = st.model;
    updateChrome();
    if (state.viewCtx && state.viewCtx.onStatus) state.viewCtx.onStatus(st);
  } catch (e) { /* keep going */ }
}

function handleEvent(ev) {
  state.events.unshift(ev);
  if (state.events.length > 300) state.events.length = 300;
  if (state.viewCtx && state.viewCtx.onEvent) state.viewCtx.onEvent(ev);
}

function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  let ws;
  try { ws = new WebSocket(`${proto}://${location.host}/ws/live`); } catch (e) { setTimeout(connectWS, 2000); return; }
  ws.onopen = () => { state.wsConnected = true; updateChrome(); };
  ws.onmessage = (e) => {
    let msg; try { msg = JSON.parse(e.data); } catch (err) { return; }
    if (msg.type === 'hello') {
      state.status = msg.status; state.wsConnected = true;
      if (state.status?.model) state.model = state.status.model;
      if (state.status?.settings) state.settings = state.status.settings;
      applySnapshot(msg.snapshot);
    } else if (msg.type === 'tick') {
      applySnapshot(msg.snapshot);
    } else if (msg.type === 'event') {
      handleEvent(msg.event);
    }
  };
  ws.onclose = () => { state.wsConnected = false; updateChrome(); setTimeout(connectWS, 2000); };
  ws.onerror = () => { try { ws.close(); } catch (e) { /* noop */ } };
}

// frame timer for canvas charts
setInterval(() => {
  const v = state.viewCtx;
  if (v && v.onFrame) {
    try { v.onFrame(); } catch (e) { console.warn('frame error', e); }
  }
}, 250);
setInterval(() => { $('#clock').textContent = new Date().toLocaleString('zh-CN', { hour12: false }); }, 1000);

// ==========================================================================
// VIEW: 总览
// ==========================================================================
const OverviewView = {
  windowS: 120,
  mount(el) {
    el.innerHTML = `
      <div class="grid cols-4">
        <div class="card kpi kpi-presence-off" id="ov-presence-card">
          <div class="kpi-label">人员状态</div>
          <div class="kpi-value" id="ov-presence">—</div>
          <div class="kpi-sub" id="ov-presence-sub">等待数据…</div>
        </div>
        <div class="card kpi kpi-zone">
          <div class="kpi-label">当前位置（区域）</div>
          <div class="kpi-value small-v" id="ov-zone">—</div>
          <div class="meter"><i id="ov-conf-bar" style="width:0%"></i></div>
          <div class="kpi-sub" id="ov-zone-sub" style="margin-top:6px">尚未训练定位模型</div>
        </div>
        <div class="card kpi">
          <div class="kpi-label">运动指数</div>
          <div class="kpi-value" id="ov-motion">0.00</div>
          <div class="meter"><i id="ov-motion-bar" style="width:0%"></i><span class="mark" id="ov-mark-exit"></span><span class="mark exit" id="ov-mark-enter"></span></div>
          <canvas class="spark" id="ov-spark" style="height:34px"></canvas>
        </div>
        <div class="card kpi">
          <div class="kpi-label">数据源</div>
          <div class="kpi-value small-v" id="ov-source">—</div>
          <div class="kpi-sub" id="ov-source-sub">—</div>
        </div>
      </div>
      <div class="grid cols-3-2 mt">
        <section class="card">
          <div class="card-head">
            <div><div class="card-title">运动指数（0–3 显示范围）</div><div class="card-sub">高于“进入阈值”并持续 1.5s 判为有人；低于“退出阈值”持续一段时间判为无人</div></div>
            <div class="tabs" id="ov-win-tabs">
              <button class="tab" data-w="60">60s</button><button class="tab active" data-w="120">120s</button><button class="tab" data-w="300">300s</button>
            </div>
          </div>
          <div class="chart-box" style="height:150px"><canvas id="ov-motion-chart"></canvas></div>
          <div class="card-title" style="margin-top:12px">链路平均 ACK RSSI（dBm）</div>
          <div class="chart-box" style="height:170px"><canvas id="ov-rssi-chart"></canvas></div>
          <div class="legend mt" id="ov-rssi-legend"></div>
        </section>
        <section class="card">
          <div class="card-head"><div><div class="card-title">房间分布</div><div class="card-sub">高亮区域 = 当前定位结果</div></div></div>
          <div class="room-wrap"><canvas id="ov-map"></canvas></div>
          <div class="legend mt" id="ov-map-legend"></div>
        </section>
      </div>
      <div class="grid cols-3-2 mt">
        <section class="card">
          <div class="card-head"><div class="card-title">最近事件</div><button class="btn btn-sm" id="ov-refresh-events">刷新</button></div>
          <div class="feed" id="ov-feed"></div>
        </section>
        <section class="card">
          <div class="card-head"><div class="card-title">已连接站点（WiFi 链路）</div><span class="card-sub" id="ov-st-count"></span></div>
          <div class="st-list" id="ov-stations"></div>
        </section>
      </div>`;
    $$('#ov-win-tabs .tab', el).forEach((b) => {
      b.onclick = () => {
        $$('#ov-win-tabs .tab', el).forEach((x) => x.classList.remove('active'));
        b.classList.add('active'); this.windowS = Number(b.dataset.w);
      };
    });
    $('#ov-refresh-events', el).onclick = () => refreshEvents();
    if (!state.zones) loadZones();
    loadHistory(600).then(() => refreshEvents());
  },
  async refresh() { await loadHistory(600); await refreshEvents(); },
  onEvent() { renderFeed(); },
  onStatus() { this.updateFromSnapshot(); },
  onSnapshot(snap) {
    this.snap = snap;
    this.updateFromSnapshot();
  },
  updateFromSnapshot() {
    const snap = state.snapshot; const el = $('#view'); if (!snap || !el || !$('#ov-presence', el)) return;
    const pres = snap.presence;
    const pc = $('#ov-presence-card', el);
    const sr = snap.sensing_reason || '';
    const unknown = snap.source === 'live' && (
      snap.sensing_available === false ||
      sr === 'no_clients' || sr === 'no_active' || sr === 'disconnected' || sr === 'starting');
    const reasonText = {
      no_clients: '当前没有已关联的 WiFi 终端（T0 需要至少一台已连接设备）',
      no_active: '已关联终端处于休眠/空闲（inactive ≥ 5 s）',
      disconnected: '路由器采集连接未建立',
      starting: '采集连接建立中…',
    }[sr] || '当前没有可用的链路遥测';
    if (unknown) {
      pc.className = 'card kpi kpi-presence-unknown';
      $('#ov-presence', el).textContent = '无法判定';
      $('#ov-presence-sub', el).textContent = reasonText;
    } else {
      pc.className = `card kpi ${pres ? 'kpi-presence-on' : 'kpi-presence-off'}`;
      $('#ov-presence', el).textContent = pres ? '有人' : '无人';
      $('#ov-presence-sub', el).textContent = pres ? `已持续 ${fmtDur(snap.presence_seconds)}` : (snap.motion > 0.2 ? `检测到活动迹象（运动指数 ${snap.motion.toFixed(2)}）` : '检测到终端但环境静止');
    }
    $('#ov-zone', el).textContent = snap.zone ? zoneName(snap.zone) : (snap.model_ready ? (pres ? '定位中…' : '无人') : '未训练');
    const conf = snap.zone ? (snap.zone_confidence || 0) : 0;
    $('#ov-conf-bar', el).style.width = `${Math.round(conf * 100)}%`;
    $('#ov-zone-sub', el).textContent = snap.model_ready
      ? (snap.zone ? `置信度 ${(conf * 100).toFixed(0)}% · 区域 ${snap.zone}` : (snap.zone_error ? '模型错误：' + snap.zone_error : '等待稳定预测'))
      : '尚未训练定位模型，请到“房间与定位”完成校准';
    const m = snap.motion || 0;
    $('#ov-motion', el).textContent = m.toFixed(2);
    const scaleMax = 3.0;
    $('#ov-motion-bar', el).style.width = `${Math.min(100, (m / scaleMax) * 100)}%`;
    const th = snap.thresholds || {};
    $('#ov-mark-enter', el).style.left = `${Math.min(100, ((th.motion_enter ?? 1) / scaleMax) * 100)}%`;
    $('#ov-mark-exit', el).style.left = `${Math.min(100, ((th.motion_exit ?? 0.5) / scaleMax) * 100)}%`;
    const src = snap.source;
    $('#ov-source', el).textContent = SOURCE_LABEL[src] || src;
    const ss = snap.source_status || {};
    const parts = [];
    const stN = Object.keys(snap.stations || {}).length;
    parts.push(`站点 ${stN}`);
    if (src === 'live' && stN === 0) parts.push('无关联终端');
    if (ss.rate_hz) parts.push(`采样 ${ss.rate_hz} Hz`);
    if (ss.latency_ms) parts.push(`延迟 ${ss.latency_ms} ms`);
    if (ss.connected === false && src !== 'idle') parts.push(ss.last_error ? '连接异常' : '连接中…');
    $('#ov-source-sub', el).textContent = parts.join(' · ');
    // stations
    const stRoot = $('#ov-stations', el);
    const macs = Object.keys(snap.stations || {});
    $('#ov-st-count', el).textContent = macs.length ? `${macs.length} 个` : '';
    if (!macs.length) {
      stRoot.innerHTML = `<div class="muted small">暂无已连接的 WiFi 站点${src === 'live' ? '（路由器上当前没有关联终端，或采集连接尚未建立）' : ''}</div>`;
    } else {
      stRoot.innerHTML = macs.sort().map((mac) => {
        const s = snap.stations[mac];
        return `<div class="st-item">
          <span class="dot ${s.active ? 'ok' : ''}"></span>
          <div style="flex:1;min-width:0">
            <div class="st-mac">${esc(mac)} <span class="muted small">· ${s.active ? '活跃' : '休眠/空闲'}</span></div>
            <div class="st-grid">
              <span>RSSI <b>${fmtNum(s.signal_avg ?? s.signal, 0)}</b></span>
              <span>ACK <b>${fmtNum(s.ack_avg, 0)}</b></span>
              <span>RX <b>${fmtNum(s.rx_kbps, 0)}</b> Mbps</span>
              <span>TX <b>${fmtNum(s.tx_kbps, 0)}</b> Mbps</span>
              <span>inactive <b>${fmtNum(s.inactive_ms, 0)}</b> ms</span>
              <span>波动 z <b>${fmtNum(s.z, 2)}</b></span>
              <span>重试 <b>${fmtNum(s.tx_retries, 0)}</b></span>
              <span>连接 <b>${fmtNum((s.connected_s || 0) / 60, 0)}</b> 分</span>
            </div>
          </div>
        </div>`;
      }).join('');
    }
    const zlist = state.zones?.zones || [];
    $('#ov-map-legend', el).innerHTML = zlist.map((z) => `<span><i style="background:${esc(z.color)}"></i>${esc(z.name)}</span>`).join('');
  },
  onFrame() {
    const el = $('#view'); if (!el || !$('#ov-motion-chart', el)) return;
    const snap = state.snapshot;
    const now = snap?.t || Date.now() / 1000;
    // sparkline
    const recent = state.motionBuf.filter((p) => p[0] >= now - 60).map((p) => p[1]);
    drawSparkline($('#ov-spark', el), recent, { color: '#22d3ee', yMax: 2.5 });
    // motion chart
    const th = snap?.thresholds || {};
    drawTimeChart($('#ov-motion-chart', el), [{ label: '运动指数', color: '#22d3ee', data: state.motionBuf, fill: true, width: 2 }], {
      windowS: this.windowS, now, yMin: 0, yMax: 4, minSpan: 1,
      thresholds: [
        { value: th.motion_enter ?? 1, color: 'rgba(245,158,11,0.85)', label: '进入' },
        { value: th.motion_exit ?? 0.5, color: 'rgba(148,163,184,0.8)', label: '退出' },
      ],
    });
    // rssi chart
    const series = seriesOf('ack');
    drawTimeChart($('#ov-rssi-chart', el), series, { windowS: this.windowS, now, minSpan: 4, emptyText: '等待链路数据…' });
    $('#ov-rssi-legend', el).innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)} ACK avg</span>`).join('');
    // map
    const map = $('#ov-map', el);
    if (state.zones) {
      drawRoomMap(map, {
        room: state.zones.room, router: state.zones.router, zones: state.zones.zones,
        activeZone: snap?.zone || null, probs: snap?.zone_probs || null,
        hint: snap?.zone ? `当前：${zoneName(snap.zone)}` : '',
      });
    }
  },
};

function renderFeed() {
  const el = $('#ov-feed'); if (!el) return;
  const evs = state.events.slice(0, 12);
  if (!evs.length) { el.innerHTML = '<div class="muted small">暂无事件</div>'; return; }
  el.innerHTML = evs.map((ev) => `<div class="feed-item k-${esc(ev.kind)}">
      <span class="feed-t">${fmtClock(ev.ts_start || ev.ts_end)}</span>
      <span class="feed-x">${esc(eventText(ev))}</span>
    </div>`).join('');
}

async function refreshEvents() {
  try {
    const r = await api('/api/events?limit=30');
    state.events = r.events || [];
    if (state.view === 'overview') renderFeed();
  } catch (e) { /* ignore */ }
}

// ==========================================================================
// VIEW: 实时信号
// ==========================================================================
const LiveView = {
  station: null, windowS: 120, metric: 'ack_avg', bgTimer: null,
  mount(el) {
    el.innerHTML = `
      <div class="card">
        <div class="card-head">
          <div><div class="card-title">站点选择</div><div class="card-sub">每个已关联的 WiFi 终端都是一条感知链路</div></div>
          <div class="tabs" id="lv-st-tabs"></div>
        </div>
        <div class="chart-box" style="height:190px"><canvas id="lv-chart1"></canvas></div>
        <div class="legend" id="lv-legend1" style="margin-top:6px"></div>
      </div>
      <div class="grid cols-2 mt">
        <section class="card">
          <div class="card-head"><div class="card-title">接收 / 发送速率（Mbps）</div></div>
          <div class="chart-box" style="height:170px"><canvas id="lv-chart2"></canvas></div>
        </section>
        <section class="card">
          <div class="card-head"><div class="card-title">站点静默时长 inactive（ms）</div></div>
          <div class="chart-box" style="height:170px"><canvas id="lv-chart3"></canvas></div>
        </section>
      </div>
      <div class="grid cols-3-2 mt">
        <section class="card">
          <div class="card-head">
            <div><div class="card-title">动态分量时频谱（瀑布图）</div><div class="card-sub">去 6s 慢变化后的 STFT；人体运动/呼吸会在低频段形成能量带</div></div>
            <div class="form-row">
              <select id="lv-spec-station" style="width:150px"></select>
              <select id="lv-spec-metric" style="width:130px">
                <option value="ack_avg">ACK RSSI</option><option value="signal">signal</option>
                <option value="signal_avg">signal_avg</option><option value="rx_kbps">RX 速率</option>
                <option value="inactive_ms">inactive</option>
              </select>
            </div>
          </div>
          <div class="chart-box" style="height:210px"><canvas id="lv-waterfall"></canvas></div>
        </section>
        <section class="card">
          <div class="card-head"><div class="card-title">当前站点遥测（原始字段）</div><div class="tabs" id="lv-win-tabs">
            <button class="tab" data-w="60">60s</button><button class="tab active" data-w="120">120s</button><button class="tab" data-w="300">300s</button>
          </div></div>
          <div class="table-wrap"><table class="tbl" id="lv-table"></table></div>
        </section>
      </div>`;
    $$('#lv-win-tabs .tab', el).forEach((b) => b.onclick = () => {
      $$('#lv-win-tabs .tab', el).forEach((x) => x.classList.remove('active')); b.classList.add('active');
      this.windowS = Number(b.dataset.w);
    });
    $('#lv-spec-station', el).onchange = (e) => { this.specStation = e.target.value; this.refreshSpec(); };
    $('#lv-spec-metric', el).onchange = (e) => { this.metric = e.target.value; this.refreshSpec(); };
    this.refreshSpec();
    this.bgTimer = setInterval(() => this.refreshSpec(), 5000);
  },
  unmount() { if (this.bgTimer) { clearInterval(this.bgTimer); this.bgTimer = null; } },
  refresh() { this.refreshSpec(); },
  async refreshSpec() {
    const sel = $('#lv-spec-station'); if (!sel) return;
    const macs = Object.keys(state.stationsBuf).sort();
    const cur = this.specStation || macs[0] || '';
    if (sel.options.length !== macs.length || Array.from(sel.options).some((o, i) => o.value !== macs[i])) {
      sel.innerHTML = macs.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('') || '<option value="">无站点</option>';
      if (macs.includes(cur)) sel.value = cur; else { sel.value = macs[0] || ''; this.specStation = macs[0] || null; }
    }
    const mac = this.specStation || macs[0];
    if (!mac) { drawEmpty($('#lv-waterfall'), '暂无站点数据'); return; }
    try {
      const sg = await api(`/api/spectrogram?station=${encodeURIComponent(mac)}&seconds=60&metric=${this.metric}`);
      const d = sg.stations?.[mac];
      const wf = $('#lv-waterfall');
      if (wf) drawWaterfall(wf, d, { rangeDb: 30 });
    } catch (e) { /* ignore transient */ }
  },
  onSnapshot(snap) {
    const el = $('#view'); if (!el || !$('#lv-table', el)) return;
    const tabs = $('#lv-st-tabs', el);
    const macs = Object.keys(snap.stations || {}).sort();
    if (!macs.includes(this.station)) this.station = macs[0] || null;
    tabs.innerHTML = macs.map((m) => `<button class="tab ${m === this.station ? 'active' : ''}" data-m="${esc(m)}">${esc(m)}</button>`).join('') || '<span class="muted small">无站点</span>';
    $$('.tab', tabs).forEach((b) => b.onclick = () => { this.station = b.dataset.m; this.onSnapshot(state.snapshot); });
    // table
    const rows = macs.map((m) => {
      const s = snap.stations[m];
      return `<tr${m === this.station ? ' style="background:rgba(34,211,238,0.06)"' : ''}>
        <td class="mono small">${esc(m)}</td><td>${s.active ? '<span class="badge badge-ok">活跃</span>' : '<span class="badge badge-idle">空闲</span>'}</td>
        <td class="num">${fmtNum(s.signal, 0)}</td><td class="num">${fmtNum(s.signal_avg, 0)}</td>
        <td class="num">${fmtNum(s.ack, 0)}</td><td class="num">${fmtNum(s.ack_avg, 0)}</td>
        <td class="num">${fmtNum(s.rx_kbps, 0)}</td><td class="num">${fmtNum(s.tx_kbps, 0)}</td>
        <td class="num">${fmtNum(s.inactive_ms, 0)}</td><td class="num">${fmtNum(s.z, 2)}</td></tr>`;
    }).join('');
    $('#lv-table', el).innerHTML = `<thead><tr><th>站点 MAC</th><th>状态</th><th>RSSI</th><th>RSSI avg</th><th>ACK</th><th>ACK avg</th><th>RX Mbps</th><th>TX Mbps</th><th>inactive ms</th><th>波动 z</th></tr></thead><tbody>${rows || '<tr><td colspan="10" class="muted">暂无站点</td></tr>'}</tbody>`;
  },
  onFrame() {
    const el = $('#view'); if (!el || !$('#lv-chart1', el)) return;
    const snap = state.snapshot; const now = snap?.t || Date.now() / 1000;
    const mac = this.station;
    let sel;
    if (mac && state.stationsBuf[mac]) {
      const b = state.stationsBuf[mac]; const col = stationColor(mac);
      const mk = (arr) => b.t.map((t, i) => [t, arr[i]]);
      drawTimeChart($('#lv-chart1', el), [
        { label: 'ACK avg', color: col, data: mk(b.ack), width: 2 },
        { label: 'signal avg', color: '#f59e0b', data: mk(b.sig), width: 1.5 },
      ], { windowS: this.windowS, now, minSpan: 4, emptyText: '等待数据…' });
      $('#lv-legend1', el).innerHTML = `<span><i style="background:${col}"></i>${stationShort(mac)} ACK avg (dBm)</span><span><i style="background:#f59e0b"></i>signal avg (dBm)</span>`;
      drawTimeChart($('#lv-chart2', el), [
        { label: 'RX', color: '#34d399', data: mk(b.rx), width: 1.8 },
        { label: 'TX', color: '#60a5fa', data: mk(b.tx), width: 1.5 },
      ], { windowS: this.windowS, now, yMin: 0, minSpan: 50 });
      drawTimeChart($('#lv-chart3', el), [{ label: 'inactive', color: '#a78bfa', data: mk(b.inactive), width: 1.5, fill: true }],
        { windowS: this.windowS, now, yMin: 0, minSpan: 500 });
    } else {
      drawEmpty($('#lv-chart1', el), '等待数据…'); drawEmpty($('#lv-chart2', el)); drawEmpty($('#lv-chart3', el));
    }
  },
};

// ==========================================================================
// VIEW: 房间与定位（地图编辑 + 校准向导）
// ==========================================================================
const RoomView = {
  selected: null, drag: null, calTimer: null,
  async mount(el) {
    if (!state.zones) await loadZones();
    if (!state.zones) { state.zones = { room: { w: 8, h: 6 }, router: { x: 4, y: 0.3 }, zones: [] }; }
    this.selected = state.zones.zones[0]?.id || null;
    el.innerHTML = `
      <div class="grid cols-2-1">
        <section class="card">
          <div class="card-head">
            <div><div class="card-title">房间地图与区域编辑</div><div class="card-sub">在地图上拖动区域；右侧表单可精确修改坐标（单位：米）</div></div>
            <div class="form-row">
              <button class="btn btn-sm" id="rm-add">＋ 新增区域</button>
              <button class="btn btn-sm btn-primary" id="rm-save">保存布局</button>
            </div>
          </div>
          <div class="room-wrap"><canvas id="rm-map"></canvas></div>
          <div class="form-grid-4 mt" style="gap:10px">
            <label class="field">房间宽 (m)<input type="number" step="0.1" id="rm-room-w"></label>
            <label class="field">房间高 (m)<input type="number" step="0.1" id="rm-room-h"></label>
            <label class="field">路由器 X (m)<input type="number" step="0.1" id="rm-router-x"></label>
            <label class="field">路由器 Y (m)<input type="number" step="0.1" id="rm-router-y"></label>
          </div>
          <div class="sep"></div>
          <div class="grid cols-2" style="gap:14px">
            <div><div class="card-title" style="margin-bottom:8px">区域列表</div><div class="zone-list" id="rm-zone-list"></div></div>
            <div id="rm-editor"></div>
          </div>
        </section>
        <section class="card">
          <div class="card-head"><div><div class="card-title">校准向导（存在 + 区域定位）</div><div class="card-sub">先“空白基线”，再逐区域站立/走动采集，最后训练模型</div></div></div>
          <div class="cal-step" data-k="empty">
            <div class="cal-info"><div class="cal-name">① 空白基线（empty）</div><div class="muted small">房间无人时采集，用于估计静态噪声并自动标定运动阈值尺度</div></div>
            <button class="btn btn-primary btn-sm" data-cal-start="empty" data-zone="">开始校准</button>
          </div>
          <div id="rm-cal-zones"></div>
          <div class="form-row mt">
            <input type="text" id="rm-cal-notes" placeholder="备注（可选，如：站在客厅沙发中间）" style="flex:1;min-width:160px">
            <button class="btn btn-violet" id="rm-train">训练定位模型</button>
          </div>
          <div class="form-hint">建议：每个类别至少采集 15–30 秒；至少 2 个类别（例如 2 个区域，或空白 + 1 个区域）才能训练。T0（链路统计）下单路由器只能做粗粒度区域定位，请以留出验证的混淆矩阵为准，不要只看训练集准确率。</div>
          <div id="rm-model" class="mt"></div>
          <div class="sep"></div>
          <div class="card-title" style="margin-bottom:8px">校准记录</div>
          <div class="table-wrap"><table class="tbl" id="rm-cals"></table></div>
        </section>
      </div>`;
    this.bind(el);
    this.renderZones();
    await this.refreshCal();
  },
  unmount() { if (this.calTimer) { clearInterval(this.calTimer); this.calTimer = null; } },
  bind(el) {
    $('#rm-add', el).onclick = () => {
      const zs = state.zones.zones; const colors = ['#34d399', '#fb7185', '#60a5fa', '#facc15', '#c084fc', '#2dd4bf'];
      let i = zs.length + 1; while (zs.some((z) => z.id === `zone${String.fromCharCode(64 + i)}`) && i < 26) i++;
      const id = `zone${String.fromCharCode(64 + Math.min(26, i))}`;
      zs.push({ id, name: `区域 ${i}`, color: colors[zs.length % colors.length], x: 1, y: 1, w: 2, h: 2 });
      this.selected = id; this.renderZones();
    };
    $('#rm-save', el).onclick = async () => {
      try {
        const body = JSON.parse(JSON.stringify(state.zones));
        body.room.width = Number($('#rm-room-w', el).value) || body.room.width;
        body.room.height = Number($('#rm-room-h', el).value) || body.room.height;
        body.router = { x: Number($('#rm-router-x', el).value) || 0, y: Number($('#rm-router-y', el).value) || 0 };
        const r = await api('/api/zones', { method: 'PUT', body });
        state.zones = r.zones; toast('区域布局已保存'); this.renderZones(); refreshStatus();
      } catch (e) { toast(e.message, 'err'); }
    };
    $('#rm-train', el).onclick = async () => {
      const btn = $('#rm-train', el); btn.disabled = true; btn.textContent = '训练中…';
      try {
        const r = await api('/api/model/train', { method: 'POST' });
        state.model = r.model;
        toast(`模型训练完成，留出准确率 ${(r.model.metrics.accuracy * 100).toFixed(1)}%`);
        await this.refreshCal(); refreshStatus();
      } catch (e) { toast(e.message, 'err'); }
      finally { btn.disabled = false; btn.textContent = '训练定位模型'; }
    };
    const map = $('#rm-map', el);
    map.addEventListener('mousedown', (ev) => this.mapDown(ev, map));
    window.addEventListener('mousemove', this._mm = (ev) => this.mapMove(ev, map));
    window.addEventListener('mouseup', this._mu = () => { if (this.drag) { this.drag = null; this.renderEditor(); } });
    document.addEventListener('keydown', this._kd = (ev) => {
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && this.selected && document.activeElement?.tagName !== 'INPUT') this.deleteZone();
    });
  },
  cleanup() {
    // called via unmount hook below
  },
  mapGeom(canvas) {
    const rect = canvas.getBoundingClientRect();
    const room = state.zones.room; const pad = 26;
    const scale = Math.min((rect.width - 2 * pad) / room.width, (rect.height - 2 * pad) / room.height);
    return { rect, room, scale, ox: (rect.width - room.width * scale) / 2, oy: (rect.height - room.height * scale) / 2 };
  },
  toWorld(ev, canvas) {
    const g = this.mapGeom(canvas); const mx = ev.clientX - g.rect.left, my = ev.clientY - g.rect.top;
    return { x: (mx - g.ox) / g.scale, y: g.room.height - (my - g.oy) / g.scale };
  },
  mapDown(ev, canvas) {
    const p = this.toWorld(ev, canvas);
    const zs = state.zones.zones.slice().reverse();
    const hit = zs.find((z) => p.x >= z.x && p.x <= z.x + z.w && p.y >= z.y && p.y <= z.y + z.h);
    if (hit) {
      this.selected = hit.id;
      const g = this.mapGeom(canvas);
      this.drag = { id: hit.id, dx: p.x - hit.x, dy: p.y - hit.y, scale: g.scale };
      this.renderZones();
    }
  },
  mapMove(ev, canvas) {
    if (!this.drag) return;
    const p = this.toWorld(ev, canvas); const z = state.zones.zones.find((x) => x.id === this.drag.id); if (!z) return;
    const room = state.zones.room;
    z.x = Math.round(Math.min(Math.max(0, p.x - this.drag.dx), room.width - z.w) * 10) / 10;
    z.y = Math.round(Math.min(Math.max(0, p.y - this.drag.dy), room.height - z.h) * 10) / 10;
    this.renderEditor();
  },
  renderZones() {
    const el = $('#view'); if (!el || !$('#rm-zone-list', el)) return;
    const z = state.zones;
    $('#rm-room-w', el).value = z.room.width; $('#rm-room-h', el).value = z.room.height;
    $('#rm-router-x', el).value = z.router?.x ?? 0; $('#rm-router-y', el).value = z.router?.y ?? 0;
    const list = $('#rm-zone-list', el);
    list.innerHTML = z.zones.map((zz) => `<div class="zone-row ${zz.id === this.selected ? 'sel' : ''}" data-id="${esc(zz.id)}">
        <span class="zone-swatch" style="background:${esc(zz.color)}"></span>
        <span style="flex:1">${esc(zz.name)} <span class="muted small mono">${esc(zz.id)}</span></span>
        <span class="muted small mono">${fmtNum(zz.x, 1)},${fmtNum(zz.y, 1)}</span>
      </div>`).join('') || '<div class="muted small">暂无区域</div>';
    $$('.zone-row', list).forEach((r) => r.onclick = () => { this.selected = r.dataset.id; this.renderZones(); });
    // calibration zone rows
    const cz = $('#rm-cal-zones', el);
    cz.innerHTML = z.zones.map((zz) => `<div class="cal-step" data-k="${esc(zz.id)}">
        <div class="cal-info"><div class="cal-name"><span class="zone-swatch" style="display:inline-block;background:${esc(zz.color)};vertical-align:-1px;margin-right:5px"></span>${esc(zz.name)} <span class="muted small mono">${esc(zz.id)}</span></div>
        <div class="muted small">${zz.id === this.selected ? '点击“开始校准”后，请站到/走到该区域内' : '点击左侧区域后再开始校准'}</div></div>
        <div class="form-row"><button class="btn btn-sm ${zz.id === this.selected ? 'btn-primary' : ''}" data-cal-start="${esc(zz.id)}" data-zone="${esc(zz.id)}">开始校准</button></div>
      </div>`).join('');
    $$('[data-cal-start]', el).forEach((b) => b.onclick = () => this.startCal(b.dataset.calStart, b.dataset.zone));
    this.renderEditor();
  },
  renderEditor() {
    const el = $('#view'); const root = $('#rm-editor', el); if (!root) return;
    const z = state.zones.zones.find((x) => x.id === this.selected);
    if (!z) { root.innerHTML = '<div class="muted small">选择一个区域进行编辑</div>'; return; }
    root.innerHTML = `<div class="card-title" style="margin-bottom:8px">编辑区域 <span class="mono muted small">${esc(z.id)}</span></div>
      <div class="form-grid">
        <label class="field">名称<input type="text" id="ze-name" value="${esc(z.name)}"></label>
        <label class="field">颜色<input type="color" id="ze-color" value="${esc(z.color)}" style="padding:2px;height:34px"></label>
        <label class="field">X (m)<input type="number" step="0.1" id="ze-x" value="${z.x}"></label>
        <label class="field">Y (m)<input type="number" step="0.1" id="ze-y" value="${z.y}"></label>
        <label class="field">宽 (m)<input type="number" step="0.1" id="ze-w" value="${z.w}"></label>
        <label class="field">高 (m)<input type="number" step="0.1" id="ze-h" value="${z.h}"></label>
      </div>
      <div class="form-row mt"><button class="btn btn-sm btn-danger" id="ze-del">删除该区域</button></div>`;
    const upd = () => {
      z.name = $('#ze-name').value || z.id; z.color = $('#ze-color').value;
      z.x = Number($('#ze-x').value) || 0; z.y = Number($('#ze-y').value) || 0;
      z.w = Math.max(0.2, Number($('#ze-w').value) || 0.2); z.h = Math.max(0.2, Number($('#ze-h').value) || 0.2);
      const row = $(`.zone-row[data-id="${CSS.escape(z.id)}"] .muted`, $('#rm-zone-list'));
      const rows = $$('#rm-zone-list .zone-row');
      rows.forEach((r) => { if (r.dataset.id === z.id) r.querySelector('span:nth-child(2)').innerHTML = `${esc(z.name)} <span class="muted small mono">${esc(z.id)}</span>`; });
      const calName = $(`.cal-step[data-k="${CSS.escape(z.id)}"] .cal-name`);
      if (calName) calName.innerHTML = `<span class="zone-swatch" style="display:inline-block;background:${esc(z.color)};vertical-align:-1px;margin-right:5px"></span>${esc(z.name)} <span class="muted small mono">${esc(z.id)}</span>`;
    };
    ['ze-name', 'ze-color', 'ze-x', 'ze-y', 'ze-w', 'ze-h'].forEach((id) => { const inp = $('#' + id, root); if (inp) inp.oninput = upd; });
    $('#ze-del', root).onclick = () => this.deleteZone();
  },
  deleteZone() {
    if (!this.selected) return;
    state.zones.zones = state.zones.zones.filter((z) => z.id !== this.selected);
    this.selected = state.zones.zones[0]?.id || null;
    this.renderZones();
  },
  async startCal(label, zone) {
    try {
      await api('/api/calibration/start', { method: 'POST', body: { label, zone: zone || null, notes: $('#rm-cal-notes')?.value || '' } });
      toast(`开始校准：${label}`);
      await refreshStatus();
    } catch (e) { toast(e.message, 'err'); }
  },
  async refreshCal() {
    try {
      const r = await api('/api/calibrations');
      state.cal = r;
      if (r.model) state.model = r.model;
      this.renderModel(r.model);
      this.renderCals(r.calibrations || []);
      this.renderCalState();
    } catch (e) { /* ignore */ }
  },
  renderModel(model) {
    const root = $('#rm-model'); if (!root) return;
    if (!model) { root.innerHTML = '<div class="muted small">尚未训练模型 —— 完成校准采集后点击“训练定位模型”。</div>'; return; }
    const m = model.metrics || {};
    const classes = model.classes || [];
    const conf = m.confusion || {};
    const cm = `<table class="cm-table"><thead><tr><th>真实 \\ 预测</th>${classes.map((c) => `<th>${esc(c === 'empty' ? '空白' : zoneName(c))}</th>`).join('')}</tr></thead><tbody>
      ${classes.map((r) => `<tr><th>${esc(r === 'empty' ? '空白' : zoneName(r))}</th>${classes.map((c) => { const v = (conf[r] || {})[c] || 0; const hit = r === c; return `<td class="${hit ? 'hit' : (v > 0 ? 'miss' : '')}">${v}</td>`; }).join('')}</tr>`).join('')}
      </tbody></table>`;
    const pc = m.per_class || {};
    const pcRows = classes.map((c) => `<tr><td>${esc(c === 'empty' ? '空白' : zoneName(c))}</td><td class="num">${pc[c]?.precision ?? '—'}</td><td class="num">${pc[c]?.recall ?? '—'}</td><td class="num">${pc[c]?.f1 ?? '—'}</td><td class="num">${pc[c]?.support ?? '—'}</td></tr>`).join('');
    const scales = Object.entries(model.noise_scales || {}).map(([k, v]) => `${stationShort(k)}=(${v[0]},${v[1]})`).join(' ') || '默认';
    root.innerHTML = `
      <div class="card-title">当前模型 <span class="badge badge-ok" style="margin-left:6px">已就绪</span></div>
      <div class="metrics-row">
        <div class="metric-chip">留出准确率<b>${((m.accuracy ?? 0) * 100).toFixed(1)}%</b></div>
        <div class="metric-chip">Macro F1<b>${((m.macro_f1 ?? 0) * 100).toFixed(1)}%</b></div>
        <div class="metric-chip">评估样本<b>${m.n_eval ?? '—'}</b></div>
        <div class="metric-chip">特征窗口<b>${m.n_total ?? '—'}</b></div>
      </div>
      <div class="muted small">评估方式：${esc(m.method || '—')} · 类别：${esc(classes.map((c) => c === 'empty' ? '空白' : zoneName(c)).join(' / '))} · 训练时间：${fmtDateTime(model.created)}</div>
      <div class="grid cols-2" style="margin-top:10px;gap:12px">
        <div><div class="muted small" style="margin-bottom:4px">混淆矩阵（行=真实，列=预测）</div>${cm}</div>
        <div><div class="muted small" style="margin-bottom:4px">每类指标</div>
          <table class="tbl"><thead><tr><th>类别</th><th>精确率</th><th>召回率</th><th>F1</th><th>样本</th></tr></thead><tbody>${pcRows}</tbody></table>
          <div class="muted small" style="margin-top:6px">噪声尺度（ACK, RSSI；来自空白基线）：${esc(scales)}</div>
        </div>
      </div>`;
  },
  renderCals(rows) {
    const t = $('#rm-cals'); if (!t) return;
    t.innerHTML = `<thead><tr><th>ID</th><th>标签 / 区域</th><th>时长</th><th>窗口</th><th>数据源</th><th>时间</th><th></th></tr></thead><tbody>${
      rows.map((r) => `<tr>
        <td class="num">${r.id}</td><td>${esc(r.label)}${r.zone ? ` <span class="muted small">(${esc(zoneName(r.zone))})</span>` : ''}</td>
        <td class="num">${r.ended ? fmtDur(r.ended - r.started) : '<span style="color:#22d3ee">进行中</span>'}</td>
        <td class="num">${r.n_windows ?? 0}</td><td>${esc(SOURCE_LABEL[r.source] || r.source)}</td>
        <td class="small muted">${fmtDateTime(r.started)}</td>
        <td><button class="btn btn-sm btn-danger" data-cal-del="${r.id}" ${r.active ? 'disabled' : ''}>删除</button></td>
      </tr>`).join('') || '<tr><td colspan="7" class="muted">暂无校准记录</td></tr>'}</tbody>`;
    $$('[data-cal-del]', t).forEach((b) => b.onclick = async () => {
      try { await api(`/api/calibrations/${b.dataset.calDel}`, { method: 'DELETE' }); toast('已删除校准记录'); this.refreshCal(); } catch (e) { toast(e.message, 'err'); }
    });
  },
  renderCalState() {
    const el = $('#view'); if (!el) return;
    const snap = state.snapshot; const cal = snap?.calibration;
    $$('.cal-step', el).forEach((row) => {
      const k = row.dataset.k;
      const active = !!(cal && cal.active && (cal.label === k));
      row.classList.toggle('recording', active);
      const btn = $('[data-cal-start]', row);
      const holder = row.querySelector('.form-row') || row;
      if (active) {
        let live = row.querySelector('.cal-live');
        if (!live) {
          if (btn) btn.classList.add('hidden');
          live = document.createElement('div'); live.className = 'cal-live form-row';
          live.innerHTML = `<span class="dot ok pulse"></span><span class="small">采集中 <b class="mono" data-cal-stats>—</b></span><button class="btn btn-sm btn-danger" data-cal-stop>停止并保存</button>`;
          live.querySelector('[data-cal-stop]').onclick = stopCalibration;
          holder.appendChild(live);
        }
        const st = live.querySelector('[data-cal-stats]');
        const txt = `${cal.elapsed_s}s · ${cal.windows} 窗口`;
        if (st && st.textContent !== txt) st.textContent = txt;
      } else {
        const live = row.querySelector('.cal-live'); if (live) live.remove();
        if (btn) btn.classList.remove('hidden');
      }
    });
  },
  onSnapshot(snap) { this.renderCalState(); },
  onFrame() {
    const map = $('#rm-map'); if (!map || !state.zones) return;
    drawRoomMap(map, {
      room: state.zones.room, router: state.zones.router, zones: state.zones.zones,
      activeZone: state.snapshot?.zone || null, selectedZone: this.selected,
      probs: state.snapshot?.zone_probs || null, hint: '拖动区域可移动 · Delete 删除',
    });
  },
};
RoomView.cleanup = function () {
  if (this._mm) window.removeEventListener('mousemove', this._mm);
  if (this._mu) window.removeEventListener('mouseup', this._mu);
  if (this._kd) document.removeEventListener('keydown', this._kd);
  this._mm = this._mu = this._kd = null;
};
const _roomMount = RoomView.mount.bind(RoomView);
RoomView.mount = async function (el) { await _roomMount(el); };
const _roomUnmount = RoomView.unmount.bind(RoomView);
RoomView.unmount = function () { _roomUnmount(); this.cleanup(); };

// ==========================================================================
// VIEW: 事件记录
// ==========================================================================
const EventsView = {
  kind: '', limit: 200, timer: null, stats: null,
  async mount(el) {
    el.innerHTML = `
      <div class="stat-chips" id="ev-stats"></div>
      <section class="card mt">
        <div class="card-head">
          <div><div class="card-title">事件时间线</div><div class="card-sub">人员进入/离开、区域切换、模型训练与数据源变更</div></div>
          <div class="form-row">
            <select id="ev-kind" style="width:150px">
              <option value="">全部类型</option><option value="presence_start">检测到有人</option><option value="presence_end">人员离开</option>
              <option value="zone_change">区域切换</option><option value="model_trained">模型训练</option><option value="source_changed">数据源切换</option>
            </select>
            <button class="btn btn-sm" id="ev-refresh">刷新</button>
          </div>
        </div>
        <div class="table-wrap"><table class="tbl" id="ev-table"></table></div>
      </section>`;
    $('#ev-kind', el).onchange = (e) => { this.kind = e.target.value; this.load(); };
    $('#ev-refresh', el).onclick = () => this.load();
    await this.load();
    this.timer = setInterval(() => this.load(), 10000);
  },
  unmount() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  onEvent() { this.load(); },
  async load() {
    try {
      const q = new URLSearchParams({ limit: this.limit });
      if (this.kind) q.set('kind', this.kind);
      const r = await api('/api/events?' + q.toString());
      const evs = r.events || [];
      this.renderStats(evs, r.stats || {});
      const t = $('#ev-table'); if (!t) return;
      t.innerHTML = `<thead><tr><th>#</th><th>开始时间</th><th>结束时间</th><th>类型</th><th>区域</th><th>置信度</th></tr></thead><tbody>${
        evs.map((ev) => `<tr>
          <td class="num">${ev.id}</td><td class="mono small">${fmtDateTime(ev.ts_start)}</td>
          <td class="mono small">${ev.ts_end ? fmtDateTime(ev.ts_end) : (ev.kind === 'presence_start' ? '<span class="badge badge-ok">进行中</span>' : '—')}</td>
          <td><span class="badge ${ev.kind === 'presence_start' ? 'badge-ok' : ev.kind === 'zone_change' ? 'badge-info' : ev.kind === 'model_trained' ? 'badge-syn' : 'badge-idle'}">${esc(EVENT_LABEL[ev.kind] || ev.kind)}</span> <span class="small">${esc(eventText(ev))}</span></td>
          <td>${esc(ev.zone ? zoneName(ev.zone) : '—')}</td>
          <td class="num">${ev.confidence != null ? (ev.confidence * 100).toFixed(0) + '%' : '—'}</td>
        </tr>`).join('') || '<tr><td colspan="6" class="muted">暂无事件</td></tr>'}</tbody>`;
    } catch (e) { /* ignore */ }
  },
  renderStats(evs, stats) {
    const root = $('#ev-stats'); if (!root) return;
    const bk = stats.by_kind || {};
    root.innerHTML = `
      <div class="stat-chip">24h 进入次数<b>${bk.presence_start ?? 0}</b></div>
      <div class="stat-chip">24h 离开次数<b>${bk.presence_end ?? 0}</b></div>
      <div class="stat-chip">24h 区域切换<b>${bk.zone_change ?? 0}</b></div>
      <div class="stat-chip">24h 有人总时长<b>${fmtDur(stats.occupied_seconds || 0)}</b></div>
      <div class="stat-chip">当前列表<b>${evs.length}</b></div>`;
  },
};

// ==========================================================================
// VIEW: 数据与回放
// ==========================================================================
const DataView = {
  timer: null,
  async mount(el) {
    if (!state.status) await refreshStatus();
    el.innerHTML = `
      <div class="grid cols-3">
        <section class="card">
          <div class="card-title">① 选择数据源</div>
          <div class="form-hint" style="margin:6px 0 10px">实时采集只读访问 XR1710G（SSH + iw）；合成模拟仅用于演示。</div>
          <div class="form-row">
            <button class="btn btn-primary" data-src="live">实时采集 (live)</button>
            <button class="btn btn-violet" data-src="synthetic">合成模拟 (synthetic)</button>
            <button class="btn" data-src="idle">停止 (idle)</button>
          </div>
          <div class="sep"></div>
          <label class="field">回放文件路径（服务器/本机 JSONL 录制文件）
            <input type="text" id="dv-replay-file" placeholder="/path/to/recording.jsonl" value="${esc(state.status?.settings?.replay_file || '')}">
          </label>
          <div class="form-row mt"><button class="btn" id="dv-replay">回放该文件</button></div>
          <div class="muted small mt" id="dv-src-now">当前：—</div>
        </section>
        <section class="card">
          <div class="card-title">② 录制原始遥测</div>
          <div class="form-hint" style="margin:6px 0 10px">把 <code>iw station dump</code> 的每个样本写入 JSONL，可用于离线回放与复现实验。</div>
          <label class="field">录制名称（可选）<input type="text" id="dv-rec-name" placeholder="如 living_room_empty_01"></label>
          <div class="form-row mt">
            <button class="btn btn-primary" id="dv-rec-start">开始录制</button>
            <button class="btn btn-danger" id="dv-rec-stop" disabled>停止录制</button>
          </div>
          <div class="muted small mt" id="dv-rec-now">当前未录制</div>
        </section>
        <section class="card">
          <div class="card-title">③ 导出与统计</div>
          <div class="form-hint" style="margin:6px 0 10px">导出最近一段时间的样本 CSV（含 RSSI、ACK RSSI、速率、重试计数）。</div>
          <div class="form-row">
            <select id="dv-export-s" style="width:120px"><option value="300">最近 5 分钟</option><option value="1800" selected>最近 30 分钟</option><option value="3600">最近 1 小时</option><option value="21600">最近 6 小时</option></select>
            <button class="btn" id="dv-export">下载 CSV</button>
          </div>
          <div class="sep"></div>
          <div class="stat-chips" id="dv-counts"></div>
        </section>
      </div>
      <section class="card mt">
        <div class="card-head"><div class="card-title">录制文件</div><button class="btn btn-sm" id="dv-refresh">刷新</button></div>
        <div class="table-wrap"><table class="tbl" id="dv-recs"></table></div>
      </section>`;
    $$('[data-src]', el).forEach((b) => b.onclick = async () => {
      try { await api('/api/source', { method: 'POST', body: { mode: b.dataset.src } }); toast(`数据源已切换：${SOURCE_LABEL[b.dataset.src]}`); await refreshStatus(); this.render(); }
      catch (e) { toast(e.message, 'err'); }
    });
    $('#dv-replay', el).onclick = async () => {
      const f = $('#dv-replay-file', el).value.trim();
      if (!f) { toast('请填写回放文件路径', 'err'); return; }
      try { await api('/api/source', { method: 'POST', body: { mode: 'replay', replay_file: f } }); toast('已开始回放'); await refreshStatus(); this.render(); }
      catch (e) { toast(e.message, 'err'); }
    };
    $('#dv-rec-start', el).onclick = async () => {
      try { await api('/api/recording/start', { method: 'POST', body: { name: $('#dv-rec-name', el).value.trim() } }); toast('开始录制'); await refreshStatus(); this.render(); } catch (e) { toast(e.message, 'err'); }
    };
    $('#dv-rec-stop', el).onclick = async () => {
      try { const r = await api('/api/recording/stop', { method: 'POST' }); toast(`录制完成：${r.recording.name}（${r.recording.n_samples} 条样本）`); await refreshStatus(); this.render(); } catch (e) { toast(e.message, 'err'); }
    };
    $('#dv-export', el).onclick = () => { window.location.href = `/api/export/samples.csv?seconds=${$('#dv-export-s', el).value}`; };
    $('#dv-refresh', el).onclick = () => this.render();
    await this.render();
    this.timer = setInterval(() => this.render(), 3000);
  },
  unmount() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  onStatus() { this.render(); },
  onSnapshot(snap) {
    const rec = snap.recording || {};
    const el = $('#view');
    if (el && $('#dv-rec-now', el)) {
      $('#dv-rec-now', el).textContent = rec.active ? `● 录制中：${rec.name}（${rec.n_samples} 条样本）` : '当前未录制';
      $('#dv-rec-start', el).disabled = !!rec.active;
      $('#dv-rec-stop', el).disabled = !rec.active;
    }
  },
  async render() {
    const el = $('#view'); if (!el || !$('#dv-recs', el)) return;
    const st = state.status; const snap = state.snapshot;
    const src = st?.source || 'idle';
    if ($('#dv-src-now', el)) $('#dv-src-now', el).textContent = `当前数据源：${SOURCE_LABEL[src] || src}${snap?.source_status?.connected === false && src !== 'idle' ? '（连接中/异常）' : ''}`;
    const rec = snap?.recording || stubRecActive();
    if ($('#dv-rec-now', el)) {
      $('#dv-rec-now', el).textContent = rec.active ? `● 录制中：${rec.name}（${rec.n_samples} 条样本）` : '当前未录制';
      $('#dv-rec-start', el).disabled = !!rec.active;
      $('#dv-rec-stop', el).disabled = !rec.active;
    }
    const counts = st?.db_counts || {};
    const dc = $('#dv-counts', el);
    if (dc) dc.innerHTML = `<div class="stat-chip">样本<b>${counts.samples ?? '—'}</b></div><div class="stat-chip">状态点<b>${counts.states ?? '—'}</b></div><div class="stat-chip">事件<b>${counts.events ?? '—'}</b></div><div class="stat-chip">校准窗口<b>${counts.features ?? '—'}</b></div>`;
    try {
      const r = await api('/api/recordings');
      const t = $('#dv-recs', el);
      const rows = r.recordings || [];
      t.innerHTML = `<thead><tr><th>名称</th><th>数据源</th><th>开始时间</th><th>时长</th><th>样本数</th><th>操作</th></tr></thead><tbody>${
        rows.map((x) => `<tr>
          <td class="mono">${esc(x.name)}</td><td>${esc(SOURCE_LABEL[x.source] || x.source)}</td>
          <td class="mono small">${fmtDateTime(x.started)}</td><td class="num">${x.ended ? fmtDur(x.ended - x.started) : '—'}</td>
          <td class="num">${x.n_samples}</td>
          <td class="nowrap">
            <button class="btn btn-sm" data-rec-play="${esc(x.name)}">回放</button>
            <a class="btn btn-sm" href="/api/recordings/${encodeURIComponent(x.name)}/download">下载</a>
            <button class="btn btn-sm btn-danger" data-rec-del="${esc(x.name)}">删除</button>
          </td></tr>`).join('') || '<tr><td colspan="6" class="muted">暂无录制文件</td></tr>'}</tbody>`;
      $$('[data-rec-play]', t).forEach((b) => b.onclick = async () => {
        const recRow = rows.find((x) => x.name === b.dataset.recPlay); if (!recRow) return;
        try { await api('/api/source', { method: 'POST', body: { mode: 'replay', replay_file: recRow.path } }); toast('已开始回放 ' + recRow.name); await refreshStatus(); this.render(); } catch (e) { toast(e.message, 'err'); }
      });
      $$('[data-rec-del]', t).forEach((b) => b.onclick = async () => {
        try { await api(`/api/recordings/${encodeURIComponent(b.dataset.recDel)}`, { method: 'DELETE' }); toast('已删除文件'); this.render(); } catch (e) { toast(e.message, 'err'); }
      });
    } catch (e) { /* ignore */ }
  },
};
function stubRecActive() { return { active: false }; }

// ==========================================================================
// VIEW: 系统设置
// ==========================================================================
const SystemView = {
  timer: null,
  async mount(el) {
    await refreshStatus();
    el.innerHTML = `
      <div class="grid cols-2">
        <section class="card">
          <div class="card-head"><div><div class="card-title">系统状态</div><div class="card-sub">实时来自后端 /api/status</div></div><button class="btn btn-sm" id="sy-refresh">刷新</button></div>
          <dl class="kv" id="sy-kv"></dl>
        </section>
        <section class="card">
          <div class="card-title">采集与检测参数</div>
          <div class="form-hint" style="margin:6px 0 10px">修改后立即生效；改动路由器地址 / 接口 / 采样率 / 数据源 会自动重连采集。</div>
          <form id="sy-form">
            <div class="card-sub" style="margin-bottom:6px">路由器与采集</div>
            <div class="form-grid">
              <label class="field">路由器地址<input name="router_host" type="text"></label>
              <label class="field">SSH 端口<input name="router_port" type="number"></label>
              <label class="field">WiFi 接口<input name="wifi_iface" type="text"></label>
              <label class="field">轮询频率 poll_hz<input name="poll_hz" type="number" step="0.5" min="1" max="50"></label>
            </div>
            <div class="card-sub" style="margin:12px 0 6px">检测阈值</div>
            <div class="form-grid">
              <label class="field">进入阈值 motion_enter<input name="motion_enter" type="number" step="0.05"></label>
              <label class="field">退出阈值 motion_exit<input name="motion_exit" type="number" step="0.05"></label>
              <label class="field">进入确认 presence_enter_s<input name="presence_enter_s" type="number" step="0.1"></label>
              <label class="field">离开确认 presence_exit_s<input name="presence_exit_s" type="number" step="1"></label>
              <label class="field">区域特征窗口 zone_window_s<input name="zone_window_s" type="number" step="0.5" min="1"></label>
              <label class="field">预测步长 zone_hop_s<input name="zone_hop_s" type="number" step="0.25" min="0.25"></label>
              <label class="field">最低置信 zone_min_confidence<input name="zone_min_confidence" type="number" step="0.05" min="0" max="1"></label>
              <label class="field">稳定次数 zone_stable_n<input name="zone_stable_n" type="number" step="1" min="1"></label>
            </div>
            <div class="card-sub" style="margin:12px 0 6px">合成模拟（仅演示）</div>
            <div class="form-grid">
              <label class="field">停留时长 synthetic_dwell_s<input name="synthetic_dwell_s" type="number" step="1" min="4"></label>
              <label class="field">随机种子 synthetic_seed<input name="synthetic_seed" type="number" step="1"></label>
              <label class="field">回放速度 replay_speed<input name="replay_speed" type="number" step="0.5" min="0.1"></label>
              <label class="field">历史保留小时 history_keep_hours<input name="history_keep_hours" type="number" step="1" min="1"></label>
            </div>
            <div class="form-row mt"><button class="btn btn-primary" type="submit">保存设置</button><span class="muted small" id="sy-save-msg"></span></div>
          </form>
        </section>
      </div>
      <div class="grid cols-2 mt">
        <section class="card">
          <div class="card-title">感知管线说明</div>
          <div class="small muted" style="margin-top:8px;line-height:1.8">
            <b>T0（当前，已工作）</b>：只读 SSH 轮询 <code>iw dev … station dump</code>，取 ack_avg / signal_avg / 速率 / inactive，计算高通波动指数（运动）、迟滞状态机（存在）、窗口特征 + 距离加权 kNN（区域），全部指标可由空白基线标定。<br>
            <b>T1（可选，需用户在路由器上确认安装内核模块）</b>：MT7996 频谱 IQ 采集（debugfs relay，官方 RFC v2 补丁）→ 解析 TLV → FFT / 动态谱特征。构建脚本见 <code>firmware/</code>。<br>
            <b>T2（研究/扩展）</b>：mt76 CSI 厂商通道（MT7996 尚无公开实现）或 ESP32-C6 辅助 CSI 节点。<br>
            <b>重要限制</b>：T0 仅依赖链路统计量，单路由器只能给出房间级/区域级粗定位；不能可靠的做呼吸/心率/跌倒。所有精度以校准页的留出评估为准。
          </div>
        </section>
        <section class="card">
          <div class="card-title">原始状态 JSON</div>
          <div class="code" id="sy-json" style="margin-top:8px"></div>
        </section>
      </div>`;
    $('#sy-refresh', el).onclick = () => refreshStatus();
    $('#sy-form', el).onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target); const patch = {};
      fd.forEach((v, k) => { if (v !== '') patch[k] = v; });
      try {
        const r = await api('/api/settings', { method: 'PUT', body: { patch } });
        state.status = r.status;
        $('#sy-save-msg', el).textContent = r.restart_needed ? '已保存，采集已重启' : '已保存';
        toast('设置已保存'); this.fillForm(); refreshStatus();
      } catch (e) { toast(e.message, 'err'); }
    };
    this.fillForm();
    this.timer = setInterval(() => refreshStatus(), 5000);
  },
  unmount() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  onStatus() { this.render(); },
  fillForm() {
    const f = $('#sy-form'); if (!f || !state.status?.settings) return;
    const s = state.status.settings;
    for (const [k, v] of Object.entries(s)) { const inp = f.elements[k]; if (inp) inp.value = v; }
  },
  render() {
    const st = state.status; const el = $('#view'); if (!st || !el || !$('#sy-kv', el)) return;
    if (document.activeElement?.closest('#sy-form') === null) this.fillForm();
    const ss = st.source_status || {};
    const kv = [
      ['数据源', `${SOURCE_LABEL[st.source] || st.source}${st.synthetic ? '（合成，仅演示）' : ''}`],
      ['连接状态', ss.connected === false ? '未连接/重试中' : '已连接'],
      ['站点数', st.stations], ['运行时长', fmtDur(st.uptime_s)],
      ['采样率', `${ss.rate_hz ?? '—'} Hz`], ['轮询延迟', ss.latency_ms != null ? `${ss.latency_ms} ms` : '—'],
      ['通道', ss.freq_mhz ? `${ss.freq_mhz} MHz / ${ss.width_mhz ?? '?'} MHz` : '—'],
      ['累积轮询', ss.polls ?? '—'], ['失败次数', ss.fails ?? '—'],
      ['最近错误', ss.last_error || st.last_error || '无'],
      ['模型', st.model_ready ? `已就绪 · ${(st.model.metrics?.accuracy * 100).toFixed(1)}% · ${st.model.classes.join('/')}` : '未训练'],
      ['数据库', st.db_counts ? `样本 ${st.db_counts.samples} / 状态 ${st.db_counts.states} / 事件 ${st.db_counts.events}` : '—'],
    ];
    $('#sy-kv', el).innerHTML = kv.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(String(v))}</dd>`).join('');
    $('#sy-json', el).textContent = JSON.stringify({ source: st.source, source_status: ss, router: st.router, thresholds: st.thresholds, db_counts: st.db_counts }, null, 2);
  },
};

// ==========================================================================
// router
// ==========================================================================
const VIEWS = {
  overview: { title: '总览', v: OverviewView },
  live: { title: '实时信号', v: LiveView },
  room: { title: '房间与定位', v: RoomView },
  events: { title: '事件记录', v: EventsView },
  data: { title: '数据与回放', v: DataView },
  system: { title: '系统设置', v: SystemView },
};

async function navigate() {
  const hash = location.hash.replace(/^#\?*\/?/, '') || 'overview';
  const name = VIEWS[hash] ? hash : 'overview';
  if (state.viewCtx && state.viewCtx.unmount) { try { state.viewCtx.unmount(); } catch (e) { /* noop */ } }
  state.view = name;
  const meta = VIEWS[name];
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === name));
  $('#page-title').textContent = meta.title;
  const el = $('#view');
  el.innerHTML = '<div class="muted small">加载中…</div>';
  const ctx = Object.create(meta.v);
  ctx.windowS = 120; ctx.selected = null; ctx.station = null; ctx.drag = null;
  state.viewCtx = ctx;
  try {
    await ctx.mount(el);
    if (ctx.onSnapshot && state.snapshot) ctx.onSnapshot(state.snapshot);
  } catch (e) {
    el.innerHTML = `<div class="banner banner-err">页面加载失败：${esc(e.message)}</div>`;
    console.error(e);
  }
}

window.addEventListener('hashchange', navigate);

(async function boot() {
  try {
    state.status = await api('/api/status');
    if (state.status?.model) state.model = state.status.model;
    await loadZones();
  } catch (e) { /* ignore */ }
  connectWS();
  await navigate();
  setInterval(refreshEvents, 8000);
  setInterval(() => { refreshStatus(); }, 6000);
})();
