// Lightweight canvas chart helpers for XRSense (no external dependencies).

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 300;
  const h = canvas.clientHeight || 150;
  const W = Math.round(w * dpr), H = Math.round(h * dpr);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function fmtClock(ts) {
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function niceStep(span, target) {
  const raw = span / Math.max(1, target);
  const pow = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const m = raw / pow;
  let s = 1;
  if (m >= 5) s = 10; else if (m >= 2) s = 5; else if (m >= 1) s = 2;
  return s * pow;
}

export function drawEmpty(canvas, text = '等待数据…') {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(139,154,179,0.7)';
  ctx.font = '12px -apple-system, "PingFang SC", sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2);
}

/**
 * Multi-series time chart.
 * series: [{label, color, data: [[t(sec), value], ...], dashed?}]
 * options: { windowS, yMin, yMax, thresholds: [{value, color, label}], yFmt, unit, zeroLine }
 */
export function drawTimeChart(canvas, series, options = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  const now = options.now ?? Date.now() / 1000;
  const windowS = options.windowS ?? 120;
  const t1 = now, t0 = now - windowS;
  const m = { l: 46, r: 14, t: 12, b: 22 };
  const pw = w - m.l - m.r, ph = h - m.t - m.b;
  if (pw <= 10 || ph <= 10) return;
  const visible = [];
  for (const s of series || []) {
    const pts = (s.data || []).filter((p) => p[0] >= t0 - 1 && p[0] <= t1 + 1 && p[1] !== null && Number.isFinite(p[1]));
    if (pts.length) visible.push({ ...s, pts });
  }
  let lo = Infinity, hi = -Infinity;
  if (options.yMin !== undefined) lo = options.yMin;
  if (options.yMax !== undefined) hi = options.yMax;
  for (const s of visible) for (const p of s.pts) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
  for (const th of options.thresholds || []) { if (th.value < lo) lo = th.value; if (th.value > hi) hi = th.value; }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { drawEmpty(canvas, options.emptyText || '等待数据…'); return; }
  if (hi - lo < (options.minSpan ?? 1e-6)) { const c = (hi + lo) / 2; const d = (options.minSpan ?? 2) / 2; lo = c - d; hi = c + d; }
  const pad = (hi - lo) * 0.08;
  if (options.yMin === undefined) lo -= pad;
  if (options.yMax === undefined) hi += pad;

  const x = (t) => m.l + ((t - t0) / (t1 - t0)) * pw;
  const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * ph;

  // horizontal grid + y labels
  ctx.font = '11px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.lineWidth = 1;
  const ytick = niceStep(hi - lo, Math.max(2, Math.floor(ph / 42)));
  for (let v = Math.ceil(lo / ytick) * ytick; v <= hi + 1e-9; v += ytick) {
    const yy = Math.round(y(v)) + 0.5;
    ctx.strokeStyle = 'rgba(148,163,184,0.12)';
    ctx.beginPath(); ctx.moveTo(m.l, yy); ctx.lineTo(m.l + pw, yy); ctx.stroke();
    ctx.fillStyle = 'rgba(139,154,179,0.85)';
    const txt = options.yFmt ? options.yFmt(v) : (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1));
    ctx.fillText(txt, m.l - 7, yy);
  }
  // vertical grid + time labels
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const nTicks = Math.max(2, Math.floor(pw / 90));
  for (let i = 0; i <= nTicks; i++) {
    const t = t0 + ((t1 - t0) * i) / nTicks;
    const xx = Math.round(x(t)) + 0.5;
    ctx.strokeStyle = 'rgba(148,163,184,0.08)';
    ctx.beginPath(); ctx.moveTo(xx, m.t); ctx.lineTo(xx, m.t + ph); ctx.stroke();
    ctx.fillStyle = 'rgba(139,154,179,0.75)';
    // keep the first/last time label inside the plot area
    ctx.textAlign = i === 0 ? 'left' : (i === nTicks ? 'right' : 'center');
    ctx.fillText(fmtClock(t), i === 0 ? m.l : (i === nTicks ? m.l + pw : xx), m.t + ph + 5);
  }
  // thresholds
  for (const th of options.thresholds || []) {
    const yy = y(th.value);
    ctx.save();
    ctx.strokeStyle = th.color || 'rgba(245,158,11,0.7)';
    ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(m.l, yy); ctx.lineTo(m.l + pw, yy); ctx.stroke();
    ctx.setLineDash([]);
    if (th.label) {
      ctx.fillStyle = th.color || 'rgba(245,158,11,0.9)';
      ctx.font = '10px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText(th.label, m.l + 4, yy - 2);
    }
    ctx.restore();
  }
  // series
  ctx.save();
  ctx.beginPath(); ctx.rect(m.l, m.t, pw, ph); ctx.clip();
  for (const s of visible) {
    ctx.strokeStyle = s.color || '#22d3ee';
    ctx.lineWidth = s.width || 1.6;
    ctx.lineJoin = 'round';
    if (s.dashed) ctx.setLineDash([5, 4]); else ctx.setLineDash([]);
    if (s.fill && s.pts.length > 1) {
      ctx.beginPath();
      ctx.moveTo(x(s.pts[0][0]), y(lo));
      for (const p of s.pts) ctx.lineTo(x(p[0]), y(p[1]));
      ctx.lineTo(x(s.pts[s.pts.length - 1][0]), y(lo));
      ctx.closePath();
      ctx.globalAlpha = 0.12; ctx.fillStyle = s.color || '#22d3ee'; ctx.fill(); ctx.globalAlpha = 1;
    }
    ctx.beginPath();
    let started = false;
    for (const p of s.pts) {
      const xx = x(p[0]), yy = y(p[1]);
      if (!started) { ctx.moveTo(xx, yy); started = true; } else ctx.lineTo(xx, yy);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function drawSparkline(canvas, values, { color = '#22d3ee', yMax = null, fill = true } = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  if (!values || values.length < 2) return;
  let lo = Math.min(...values), hi = Math.max(...values);
  if (yMax !== null) hi = Math.max(hi, yMax);
  if (hi - lo < 1e-6) { hi = lo + 1; }
  const padY = (hi - lo) * 0.12;
  lo -= padY; hi += padY;
  const n = values.length;
  const xs = (i) => (i / (n - 1)) * (w - 2) + 1;
  const ys = (v) => h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
  if (fill) {
    ctx.beginPath(); ctx.moveTo(xs(0), h);
    for (let i = 0; i < n; i++) ctx.lineTo(xs(i), ys(values[i]));
    ctx.lineTo(xs(n - 1), h); ctx.closePath();
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, color + '55'); g.addColorStop(1, color + '00');
    ctx.fillStyle = g; ctx.fill();
  }
  ctx.beginPath();
  for (let i = 0; i < n; i++) { const xx = xs(i), yy = ys(values[i]); if (i === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy); }
  ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.lineJoin = 'round'; ctx.stroke();
}

const CMAP = [
  [0.00, [8, 14, 38]],
  [0.18, [23, 43, 122]],
  [0.38, [14, 116, 144]],
  [0.58, [16, 185, 129]],
  [0.76, [250, 204, 21]],
  [0.90, [249, 115, 22]],
  [1.00, [254, 240, 180]],
];

function colormap(x) {
  x = Math.max(0, Math.min(1, x));
  for (let i = 1; i < CMAP.length; i++) {
    if (x <= CMAP[i][0]) {
      const [a, ca] = CMAP[i - 1], [b, cb] = CMAP[i];
      const f = (x - a) / (b - a || 1);
      return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f];
    }
  }
  return CMAP[CMAP.length - 1][1];
}

/** Waterfall / spectrogram from backend: {freqs, times, power_db[time][freq], fs} */
export function drawWaterfall(canvas, data, options = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  if (!data || !data.times || !data.times.length || !data.freqs || !data.freqs.length) {
    drawEmpty(canvas, options.emptyText || '等待数据…');
    return;
  }
  const m = { l: 44, r: 10, t: 8, b: 20 };
  const pw = w - m.l - m.r, ph = h - m.t - m.b;
  const nt = data.power_db.length, nf = data.freqs.length;
  if (pw <= 10 || ph <= 10 || !nt || !nf) return;
  const off = document.createElement('canvas');
  off.width = nt; off.height = nf;
  const octx = off.getContext('2d');
  const img = octx.createImageData(nt, nf);
  let maxDb = -Infinity;
  for (const row of data.power_db) for (const v of row) if (v > maxDb) maxDb = v;
  const floor = maxDb - (options.rangeDb ?? 36);
  for (let ti = 0; ti < nt; ti++) {
    const row = data.power_db[ti];
    for (let fi = 0; fi < nf; fi++) {
      const norm = (row[fi] - floor) / Math.max(1e-6, maxDb - floor);
      const [r, g, b] = colormap(norm);
      const px = ((nf - 1 - fi) * nt + ti) * 4; // freq 0 at bottom
      img.data[px] = r; img.data[px + 1] = g; img.data[px + 2] = b; img.data[px + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, m.l, m.t, pw, ph);
  ctx.imageSmoothingEnabled = true;
  ctx.strokeStyle = 'rgba(148,163,184,0.25)';
  ctx.strokeRect(m.l + 0.5, m.t + 0.5, pw - 1, ph - 1);

  // axes
  ctx.font = '10px ui-monospace, Menlo, monospace';
  ctx.fillStyle = 'rgba(139,154,179,0.85)';
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  const fmax = data.freqs[data.freqs.length - 1] || 1;
  for (let i = 0; i <= 4; i++) {
    const f = (fmax * i) / 4;
    const yy = m.t + ph - (i / 4) * ph;
    ctx.fillText(f.toFixed(1), m.l - 6, yy);
  }
  ctx.save();
  ctx.translate(11, m.t + ph / 2); ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('频率 (Hz)', 0, 0);
  ctx.restore();
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const t0 = data.times[0], t1 = data.times[data.times.length - 1];
  for (let i = 0; i <= 4; i++) {
    const tv = t0 + ((t1 - t0) * i) / 4;
    ctx.fillText(`${tv.toFixed(0)}s`, m.l + (i / 4) * pw, m.t + ph + 4);
  }
}

/** Room map with zones, router marker and active zone highlight. */
export function drawRoomMap(canvas, opts) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  const room = (opts && opts.room) || { width: 8, height: 6 };
  const zones = (opts && opts.zones) || [];
  const router = (opts && opts.router) || null;
  const activeZone = opts?.activeZone || null;
  const selectedZone = opts?.selectedZone || null;
  const probs = opts?.probs || null;
  const pad = 26;
  const scale = Math.min((w - 2 * pad) / room.width, (h - 2 * pad) / room.height);
  const ox = (w - room.width * scale) / 2;
  const oy = (h - room.height * scale) / 2;
  const X = (x) => ox + x * scale;
  const Y = (y) => oy + (room.height - y) * scale; // y up

  // background floor
  ctx.fillStyle = 'rgba(13, 22, 42, 0.9)';
  ctx.fillRect(X(0), Y(room.height), room.width * scale, room.height * scale);
  // grid
  ctx.strokeStyle = 'rgba(148,163,184,0.08)'; ctx.lineWidth = 1;
  for (let gx = 1; gx < room.width; gx++) { ctx.beginPath(); ctx.moveTo(X(gx), Y(0)); ctx.lineTo(X(gx), Y(room.height)); ctx.stroke(); }
  for (let gy = 1; gy < room.height; gy++) { ctx.beginPath(); ctx.moveTo(X(0), Y(gy)); ctx.lineTo(X(room.width), Y(gy)); ctx.stroke(); }
  // border
  ctx.strokeStyle = 'rgba(148,163,184,0.45)'; ctx.lineWidth = 1.5;
  ctx.strokeRect(X(0), Y(room.height), room.width * scale, room.height * scale);
  // scale label
  ctx.fillStyle = 'rgba(139,154,179,0.7)';
  ctx.font = '11px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  ctx.fillText(`房间 ${room.width} × ${room.height} m`, X(0) + 2, Y(0) + 14);

  for (const z of zones) {
    const zx = X(z.x), zw = z.w * scale, zh = z.h * scale, zy = Y(z.y + z.h);
    const isActive = activeZone === z.id;
    const isSel = selectedZone === z.id;
    const r = 10;
    const rr = (x, y, ww, hh) => { ctx.beginPath(); ctx.roundRect(x, y, ww, hh, r); };
    ctx.save();
    if (isActive) { ctx.shadowColor = z.color || '#22d3ee'; ctx.shadowBlur = 22; }
    rr(zx, zy, zw, zh);
    ctx.fillStyle = hexA(z.color || '#22d3ee', isActive ? 0.34 : 0.12);
    ctx.fill();
    ctx.restore();
    ctx.lineWidth = isActive ? 2.2 : 1.2;
    ctx.strokeStyle = hexA(z.color || '#22d3ee', isActive ? 1.0 : 0.65);
    if (isSel) ctx.setLineDash([5, 4]); else ctx.setLineDash([]);
    rr(zx, zy, zw, zh); ctx.stroke(); ctx.setLineDash([]);
    // zone name
    ctx.fillStyle = isActive ? '#ffffff' : 'rgba(203,213,225,0.9)';
    ctx.font = `${isActive ? '700 ' : ''}${Math.min(15, Math.max(11, scale * 0.32))}px -apple-system, "PingFang SC", sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(z.name || z.id, zx + zw / 2, zy + zh / 2 - (isActive ? 6 : 0));
    if (isActive) {
      const p = probs && probs[z.id] !== undefined ? `置信 ${(probs[z.id] * 100).toFixed(0)}%` : '当前所在区域';
      ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
      ctx.fillStyle = 'rgba(230,237,247,0.85)';
      ctx.fillText(p, zx + zw / 2, zy + zh / 2 + 11);
    }
    ctx.fillStyle = hexA(z.color || '#22d3ee', 0.7);
    ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(z.id, zx + 5, zy + 4);
  }

  if (router) {
    const rx = X(router.x), ry = Y(router.y);
    // signal rings
    for (let i = 1; i <= 3; i++) {
      ctx.beginPath(); ctx.arc(rx, ry, 8 + i * 11, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(34,211,238,${0.22 - i * 0.05})`; ctx.lineWidth = 1.2; ctx.stroke();
    }
    ctx.beginPath(); ctx.arc(rx, ry, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = '#22d3ee'; ctx.fill();
    ctx.beginPath(); ctx.arc(rx, ry, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = '#06202a'; ctx.fill();
    ctx.fillStyle = 'rgba(34,211,238,0.95)';
    ctx.font = '11px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText('XR1710G', rx, ry + 10);
  }
  if (opts?.hint) {
    ctx.fillStyle = 'rgba(139,154,179,0.7)';
    ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
    ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
    ctx.fillText(opts.hint, w - 8, h - 6);
  }
}

export function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return `rgba(34,211,238,${a})`;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
}

export { fmtClock };
