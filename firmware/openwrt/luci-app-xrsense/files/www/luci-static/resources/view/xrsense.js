'use strict';
'require view';
'require fs';
'require poll';
'require ui';

var CTL = '/usr/libexec/xrsense-ctl';
var POLL_SECONDS = 2;
var PLUGIN_VERSION = '1.1.0';
var MOTION = {
	enterTh: 1.0,
	exitTh: 0.5,
	enterS: 1.5,
	exitS: 30.0,
	tauSlow: 8.0,
	tauFast: 0.9,
	warmupS: 5.0
};

var PALETTE = {
	accent: '#22d3ee',
	violet: '#a78bfa',
	amber: '#f59e0b',
	green: '#34d399',
	rose: '#fb7185'
};

var STATION_COLORS = ['#22d3ee', '#a78bfa', '#f59e0b', '#34d399', '#fb7185', '#60a5fa'];

var CSS = `
.xrs-app {
	--bg: #080d1a; --bg2: #0b1222; --panel: #0f1729; --panel2: #0c1424;
	--line: rgba(148, 163, 184, 0.16); --line2: rgba(148, 163, 184, 0.28);
	--text: #e6edf7; --muted: #8b9ab3; --muted2: #6b7a93;
	--accent: #22d3ee; --violet: #a78bfa; --amber: #f59e0b;
	--green: #34d399; --rose: #fb7185; --blue: #60a5fa;
	--radius: 14px; --shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
	--mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
	position: relative; color: var(--text); border-radius: 16px; overflow: hidden;
	background: radial-gradient(1200px 600px at 80% -10%, rgba(34, 211, 238, 0.08), transparent 60%),
	            radial-gradient(900px 500px at -10% 110%, rgba(167, 139, 250, 0.08), transparent 60%),
	            var(--bg);
	font: 14px/1.5 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif;
	-webkit-font-smoothing: antialiased;
	box-shadow: var(--shadow);
	min-height: 640px;
}
.xrs-app * { box-sizing: border-box; }
.xrs-app a { color: inherit; text-decoration: none; }
.xrs-app .xrs-hidden { display: none !important; }
.xrs-app .xrs-muted { color: var(--muted); }
.xrs-app .xrs-small { font-size: 12px; }
.xrs-app .xrs-mono { font-family: var(--mono); }
.xrs-app .xrs-shell { display: flex; min-height: 640px; }
.xrs-app .xrs-side {
	width: 216px; flex: 0 0 216px; display: flex; flex-direction: column;
	padding: 18px 12px 14px; border-right: 1px solid var(--line);
	background: linear-gradient(180deg, rgba(15, 23, 41, 0.96), rgba(9, 14, 28, 0.96));
}
.xrs-app .xrs-brand { display: flex; gap: 10px; align-items: center; padding: 4px 8px 16px; }
.xrs-app .xrs-logo {
	width: 38px; height: 38px; border-radius: 11px; display: grid; place-items: center;
	background: linear-gradient(135deg, var(--accent), var(--violet)); color: #06121f;
	font-weight: 800; letter-spacing: 0.5px; box-shadow: 0 6px 18px rgba(34, 211, 238, 0.25);
}
.xrs-app .xrs-brand-name { font-size: 17px; font-weight: 700; letter-spacing: 0.3px; color: var(--text); }
.xrs-app .xrs-brand-sub { font-size: 11px; color: var(--muted); margin-top: 1px; }
.xrs-app .xrs-nav { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; }
.xrs-app .xrs-nav button {
	display: flex; align-items: center; gap: 10px; width: 100%; text-align: left;
	padding: 9px 12px; border-radius: 10px; border: 0; background: transparent;
	color: var(--muted); font: inherit; font-weight: 500; cursor: pointer; transition: background .15s, color .15s;
}
.xrs-app .xrs-nav button:hover { background: rgba(148, 163, 184, 0.08); color: var(--text); }
.xrs-app .xrs-nav button.active {
	background: linear-gradient(90deg, rgba(34, 211, 238, 0.16), rgba(34, 211, 238, 0.04));
	color: #d9f7ff; box-shadow: inset 2px 0 0 var(--accent);
}
.xrs-app .xrs-nav-ico { width: 18px; text-align: center; opacity: 0.9; }
.xrs-app .xrs-side-foot {
	margin-top: auto; padding: 12px 8px 0; border-top: 1px solid var(--line);
	display: flex; flex-direction: column; gap: 4px;
}
.xrs-app .xrs-conn-row { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 13px; }
.xrs-app .xrs-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--muted2); display: inline-block; flex: 0 0 9px; }
.xrs-app .xrs-dot.ok { background: var(--green); box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.18); }
.xrs-app .xrs-dot.warn { background: var(--amber); box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.18); }
.xrs-app .xrs-dot.err { background: var(--rose); box-shadow: 0 0 0 3px rgba(251, 113, 133, 0.18); }

.xrs-app .xrs-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.xrs-app .xrs-top {
	height: 56px; padding: 0 22px; display: flex; align-items: center; justify-content: space-between;
	background: rgba(8, 13, 26, 0.82); border-bottom: 1px solid var(--line);
}
.xrs-app .xrs-top-title { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.xrs-app .xrs-top-title h1 { font-size: 18px; margin: 0; font-weight: 650; color: var(--text); }
.xrs-app .xrs-top-right { display: flex; gap: 12px; align-items: center; }
.xrs-app .xrs-view { padding: 18px 22px 34px; width: 100%; }

.xrs-app .xrs-badge {
	font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px;
	letter-spacing: 0.4px; border: 1px solid transparent; white-space: nowrap;
}
.xrs-app .xrs-badge-live { color: #052e16; background: var(--green); }
.xrs-app .xrs-badge-ok { color: var(--green); border-color: rgba(52, 211, 153, 0.35); background: rgba(52, 211, 153, 0.08); }
.xrs-app .xrs-badge-warn { color: var(--amber); border-color: rgba(245, 158, 11, 0.35); background: rgba(245, 158, 11, 0.08); }
.xrs-app .xrs-badge-err { color: var(--rose); border-color: rgba(251, 113, 133, 0.4); background: rgba(251, 113, 133, 0.08); }
.xrs-app .xrs-badge-info { color: var(--accent); border-color: rgba(34, 211, 238, 0.35); background: rgba(34, 211, 238, 0.08); }
.xrs-app .xrs-badge-idle { color: var(--muted); border-color: var(--line2); background: rgba(148, 163, 184, 0.08); }

.xrs-app .xrs-banner {
	margin: 12px 22px 0; padding: 9px 14px; border-radius: 10px; font-size: 13px;
	border: 1px solid var(--line2); background: rgba(148, 163, 184, 0.08); line-height: 1.6;
}
.xrs-app .xrs-banner-warn { border-color: rgba(245, 158, 11, 0.4); background: rgba(245, 158, 11, 0.09); color: #ffe2b0; }
.xrs-app .xrs-banner-err { border-color: rgba(251, 113, 133, 0.45); background: rgba(251, 113, 133, 0.1); color: #ffd5dc; }
.xrs-app .xrs-banner-info { border-color: rgba(34, 211, 238, 0.4); background: rgba(34, 211, 238, 0.08); color: #c9f6ff; }

.xrs-app .xrs-grid { display: grid; gap: 14px; }
.xrs-app .xrs-cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.xrs-app .xrs-cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.xrs-app .xrs-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.xrs-app .xrs-cols-3-2 { grid-template-columns: 3fr 2fr; }
.xrs-app .xrs-cols-2-1 { grid-template-columns: 2fr 1fr; }
.xrs-app .xrs-mt { margin-top: 14px; }
.xrs-app .xrs-mt-sm { margin-top: 10px; }

.xrs-app .xrs-card {
	background: linear-gradient(180deg, rgba(18, 27, 48, 0.92), rgba(12, 19, 36, 0.92));
	border: 1px solid var(--line); border-radius: var(--radius); padding: 16px;
	box-shadow: var(--shadow); min-width: 0;
}
.xrs-app .xrs-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; flex-wrap: wrap; }
.xrs-app .xrs-card-title { font-size: 13px; font-weight: 650; color: #cbd5e1; letter-spacing: 0.2px; }
.xrs-app .xrs-card-sub { font-size: 12px; color: var(--muted); }

.xrs-app .xrs-kpi { position: relative; overflow: hidden; }
.xrs-app .xrs-kpi-label { font-size: 12px; color: var(--muted); letter-spacing: 0.3px; }
.xrs-app .xrs-kpi-value { font-size: 29px; font-weight: 750; margin: 6px 0 2px; line-height: 1.15; letter-spacing: 0.3px; }
.xrs-app .xrs-kpi-value.xrs-small-v { font-size: 21px; }
.xrs-app .xrs-kpi-sub { font-size: 12px; color: var(--muted); }
.xrs-app .xrs-kpi-presence-on .xrs-kpi-value { color: var(--green); }
.xrs-app .xrs-kpi-presence-off .xrs-kpi-value { color: var(--muted); }
.xrs-app .xrs-kpi-presence-warn .xrs-kpi-value { color: var(--amber); }
.xrs-app .xrs-kpi-accent .xrs-kpi-value { color: var(--accent); }
.xrs-app .xrs-meter {
	height: 8px; border-radius: 99px; background: rgba(148, 163, 184, 0.16);
	position: relative; overflow: visible; margin-top: 8px;
}
.xrs-app .xrs-meter > i {
	display: block; height: 100%; border-radius: 99px;
	background: linear-gradient(90deg, var(--accent), var(--violet)); transition: width .2s;
}
.xrs-app .xrs-mark { position: absolute; top: -3px; width: 2px; height: 14px; background: var(--amber); opacity: 0.85; }
.xrs-app .xrs-mark.xrs-exit { background: var(--muted2); }
.xrs-app .xrs-spark { width: 100%; height: 34px; display: block; margin-top: 6px; }

.xrs-app .xrs-btn {
	display: inline-flex; align-items: center; justify-content: center; gap: 6px;
	padding: 7px 13px; border-radius: 9px; border: 1px solid var(--line2);
	background: rgba(148, 163, 184, 0.08); color: var(--text); font: inherit; font-size: 13px;
	font-weight: 550; cursor: pointer; transition: all .15s; white-space: nowrap;
}
.xrs-app .xrs-btn:hover:not(:disabled) { background: rgba(148, 163, 184, 0.16); border-color: rgba(148, 163, 184, 0.45); }
.xrs-app .xrs-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.xrs-app .xrs-btn-primary { background: linear-gradient(135deg, #0ea5c4, #22d3ee); color: #04202a; border-color: transparent; font-weight: 700; }
.xrs-app .xrs-btn-sm { padding: 4px 9px; font-size: 12px; border-radius: 7px; }

.xrs-app select, .xrs-app input[type="text"] {
	background: rgba(8, 13, 26, 0.7); border: 1px solid var(--line2); color: var(--text);
	border-radius: 8px; padding: 6px 9px; font-size: 13px; outline: none; font-family: inherit;
}
.xrs-app select:focus, .xrs-app input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.14); }
.xrs-app .xrs-form-row { display: flex; gap: 10px; align-items: flex-end; flex-wrap: wrap; }
.xrs-app .xrs-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }

.xrs-app .xrs-tbl { width: 100%; border-collapse: collapse; font-size: 13px; }
.xrs-app .xrs-tbl th {
	text-align: left; color: var(--muted); font-weight: 550; font-size: 12px;
	padding: 7px 8px; border-bottom: 1px solid var(--line); white-space: nowrap;
}
.xrs-app .xrs-tbl td { padding: 8px; border-bottom: 1px solid rgba(148, 163, 184, 0.09); vertical-align: middle; }
.xrs-app .xrs-tbl tr:last-child td { border-bottom: none; }
.xrs-app .xrs-tbl tr:hover td { background: rgba(148, 163, 184, 0.04); }
.xrs-app .xrs-tbl .xrs-num { font-variant-numeric: tabular-nums; font-family: var(--mono); }
.xrs-app .xrs-table-wrap { overflow-x: auto; }

.xrs-app .xrs-chart-box { position: relative; width: 100%; }
.xrs-app .xrs-chart-box canvas { display: block; width: 100%; height: 100%; }
.xrs-app .xrs-legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
.xrs-app .xrs-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 5px; vertical-align: -1px; }

.xrs-app .xrs-st-list { display: flex; flex-direction: column; gap: 8px; }
.xrs-app .xrs-st-item {
	display: flex; align-items: center; gap: 10px; padding: 9px 11px;
	border-radius: 10px; background: rgba(148, 163, 184, 0.05);
	border: 1px solid rgba(148, 163, 184, 0.08);
}
.xrs-app .xrs-st-mac { font-family: var(--mono); font-size: 12px; }
.xrs-app .xrs-st-grid { display: grid; grid-template-columns: repeat(4, auto); gap: 4px 14px; font-size: 12px; color: var(--muted); }
.xrs-app .xrs-st-grid b { color: var(--text); font-weight: 600; font-family: var(--mono); }

.xrs-app .xrs-feed { display: flex; flex-direction: column; gap: 6px; max-height: 320px; overflow-y: auto; }
.xrs-app .xrs-feed-item {
	display: flex; gap: 10px; align-items: flex-start; padding: 7px 9px;
	border-radius: 9px; background: rgba(148, 163, 184, 0.045);
	border-left: 3px solid var(--muted2);
}
.xrs-app .xrs-feed-item.k-presence_start { border-left-color: var(--green); }
.xrs-app .xrs-feed-item.k-presence_end { border-left-color: var(--muted2); }
.xrs-app .xrs-feed-item .xrs-feed-t { font-size: 11px; color: var(--muted); font-family: var(--mono); white-space: nowrap; }
.xrs-app .xrs-feed-item .xrs-feed-x { font-size: 13px; }

.xrs-app .xrs-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
.xrs-app .xrs-tab {
	padding: 5px 10px; border-radius: 8px; font-size: 12px; border: 1px solid var(--line);
	cursor: pointer; color: var(--muted); background: transparent; font-family: inherit;
}
.xrs-app .xrs-tab:hover { color: var(--text); border-color: var(--line2); }
.xrs-app .xrs-tab.active { color: #c9f6ff; border-color: var(--accent); background: rgba(34, 211, 238, 0.1); }

.xrs-app .xrs-kv { display: grid; grid-template-columns: 118px 1fr; gap: 6px 12px; font-size: 13px; margin: 0; }
.xrs-app .xrs-kv dt { color: var(--muted); }
.xrs-app .xrs-kv dd { margin: 0; word-break: break-all; }

.xrs-app .xrs-stat-chips { display: flex; gap: 10px; flex-wrap: wrap; }
.xrs-app .xrs-stat-chip {
	padding: 8px 12px; border-radius: 10px; background: rgba(148, 163, 184, 0.06);
	border: 1px solid var(--line); font-size: 12px; color: var(--muted);
}
.xrs-app .xrs-stat-chip b { color: var(--text); font-size: 16px; font-family: var(--mono); margin-left: 6px; }

.xrs-app .xrs-sep { height: 1px; background: var(--line); margin: 12px 0; }
.xrs-app .xrs-hint { font-size: 12px; color: var(--muted2); margin-top: 5px; line-height: 1.6; }
.xrs-app .xrs-code {
	font-family: var(--mono); font-size: 12px; background: rgba(8, 13, 26, 0.7);
	border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px;
	white-space: pre-wrap; word-break: break-all; max-height: 180px; overflow-y: auto;
}
.xrs-app .xrs-metric-row { display: flex; gap: 10px; flex-wrap: wrap; margin: 8px 0; }
.xrs-app .xrs-metric-chip {
	padding: 6px 10px; border-radius: 9px; background: rgba(148, 163, 184, 0.07);
	border: 1px solid var(--line); font-size: 12px; color: var(--muted);
}
.xrs-app .xrs-metric-chip b { display: block; font-size: 17px; color: var(--text); font-family: var(--mono); }
.xrs-app .xrs-footer { margin-top: 16px; font-size: 12px; color: var(--muted2); line-height: 1.7; }
.xrs-app .xrs-empty { color: var(--muted); font-size: 13px; padding: 14px 4px; text-align: center; }
.xrs-app .xrs-diag-row { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; border-bottom: 1px dashed rgba(148, 163, 184, 0.12); font-size: 13px; }
.xrs-app .xrs-diag-row:last-child { border-bottom: 0; }
.xrs-app .xrs-diag-row span:first-child { color: var(--muted); }
.xrs-app .xrs-diag-row span:last-child { text-align: right; }

@media (max-width: 1100px) {
	.xrs-app .xrs-cols-4 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	.xrs-app .xrs-cols-3-2, .xrs-app .xrs-cols-2-1, .xrs-app .xrs-cols-3, .xrs-app .xrs-cols-2 { grid-template-columns: 1fr; }
}
@media (max-width: 860px) {
	.xrs-app .xrs-shell { flex-direction: column; }
	.xrs-app .xrs-side {
		width: 100%; flex: none; flex-direction: row; flex-wrap: wrap; gap: 8px;
		padding: 10px 12px; border-right: 0; border-bottom: 1px solid var(--line);
	}
	.xrs-app .xrs-brand { padding: 0 8px 0 0; }
	.xrs-app .xrs-nav { flex-direction: row; flex-wrap: wrap; margin: 0; }
	.xrs-app .xrs-nav button { width: auto; padding: 7px 10px; }
	.xrs-app .xrs-side-foot { display: none; }
	.xrs-app .xrs-top { padding: 0 14px; }
	.xrs-app .xrs-view { padding: 14px; }
	.xrs-app .xrs-banner { margin: 10px 14px 0; }
	.xrs-app .xrs-st-grid { grid-template-columns: repeat(2, auto); }
}
`;

function ctl(args) {
	return fs.exec(CTL, args || []).then(function(res) {
		var out = (res.stdout || '').trim();
		var obj = null;
		try {
			obj = JSON.parse(out);
		} catch (e) {
			obj = null;
		}
		if (obj && typeof obj === 'object')
			return obj;
		throw new Error((res.stderr || out || ('exit code ' + res.code)).trim());
	});
}

function esc(s) {
	return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function(c) {
		return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
	});
}

function shortSha(s) {
	return s ? String(s).slice(0, 12) : '—';
}

function fmt(v, digits) {
	if (v === null || v === undefined || isNaN(Number(v)))
		return '—';
	return Number(v).toFixed(digits === undefined ? 1 : digits);
}

function fmtNum(v, digits) {
	if (v === null || v === undefined || v === '' || isNaN(Number(v)))
		return '—';
	return String(Number(Number(v).toFixed(digits === undefined ? 0 : digits)));
}

function fmtKbps(kbps) {
	if (kbps === null || kbps === undefined || isNaN(Number(kbps)))
		return '—';
	kbps = Number(kbps);
	if (kbps >= 1000)
		return (kbps / 1000).toFixed(1) + ' Mbps';
	return Math.round(kbps) + ' kbps';
}

function fmtDur(s) {
	s = Math.max(0, Math.round(s || 0));
	if (s < 60)
		return s + ' 秒';
	if (s < 3600)
		return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
	return Math.floor(s / 3600) + ' 时 ' + Math.floor((s % 3600) / 60) + ' 分';
}

function fmtClock(ts) {
	var d = new Date(ts * 1000);
	var p = function(n) { return String(n).padStart(2, '0'); };
	return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function fmtDateTime(ts) {
	if (!ts)
		return '—';
	var d = new Date(ts * 1000);
	var p = function(n) { return String(n).padStart(2, '0'); };
	return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
		p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function currentSeconds() {
	return Date.now() / 1000;
}

/* ====================================================================== */
/* State                                                                  */
/* ====================================================================== */
var S = {
	status: null,
	sys: {},
	mod: {},
	iface: {},
	sense: { available: false, reason: 'daemon_offline' },
	view: 'overview',
	pollError: null,
	windowS: 120,
	liveMac: null,
	liveMetric: 'ack',
	captureBusy: false,
	captureStatus: '',
	captureParams: { band: '5', bw: '20', samples: '256', frames: '4' },
	lastDump: null,
	lastAnalysis: null
};
var root = null;
var colorMap = {};
var pollStarted = false;

function stationColor(mac) {
	if (!colorMap[mac]) {
		var n = Object.keys(colorMap).length;
		colorMap[mac] = STATION_COLORS[n % STATION_COLORS.length];
	}
	return colorMap[mac];
}

function stationShort(mac) {
	return mac ? String(mac).slice(-5).replace(':', '') : '—';
}

function getStations() {
	if (S.sense && S.sense.available)
		return S.sense.stations || [];
	return (S.iface && S.iface.stations) || [];
}

function senseInfo() {
	var sense = S.sense || {};
	var avail = !!sense.available;
	var reason = sense.reason || (avail ? '' : 'daemon_offline');
	if (!avail) {
		return { avail: false, key: 'offline', label: '无法判定', cls: 'warn',
			reason: reason, sub: '感知守护进程未运行', sense: sense };
	}
	if (reason === 'no_clients') {
		return { avail: true, key: 'no_clients', label: '无法判定', cls: 'warn',
			reason: reason, sub: '当前没有已关联的 WiFi 终端', sense: sense };
	}
	if (reason === 'no_active') {
		return { avail: true, key: 'no_active', label: '无法判定', cls: 'warn',
			reason: reason, sub: '已关联终端处于休眠/空闲', sense: sense };
	}
	if (sense.warming) {
		return { avail: true, key: 'warming', label: '预热中', cls: 'info',
			reason: reason, sub: '基线预热中，约 5 秒后开始判定', sense: sense };
	}
	if (sense.presence) {
		return { avail: true, key: 'present', label: '有人', cls: 'ok',
			reason: reason, sub: '已持续 ' + fmtDur(sense.presence_seconds), sense: sense };
	}
	var sub = Number(sense.motion) > 0.2
		? '检测到活动迹象（运动指数 ' + fmt(sense.motion, 2) + '）'
		: '环境静止';
	return { avail: true, key: 'absent', label: '无人', cls: 'idle', reason: reason, sub: sub, sense: sense };
}

function eventText(ev) {
	var kind = ev.kind || '';
	if (kind === 'presence_start') {
		return '检测到有人' + (ev.motion !== undefined && ev.motion !== null
			? ' · 运动指数 ' + fmt(ev.motion, 2) : '');
	}
	if (kind === 'presence_end') {
		return '人员离开' + (ev.duration_s !== undefined && ev.duration_s !== null
			? ' · 停留 ' + fmtDur(ev.duration_s) : '');
	}
	return kind || '事件';
}

/* ====================================================================== */
/* Canvas chart helpers (same visual language as web/js/charts.js)        */
/* ====================================================================== */
function setupCanvas(canvas) {
	var dpr = window.devicePixelRatio || 1;
	var w = canvas.clientWidth || 300;
	var h = canvas.clientHeight || 150;
	var W = Math.round(w * dpr), H = Math.round(h * dpr);
	if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
	var ctx = canvas.getContext('2d');
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	return { ctx: ctx, w: w, h: h };
}

function drawEmpty(canvas, text) {
	var cv = setupCanvas(canvas);
	var ctx = cv.ctx;
	ctx.clearRect(0, 0, cv.w, cv.h);
	ctx.fillStyle = 'rgba(139,154,179,0.7)';
	ctx.font = '12px -apple-system, "PingFang SC", sans-serif';
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText(text || '等待数据…', cv.w / 2, cv.h / 2);
}

function niceStep(span, target) {
	var raw = span / Math.max(1, target);
	var pow = Math.pow(10, Math.floor(Math.log10(raw || 1)));
	var m = raw / pow;
	var s = 1;
	if (m >= 5) s = 10; else if (m >= 2) s = 5; else if (m >= 1) s = 2;
	return s * pow;
}

function drawTimeChart(canvas, series, options) {
	options = options || {};
	var cv = setupCanvas(canvas);
	var ctx = cv.ctx, w = cv.w, h = cv.h;
	ctx.clearRect(0, 0, w, h);
	var now = options.now || currentSeconds();
	var windowS = options.windowS || 120;
	var t1 = now, t0 = now - windowS;
	var m = { l: 46, r: 14, t: 12, b: 22 };
	var pw = w - m.l - m.r, ph = h - m.t - m.b;
	if (pw <= 10 || ph <= 10)
		return;
	var visible = [];
	(series || []).forEach(function(s) {
		var pts = (s.data || []).filter(function(p) {
			return p && p[0] >= t0 - 1 && p[0] <= t1 + 1 && p[1] !== null &&
				p[1] !== undefined && Number.isFinite(Number(p[1]));
		}).map(function(p) { return [Number(p[0]), Number(p[1])]; });
		if (pts.length)
			visible.push(Object.assign({}, s, { pts: pts }));
	});
	var lo = Infinity, hi = -Infinity;
	if (options.yMin !== undefined) lo = options.yMin;
	if (options.yMax !== undefined) hi = options.yMax;
	visible.forEach(function(s) {
		s.pts.forEach(function(p) {
			if (p[1] < lo) lo = p[1];
			if (p[1] > hi) hi = p[1];
		});
	});
	(options.thresholds || []).forEach(function(th) {
		if (th.value < lo) lo = th.value;
		if (th.value > hi) hi = th.value;
	});
	if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
		drawEmpty(canvas, options.emptyText || '等待数据…');
		return;
	}
	if (hi - lo < (options.minSpan === undefined ? 1e-6 : options.minSpan)) {
		var c = (hi + lo) / 2;
		var d = (options.minSpan === undefined ? 2 : options.minSpan) / 2;
		lo = c - d;
		hi = c + d;
	}
	var pad = (hi - lo) * 0.08;
	if (options.yMin === undefined) lo -= pad;
	if (options.yMax === undefined) hi += pad;

	var x = function(t) { return m.l + ((t - t0) / (t1 - t0)) * pw; };
	var y = function(v) { return m.t + (1 - (v - lo) / (hi - lo)) * ph; };

	ctx.font = '11px ui-monospace, Menlo, monospace';
	ctx.textAlign = 'right';
	ctx.textBaseline = 'middle';
	ctx.lineWidth = 1;
	var ytick = niceStep(hi - lo, Math.max(2, Math.floor(ph / 42)));
	for (var v = Math.ceil(lo / ytick) * ytick; v <= hi + 1e-9; v += ytick) {
		var yy = Math.round(y(v)) + 0.5;
		ctx.strokeStyle = 'rgba(148,163,184,0.12)';
		ctx.beginPath();
		ctx.moveTo(m.l, yy);
		ctx.lineTo(m.l + pw, yy);
		ctx.stroke();
		ctx.fillStyle = 'rgba(139,154,179,0.85)';
		var txt = options.yFmt ? options.yFmt(v) : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1));
		ctx.fillText(txt, m.l - 7, yy);
	}
	ctx.textBaseline = 'top';
	var nTicks = Math.max(2, Math.floor(pw / 90));
	for (var i = 0; i <= nTicks; i++) {
		var t = t0 + ((t1 - t0) * i) / nTicks;
		var xx = Math.round(x(t)) + 0.5;
		ctx.strokeStyle = 'rgba(148,163,184,0.08)';
		ctx.beginPath();
		ctx.moveTo(xx, m.t);
		ctx.lineTo(xx, m.t + ph);
		ctx.stroke();
		ctx.fillStyle = 'rgba(139,154,179,0.75)';
		ctx.textAlign = i === 0 ? 'left' : (i === nTicks ? 'right' : 'center');
		ctx.fillText(fmtClock(t), i === 0 ? m.l : (i === nTicks ? m.l + pw : xx), m.t + ph + 5);
	}
	(options.thresholds || []).forEach(function(th) {
		var yy2 = y(th.value);
		ctx.save();
		ctx.strokeStyle = th.color || 'rgba(245,158,11,0.7)';
		ctx.setLineDash([4, 4]);
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(m.l, yy2);
		ctx.lineTo(m.l + pw, yy2);
		ctx.stroke();
		ctx.setLineDash([]);
		if (th.label) {
			ctx.fillStyle = th.color || 'rgba(245,158,11,0.9)';
			ctx.font = '10px ui-monospace, Menlo, monospace';
			ctx.textAlign = 'left';
			ctx.textBaseline = 'bottom';
			ctx.fillText(th.label, m.l + 4, yy2 - 2);
		}
		ctx.restore();
	});
	ctx.save();
	ctx.beginPath();
	ctx.rect(m.l, m.t, pw, ph);
	ctx.clip();
	visible.forEach(function(s) {
		ctx.strokeStyle = s.color || '#22d3ee';
		ctx.lineWidth = s.width || 1.6;
		ctx.lineJoin = 'round';
		if (s.dashed) ctx.setLineDash([5, 4]); else ctx.setLineDash([]);
		if (s.fill && s.pts.length > 1) {
			ctx.beginPath();
			ctx.moveTo(x(s.pts[0][0]), y(lo));
			s.pts.forEach(function(p) { ctx.lineTo(x(p[0]), y(p[1])); });
			ctx.lineTo(x(s.pts[s.pts.length - 1][0]), y(lo));
			ctx.closePath();
			ctx.globalAlpha = 0.12;
			ctx.fillStyle = s.color || '#22d3ee';
			ctx.fill();
			ctx.globalAlpha = 1;
		}
		ctx.beginPath();
		var started = false;
		s.pts.forEach(function(p) {
			var px = x(p[0]), py = y(p[1]);
			if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
		});
		ctx.stroke();
	});
	ctx.restore();
}

function drawSparkline(canvas, values, opts) {
	opts = opts || {};
	var color = opts.color || '#22d3ee';
	var cv = setupCanvas(canvas);
	var ctx = cv.ctx, w = cv.w, h = cv.h;
	ctx.clearRect(0, 0, w, h);
	if (!values || values.length < 2)
		return;
	var lo = Math.min.apply(null, values), hi = Math.max.apply(null, values);
	if (opts.yMax !== null && opts.yMax !== undefined) hi = Math.max(hi, opts.yMax);
	if (hi - lo < 1e-6) hi = lo + 1;
	var padY = (hi - lo) * 0.12;
	lo -= padY;
	hi += padY;
	var n = values.length;
	var xs = function(i) { return (i / (n - 1)) * (w - 2) + 1; };
	var ys = function(v) { return h - 2 - ((v - lo) / (hi - lo)) * (h - 4); };
	if (opts.fill !== false) {
		ctx.beginPath();
		ctx.moveTo(xs(0), h);
		for (var i = 0; i < n; i++) ctx.lineTo(xs(i), ys(values[i]));
		ctx.lineTo(xs(n - 1), h);
		ctx.closePath();
		var g = ctx.createLinearGradient(0, 0, 0, h);
		g.addColorStop(0, color + '55');
		g.addColorStop(1, color + '00');
		ctx.fillStyle = g;
		ctx.fill();
	}
	ctx.beginPath();
	for (var j = 0; j < n; j++) {
		var xx = xs(j), yy = ys(values[j]);
		if (j === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy);
	}
	ctx.strokeStyle = color;
	ctx.lineWidth = 1.5;
	ctx.lineJoin = 'round';
	ctx.stroke();
}

/* ====================================================================== */
/* IQ dump parsing and FFT (mirrors backend/xrs/iq.py)                    */
/* ====================================================================== */
function decodeBase64(b64) {
	var bin = atob(b64);
	var out = new Uint8Array(bin.length);
	for (var i = 0; i < bin.length; i++)
		out[i] = bin.charCodeAt(i);
	return out;
}

function parseTlv(bytes) {
	var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	var off = 0;
	var caps = [];
	var unknown = 0;
	while (off + 3 <= bytes.length) {
		var type = dv.getUint8(off);
		var len = dv.getUint16(off + 1, false);
		if (off + 3 + len > bytes.length)
			break;
		if (type === 5 && len >= 29) {
			var p = off + 3;
			var adc = dv.getUint8(p);
			var seq = dv.getUint32(p + 1, true);
			var tsLo = dv.getUint32(p + 5, true);
			var tsHi = dv.getUint32(p + 9, true);
			var node = dv.getUint32(p + 13, true);
			var freq = dv.getUint32(p + 17, true);
			var bw = dv.getUint16(p + 21, true);
			var sr = dv.getUint16(p + 23, true);
			var gain = dv.getUint16(p + 25, true);
			var band = dv.getUint8(p + 27);
			var n = Math.floor((len - 29) / 8);
			var re = new Float64Array(n);
			var im = new Float64Array(n);
			var q = p + 29;
			for (var i = 0; i < n; i++) {
				re[i] = dv.getInt32(q + i * 8, true);
				im[i] = dv.getInt32(q + i * 8 + 4, true);
			}
			caps.push({
				adc: adc, seq: seq, ts: tsLo + tsHi * 4294967296, node: node,
				freq: freq, bw: bw, sr: sr, gain: gain, band: band,
				re: re, im: im, n: n
			});
		} else {
			unknown++;
		}
		off += 3 + len;
	}
	return { caps: caps, unknown: unknown, consumed: off, size: bytes.length };
}

function fftRadix2(re, im) {
	var n = re.length;
	var j = 0;
	for (var i = 1; i < n; i++) {
		var bit = n >> 1;
		while (j & bit) {
			j ^= bit;
			bit >>= 1;
		}
		j ^= bit;
		if (i < j) {
			var tr = re[i]; re[i] = re[j]; re[j] = tr;
			var ti = im[i]; im[i] = im[j]; im[j] = ti;
		}
	}
	for (var len = 2; len <= n; len <<= 1) {
		var ang = -2 * Math.PI / len;
		var wRe = Math.cos(ang);
		var wIm = Math.sin(ang);
		for (var start = 0; start < n; start += len) {
			var curRe = 1;
			var curIm = 0;
			for (var k = 0; k < len / 2; k++) {
				var uRe = re[start + k];
				var uIm = im[start + k];
				var vRe = re[start + k + len / 2] * curRe - im[start + k + len / 2] * curIm;
				var vIm = re[start + k + len / 2] * curIm + im[start + k + len / 2] * curRe;
				re[start + k] = uRe + vRe;
				im[start + k] = uIm + vIm;
				re[start + k + len / 2] = uRe - vRe;
				im[start + k + len / 2] = uIm - vIm;
				var nRe = curRe * wRe - curIm * wIm;
				curIm = curRe * wIm + curIm * wRe;
				curRe = nRe;
			}
		}
	}
}

function fftShiftDb(cap, nmin, nfft) {
	var re = new Float64Array(nfft);
	var im = new Float64Array(nfft);
	var win = new Float64Array(nmin);
	var sumWin2 = 0;
	for (var i = 0; i < nmin; i++) {
		var w = nmin > 1 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (nmin - 1)) : 1.0;
		win[i] = w;
		sumWin2 += w * w;
	}
	for (var k = 0; k < nmin; k++) {
		re[k] = cap.re[k] * win[k];
		im[k] = cap.im[k] * win[k];
	}
	fftRadix2(re, im);
	var half = nfft >> 1;
	var db = new Float64Array(nfft);
	for (var j = 0; j < nfft; j++) {
		var src = (j + half) % nfft;
		var p = (re[src] * re[src] + im[src] * im[src]) / (sumWin2 + 1e-12);
		db[j] = 10.0 * Math.log10(p + 1e-12);
	}
	return { db: db, winSum2: sumWin2 };
}

function percentile(sorted, q) {
	if (!sorted.length)
		return 0;
	var pos = q * (sorted.length - 1);
	var lo = Math.floor(pos);
	var hi = Math.min(sorted.length - 1, lo + 1);
	return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function analyzeDump(bytes) {
	var parsed = parseTlv(bytes);
	if (!parsed.caps.length)
		return { error: 'no spectrum captures found in dump' };
	var caps = parsed.caps;
	var nmin = Math.min.apply(null, caps.map(function(c) { return c.n; }));
	var nfft = Math.max(64, Math.pow(2, Math.floor(Math.log2(Math.max(64, nmin)))));
	var P = [];
	var maxRow = [];
	caps.forEach(function(c) {
		var res = fftShiftDb(c, nmin, nfft);
		var mx = -Infinity;
		for (var i = 0; i < nfft; i++)
			if (res.db[i] > mx) mx = res.db[i];
		maxRow.push(mx);
		P.push(res.db);
	});
	var meanSpec = new Float64Array(nfft);
	for (var i = 0; i < nfft; i++) {
		var s = 0;
		for (var c = 0; c < caps.length; c++)
			s += P[c][i] - maxRow[c];
		meanSpec[i] = s / caps.length;
	}
	var maxMean = -Infinity;
	for (var i2 = 0; i2 < nfft; i2++)
		if (meanSpec[i2] > maxMean) maxMean = meanSpec[i2];
	var occCount = 0;
	var occ = new Uint8Array(nfft);
	for (var i3 = 0; i3 < nfft; i3++) {
		if (meanSpec[i3] >= maxMean - 30.0) {
			occ[i3] = 1;
			occCount++;
		}
	}
	if (!occCount) {
		occ.fill(1);
		occCount = nfft;
	}
	var dynSumSq = 0;
	var dynSum = 0;
	var dynCount = 0;
	for (var c2 = 0; c2 < caps.length; c2++) {
		for (var i4 = 0; i4 < nfft; i4++) {
			if (!occ[i4]) continue;
			var d = (P[c2][i4] - maxRow[c2]) - meanSpec[i4];
			dynSum += d;
			dynSumSq += d * d;
			dynCount++;
		}
	}
	var dynMean = dynCount ? dynSum / dynCount : 0;
	var dynVar = dynCount ? (dynSumSq / dynCount - dynMean * dynMean) : 0;
	var dynStd = Math.sqrt(Math.max(0, dynVar));
	var sorted = Array.prototype.slice.call(meanSpec).sort(function(a, b) { return a - b; });
	var floorDb = percentile(sorted, 0.10);
	var sig = new Float64Array(nfft);
	var sigSum = 0;
	for (var i5 = 0; i5 < nfft; i5++) {
		sig[i5] = Math.max(0, meanSpec[i5] - floorDb);
		sigSum += sig[i5];
	}
	var half = nfft >> 1;
	var eighth = Math.max(1, nfft >> 3);
	var centerSum = 0, leftSum = 0, rightSum = 0;
	var c0 = Math.max(0, half - eighth), c1 = Math.min(nfft, half + eighth);
	for (var i6 = 0; i6 < nfft; i6++) {
		if (i6 >= c0 && i6 < c1) centerSum += sig[i6];
		if (i6 < half) leftSum += sig[i6];
		else rightSum += sig[i6];
	}
	var sumP = 0, peakP = -Infinity;
	for (var c3 = 0; c3 < caps.length; c3++) {
		for (var i7 = 0; i7 < nfft; i7++) {
			sumP += P[c3][i7];
			if (P[c3][i7] > peakP) peakP = P[c3][i7];
		}
	}
	var sr = caps[0].sr || (caps[0].bw * 2) || 20;
	return {
		n_captures: caps.length,
		seq_range: [caps[0].seq, caps[caps.length - 1].seq],
		dropped: Math.max(0, caps[caps.length - 1].seq - caps[0].seq + 1 - caps.length),
		meta: {
			center_freq_mhz: caps[0].freq, bandwidth_mhz: caps[0].bw,
			samplerate_mhz: sr, gain_mb: caps[0].gain,
			band: caps[0].band, adc_bits: caps[0].adc, n_samples: nmin
		},
		nfft: nfft,
		mean_spectrum_db: meanSpec,
		freqs_mhz: (function() {
			var out = new Float64Array(nfft);
			for (var i = 0; i < nfft; i++)
				out[i] = (i - nfft / 2) * sr / nfft;
			return out;
		})(),
		features: {
			mean_power_db: sumP / (caps.length * nfft),
			peak_power_db: peakP,
			noise_floor_db: floorDb,
			dyn_std_db: dynStd,
			center_energy: sigSum > 0 ? centerSum / sigSum : 0,
			left_energy: sigSum > 0 ? leftSum / sigSum : 0,
			right_energy: sigSum > 0 ? rightSum / sigSum : 0
		},
		unknown: parsed.unknown,
		size: bytes.length
	};
}

function drawSpectrum(canvas, result) {
	if (!canvas || !result || !result.mean_spectrum_db)
		return;
	var cv = setupCanvas(canvas);
	var ctx = cv.ctx, w = cv.w, h = cv.h;
	ctx.clearRect(0, 0, w, h);
	var m = { l: 46, r: 14, t: 14, b: 26 };
	var pw = w - m.l - m.r, ph = h - m.t - m.b;
	if (pw <= 10 || ph <= 10)
		return;
	var top = 0, bottom = -60;
	var y = function(v) { return m.t + (top - v) / (top - bottom) * ph; };
	ctx.strokeStyle = 'rgba(148,163,184,0.12)';
	ctx.lineWidth = 1;
	ctx.font = '11px ui-monospace, Menlo, monospace';
	ctx.fillStyle = 'rgba(139,154,179,0.85)';
	ctx.textAlign = 'right';
	ctx.textBaseline = 'middle';
	for (var g = 0; g <= 4; g++) {
		var vv = bottom + (top - bottom) * g / 4;
		var yy = Math.round(y(vv)) + 0.5;
		ctx.beginPath();
		ctx.moveTo(m.l, yy);
		ctx.lineTo(m.l + pw, yy);
		ctx.stroke();
		ctx.fillText(vv.toFixed(0) + ' dB', m.l - 6, yy);
	}
	var vals = result.mean_spectrum_db;
	var n = vals.length;
	ctx.beginPath();
	for (var i = 0; i < n; i++) {
		var x = m.l + (n > 1 ? i * pw / (n - 1) : 0);
		var clamped = Math.max(bottom, Math.min(top, vals[i]));
		var py = y(clamped);
		if (i === 0) ctx.moveTo(x, py); else ctx.lineTo(x, py);
	}
	ctx.strokeStyle = PALETTE.accent;
	ctx.lineWidth = 1.6;
	ctx.stroke();
	ctx.lineTo(m.l + pw, m.t + ph);
	ctx.lineTo(m.l, m.t + ph);
	ctx.closePath();
	var grad = ctx.createLinearGradient(0, m.t, 0, m.t + ph);
	grad.addColorStop(0, 'rgba(34,211,238,0.28)');
	grad.addColorStop(1, 'rgba(34,211,238,0.02)');
	ctx.fillStyle = grad;
	ctx.fill();
	ctx.fillStyle = 'rgba(139,154,179,0.85)';
	ctx.textBaseline = 'top';
	ctx.textAlign = 'left';
	ctx.fillText('−' + (result.meta.samplerate_mhz / 2) + ' MHz', m.l, m.t + ph + 6);
	ctx.textAlign = 'center';
	ctx.fillText('0 MHz', m.l + pw / 2, m.t + ph + 6);
	ctx.textAlign = 'right';
	ctx.fillText('+' + (result.meta.samplerate_mhz / 2) + ' MHz', m.l + pw, m.t + ph + 6);
}

/* ====================================================================== */
/* View templates                                                         */
/* ====================================================================== */
function pageTitle() {
	return {
		overview: '总览',
		live: '实时信号',
		events: '事件记录',
		spectrum: '频谱抓取',
		system: '系统与模块'
	}[S.view] || '总览';
}

function overviewHTML() {
	return `
<div class="xrs-grid xrs-cols-4">
	<section class="xrs-card xrs-kpi" id="ov-pres-card">
		<div class="xrs-kpi-label">人员状态</div>
		<div class="xrs-kpi-value" id="ov-presence">—</div>
		<div class="xrs-kpi-sub" id="ov-presence-sub">等待数据…</div>
	</section>
	<section class="xrs-card xrs-kpi">
		<div class="xrs-kpi-label">运动指数</div>
		<div class="xrs-kpi-value" id="ov-motion">0.00</div>
		<div class="xrs-meter"><i id="ov-motion-bar" style="width:0%"></i><span class="xrs-mark" id="ov-mark-enter"></span><span class="xrs-mark xrs-exit" id="ov-mark-exit"></span></div>
		<div class="xrs-kpi-sub" id="ov-motion-sub">瞬时 —</div>
		<canvas class="xrs-spark" id="ov-spark"></canvas>
	</section>
	<section class="xrs-card xrs-kpi xrs-kpi-accent">
		<div class="xrs-kpi-label">关联终端</div>
		<div class="xrs-kpi-value" id="ov-st-count">0</div>
		<div class="xrs-kpi-sub" id="ov-st-sub">—</div>
	</section>
	<section class="xrs-card xrs-kpi">
		<div class="xrs-kpi-label">感知服务</div>
		<div class="xrs-kpi-value xrs-small-v" id="ov-sense-state">—</div>
		<div class="xrs-kpi-sub" id="ov-sense-sub">—</div>
	</section>
</div>
<div class="xrs-grid xrs-cols-3-2 xrs-mt">
	<section class="xrs-card">
		<div class="xrs-card-head">
			<div>
				<div class="xrs-card-title">运动指数（0–4 显示范围）</div>
				<div class="xrs-card-sub">高于进入阈值并持续 1.5 s 判为有人；低于退出阈值持续 30 s 判为无人</div>
			</div>
			<div class="xrs-tabs" id="ov-win-tabs">
				<button class="xrs-tab" data-w="60" type="button">60s</button>
				<button class="xrs-tab active" data-w="120" type="button">120s</button>
				<button class="xrs-tab" data-w="300" type="button">300s</button>
			</div>
		</div>
		<div class="xrs-chart-box" style="height:170px"><canvas id="ov-motion-chart"></canvas></div>
		<div class="xrs-card-title xrs-mt-sm">链路平均 ACK RSSI（dBm）</div>
		<div class="xrs-chart-box" style="height:150px"><canvas id="ov-rssi-chart"></canvas></div>
		<div class="xrs-legend xrs-mt-sm" id="ov-rssi-legend"></div>
	</section>
	<section class="xrs-card">
		<div class="xrs-card-head">
			<div><div class="xrs-card-title">感知诊断</div><div class="xrs-card-sub">T0 观测面依赖已关联终端</div></div>
		</div>
		<div id="ov-diag"></div>
		<div class="xrs-sep"></div>
		<div class="xrs-card-head"><div class="xrs-card-title">最近事件</div><span class="xrs-card-sub" id="ov-event-tip"></span></div>
		<div class="xrs-feed" id="ov-feed"></div>
	</section>
</div>
<div class="xrs-grid xrs-cols-3-2 xrs-mt">
	<section class="xrs-card">
		<div class="xrs-card-head">
			<div class="xrs-card-title">已连接站点（WiFi 链路）</div>
			<span class="xrs-card-sub" id="ov-st-tip"></span>
		</div>
		<div class="xrs-st-list" id="ov-stations"></div>
	</section>
	<section class="xrs-card">
		<div class="xrs-card-head">
			<div><div class="xrs-card-title">系统与温度</div><div class="xrs-card-sub">路由器实时状态</div></div>
			<span class="xrs-badge xrs-badge-idle" id="ov-compat">—</span>
		</div>
		<dl class="xrs-kv" id="ov-system"></dl>
	</section>
</div>`;
}

function liveHTML() {
	return `
<div class="xrs-grid xrs-cols-4">
	<section class="xrs-card xrs-kpi xrs-kpi-accent">
		<div class="xrs-kpi-label">当前站点</div>
		<div class="xrs-kpi-value xrs-small-v xrs-mono" id="lv-cur-mac">—</div>
		<div class="xrs-kpi-sub" id="lv-cur-sub">—</div>
	</section>
	<section class="xrs-card xrs-kpi">
		<div class="xrs-kpi-label">活跃站点</div>
		<div class="xrs-kpi-value" id="lv-active">0</div>
		<div class="xrs-kpi-sub" id="lv-active-sub">inactive &lt; 5 s 计入运动指数</div>
	</section>
	<section class="xrs-card xrs-kpi">
		<div class="xrs-kpi-label">平均波动 z</div>
		<div class="xrs-kpi-value" id="lv-avg-z">0.00</div>
		<div class="xrs-kpi-sub" id="lv-avg-z-sub">—</div>
	</section>
	<section class="xrs-card xrs-kpi">
		<div class="xrs-kpi-label">采样频率</div>
		<div class="xrs-kpi-value xrs-small-v" id="lv-rate">—</div>
		<div class="xrs-kpi-sub" id="lv-rate-sub">—</div>
	</section>
</div>
<section class="xrs-card xrs-mt">
	<div class="xrs-card-head">
		<div><div class="xrs-card-title">实时信号曲线</div><div class="xrs-card-sub">最近 300 秒；守护进程 10 Hz 采样，1–2 Hz 落盘，页面 2 秒刷新</div></div>
		<div class="xrs-tabs" id="lv-st-tabs"></div>
	</div>
	<div class="xrs-tabs" id="lv-metric-tabs">
		<button class="xrs-tab" data-m="ack" type="button">ACK RSSI</button>
		<button class="xrs-tab" data-m="sig" type="button">Signal RSSI</button>
		<button class="xrs-tab" data-m="rx" type="button">RX 速率</button>
		<button class="xrs-tab" data-m="z" type="button">波动 z</button>
	</div>
	<div class="xrs-chart-box xrs-mt-sm" style="height:230px"><canvas id="lv-chart"></canvas></div>
</section>
<section class="xrs-card xrs-mt">
	<div class="xrs-card-head"><div class="xrs-card-title">原始遥测</div><span class="xrs-card-sub" id="lv-raw-sub"></span></div>
	<div class="xrs-table-wrap">
		<table class="xrs-tbl">
			<thead><tr>
				<th>MAC</th><th>状态</th><th>Signal</th><th>ACK</th>
				<th>RX</th><th>TX</th><th>Inactive</th><th>波动 z</th><th>连接</th>
			</tr></thead>
			<tbody id="lv-tbody"></tbody>
		</table>
	</div>
</section>`;
}

function eventsHTML() {
	return `
<div class="xrs-card">
	<div class="xrs-stat-chips" id="ev-chips"></div>
</div>
<section class="xrs-card xrs-mt">
	<div class="xrs-card-head">
		<div><div class="xrs-card-title">事件记录</div><div class="xrs-card-sub">路由器内存环形缓冲（最多 30 条，重启清空）；完整历史与回放请使用桌面端 Web 分析台</div></div>
		<button class="xrs-btn xrs-btn-sm" id="ev-refresh" type="button">刷新</button>
	</div>
	<div class="xrs-table-wrap">
		<table class="xrs-tbl">
			<thead><tr><th>时间</th><th>类型</th><th>详情</th><th>运动指数</th><th>持续</th></tr></thead>
			<tbody id="ev-tbody"></tbody>
		</table>
	</div>
</section>`;
}

function spectrumHTML() {
	return `
<div class="xrs-grid xrs-cols-3-2">
	<section class="xrs-card">
		<div class="xrs-card-head">
			<div><div class="xrs-card-title">频谱 IQ 抓取（T1）</div><div class="xrs-card-sub">MT7996 SPECTRUM 基带采样，约 3 秒一次；dump 保存在 /tmp/xrsense/spectrum.dump</div></div>
			<span class="xrs-badge xrs-badge-idle" id="sp-mod-state">—</span>
		</div>
		<div class="xrs-form-row">
			<label class="xrs-field">频段
				<select id="sp-band">
					<option value="5">5 GHz</option>
					<option value="2">2.4 GHz</option>
					<option value="6">6 GHz</option>
				</select>
			</label>
			<label class="xrs-field">带宽
				<select id="sp-bw">
					<option value="20">20 MHz</option>
					<option value="40">40 MHz</option>
					<option value="80">80 MHz</option>
					<option value="160">160 MHz</option>
				</select>
			</label>
			<label class="xrs-field">采样点
				<select id="sp-samples">
					<option value="256">256</option>
					<option value="512">512</option>
					<option value="1024">1024</option>
					<option value="2048">2048</option>
				</select>
			</label>
			<label class="xrs-field">帧数
				<select id="sp-frames">
					<option value="4">4</option>
					<option value="1">1</option>
					<option value="2">2</option>
					<option value="3">3</option>
				</select>
			</label>
			<button class="xrs-btn xrs-btn-primary" id="sp-capture" type="button">抓取频谱 IQ</button>
			<span class="xrs-muted xrs-small" id="sp-status"></span>
		</div>
		<div class="xrs-hint" id="sp-hint">需要先在「系统与模块」中启用频谱模块并重启路由器。抓取期间互斥，重复点击会被拒绝。</div>
		<div class="xrs-sep"></div>
		<div id="sp-result"></div>
	</section>
	<section class="xrs-card">
		<div class="xrs-card-head"><div><div class="xrs-card-title">分析说明</div><div class="xrs-card-sub">浏览器端算法与后端 iq.py 一致</div></div></div>
		<div class="xrs-kv" style="grid-template-columns:1fr;gap:8px;">
			<div class="xrs-small xrs-muted">TLV 解析（类型 5）+ Hann 窗 FFT + fftshift；统计峰值、10% 分位噪底、帧间动态标准差、左/中/右能量占比。</div>
			<div class="xrs-small xrs-muted">完整分析可在电脑上运行：</div>
			<div class="xrs-code">PYTHONPATH=backend python -m xrs.cli iq-analyze xrsense-iq-YYYYmmdd-HHMMSS.dump</div>
			<div class="xrs-small xrs-muted">T1 频谱 IQ 属于分析工具，尚未做人物感知标定；页面不将其作为存在判定依据。</div>
		</div>
	</section>
</div>`;
}

function systemHTML() {
	return `
<div class="xrs-grid xrs-cols-2">
	<section class="xrs-card">
		<div class="xrs-card-head">
			<div><div class="xrs-card-title">系统状态</div><div class="xrs-card-sub">硬件 / 固件 / 温度（只读）</div></div>
			<span class="xrs-badge xrs-badge-idle" id="sy-compat">—</span>
		</div>
		<dl class="xrs-kv" id="sy-kv"></dl>
	</section>
	<section class="xrs-card">
		<div class="xrs-card-head">
			<div><div class="xrs-card-title">感知守护进程</div><div class="xrs-card-sub">/usr/libexec/xrsense-sense · ucode + nl80211</div></div>
			<span class="xrs-badge xrs-badge-idle" id="sy-daemon-badge">—</span>
		</div>
		<dl class="xrs-kv" id="sy-daemon-kv"></dl>
	</section>
</div>
<section class="xrs-card xrs-mt">
	<div class="xrs-card-head">
		<div><div class="xrs-card-title">频谱模块（T1）</div><div class="xrs-card-sub">仅适用于 Gemtek XR1710G / ImmortalWrt 内核 6.18.60 / aarch64</div></div>
		<span class="xrs-badge xrs-badge-idle" id="sy-mod-state">—</span>
	</div>
	<div class="xrs-grid xrs-cols-2">
		<div>
			<dl class="xrs-kv" id="sy-mod-kv"></dl>
			<div class="xrs-hint" id="sy-mod-hint"></div>
		</div>
		<div>
			<div class="xrs-form-row">
				<button class="xrs-btn xrs-btn-primary" id="sy-install" type="button">启用频谱模块</button>
				<button class="xrs-btn" id="sy-rollback" type="button">恢复原模块</button>
			</div>
			<div class="xrs-hint">写入/恢复模块后会备份原模块到 /root/xrs-backup/，需要重启路由器生效（WiFi 中断约 30–60 秒）。不支持在线卸载/重载 mt7996e，因此不会自动重启，也不会在运行中切换模块。</div>
		</div>
	</div>
</section>
<section class="xrs-card xrs-mt">
	<div class="xrs-card-head"><div><div class="xrs-card-title">判定阈值与采样参数</div><div class="xrs-card-sub">与桌面端 backend/xrs/detectors.py 保持一致</div></div></div>
	<dl class="xrs-kv" id="sy-th-kv"></dl>
</section>
<div class="xrs-footer">
	XRSense 开源项目：<a href="https://github.com/hamr-hub/xrsense" target="_blank" rel="noopener">github.com/hamr-hub/xrsense</a> · 插件 v${PLUGIN_VERSION} · 仅用于自有或已授权场所，不做身份识别/面部特征/生命体征；原始样本不会离开路由器（除非你手动下载 dump）。
</div>`;
}

/* ====================================================================== */
/* Paint helpers                                                          */
/* ====================================================================== */
function qs(sel) { return root ? root.querySelector(sel) : null; }
function qsa(sel) { return root ? Array.prototype.slice.call(root.querySelectorAll(sel)) : []; }

function updateChrome() {
	var info = senseInfo();
	var avail = info.avail;
	var dot = qs('#xrs-dot');
	if (dot) {
		dot.className = 'xrs-dot ' + (S.pollError ? 'err' : (avail ? 'ok' : 'warn'));
	}
	var conn = qs('#xrs-conn-text');
	if (conn)
		conn.textContent = S.pollError ? '刷新失败' : (avail ? 'T0 实时采集' : '感知服务离线');
	var footIface = qs('#xrs-foot-iface');
	if (footIface) {
		var ifaceName = S.iface && S.iface.name ? S.iface.name : '—';
		var src = S.iface && S.iface.source === 'sense' ? '10 Hz 守护进程' : 'iw 回退';
		footIface.textContent = 'AP ' + ifaceName + ' · ' + src;
	}
	var footDaemon = qs('#xrs-foot-daemon');
	if (footDaemon) {
		var d = (S.sense && S.sense.daemon) || {};
		footDaemon.textContent = avail
			? ('采样 ' + fmt(d.rate_hz, 1) + ' Hz · 错误 ' + (d.errors || 0))
			: '守护进程未运行';
	}
	var title = qs('#xrs-page-title');
	if (title)
		title.textContent = pageTitle();
	var srcBadge = qs('#xrs-src-badge');
	if (srcBadge) {
		if (avail) {
			srcBadge.className = 'xrs-badge xrs-badge-live';
			srcBadge.textContent = 'T0 · 10 Hz';
		} else if (S.iface && S.iface.source === 'iw') {
			srcBadge.className = 'xrs-badge xrs-badge-warn';
			srcBadge.textContent = 'iw 回退';
		} else {
			srcBadge.className = 'xrs-badge xrs-badge-idle';
			srcBadge.textContent = '离线';
		}
	}
	var senseBadge = qs('#xrs-sense-badge');
	if (senseBadge) {
		var clsMap = { ok: 'ok', warn: 'warn', info: 'info', idle: 'idle' };
		senseBadge.className = 'xrs-badge xrs-badge-' + (clsMap[info.cls] || 'idle');
		senseBadge.textContent = info.label;
	}
	var clock = qs('#xrs-clock');
	if (clock) {
		var c = currentSeconds();
		clock.textContent = fmtDateTime(c);
	}
	var banner = qs('#xrs-banner');
	if (banner) {
		var msg = '', cls = 'xrs-banner-warn';
		if (S.pollError) {
			msg = '刷新失败：' + S.pollError;
			cls = 'xrs-banner-err';
		} else if (!avail) {
			msg = '感知守护进程未运行：路由器端 10 Hz T0 采样未启动。请重启路由器，或通过 SSH 执行 /etc/init.d/xrsense restart；当前页面仅显示 iw 回退链路数据，无法做出准确的存在判定。';
			cls = 'xrs-banner-err';
		} else if (info.reason === 'no_clients') {
			msg = '无法判定：当前没有已关联的 WiFi 终端。T0 链路遥测需要至少一台手机/电脑连接本路由器的 WiFi；连接后会自动开始感知（无需刷新页面），这不是“无人”。';
			cls = 'xrs-banner-warn';
		} else if (info.reason === 'no_active') {
			msg = '无法判定：已关联终端处于休眠/空闲（inactive ≥ 5 s），运动指标暂不计入。唤醒设备或保持其网络活动即可恢复感知。';
			cls = 'xrs-banner-warn';
		} else if (S.sense && S.sense.warming) {
			msg = '感知预热中（约 5 秒）：正在收敛链路基线，预热结束后开始有人/无人判定。';
			cls = 'xrs-banner-info';
		} else if (S.sys && S.sys.compatible === false) {
			msg = '当前环境与 XR1710G 插件目标不一致（需要 Gemtek XR1710G / 内核 ' + (S.sys.expected_kernel || '6.18.60') + ' / aarch64）：实时监测可能可用，频谱模块写入已禁用。';
			cls = 'xrs-banner-warn';
		}
		if (msg) {
			banner.textContent = msg;
			banner.className = 'xrs-banner ' + cls;
		} else {
			banner.className = 'xrs-banner xrs-hidden';
		}
	}
}

function stationCardHTML(s) {
	var active = s.active !== false;
	var dotCls = active ? 'ok' : '';
	var stateTxt = active ? '活跃' : '休眠/空闲';
	var rx = fmtKbps(s.rx_kbps);
	var tx = fmtKbps(s.tx_kbps);
	var inactive = s.inactive_ms !== null && s.inactive_ms !== undefined
		? Math.round(s.inactive_ms) + ' ms' : '—';
	var conn = s.connected_s !== null && s.connected_s !== undefined
		? Math.round(s.connected_s / 60) + ' 分' : '—';
	var sig = s.signal_avg !== null && s.signal_avg !== undefined ? s.signal_avg : s.signal;
	return `<div class="xrs-st-item">
		<span class="xrs-dot ${dotCls}"></span>
		<div style="flex:1;min-width:0">
			<div class="xrs-st-mac">${esc(s.mac)} <span class="xrs-muted xrs-small">· ${stateTxt}</span></div>
			<div class="xrs-st-grid">
				<span>RSSI <b>${fmtNum(sig, 0)}</b></span>
				<span>ACK <b>${fmtNum(s.ack_avg !== null && s.ack_avg !== undefined ? s.ack_avg : s.ack, 0)}</b></span>
				<span>RX <b>${esc(rx)}</b></span>
				<span>TX <b>${esc(tx)}</b></span>
				<span>inactive <b>${esc(inactive)}</b></span>
				<span>波动 z <b>${fmt(s.z, 2)}</b></span>
				<span>重试 <b>${fmtNum(s.tx_retries, 0)}</b></span>
				<span>连接 <b>${esc(conn)}</b></span>
			</div>
		</div>
	</div>`;
}

function systemKVHTML() {
	var sys = S.sys || {};
	var iface = S.iface || {};
	var temps = [];
	if (sys.cpu_temp_c !== null && sys.cpu_temp_c !== undefined)
		temps.push(fmt(sys.cpu_temp_c, 1) + ' °C');
	if (sys.cpu_die_temp_c !== null && sys.cpu_die_temp_c !== undefined)
		temps.push(fmt(sys.cpu_die_temp_c, 1) + ' °C');
	var rows = [
		['型号', sys.model || '—'],
		['板卡', sys.board || '—'],
		['固件', sys.distro || '—'],
		['内核 / 架构', (sys.kernel || '—') + ' · ' + (sys.arch || '—')],
		['CPU 温度', temps.length ? temps.join(' / ') : '—'],
		['AP 接口', iface.name || '—'],
		['站点来源', iface.source === 'sense' ? '10 Hz 守护进程 (nl80211)' : 'iw 回退']
	];
	return rows.map(function(r) {
		return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
	}).join('');
}

function renderFeedList(el, events, limit, ongoing) {
	if (!el) return;
	var list = (events || []).slice(-limit).reverse();
	if (!list.length) {
		el.innerHTML = '<div class="xrs-empty">暂无事件</div>';
		return;
	}
	el.innerHTML = list.map(function(ev, idx) {
		var t = fmtClock(ev.ts || 0);
		var txt = eventText(ev);
		if (ev.kind === 'presence_start' && ongoing && idx === 0)
			txt += ' · 进行中';
		return '<div class="xrs-feed-item k-' + esc(ev.kind || '') + '">' +
			'<span class="xrs-feed-t">' + esc(t) + '</span>' +
			'<span class="xrs-feed-x">' + esc(txt) + '</span></div>';
	}).join('');
}

function paintOverview() {
	var info = senseInfo();
	var sense = info.sense || {};
	var th = sense.thresholds || MOTION;
	var presCard = qs('#ov-pres-card');
	if (presCard) {
		var pcls = info.key === 'present' ? ' xrs-kpi-presence-on'
			: (info.key === 'absent' ? ' xrs-kpi-presence-off' : ' xrs-kpi-presence-warn');
		presCard.className = 'xrs-card xrs-kpi' + pcls;
	}
	var pres = qs('#ov-presence');
	if (pres) pres.textContent = info.label;
	var presSub = qs('#ov-presence-sub');
	if (presSub) presSub.textContent = info.sub;

	var m = Number(sense.motion) || 0;
	var mVal = qs('#ov-motion');
	if (mVal) mVal.textContent = fmt(m, 2);
	var mBar = qs('#ov-motion-bar');
	if (mBar) mBar.style.width = Math.max(0, Math.min(100, m / 3.0 * 100)) + '%';
	var markEnter = qs('#ov-mark-enter');
	if (markEnter) markEnter.style.left = Math.min(100, ((th.motion_enter === undefined ? MOTION.enterTh : th.motion_enter) / 3.0) * 100) + '%';
	var markExit = qs('#ov-mark-exit');
	if (markExit) markExit.style.left = Math.min(100, ((th.motion_exit === undefined ? MOTION.exitTh : th.motion_exit) / 3.0) * 100) + '%';
	var mSub = qs('#ov-motion-sub');
	if (mSub) mSub.textContent = '瞬时 ' + fmt(sense.instant, 2) + ' · 活跃站点 ' +
		((sense.active_stations && sense.active_stations.length) || 0);
	var spark = qs('#ov-spark');
	if (spark) {
		var hist = (sense.history || []).slice(-60).map(function(p) { return Number(p[1]) || 0; });
		drawSparkline(spark, hist, { color: PALETTE.accent, yMax: 2.5 });
	}

	var stations = getStations();
	var activeN = 0;
	stations.forEach(function(s) { if (s.active !== false) activeN++; });
	var stCount = qs('#ov-st-count');
	if (stCount) stCount.textContent = String(stations.length);
	var stSub = qs('#ov-st-sub');
	if (stSub) stSub.textContent = stations.length
		? (activeN + ' 台活跃 · ' + (stations.length - activeN) + ' 台休眠/空闲')
		: '暂无已关联 WiFi 终端';

	var senseState = qs('#ov-sense-state');
	if (senseState) {
		senseState.textContent = info.avail ? '10 Hz 采样中' : '感知离线';
		senseState.style.color = info.avail ? PALETTE.accent : PALETTE.rose;
	}
	var senseSub = qs('#ov-sense-sub');
	if (senseSub) {
		var d = sense.daemon || {};
		if (info.avail)
			senseSub.textContent = '速率 ' + fmt(d.rate_hz, 1) + ' Hz · 延迟 ' + fmt(d.sample_ms, 2) + ' ms';
		else
			senseSub.textContent = '守护进程未运行，显示 iw 回退';
	}

	var now = sense.ts || currentSeconds();
	var motionCanvas = qs('#ov-motion-chart');
	if (motionCanvas) {
		var series = [{
			label: '运动指数', color: PALETTE.accent, fill: true, width: 2,
			data: (sense.history || []).map(function(p) { return [p[0], p[1]]; })
		}];
		drawTimeChart(motionCanvas, series, {
			windowS: S.windowS, now: now, yMin: 0, yMax: 4, minSpan: 1,
			emptyText: info.avail ? '等待运动数据…' : '感知服务离线',
			thresholds: [
				{ value: th.motion_enter === undefined ? MOTION.enterTh : th.motion_enter, color: 'rgba(245,158,11,0.85)', label: '进入' },
				{ value: th.motion_exit === undefined ? MOTION.exitTh : th.motion_exit, color: 'rgba(148,163,184,0.8)', label: '退出' }
			]
		});
	}
	var rssiCanvas = qs('#ov-rssi-chart');
	var sh = sense.station_history || {};
	var sMacs = Object.keys(sh);
	if (rssiCanvas) {
		var sSeries = sMacs.map(function(mac) {
			return {
				label: stationShort(mac), color: stationColor(mac),
				data: (sh[mac] || []).map(function(p) { return [p[0], p[1]]; })
			};
		});
		drawTimeChart(rssiCanvas, sSeries, {
			windowS: S.windowS, now: now, minSpan: 4,
			emptyText: sMacs.length ? '等待链路数据…' : '暂无链路数据（需要已关联终端）'
		});
	}
	var legend = qs('#ov-rssi-legend');
	if (legend) {
		legend.innerHTML = sMacs.map(function(mac) {
			return '<span><i style="background:' + stationColor(mac) + '"></i>' + esc(stationShort(mac)) + ' ACK avg</span>';
		}).join('');
	}

	var diag = qs('#ov-diag');
	if (diag) {
		var d2 = sense.daemon || {};
		var rows = [
			['人员判定', info.label + '（' + info.sub + '）'],
			['感知状态', info.avail ? (sense.status || '—') + ' · ' + (sense.reason || '—') : '守护进程离线'],
			['采样频率', info.avail ? fmt(d2.rate_hz, 1) + ' Hz（目标 ' + (d2.sample_hz || 10) + ' Hz）' : '—'],
			['nl80211 延迟', info.avail ? fmt(d2.sample_ms, 2) + ' ms' : '—'],
			['守护进程', info.avail ? ('ticks ' + (d2.ticks || 0) + ' · 错误 ' + (d2.errors || 0)) : '未运行'],
			['阈值', '进入 ' + fmt(th.motion_enter === undefined ? MOTION.enterTh : th.motion_enter, 1) +
				' / 退出 ' + fmt(th.motion_exit === undefined ? MOTION.exitTh : th.motion_exit, 1) +
				' · 进入 ' + fmt(th.presence_enter_s === undefined ? MOTION.enterS : th.presence_enter_s, 1) +
				' s / 退出 ' + fmt(th.presence_exit_s === undefined ? MOTION.exitS : th.presence_exit_s, 0) + ' s'],
			['观测面', 'T0 链路遥测 · 需要至少一台已关联终端']
		];
		if (d2.last_error)
			rows.push(['最近错误', d2.last_error]);
		diag.innerHTML = rows.map(function(r) {
			return '<div class="xrs-diag-row"><span>' + esc(r[0]) + '</span><span>' + esc(r[1]) + '</span></div>';
		}).join('');
	}
	var feed = qs('#ov-feed');
	if (feed) {
		renderFeedList(feed, sense.events || [], 8, !!sense.presence);
		var evTip = qs('#ov-event-tip');
		if (evTip) evTip.textContent = (sense.events && sense.events.length) ? (sense.events.length + ' 条') : '';
	}

	var stRoot = qs('#ov-stations');
	if (stRoot) {
		stRoot.innerHTML = stations.length
			? stations.map(stationCardHTML).join('')
			: '<div class="xrs-empty">暂无已关联终端（T0 需要至少一台已关联且活跃的设备）</div>';
	}
	var stTip = qs('#ov-st-tip');
	if (stTip) stTip.textContent = stations.length ? (stations.length + ' 个') : '';

	var compat = qs('#ov-compat');
	if (compat) {
		compat.className = 'xrs-badge ' + (S.sys && S.sys.compatible ? 'xrs-badge-ok' : 'xrs-badge-warn');
		compat.textContent = S.sys && S.sys.compatible ? '兼容 XR1710G' : '非目标环境';
	}
	var sysEl = qs('#ov-system');
	if (sysEl) sysEl.innerHTML = systemKVHTML();
}

function paintLive() {
	var sense = S.sense || {};
	var stations = getStations();
	var macs = stations.map(function(s) { return s.mac; });
	if (!S.liveMac || macs.indexOf(S.liveMac) < 0)
		S.liveMac = macs.length ? macs[0] : null;
	var sel = null;
	stations.forEach(function(s) { if (s.mac === S.liveMac) sel = s; });

	var curMac = qs('#lv-cur-mac');
	if (curMac) curMac.textContent = S.liveMac ? stationShort(S.liveMac) : '—';
	var curSub = qs('#lv-cur-sub');
	if (curSub) curSub.textContent = S.liveMac ? S.liveMac : '暂无已关联终端';
	var activeN = 0;
	var zSum = 0, zN = 0;
	stations.forEach(function(s) {
		if (s.active !== false) activeN++;
		if (s.z !== null && s.z !== undefined && Number.isFinite(Number(s.z))) { zSum += Number(s.z); zN++; }
	});
	var actEl = qs('#lv-active');
	if (actEl) actEl.textContent = String(activeN);
	var avgZ = qs('#lv-avg-z');
	if (avgZ) avgZ.textContent = fmt(zN ? zSum / zN : 0, 2);
	var avgZSub = qs('#lv-avg-z-sub');
	if (avgZSub) avgZSub.textContent = sel ? ('当前站点 z ' + fmt(sel.z, 2)) : '—';
	var rateEl = qs('#lv-rate');
	if (rateEl) rateEl.textContent = sense.available
		? (fmt((sense.daemon || {}).rate_hz, 1) + ' Hz') : '—';
	var rateSub = qs('#lv-rate-sub');
	if (rateSub) rateSub.textContent = sense.available
		? ('延迟 ' + fmt((sense.daemon || {}).sample_ms, 2) + ' ms · 目标 10 Hz')
		: '感知守护进程未运行';

	var stTabs = qs('#lv-st-tabs');
	if (stTabs) {
		if (!macs.length) {
			stTabs.innerHTML = '<span class="xrs-muted xrs-small">暂无已关联终端</span>';
		} else {
			stTabs.innerHTML = macs.map(function(mac) {
				return '<button class="xrs-tab' + (mac === S.liveMac ? ' active' : '') +
					'" data-mac="' + esc(mac) + '" type="button">' + esc(stationShort(mac)) + '</button>';
			}).join('');
			qsa('#lv-st-tabs .xrs-tab').forEach(function(btn) {
				btn.onclick = function() {
					S.liveMac = btn.getAttribute('data-mac');
					paintLive();
				};
			});
		}
	}
	var metricMeta = {
		ack: { idx: 1, label: 'ACK RSSI' },
		sig: { idx: 2, label: 'Signal RSSI' },
		rx: { idx: 3, label: 'RX 速率' },
		z: { idx: 4, label: '波动 z' }
	};
	var mTabs = qs('#lv-metric-tabs');
	if (mTabs) {
		qsa('#lv-metric-tabs .xrs-tab').forEach(function(btn) {
			btn.classList.toggle('active', btn.getAttribute('data-m') === S.liveMetric);
			btn.onclick = function() {
				S.liveMetric = btn.getAttribute('data-m');
				paintLive();
			};
		});
	}
	var chart = qs('#lv-chart');
	if (chart) {
		var mm = metricMeta[S.liveMetric] || metricMeta.ack;
		var sh = sense.station_history || {};
		var data = (S.liveMac && sh[S.liveMac] ? sh[S.liveMac] : []).map(function(p) {
			return [p[0], p[mm.idx]];
		});
		var opts = {
			windowS: 300,
			now: sense.ts || currentSeconds(),
			minSpan: (S.liveMetric === 'ack' || S.liveMetric === 'sig') ? 4 : 0.5,
			emptyText: S.liveMac ? '等待实时数据…' : '暂无已关联终端',
			yFmt: S.liveMetric === 'rx' ? function(v) { return v.toFixed(0); } : undefined
		};
		if (S.liveMetric === 'z')
			opts.yMin = 0;
		var series = S.liveMac ? [{
			label: mm.label, color: stationColor(S.liveMac), data: data, width: 1.8, fill: true
		}] : [];
		if (S.liveMetric === 'z') {
			var th = sense.thresholds || MOTION;
			opts.thresholds = [
				{ value: th.motion_enter === undefined ? MOTION.enterTh : th.motion_enter, color: 'rgba(245,158,11,0.85)', label: '进入' },
				{ value: th.motion_exit === undefined ? MOTION.exitTh : th.motion_exit, color: 'rgba(148,163,184,0.8)', label: '退出' }
			];
		}
		drawTimeChart(chart, series, opts);
	}

	var tbody = qs('#lv-tbody');
	if (tbody) {
		if (!stations.length) {
			tbody.innerHTML = '<tr><td colspan="9" class="xrs-empty">暂无已关联终端</td></tr>';
		} else {
			tbody.innerHTML = stations.map(function(s) {
				var active = s.active !== false;
				var sig = s.signal_avg !== null && s.signal_avg !== undefined ? s.signal_avg : s.signal;
				return '<tr>' +
					'<td class="xrs-mono xrs-small">' + esc(s.mac) + '</td>' +
					'<td><span class="xrs-badge ' + (active ? 'xrs-badge-ok' : 'xrs-badge-idle') + '">' + (active ? '活跃' : '休眠/空闲') + '</span></td>' +
					'<td class="xrs-num">' + esc(fmtNum(sig, 0)) + ' dBm</td>' +
					'<td class="xrs-num">' + esc(fmtNum(s.ack_avg !== null && s.ack_avg !== undefined ? s.ack_avg : s.ack, 0)) + ' dBm</td>' +
					'<td class="xrs-num">' + esc(fmtKbps(s.rx_kbps)) + '</td>' +
					'<td class="xrs-num">' + esc(fmtKbps(s.tx_kbps)) + '</td>' +
					'<td class="xrs-num">' + esc(s.inactive_ms !== null && s.inactive_ms !== undefined ? Math.round(s.inactive_ms) + ' ms' : '—') + '</td>' +
					'<td class="xrs-num">' + esc(fmt(s.z, 2)) + '</td>' +
					'<td class="xrs-num">' + esc(s.connected_s !== null && s.connected_s !== undefined ? Math.round(s.connected_s / 60) + ' 分' : '—') + '</td>' +
				'</tr>';
			}).join('');
		}
	}
	var rawSub = qs('#lv-raw-sub');
	if (rawSub) rawSub.textContent = stations.length ? (stations.length + ' 个站点') : '';
}

function paintEvents() {
	var sense = S.sense || {};
	var events = sense.events || [];
	var enterN = 0, exitN = 0;
	events.forEach(function(ev) {
		if (ev.kind === 'presence_start') enterN++;
		else if (ev.kind === 'presence_end') exitN++;
	});
	var chips = qs('#ev-chips');
	if (chips) {
		var info = senseInfo();
		chips.innerHTML =
			'<div class="xrs-stat-chip">当前判定<b>' + esc(info.label) + '</b></div>' +
			'<div class="xrs-stat-chip">缓冲区事件<b>' + events.length + '</b></div>' +
			'<div class="xrs-stat-chip">进入次数<b>' + enterN + '</b></div>' +
			'<div class="xrs-stat-chip">离开次数<b>' + exitN + '</b></div>' +
			'<div class="xrs-stat-chip">退出静默阈值<b>' + esc(fmt((sense.thresholds || MOTION).presence_exit_s, 0) + ' s') + '</b></div>';
	}
	var tbody = qs('#ev-tbody');
	if (tbody) {
		var list = events.slice().reverse();
		if (!list.length) {
			tbody.innerHTML = '<tr><td colspan="5" class="xrs-empty">暂无事件</td></tr>';
		} else {
			tbody.innerHTML = list.map(function(ev, idx) {
				var kind = ev.kind || '';
				var badgeCls = kind === 'presence_start' ? 'xrs-badge-ok' : (kind === 'presence_end' ? 'xrs-badge-idle' : 'xrs-badge-info');
				var badgeTxt = kind === 'presence_start' ? '检测到有人' : (kind === 'presence_end' ? '人员离开' : kind);
				var dur = ev.duration_s !== undefined && ev.duration_s !== null ? fmtDur(ev.duration_s) : '—';
				var ongoing = idx === 0 && kind === 'presence_start' && sense.presence ? ' <span class="xrs-badge xrs-badge-ok">进行中</span>' : '';
				return '<tr>' +
					'<td class="xrs-mono xrs-small">' + esc(fmtDateTime(ev.ts)) + '</td>' +
					'<td><span class="xrs-badge ' + badgeCls + '">' + esc(badgeTxt) + '</span>' + ongoing + '</td>' +
					'<td>' + esc(eventText(ev)) + '</td>' +
					'<td class="xrs-num">' + esc(fmt(ev.motion, 2)) + '</td>' +
					'<td class="xrs-num">' + esc(dur) + '</td>' +
				'</tr>';
			}).join('');
		}
	}
}

function paintSpectrum() {
	var mod = S.mod || {};
	var modBadge = qs('#sp-mod-state');
	if (modBadge) {
		modBadge.className = 'xrs-badge ' + (mod.spectrum_ready ? 'xrs-badge-ok' : 'xrs-badge-warn');
		modBadge.textContent = mod.spectrum_ready ? '频谱节点就绪' : '未就绪';
	}
	var band = qs('#sp-band'), bw = qs('#sp-bw'), samples = qs('#sp-samples'), frames = qs('#sp-frames');
	var p = S.captureParams;
	if (band) band.value = p.band;
	if (bw) bw.value = p.bw;
	if (samples) samples.value = p.samples;
	if (frames) frames.value = p.frames;
	var btn = qs('#sp-capture');
	if (btn) {
		btn.disabled = !!S.captureBusy || !mod.spectrum_ready;
		btn.textContent = S.captureBusy ? '抓取中…' : '抓取频谱 IQ';
	}
	var status = qs('#sp-status');
	if (status) status.textContent = S.captureStatus || '';
	var hint = qs('#sp-hint');
	if (hint) {
		hint.textContent = mod.spectrum_ready
			? '默认 5 GHz / 20 MHz / 256 采样 × 4 帧；抓取约 3 秒，dump 保存在 /tmp/xrsense/spectrum.dump。'
			: '频谱模块未就绪：请先在「系统与模块」中启用并重启路由器后，再抓取 T1 频谱 IQ。';
	}
	var res = qs('#sp-result');
	if (!res) return;
	if (S.captureBusy) {
		res.innerHTML = '<div class="xrs-empty">正在抓取频谱 IQ（约 3 秒）…</div>';
		return;
	}
	if (!S.lastAnalysis && !S.lastDump) {
		res.innerHTML = '<div class="xrs-empty">尚未抓取。点击「抓取频谱 IQ」开始。</div>';
		return;
	}
	var html = '';
	if (S.lastAnalysis) {
		var r = S.lastAnalysis;
		var f = r.features;
		html += '<div class="xrs-metric-row">' +
			'<div class="xrs-metric-chip">帧数<b>' + r.n_captures + '</b></div>' +
			'<div class="xrs-metric-chip">丢帧<b>' + r.dropped + '</b></div>' +
			'<div class="xrs-metric-chip">峰值 / 噪底<b>' + fmt(f.peak_power_db, 2) + ' / ' + fmt(f.noise_floor_db, 2) + ' dB</b></div>' +
			'<div class="xrs-metric-chip">动态标准差<b>' + fmt(f.dyn_std_db, 3) + ' dB</b></div>' +
			'<div class="xrs-metric-chip">中心频率 / 带宽<b>' + r.meta.center_freq_mhz + ' / ' + r.meta.bandwidth_mhz + ' MHz</b></div>' +
			'<div class="xrs-metric-chip">采样率 / FFT<b>' + r.meta.samplerate_mhz + ' MHz / ' + r.nfft + '</b></div>' +
			'<div class="xrs-metric-chip">增益 / ADC<b>' + r.meta.gain_mb + ' mB / ' + r.meta.adc_bits + ' bit</b></div>' +
			'<div class="xrs-metric-chip">左/中/右能量<b>' + fmt(f.left_energy * 100, 1) + '% / ' + fmt(f.center_energy * 100, 1) + '% / ' + fmt(f.right_energy * 100, 1) + '%</b></div>' +
		'</div>' +
		'<div class="xrs-chart-box" style="height:190px;margin-top:8px"><canvas id="sp-canvas"></canvas></div>';
	}
	if (S.lastDump) {
		html += '<div class="xrs-form-row xrs-mt-sm">' +
			'<button class="xrs-btn" id="sp-download" type="button">下载 .dump</button>' +
			'<span class="xrs-muted xrs-small">' + esc(S.lastDump.name) + ' · ' + S.lastDump.size +
			' 字节 · sha256 ' + esc(shortSha(S.lastDump.sha256)) + '…</span></div>';
	}
	html += '<div class="xrs-hint">浏览器端快速分析（算法与 xrs.cli iq-analyze 一致）；完整分析可在电脑上运行 PYTHONPATH=backend python -m xrs.cli iq-analyze &lt;file&gt;.dump。</div>';
	res.innerHTML = html;
	var canvas = qs('#sp-canvas');
	if (canvas && S.lastAnalysis)
		drawSpectrum(canvas, S.lastAnalysis);
	var dl = qs('#sp-download');
	if (dl) {
		dl.onclick = function() { handleDownload(); };
	}
}

function paintSystem() {
	var sys = S.sys || {};
	var mod = S.mod || {};
	var info = senseInfo();
	var iface = S.iface || {};

	var compat = qs('#sy-compat');
	if (compat) {
		compat.className = 'xrs-badge ' + (sys.compatible ? 'xrs-badge-ok' : 'xrs-badge-warn');
		compat.textContent = sys.compatible ? '兼容 XR1710G' : '非目标环境';
	}
	var kv = qs('#sy-kv');
	if (kv) kv.innerHTML = systemKVHTML();

	var d = (S.sense && S.sense.daemon) || {};
	var dBadge = qs('#sy-daemon-badge');
	if (dBadge) {
		dBadge.className = 'xrs-badge ' + (info.avail ? 'xrs-badge-ok' : 'xrs-badge-err');
		dBadge.textContent = info.avail ? '运行中' : '未运行';
	}
	var dkv = qs('#sy-daemon-kv');
	if (dkv) {
		var rows = [
			['状态', info.avail ? ((S.sense.status || '—') + ' / ' + (S.sense.reason || '—')) : '离线（仅 iw 回退）'],
			['采样速率', info.avail ? (fmt(d.rate_hz, 1) + ' Hz（目标 10 Hz）') : '—'],
			['请求延迟', info.avail ? (fmt(d.sample_ms, 2) + ' ms') : '—'],
			['累计 tick', info.avail ? String(d.ticks || 0) : '—'],
			['错误计数', info.avail ? String(d.errors || 0) : '—'],
			['最近错误', d.last_error || '—'],
			['AP 接口', iface.name || '—'],
			['站点来源', iface.source === 'sense' ? 'nl80211 10 Hz 守护进程' : 'iw station dump 回退']
		];
		dkv.innerHTML = rows.map(function(r) {
			return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
		}).join('');
	}

	var modState = qs('#sy-mod-state');
	if (modState) {
		var label, cls;
		if (mod.spectrum_ready) { label = '已启用'; cls = 'ok'; }
		else if (mod.reboot_required) { label = '需要重启'; cls = 'warn'; }
		else if (mod.bundle_installed) { label = '已安装，未加载'; cls = 'warn'; }
		else { label = '未启用'; cls = 'idle'; }
		modState.className = 'xrs-badge xrs-badge-' + cls;
		modState.textContent = label;
	}
	var mkv = qs('#sy-mod-kv');
	if (mkv) {
		var mrows = [
			['当前模块 sha', shortSha(mod.current_sha256)],
			['内置模块 sha', shortSha(mod.bundled_sha256)],
			['预期内置 sha', shortSha(mod.expected_bundled_sha256)],
			['原模块备份', mod.backup_exists ? ('已备份 ' + shortSha(mod.backup_sha256)) : '无'],
			['模块路径', mod.path || '—'],
			['已加载 / 频谱就绪', (mod.loaded ? '已加载' : '未加载') + ' / ' + (mod.spectrum_ready ? '就绪' : '未就绪')]
		];
		mkv.innerHTML = mrows.map(function(r) {
			return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
		}).join('');
	}
	var installBtn = qs('#sy-install');
	if (installBtn) installBtn.style.display = mod.can_install ? '' : 'none';
	var rollbackBtn = qs('#sy-rollback');
	if (rollbackBtn) rollbackBtn.style.display = mod.can_rollback ? '' : 'none';
	var hint = qs('#sy-mod-hint');
	if (hint) {
		if (!sys.compatible)
			hint.textContent = '当前系统不是受支持的 XR1710G / 6.18.60 / aarch64，已禁用模块写入。';
		else if (mod.spectrum_ready)
			hint.textContent = '频谱 IQ 节点已就绪，可以直接抓取（T1）。';
		else if (mod.reboot_required)
			hint.textContent = '模块文件已写入，重启路由器后生效。重启请使用「系统 → 重启」或设备断电重启。';
		else if (mod.bundle_installed)
			hint.textContent = '内置模块已就位但未检测到频谱节点；请重启路由器，或查看内核日志确认模块加载。';
		else if (mod.can_install)
			hint.textContent = '点击「启用频谱模块」会备份原模块并写入内置模块，重启后生效。';
		else
			hint.textContent = '未检测到可写入的模块文件。';
	}
	var th = (S.sense && S.sense.thresholds) || MOTION;
	var thKv = qs('#sy-th-kv');
	if (thKv) {
		var trows = [
			['进入阈值 / 持续时间', fmt(th.motion_enter === undefined ? MOTION.enterTh : th.motion_enter, 2) + ' / ' + fmt(th.presence_enter_s === undefined ? MOTION.enterS : th.presence_enter_s, 1) + ' s'],
			['退出阈值 / 静默时间', fmt(th.motion_exit === undefined ? MOTION.exitTh : th.motion_exit, 2) + ' / ' + fmt(th.presence_exit_s === undefined ? MOTION.exitS : th.presence_exit_s, 0) + ' s'],
			['慢 / 快 EMA 时间常数', fmt(th.tau_slow === undefined ? MOTION.tauSlow : th.tau_slow, 1) + ' s / ' + fmt(th.tau_fast === undefined ? MOTION.tauFast : th.tau_fast, 1) + ' s'],
			['预热 / 活跃判定', fmt(th.warmup_s === undefined ? MOTION.warmupS : th.warmup_s, 1) + ' s / inactive < 5 s'],
			['权重', 'ACK 0.6 · Signal 0.4 · RX 0.25（log2 上限 0.8，z 上限 6）']
		];
		thKv.innerHTML = trows.map(function(r) {
			return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
		}).join('');
	}
}

function bindSpectrumControls() {
	var band = qs('#sp-band'), bw = qs('#sp-bw'), samples = qs('#sp-samples'), frames = qs('#sp-frames');
	[[band, 'band'], [bw, 'bw'], [samples, 'samples'], [frames, 'frames']].forEach(function(pair) {
		var el = pair[0];
		if (!el) return;
		el.onchange = function() {
			S.captureParams[pair[1]] = el.value;
		};
	});
	var btn = qs('#sp-capture');
	if (btn) btn.onclick = function() { handleCapture(); };
}

/* ====================================================================== */
/* Actions                                                                */
/* ====================================================================== */
function refresh() {
	return ctl(['status']).then(function(s) {
		if (!s.ok)
			throw new Error(s.error || 'status failed');
		applyStatus(s);
	}).catch(function(err) {
		S.pollError = String(err.message || err);
		updateChrome();
	});
}

function applyStatus(s) {
	S.status = s;
	S.sys = s.system || {};
	S.mod = s.module || {};
	S.iface = s.interface || {};
	S.sense = s.sense || { available: false, reason: 'daemon_offline' };
	S.pollError = null;
	updateChrome();
	paintCurrent();
}

function paintCurrent() {
	if (!root)
		return;
	if (S.view === 'overview') paintOverview();
	else if (S.view === 'live') paintLive();
	else if (S.view === 'events') paintEvents();
	else if (S.view === 'spectrum') paintSpectrum();
	else if (S.view === 'system') paintSystem();
}

function bindOverview() {
	qsa('#ov-win-tabs .xrs-tab').forEach(function(btn) {
		btn.onclick = function() {
			S.windowS = Number(btn.getAttribute('data-w')) || 120;
			qsa('#ov-win-tabs .xrs-tab').forEach(function(b) {
				b.classList.toggle('active', b === btn);
			});
			paintOverview();
		};
	});
}

function bindEvents() {
	var btn = qs('#ev-refresh');
	if (btn) btn.onclick = function() { refresh(); };
}

function bindSystem() {
	var installBtn = qs('#sy-install');
	if (installBtn) installBtn.onclick = function() { handleModule('install'); };
	var rollbackBtn = qs('#sy-rollback');
	if (rollbackBtn) rollbackBtn.onclick = function() { handleModule('rollback'); };
}

function handleModule(action) {
	var msg = action === 'install'
		? '将把内置的频谱补丁模块写入路由器，并备份原模块。需要重启路由器后生效，重启期间 WiFi 会短暂中断（约 30–60 秒）。继续？'
		: '将恢复备份的原版模块。需要重启路由器后生效，重启期间 WiFi 会短暂中断。继续？';
	if (!window.confirm(msg))
		return;
	ctl(['module', action]).then(function(res) {
		if (!res.ok)
			throw new Error(res.error || '操作失败');
		ui.addNotification(null, E('p', {}, action === 'install'
			? '频谱模块已写入。请重启路由器后生效。'
			: '原版模块已恢复。请重启路由器后生效。'), 'info');
		return refresh();
	}).catch(function(err) {
		ui.addNotification(null, E('p', {}, '操作失败：' + String(err.message || err)), 'error');
	});
}

function handleCapture() {
	if (S.captureBusy)
		return;
	S.captureBusy = true;
	S.captureStatus = '抓取中（约 3 秒）…';
	paintSpectrum();
	var p = S.captureParams;
	ctl(['capture', p.band, p.bw, p.samples, p.frames])
		.then(function(res) {
			if (!res.ok)
				throw new Error(res.error || '抓取失败');
			S.captureStatus = '抓取完成：' + res.size + ' 字节';
			return ctl(['dump']).then(function(d) {
				if (!d.ok)
					throw new Error(d.error || '读取 dump 失败');
				var bytes = decodeBase64(d.data_base64);
				S.lastDump = { name: d.name, bytes: bytes, sha256: d.sha256, size: d.size };
				var result = analyzeDump(bytes);
				if (result.error)
					throw new Error(result.error);
				S.lastAnalysis = result;
			});
		})
		.catch(function(err) {
			S.captureStatus = '失败：' + String(err.message || err);
			ui.addNotification(null, E('p', {}, 'IQ 抓取失败：' + String(err.message || err)), 'error');
		})
		.then(function() {
			S.captureBusy = false;
			if (S.view === 'spectrum')
				paintSpectrum();
		});
}

function handleDownload() {
	if (!S.lastDump)
		return;
	var blob = new Blob([S.lastDump.bytes], { type: 'application/octet-stream' });
	var url = URL.createObjectURL(blob);
	var a = document.createElement('a');
	a.href = url;
	a.download = S.lastDump.name || 'xrsense-iq.dump';
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
	setTimeout(function() { URL.revokeObjectURL(url); }, 2000);
}

/* ====================================================================== */
/* Navigation & render                                                    */
/* ====================================================================== */
function bindNav() {
	qsa('#xrs-nav button').forEach(function(btn) {
		btn.onclick = function() {
			var v = btn.getAttribute('data-v');
			if (!v || v === S.view)
				return;
			S.view = v;
			qsa('#xrs-nav button').forEach(function(b) {
				b.classList.toggle('active', b === btn);
			});
			renderView();
			updateChrome();
		};
	});
}

function renderView() {
	var el = qs('#xrs-view');
	if (!el)
		return;
	if (S.view === 'overview') {
		el.innerHTML = overviewHTML();
		bindOverview();
	} else if (S.view === 'live') {
		el.innerHTML = liveHTML();
	} else if (S.view === 'events') {
		el.innerHTML = eventsHTML();
		bindEvents();
	} else if (S.view === 'spectrum') {
		el.innerHTML = spectrumHTML();
		bindSpectrumControls();
	} else if (S.view === 'system') {
		el.innerHTML = systemHTML();
		bindSystem();
	}
	paintCurrent();
}

function appHTML() {
	return `<style>${CSS}</style>
<div class="xrs-shell">
	<aside class="xrs-side">
		<div class="xrs-brand">
			<div class="xrs-logo">XR</div>
			<div>
				<div class="xrs-brand-name">XRSense</div>
				<div class="xrs-brand-sub">XR1710G WiFi 感知分析台</div>
			</div>
		</div>
		<nav class="xrs-nav" id="xrs-nav">
			<button type="button" data-v="overview" class="active"><span class="xrs-nav-ico">◎</span>总览</button>
			<button type="button" data-v="live"><span class="xrs-nav-ico">∿</span>实时信号</button>
			<button type="button" data-v="events"><span class="xrs-nav-ico">⚑</span>事件记录</button>
			<button type="button" data-v="spectrum"><span class="xrs-nav-ico">⇄</span>频谱抓取</button>
			<button type="button" data-v="system"><span class="xrs-nav-ico">⚙</span>系统与模块</button>
		</nav>
		<div class="xrs-side-foot">
			<div class="xrs-conn-row"><span id="xrs-dot" class="xrs-dot"></span><span id="xrs-conn-text">连接中…</span></div>
			<div class="xrs-muted xrs-small" id="xrs-foot-iface">AP —</div>
			<div class="xrs-muted xrs-small" id="xrs-foot-daemon">感知服务 —</div>
			<div class="xrs-muted xrs-small">plugin v${PLUGIN_VERSION}</div>
		</div>
	</aside>
	<div class="xrs-main">
		<header class="xrs-top">
			<div class="xrs-top-title">
				<h1 id="xrs-page-title">总览</h1>
				<span id="xrs-src-badge" class="xrs-badge xrs-badge-idle">离线</span>
				<span id="xrs-sense-badge" class="xrs-badge xrs-badge-warn">等待</span>
			</div>
			<div class="xrs-top-right">
				<span id="xrs-clock" class="xrs-mono xrs-muted">—</span>
			</div>
		</header>
		<div id="xrs-banner" class="xrs-banner xrs-hidden"></div>
		<main id="xrs-view" class="xrs-view"></main>
	</div>
</div>`;
}

return view.extend({
	load: function() {
		return ctl(['status']).catch(function(err) {
			return { ok: false, error: String(err.message || err) };
		});
	},

	render: function(initial) {
		root = E('div', { 'class': 'xrs-app' });
		root.innerHTML = appHTML();
		bindNav();
		renderView();

		if (initial && initial.ok) {
			applyStatus(initial);
		} else {
			S.pollError = (initial && initial.error) ? String(initial.error) : '无法读取路由器状态';
			updateChrome();
		}

		if (!pollStarted) {
			pollStarted = true;
			poll.add(function() {
				if (typeof document !== 'undefined' && document.hidden)
					return Promise.resolve();
				return ctl(['status']).then(function(s) {
					if (s.ok)
						applyStatus(s);
					else
						throw new Error(s.error || 'status failed');
				}).catch(function(err) {
					S.pollError = String(err.message || err);
					updateChrome();
				});
			}, POLL_SECONDS);
		}

		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
