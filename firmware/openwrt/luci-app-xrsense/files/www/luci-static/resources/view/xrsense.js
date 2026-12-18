'use strict';
'require view';
'require fs';
'require poll';
'require ui';

var CTL = '/usr/libexec/xrsense-ctl';
var POLL_SECONDS = 2;
var MOTION = {
	enterTh: 1.0,
	exitTh: 0.5,
	enterS: 1.5,
	exitS: 30.0,
	tauSlow: 8.0,
	tauFast: 0.9,
	warmupS: 5.0
};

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

function shortSha(s) {
	return s ? String(s).slice(0, 12) : '—';
}

function fmt(v, digits) {
	if (v === null || v === undefined || isNaN(v))
		return '—';
	return Number(v).toFixed(digits === undefined ? 1 : digits);
}

function fmtKbps(kbps) {
	if (kbps === null || kbps === undefined)
		return '—';
	if (kbps >= 1000)
		return (kbps / 1000).toFixed(1) + ' Mbps';
	return Math.round(kbps) + ' kbps';
}

function card(title, children) {
	return E('div', {
		'style': 'flex:1 1 22em;min-width:20em;margin:.35em;padding:.9em 1em;border:1px solid #d7d7d7;border-radius:10px;background:#fafafa;'
	}, [E('h3', { 'style': 'margin:.1em 0 .55em 0;' }, title)].concat(children));
}

function metric(label, value) {
	return E('div', { 'style': 'display:inline-block;min-width:8em;margin:.25em 1.2em .25em 0;vertical-align:top;' }, [
		E('div', { 'style': 'font-size:12px;color:#666;' }, label),
		E('div', { 'style': 'font-size:19px;font-weight:600;line-height:1.3;' }, value)
	]);
}

function badge(text, bg) {
	return E('span', {
		'style': 'display:inline-block;padding:.12em .55em;border-radius:999px;background:%s;color:#fff;font-size:12px;line-height:1.4;'.format(bg || '#6c757d')
	}, text);
}

function newMotionState() {
	return {
		st: {},
		lastTs: null,
		firstTs: null,
		fastZ: 0,
		presence: false,
		lastActivity: 0,
		enterCandidate: null,
		history: []
	};
}

function monotonicSeconds() {
	if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function')
		return performance.now() / 1000;
	return Date.now() / 1000;
}

function updateMotion(state, snapshot) {
	// Use a monotonic clock so NTP steps on the router/browser cannot freeze
	// the presence state machine during long-running sessions.
	var ts = (snapshot && typeof snapshot._mono === 'number') ? snapshot._mono : monotonicSeconds();
	var dt = state.lastTs === null ? 0.1 : Math.max(0.01, Math.min(2.0, ts - state.lastTs));
	state.lastTs = ts;
	if (state.firstTs === null)
		state.firstTs = ts;
	var warming = (ts - state.firstTs) < MOTION.warmupS;
	var stations = (snapshot.interface && snapshot.interface.stations) || [];
	var zs = [];
	var active = 0;
	stations.forEach(function(s) {
		var st = state.st[s.mac];
		if (!st) {
			st = {
				slowAck: s.ack_avg,
				slowSig: s.signal_avg,
				slowLogRx: null
			};
			state.st[s.mac] = st;
		}
		var activeSt = (s.inactive_ms === null || s.inactive_ms < 5000);
		var z = 0;
		if (s.ack_avg !== null && s.signal_avg !== null) {
			if (st.slowAck === null)
				st.slowAck = s.ack_avg;
			if (st.slowSig === null)
				st.slowSig = s.signal_avg;
			if (st.slowAck !== null && st.slowSig !== null) {
				var aSlow = 1 - Math.exp(-Math.max(dt, 0.01) / MOTION.tauSlow);
				var hpAck = s.ack_avg - st.slowAck;
				var hpSig = s.signal_avg - st.slowSig;
				st.slowAck += aSlow * hpAck;
				st.slowSig += aSlow * hpSig;
				z = 0.6 * Math.abs(hpAck) / Math.max(0.3, 1.0) + 0.4 * Math.abs(hpSig) / Math.max(0.3, 1.0);
				if (s.rx_kbps && s.rx_kbps > 0) {
					var lrx = Math.log2(s.rx_kbps);
					if (st.slowLogRx === null)
						st.slowLogRx = lrx;
					var hpRx = lrx - st.slowLogRx;
					st.slowLogRx += aSlow * hpRx;
					z += 0.25 * Math.min(0.8, Math.abs(hpRx));
				}
				z = Math.min(6.0, Math.max(0.0, z));
			}
		}
		st.z = z;
		if (activeSt) {
			zs.push(z);
			active++;
		}
	});
	// Drop per-MAC state for clients that have left, so long-running pages
	// (with rotating MAC addresses) keep a bounded amount of memory.
	var present = {};
	stations.forEach(function(s) { present[s.mac] = true; });
	Object.keys(state.st).forEach(function(mac) {
		if (!present[mac])
			delete state.st[mac];
	});
	var inst = zs.length ? zs.reduce(function(a, b) { return a + b; }, 0) / zs.length : 0;
	if (warming) {
		state.fastZ = inst;
	} else {
		var aFast = 1 - Math.exp(-dt / MOTION.tauFast);
		state.fastZ += aFast * (inst - state.fastZ);
	}
	var m = state.fastZ;

	if (!state.presence) {
		if (m > MOTION.enterTh) {
			if (state.enterCandidate === null) {
				state.enterCandidate = ts;
			} else if (ts - state.enterCandidate >= MOTION.enterS) {
				state.presence = true;
				state.lastActivity = ts;
				state.enterCandidate = null;
			}
		} else {
			state.enterCandidate = null;
		}
	} else {
		if (m > MOTION.exitTh)
			state.lastActivity = ts;
		if (ts - state.lastActivity >= MOTION.exitS)
			state.presence = false;
	}
	state.history.push(m);
	if (state.history.length > 90)
		state.history.shift();
	return {
		motion: m,
		instant: inst,
		warming: warming,
		presence: state.presence,
		active: active,
		history: state.history
	};
}

/* ---------- IQ dump parsing and FFT (mirrors backend/xrs/iq.py) ---------- */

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
	// fftsift: even nfft, swap halves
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
	for (var i = 0; i < nfft; i++)
		if (meanSpec[i] > maxMean) maxMean = meanSpec[i];
	var occCount = 0;
	var occ = new Uint8Array(nfft);
	for (var i = 0; i < nfft; i++) {
		if (meanSpec[i] >= maxMean - 30.0) {
			occ[i] = 1;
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
	for (var c = 0; c < caps.length; c++) {
		for (var i = 0; i < nfft; i++) {
			if (!occ[i]) continue;
			var d = (P[c][i] - maxRow[c]) - meanSpec[i];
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
	for (var i = 0; i < nfft; i++) {
		sig[i] = Math.max(0, meanSpec[i] - floorDb);
		sigSum += sig[i];
	}
	var half = nfft >> 1;
	var eighth = Math.max(1, nfft >> 3);
	var centerSum = 0, leftSum = 0, rightSum = 0;
	var c0 = Math.max(0, half - eighth), c1 = Math.min(nfft, half + eighth);
	for (var i = 0; i < nfft; i++) {
		if (i >= c0 && i < c1) centerSum += sig[i];
		if (i < half) leftSum += sig[i];
		else rightSum += sig[i];
	}
	var sumP = 0, peakP = -Infinity;
	for (var c = 0; c < caps.length; c++) {
		for (var i = 0; i < nfft; i++) {
			sumP += P[c][i];
			if (P[c][i] > peakP) peakP = P[c][i];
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
	var ctx = canvas.getContext('2d');
	var w = canvas.width, h = canvas.height;
	ctx.clearRect(0, 0, w, h);
	ctx.fillStyle = '#ffffff';
	ctx.fillRect(0, 0, w, h);
	ctx.strokeStyle = '#e5e5e5';
	ctx.lineWidth = 1;
	for (var g = 1; g < 4; g++) {
		ctx.beginPath();
		ctx.moveTo(0, h * g / 4);
		ctx.lineTo(w, h * g / 4);
		ctx.stroke();
	}
	var vals = result.mean_spectrum_db;
	var n = vals.length;
	var top = 0;
	var bottom = -60;
	ctx.strokeStyle = '#2d6cdf';
	ctx.lineWidth = 1.5;
	ctx.beginPath();
	for (var i = 0; i < n; i++) {
		var x = n > 1 ? i * (w - 1) / (n - 1) : 0;
		var v = Math.max(bottom, Math.min(top, vals[i]));
		var y = (top - v) / (top - bottom) * (h - 1);
		if (i === 0) ctx.moveTo(x, y);
		else ctx.lineTo(x, y);
	}
	ctx.stroke();
	ctx.fillStyle = '#666';
	ctx.font = '11px sans-serif';
	ctx.fillText('0 dB', 4, 12);
	ctx.fillText('-60 dB', 4, h - 4);
	ctx.fillText('−' + (result.meta.samplerate_mhz / 2) + ' MHz', 4, h - 16);
	ctx.fillText('+' + (result.meta.samplerate_mhz / 2) + ' MHz', w - 70, h - 4);
}

return view.extend({
	load: function() {
		return ctl(['status']).catch(function(err) {
			return { ok: false, error: String(err.message || err), interface: { stations: [] } };
		});
	},

	render: function(initial) {
		var motionState = newMotionState();
		var refs = {};
		var lastDump = null;
		var lastAnalysis = null;

		var compatBox = E('div', { 'style': 'margin:.4em 0 1em 0;padding:.6em .8em;border-radius:8px;' });
		refs.compatBox = compatBox;

		var stPresence = E('span', {}, '—');
		var stMotion = E('span', {}, '—');
		var stInstant = E('span', {}, '—');
		var stActive = E('span', {}, '—');
		var stTs = E('span', { 'style': 'font-size:12px;color:#666;' }, '');
		var spark = E('canvas', { 'width': 360, 'height': 90, 'style': 'width:100%;max-width:420px;height:90px;border:1px solid #ddd;border-radius:6px;margin-top:.4em;background:#fff;' });
		refs.spark = spark;
		refs.stPresence = stPresence;
		refs.stMotion = stMotion;
		refs.stInstant = stInstant;
		refs.stActive = stActive;
		refs.stTs = stTs;
		refs.tbody = E('tbody', {});
		refs.stationCount = E('span', {}, '');
		refs.pollError = E('div', { 'style': 'color:#b94a48;font-size:12px;min-height:1em;' }, '');

		// system card
		refs.sysModel = E('span', {}, '—');
		refs.sysKernel = E('span', {}, '—');
		refs.sysArch = E('span', {}, '—');
		refs.sysTemp = E('span', {}, '—');
		refs.sysIface = E('span', {}, '—');
		refs.sysDistro = E('span', { 'style': 'font-size:12px;color:#666;' }, '');

		// module card
		refs.modState = E('span', {}, '—');
		refs.modCurrent = E('span', {}, '—');
		refs.modBundled = E('span', {}, '—');
		refs.modBackup = E('span', {}, '—');
		refs.modHint = E('div', { 'style': 'font-size:12px;color:#666;margin-top:.4em;' }, '');
		refs.installBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'type': 'button',
			'click': function() { handleModule('install'); }
		}, '启用频谱模块');
		refs.rollbackBtn = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'type': 'button',
			'click': function() { handleModule('rollback'); }
		}, '恢复原模块');

		// IQ capture controls
		refs.band = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': '5', 'selected': 'selected' }, '5 GHz'),
			E('option', { 'value': '2' }, '2.4 GHz'),
			E('option', { 'value': '6' }, '6 GHz')
		]);
		refs.bw = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': '20', 'selected': 'selected' }, '20 MHz'),
			E('option', { 'value': '40' }, '40 MHz'),
			E('option', { 'value': '80' }, '80 MHz'),
			E('option', { 'value': '160' }, '160 MHz')
		]);
		refs.samples = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': '256', 'selected': 'selected' }, '256'),
			E('option', { 'value': '512' }, '512'),
			E('option', { 'value': '1024' }, '1024'),
			E('option', { 'value': '2048' }, '2048')
		]);
		refs.frames = E('select', { 'class': 'cbi-input-select' }, [
			E('option', { 'value': '4', 'selected': 'selected' }, '4'),
			E('option', { 'value': '1' }, '1'),
			E('option', { 'value': '2' }, '2'),
			E('option', { 'value': '3' }, '3')
		]);
		refs.captureBtn = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			'type': 'button',
			'click': function() { handleCapture(); }
		}, '抓取频谱 IQ');
		refs.captureStatus = E('span', { 'style': 'margin-left:.6em;color:#666;' }, '');
		refs.iqResult = E('div', { 'style': 'margin-top:.5em;' });
		refs.iqCanvas = E('canvas', { 'width': 640, 'height': 180, 'style': 'width:100%;height:180px;border:1px solid #ddd;border-radius:6px;margin-top:.5em;background:#fff;' });
		refs.downloadBtn = E('button', {
			'class': 'btn cbi-button cbi-button-download',
			'type': 'button',
			'disabled': 'disabled',
			'click': function() { handleDownload(); }
		}, '下载 .dump');

		function handleModule(action) {
			var msg = action === 'install'
				? '将把内置的频谱补丁模块写入路由器，并备份原模块。需要重启路由器后生效，重启期间 WiFi 会短暂中断（约 30–60 秒）。继续？'
				: '将恢复备份的原版模块。需要重启路由器后生效，重启期间 WiFi 会短暂中断。继续？';
			if (!window.confirm(msg))
				return;
			refs.modHint.textContent = '正在处理…';
			ctl(['module', action]).then(function(res) {
				if (!res.ok)
					throw new Error(res.error || '操作失败');
				ui.addNotification(null, E('p', {}, action === 'install'
					? '频谱模块已写入。请重启路由器后生效。'
					: '原版模块已恢复。请重启路由器后生效。'), 'info');
				refs.modHint.textContent = '需要重启路由器后生效。';
				return refresh();
			}).catch(function(err) {
				ui.addNotification(null, E('p', {}, '操作失败：' + String(err.message || err)), 'error');
				refs.modHint.textContent = '操作失败：' + String(err.message || err);
			});
		}

		function refresh() {
			return ctl(['status']).then(function(s) {
				if (!s.ok)
					throw new Error(s.error || 'status failed');
				update(s);
			}).catch(function(err) {
				refs.pollError.textContent = '刷新失败：' + String(err.message || err);
			});
		}

		function handleCapture() {
			refs.captureBtn.disabled = true;
			refs.captureStatus.textContent = '抓取中（约 3 秒）…';
			ctl(['capture', refs.band.value, refs.bw.value, refs.samples.value, refs.frames.value])
				.then(function(res) {
					if (!res.ok)
						throw new Error(res.error || '抓取失败');
					refs.captureStatus.textContent = '抓取完成：' + res.size + ' 字节';
					return ctl(['dump']).then(function(d) {
						if (!d.ok)
							throw new Error(d.error || '读取 dump 失败');
						var bytes = decodeBase64(d.data_base64);
						lastDump = { name: d.name, bytes: bytes, sha256: d.sha256, size: d.size };
						var result = analyzeDump(bytes);
						if (result.error)
							throw new Error(result.error);
						lastAnalysis = result;
						renderAnalysis();
					});
				})
				.catch(function(err) {
					refs.captureStatus.textContent = '失败：' + String(err.message || err);
					ui.addNotification(null, E('p', {}, 'IQ 抓取失败：' + String(err.message || err)), 'error');
				})
				.then(function() {
					refs.captureBtn.disabled = false;
				});
		}

		function renderAnalysis() {
			if (!lastAnalysis)
				return;
			var r = lastAnalysis;
			var f = r.features;
			refs.iqResult.innerHTML = '';
			var rows = [
				['抓取帧数', r.n_captures + '（seq ' + r.seq_range[0] + '–' + r.seq_range[1] + '，丢帧 ' + r.dropped + '）'],
				['中心频率 / 带宽', r.meta.center_freq_mhz + ' MHz / ' + r.meta.bandwidth_mhz + ' MHz'],
				['采样率 / 采样点数', r.meta.samplerate_mhz + ' MHz / ' + r.meta.n_samples + '（FFT ' + r.nfft + '）'],
				['增益 / ADC', r.meta.gain_mb + ' mB / ' + r.meta.adc_bits + ' bit'],
				['峰值 / 噪底（相对）', fmt(f.peak_power_db, 2) + ' dB / ' + fmt(f.noise_floor_db, 2) + ' dB'],
				['动态标准差', fmt(f.dyn_std_db, 3) + ' dB'],
				['能量分布（左 / 中 / 右）', fmt(f.left_energy * 100, 1) + '% / ' + fmt(f.center_energy * 100, 1) + '% / ' + fmt(f.right_energy * 100, 1) + '%']
			];
			var table = E('table', { 'class': 'table', 'style': 'width:100%;font-size:13px;' },
				rows.map(function(row) {
					return E('tr', {}, [
						E('td', { 'style': 'width:12em;color:#666;padding:.15em 0;' }, row[0]),
						E('td', {}, row[1])
					]);
				}));
			refs.iqResult.appendChild(table);
			refs.iqResult.appendChild(E('div', { 'style': 'margin-top:.6em;' }, refs.iqCanvas));
			refs.iqCanvas.style.display = '';
			drawSpectrum(refs.iqCanvas, lastAnalysis);
			refs.downloadBtn.disabled = false;
			refs.iqResult.appendChild(E('div', { 'style': 'margin-top:.5em;' }, refs.downloadBtn));
			if (lastDump)
				refs.iqResult.appendChild(E('div', { 'style': 'font-size:12px;color:#666;margin-top:.3em;' },
					'文件 ' + lastDump.name + ' · ' + lastDump.size + ' 字节 · sha256 ' + shortSha(lastDump.sha256) + '…'));
			refs.iqResult.appendChild(E('div', { 'style': 'font-size:12px;color:#666;margin-top:.4em;' },
				'浏览器端快速分析（算法与 xrs.cli iq-analyze 一致）；完整分析可在电脑上运行 PYTHONPATH=backend python -m xrs.cli iq-analyze <file>.dump。'));
		}

		function handleDownload() {
			if (!lastDump)
				return;
			var blob = new Blob([lastDump.bytes], { 'type': 'application/octet-stream' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a');
			a.href = url;
			a.download = lastDump.name || 'xrsense-iq.dump';
			document.body.appendChild(a);
			a.click();
			document.body.removeChild(a);
			setTimeout(function() { URL.revokeObjectURL(url); }, 2000);
		}

		function drawSpark(history) {
			var canvas = refs.spark;
			if (!canvas)
				return;
			var ctx = canvas.getContext('2d');
			var w = canvas.width, h = canvas.height;
			ctx.clearRect(0, 0, w, h);
			ctx.fillStyle = '#fff';
			ctx.fillRect(0, 0, w, h);
			// thresholds
			ctx.strokeStyle = '#e0b4b4';
			ctx.setLineDash([3, 3]);
			ctx.beginPath();
			ctx.moveTo(0, h - (MOTION.enterTh / 4) * h);
			ctx.lineTo(w, h - (MOTION.enterTh / 4) * h);
			ctx.stroke();
			ctx.setLineDash([]);
			if (!history || !history.length)
				return;
			ctx.strokeStyle = '#2d6cdf';
			ctx.lineWidth = 1.5;
			ctx.beginPath();
			for (var i = 0; i < history.length; i++) {
				var x = history.length > 1 ? i * (w - 1) / (history.length - 1) : 0;
				var v = Math.max(0, Math.min(4, history[i]));
				var y = h - (v / 4) * (h - 2) - 1;
				if (i === 0) ctx.moveTo(x, y);
				else ctx.lineTo(x, y);
			}
			ctx.stroke();
		}

		function updateStations(stations) {
			var tbody = refs.tbody;
			while (tbody.firstChild)
				tbody.removeChild(tbody.firstChild);
			(stations || []).forEach(function(s) {
				tbody.appendChild(E('tr', {}, [
					E('td', { 'style': 'font-family:monospace;font-size:12px;' }, s.mac),
					E('td', {}, (s.signal_avg !== null ? s.signal_avg : '—') + ' dBm'),
					E('td', {}, (s.ack_avg !== null ? s.ack_avg : '—') + ' dBm'),
					E('td', {}, fmtKbps(s.tx_kbps)),
					E('td', {}, fmtKbps(s.rx_kbps)),
					E('td', {}, s.inactive_ms !== null ? Math.round(s.inactive_ms) + ' ms' : '—'),
					E('td', {}, (s.z !== undefined ? fmt(s.z, 2) : '—'))
				]));
			});
			if (!stations || !stations.length) {
				tbody.appendChild(E('tr', {}, [
					E('td', { 'colspan': '7', 'style': 'color:#666;text-align:center;' }, '暂无已关联终端（T0 需要至少一台已关联且活跃的设备）')
				]));
			}
		}

		function update(s) {
			var sys = s.system || {};
			var mod = s.module || {};
			var iface = s.interface || {};
			refs.sysModel.textContent = sys.model || '—';
			refs.sysKernel.textContent = sys.kernel || '—';
			refs.sysArch.textContent = sys.arch || '—';
			var temps = [];
			if (sys.cpu_temp_c !== null && sys.cpu_temp_c !== undefined)
				temps.push(fmt(sys.cpu_temp_c, 1) + ' °C');
			if (sys.cpu_die_temp_c !== null && sys.cpu_die_temp_c !== undefined)
				temps.push(fmt(sys.cpu_die_temp_c, 1) + ' °C');
			refs.sysTemp.textContent = temps.length ? temps.join(' / ') : '—';
			refs.sysIface.textContent = iface.name || '—';
			refs.sysDistro.textContent = sys.distro || '';

			if (sys.compatible) {
				refs.compatBox.setAttribute('style', 'margin:.4em 0 1em 0;padding:.6em .8em;border-radius:8px;background:#eef7ee;border:1px solid #b7ddb7;');
				refs.compatBox.textContent = '✓ 检测到 Gemtek XR1710G · 内核 ' + sys.kernel + ' · ' + sys.arch + '（兼容）';
			} else {
				refs.compatBox.setAttribute('style', 'margin:.4em 0 1em 0;padding:.6em .8em;border-radius:8px;background:#fff4e5;border:1px solid #f0c36d;');
				refs.compatBox.textContent = '⚠ 当前环境与 XR1710G 插件目标不一致（需要 Gemtek XR1710G / 内核 ' + (sys.expected_kernel || '6.18.60') + ' / aarch64）：实时监测可能可用，频谱模块安装已禁用。';
			}

			// module card
			var modState;
			if (mod.spectrum_ready) {
				modState = badge('已启用', '#2f6f3e');
			} else if (mod.reboot_required) {
				modState = badge('需要重启', '#b36b00');
			} else if (mod.bundle_installed) {
				modState = badge('已安装，未加载', '#b36b00');
			} else {
				modState = badge('未启用', '#8a6d3b');
			}
			refs.modState.innerHTML = '';
			refs.modState.appendChild(modState);
			refs.modCurrent.textContent = shortSha(mod.current_sha256);
			refs.modBundled.textContent = shortSha(mod.bundled_sha256);
			refs.modBackup.textContent = mod.backup_exists ? ('已备份 ' + shortSha(mod.backup_sha256)) : '无';

			refs.installBtn.style.display = mod.can_install ? '' : 'none';
			refs.rollbackBtn.style.display = mod.can_rollback ? '' : 'none';
			if (!sys.compatible) {
				refs.modHint.textContent = '当前系统不是受支持的 XR1710G / 6.18.60 / aarch64，已禁用模块写入。';
			} else if (mod.spectrum_ready) {
				refs.modHint.textContent = '频谱 IQ 节点已就绪，可以直接抓取（T1）。';
			} else if (mod.reboot_required) {
				refs.modHint.textContent = '模块文件已写入，重启路由器后生效。重启请使用「系统 → 重启」或设备断电重启。';
			} else if (mod.bundle_installed) {
				refs.modHint.textContent = '内置模块已就位但未检测到频谱节点；请重启路由器，或查看内核日志确认模块加载。';
			} else if (mod.can_install) {
				refs.modHint.textContent = '点击「启用频谱模块」会备份原模块并写入内置模块，重启后生效。';
			} else {
				refs.modHint.textContent = '未检测到可写入的模块文件。';
			}

			// motion + presence
			var m = updateMotion(motionState, s);
			refs.stPresence.innerHTML = '';
			refs.stPresence.appendChild(m.presence
				? badge('有人（存在）', '#2f6f3e')
				: badge('无人 / 安静', '#6c757d'));
			refs.stMotion.textContent = fmt(m.motion, 2) + (m.warming ? '（预热中）' : '');
			refs.stInstant.textContent = fmt(m.instant, 2);
			refs.stActive.textContent = String(m.active);
			refs.stTs.textContent = '更新于 ' + new Date().toLocaleTimeString() + ' · 每 ' + POLL_SECONDS + ' 秒轮询';
			drawSpark(m.history);

			// stations
			var stations = (iface.stations || []).map(function(st) {
				var copy = {};
				for (var k in st) copy[k] = st[k];
				var ms = motionState.st[st.mac];
				if (ms) copy.z = ms.z;
				return copy;
			});
			updateStations(stations);
			refs.stationCount.textContent = String(iface.station_count || 0);
			refs.pollError.textContent = '';
		}

		var root = E('div', { 'class': 'cbi-map', 'style': 'max-width:1100px;' }, [
			E('h2', { 'style': 'margin-bottom:.2em;' }, 'XRSense WiFi 感知'),
			E('div', { 'style': 'color:#666;font-size:13px;' },
				'路由器端插件：T0 实时链路监测（存在/运动/站点）+ T1 频谱 IQ 抓取（MT7996）。区域级定位校准、事件回放与完整 Web 分析台请在电脑上运行 XRSense。'),
			compatBox,

			E('div', { 'style': 'display:flex;flex-wrap:wrap;margin:0 -.35em;' }, [
				card('系统', [
					E('div', { 'class': 'cbi-value' }, [E('div', { 'class': 'cbi-value-title', 'style': 'width:7em;' }, '型号'), E('div', { 'class': 'cbi-value-field' }, refs.sysModel)]),
					E('div', { 'class': 'cbi-value' }, [E('div', { 'class': 'cbi-value-title', 'style': 'width:7em;' }, '内核'), E('div', { 'class': 'cbi-value-field' }, refs.sysKernel)]),
					E('div', { 'class': 'cbi-value' }, [E('div', { 'class': 'cbi-value-title', 'style': 'width:7em;' }, '架构'), E('div', { 'class': 'cbi-value-field' }, refs.sysArch)]),
					E('div', { 'class': 'cbi-value' }, [E('div', { 'class': 'cbi-value-title', 'style': 'width:7em;' }, '温度'), E('div', { 'class': 'cbi-value-field' }, refs.sysTemp)]),
					E('div', { 'class': 'cbi-value' }, [E('div', { 'class': 'cbi-value-title', 'style': 'width:7em;' }, 'AP 接口'), E('div', { 'class': 'cbi-value-field' }, refs.sysIface)]),
					refs.sysDistro
				]),
				card('实时感知（T0）', [
					E('div', {}, [
						metric('存在判定', refs.stPresence),
						metric('运动指数', refs.stMotion),
						metric('瞬时值', refs.stInstant),
						metric('活跃站点', refs.stActive)
					]),
					refs.spark,
					E('div', { 'style': 'margin-top:.35em;' }, refs.stTs),
					E('div', { 'style': 'font-size:12px;color:#666;margin-top:.3em;' },
						'运动指数来自 ack_avg / signal_avg / rx 速率的高通波动（阈值 进入 1.0 / 退出 0.5，进入需 1.5 s、退出需 30 s 静默）。仅基于当前页面轮询，每 ' + POLL_SECONDS + ' 秒一次（标签页隐藏时暂停）；完整 10 Hz 管线请用桌面端 XRSense。'),
					refs.pollError
				]),
				card('频谱模块（T1）', [
					E('div', {}, [
						metric('状态', refs.modState)
					]),
					E('div', { 'class': 'cbi-value' }, [E('div', { 'class': 'cbi-value-title', 'style': 'width:9em;' }, '当前模块 sha'), E('div', { 'class': 'cbi-value-field' }, refs.modCurrent)]),
					E('div', { 'class': 'cbi-value' }, [E('div', { 'class': 'cbi-value-title', 'style': 'width:9em;' }, '内置模块 sha'), E('div', { 'class': 'cbi-value-field' }, refs.modBundled)]),
					E('div', { 'class': 'cbi-value' }, [E('div', { 'class': 'cbi-value-title', 'style': 'width:9em;' }, '原模块备份'), E('div', { 'class': 'cbi-value-field' }, refs.modBackup)]),
					E('div', { 'style': 'margin:.5em 0;' }, [refs.installBtn, ' ', refs.rollbackBtn]),
					refs.modHint,
					E('div', { 'style': 'font-size:12px;color:#666;margin-top:.35em;' },
						'模块仅适用于 Gemtek XR1710G / ImmortalWrt 内核 6.18.60 / aarch64。写入前会备份原模块到 /root/xrs-backup/，重启后生效；不支持在线卸载重载。')
				])
			]),

			E('div', { 'class': 'cbi-section', 'style': 'margin-top:.8em;' }, [
				E('h3', {}, ['已关联站点（', refs.stationCount, '）']),
				E('table', { 'class': 'table', 'style': 'width:100%;font-size:13px;' }, [
					E('thead', {}, [E('tr', {}, [
						E('th', {}, 'MAC'), E('th', {}, '信号'), E('th', {}, 'ACK'),
						E('th', {}, 'Tx'), E('th', {}, 'Rx'), E('th', {}, 'Inactive'), E('th', {}, 'z（运动）')
					])]),
					refs.tbody
				])
			]),

			E('div', { 'class': 'cbi-section', 'style': 'margin-top:.8em;' }, [
				E('h3', {}, '频谱 IQ 抓取（T1）'),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:.6em;align-items:end;' }, [
					E('label', {}, ['频段 ', refs.band]),
					E('label', {}, ['带宽 ', refs.bw]),
					E('label', {}, ['采样点 ', refs.samples]),
					E('label', {}, ['帧数 ', refs.frames]),
					refs.captureBtn,
					refs.captureStatus
				]),
				E('div', { 'style': 'font-size:12px;color:#666;margin-top:.4em;' },
					'默认 5 GHz / 20 MHz / 256 采样 × 4 帧；抓取约 3 秒，dump 保存在 /tmp/xrsense/spectrum.dump。需要先在「频谱模块」中启用并重启。'),
				refs.iqResult
			]),

			E('div', { 'style': 'margin-top:1em;font-size:12px;color:#666;' }, [
				'XRSense 开源项目：',
				E('a', { 'href': 'https://github.com/hamr-hub/xrsense', 'target': '_blank', 'rel': 'noopener' }, 'github.com/hamr-hub/xrsense'),
				' · 仅用于自有或已授权场所，不做身份识别/面部特征/生命体征；原始样本不会离开路由器（除非你手动下载 dump）。'
			])
		]);

		update(initial && initial.ok ? initial : {
			ok: true, ts: Date.now() / 1000,
			system: { compatible: false, model: '—', kernel: '—', arch: '—', expected_kernel: '6.18.60' },
			module: { spectrum_ready: false, reboot_required: false, bundle_installed: false },
			interface: { name: '—', stations: [], station_count: 0 }
		});

		poll.add(function() {
			// Don't query the router while the tab is in the background.
			if (typeof document !== 'undefined' && document.hidden)
				return Promise.resolve();
			return ctl(['status']).then(function(s) {
				if (s.ok)
					update(s);
			}).catch(function(err) {
				refs.pollError.textContent = '刷新失败：' + String(err.message || err);
			});
		}, POLL_SECONDS);

		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
