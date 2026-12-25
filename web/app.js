// Blood Prop Studio — Offline-First PWA Frontend + Pure Blood WebAssembly Bridge
// Zero external dependencies. Exact 1:1 geometry parity with src/bemt.blood & src/stl.blood.

const STORAGE_KEY = 'blood_prop_studio_v1';

const MATERIALS = [
  { id: 0, name: 'Polycarbonate (PC)', meta: '62 MPa · 1.20 g/cm³', rgb: [122, 166, 206] },
  { id: 1, name: 'PA12-CF (SLS)',      meta: '68 MPa · 1.12 g/cm³', rgb: [98, 112, 130] },
  { id: 2, name: 'Carbon Composite',   meta: '380 MPa · 1.55 g/cm³', rgb: [78, 90, 108] },
  { id: 3, name: 'Glass Nylon GF30',   meta: '115 MPa · 1.36 g/cm³', rgb: [132, 148, 166] },
];

const DEFAULT_PARAMS = {
  diameter_in: 5.1,
  blades: 3,
  pitch_in: 4.3,
  hub_ratio: 0.16,
  chord_scale: 1.0,
  root_chord_ratio: 0.88,
  tip_chord_ratio: 0.52,
  washout_deg: 2.0,
  sweep_deg: 6.0,
  rake_deg: 2.0,
  camber_pct: 3.5,
  thickness_pct: 9.0,
  rpm: 18500,
  airspeed_ms: 0.0,
  altitude_m: 0.0,
  material_id: 0,
  cw: false,
  bore_mm: 5.0,
};

const DRONE_PRESETS = {
  cinewhoop: {
    params: {
      ...DEFAULT_PARAMS,
      diameter_in: 3.0, blades: 5, pitch_in: 3.0, hub_ratio: 0.20,
      chord_scale: 1.12, root_chord_ratio: 0.92, tip_chord_ratio: 0.70,
      washout_deg: 2.5, sweep_deg: 10.0, rake_deg: 1.5, camber_pct: 3.8,
      thickness_pct: 9.5, rpm: 28500, material_id: 0, bore_mm: 2.0,
    },
    min_thrust_g: 220,
  },
  freestyle5: {
    params: { ...DEFAULT_PARAMS },
    min_thrust_g: 600,
  },
  longrange7: {
    params: {
      ...DEFAULT_PARAMS,
      diameter_in: 7.0, blades: 2, pitch_in: 3.5, hub_ratio: 0.14,
      chord_scale: 0.90, root_chord_ratio: 0.84, tip_chord_ratio: 0.36,
      washout_deg: 4.5, sweep_deg: 14.0, rake_deg: 2.5, camber_pct: 3.6,
      thickness_pct: 8.6, rpm: 11500, material_id: 1, bore_mm: 5.0,
    },
    min_thrust_g: 700,
  },
  heavy10: {
    params: {
      ...DEFAULT_PARAMS,
      diameter_in: 10.0, blades: 3, pitch_in: 4.7, hub_ratio: 0.14,
      chord_scale: 0.96, root_chord_ratio: 0.88, tip_chord_ratio: 0.44,
      washout_deg: 3.5, sweep_deg: 8.0, rake_deg: 2.0, camber_pct: 3.8,
      thickness_pct: 9.5, rpm: 7800, material_id: 2, bore_mm: 6.0,
    },
    min_thrust_g: 1600,
  },
};

const GOAL_PRESETS = {
  quiet:     { w_quiet: 0.85, w_lift: 0.15, w_speed: 0.10, w_efficiency: 0.35 },
  lift:      { w_quiet: 0.05, w_lift: 0.95, w_speed: 0.10, w_efficiency: 0.15 },
  speed:     { w_quiet: 0.05, w_lift: 0.20, w_speed: 0.95, w_efficiency: 0.10 },
  endurance: { w_quiet: 0.30, w_lift: 0.10, w_speed: 0.05, w_efficiency: 0.95 },
  freestyle: { w_quiet: 0.20, w_lift: 0.65, w_speed: 0.55, w_efficiency: 0.25 },
  balanced:  { w_quiet: 0.50, w_lift: 0.50, w_speed: 0.50, w_efficiency: 0.50 },
};

const DEFAULT_GOAL = {
  ...GOAL_PRESETS.quiet,
  lock_diameter: true,
  lock_blades: false,
  lock_rpm: false,
  min_diameter_in: 4.5,
  max_diameter_in: 5.7,
  min_thrust_g: 600,
  max_tip_mach: 0.72,
  min_safety_factor: 1.8,
};

// ---------------------------------------------------------------------------
// 1. Blood WebAssembly Engine Bridge (freestanding, 0 host imports)
// ---------------------------------------------------------------------------
class BloodWasmEngine {
  constructor() {
    this.exports = null;
    this.encoder = new TextEncoder();
    this.decoder = new TextDecoder();
    this.wasmSizeBytes = 0;
  }

  async init(url = './prop_engine.wasm') {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    const bytes = await res.arrayBuffer();
    this.wasmSizeBytes = bytes.byteLength;
    const { instance } = await WebAssembly.instantiate(bytes, {});
    this.exports = instance.exports;
    if (typeof this.exports.__wasm_call_ctors === 'function') {
      this.exports.__wasm_call_ctors();
    }
    return this;
  }

  callBytes(fnName, payloadObj, initialOutCap = 65536) {
    if (!this.exports) throw new Error('Blood WASM engine not initialized');
    const ex = this.exports;
    const fn = ex[fnName];
    if (typeof fn !== 'function') throw new Error(`Missing WASM export: ${fnName}`);

    const inBytes = this.encoder.encode(JSON.stringify(payloadObj));
    const inPtr = ex.blood_alloc(inBytes.length, 16) >>> 0;
    new Uint8Array(ex.memory.buffer, inPtr, inBytes.length).set(inBytes);

    let outCap = initialOutCap;
    let outPtr = ex.blood_alloc(outCap, 16) >>> 0;
    let written = fn(inPtr, inBytes.length, outPtr, outCap) >>> 0;

    if (written > outCap) {
      ex.blood_free(outPtr, outCap);
      outCap = written;
      outPtr = ex.blood_alloc(outCap, 16) >>> 0;
      written = fn(inPtr, inBytes.length, outPtr, outCap) >>> 0;
    }

    // Re-read ex.memory.buffer fresh in case WASM grew linear memory
    const copy = new Uint8Array(written);
    if (written > 0) {
      copy.set(new Uint8Array(ex.memory.buffer, outPtr, written));
    }

    ex.blood_free(inPtr, inBytes.length);
    ex.blood_free(outPtr, outCap);

    if (written === 0) {
      throw new Error(`Blood WASM ${fnName} rejected JSON payload`);
    }
    return copy;
  }

  analyze(params) {
    const raw = this.callBytes('b_prop_analyze', params, 32768);
    return JSON.parse(this.decoder.decode(raw));
  }

  optimize(params, goal) {
    const raw = this.callBytes('b_prop_optimize', { params, goal }, 131072);
    return JSON.parse(this.decoder.decode(raw));
  }

  generateStl(params) {
    return this.callBytes('b_prop_stl', params, 262144);
  }
}

// ---------------------------------------------------------------------------
// 2. Exact Geometry Helpers (mirroring src/bemt.blood & src/stl.blood 1:1)
// ---------------------------------------------------------------------------
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, t) => a + (b - a) * t;

function bladeChordM(p, xi) {
  const rTip = p.diameter_in * 0.0254 * 0.5;
  const u = clamp((xi - p.hub_ratio) / Math.max(1 - p.hub_ratio, 0.05), 0, 1);
  const om = 1 - u;
  const shape = om * om * p.root_chord_ratio + 2 * om * u * 1.06 + u * u * p.tip_chord_ratio;
  let tipBlend = 1;
  if (u > 0.90) {
    const t = (u - 0.90) / 0.10;
    const ell = Math.sqrt(Math.max(1 - t * t, 0));
    const sq = clamp((p.tip_chord_ratio - 0.40) / 0.65, 0, 0.55);
    tipBlend = lerp(ell, 1, sq);
  }
  const rootBlend = u < 0.08 ? 0.72 + 0.28 * (u / 0.08) : 1;
  return Math.max(0.195 * rTip * p.chord_scale * shape * tipBlend * rootBlend, 0.0025);
}

function bladePitchRad(p, xi) {
  const rTip = p.diameter_in * 0.0254 * 0.5;
  const pitchM = p.pitch_in * 0.0254;
  const r = Math.max(xi * rTip, 0.002);
  const helical = Math.atan2(pitchM, Math.PI * 2 * r);
  const wash = p.washout_deg * (Math.PI / 180) * (0.72 - xi);
  return clamp(helical + wash, 0.035, 1.25);
}

function bladeThicknessPct(p, xi) {
  const u = clamp((xi - p.hub_ratio) / Math.max(1 - p.hub_ratio, 0.05), 0, 1);
  const mult = 0.85 + 1.85 * Math.exp(-4.2 * u);
  return clamp(p.thickness_pct * mult, 4.5, 32.0);
}

function bladeSweepM(p, xi) {
  const rTip = p.diameter_in * 0.0254 * 0.5;
  const u = clamp((xi - p.hub_ratio) / Math.max(1 - p.hub_ratio, 0.05), 0, 1);
  const s = u * u * (0.55 + 0.45 * u);
  return rTip * (1 - p.hub_ratio) * Math.tan(p.sweep_deg * (Math.PI / 180)) * s * 0.45;
}

function bladeRakeM(p, xi) {
  const rTip = p.diameter_in * 0.0254 * 0.5;
  const u = clamp((xi - p.hub_ratio) / Math.max(1 - p.hub_ratio, 0.05), 0, 1);
  return rTip * (1 - p.hub_ratio) * Math.tan(p.rake_deg * (Math.PI / 180)) * u * u * 0.65;
}

function nacaPoint(xc, upper, camberPct, thickPct) {
  const x = clamp(xc, 0, 1);
  const m = camberPct / 100;
  const pLoc = 0.40;
  const t = thickPct / 100;
  const yt = 5 * t * (0.2969 * Math.sqrt(x) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x * x * x - 0.1036 * x * x * x * x) + 0.006 * x;
  const yc = x < pLoc
    ? (m / (pLoc * pLoc)) * (2 * pLoc * x - x * x)
    : (m / ((1 - pLoc) * (1 - pLoc))) * ((1 - 2 * pLoc) + 2 * pLoc * x - x * x);
  return [x - 0.30, upper ? yc + yt : yc - yt];
}

function bladePoint3D(p, xi, sNorm, zNorm, bladeAngle) {
  const rTipMm = p.diameter_in * 25.4 * 0.5;
  const rMm = xi * rTipMm;
  const cMm = bladeChordM(p, xi) * 1000;
  const beta = bladePitchRad(p, xi);
  const sweepMm = bladeSweepM(p, xi) * 1000;
  const rakeMm = bladeRakeM(p, xi) * 1000;

  const s = sNorm * cMm;
  const zf = zNorm * cMm;
  const cb = Math.cos(beta);
  const sb = Math.sin(beta);
  const dir = p.cw ? -1 : 1;

  // CCW: LE (s < 0) leads into +Y and sits higher (+Z) for +Z thrust; backward sweep shifts -Y
  const yLoc = dir * (-s * cb - zf * sb - sweepMm);
  const zLoc = -s * sb + zf * cb + rakeMm;

  const ca = Math.cos(bladeAngle);
  const sa = Math.sin(bladeAngle);
  return [
    rMm * ca - yLoc * sa,
    rMm * sa + yLoc * ca,
    zLoc,
  ];
}

// ---------------------------------------------------------------------------
// 3. Application State & DOM Wiring
// ---------------------------------------------------------------------------
const engine = new BloodWasmEngine();
const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const state = {
  params: { ...DEFAULT_PARAMS },
  goal: { ...DEFAULT_GOAL },
  activeGoalPreset: 'quiet',
  activeDronePreset: 'freestyle5',
  activeChart: 'planform',
  report: null,
  lastOpt: null,
  spin: !reducedMotion,
  showHeatmap: true,
  showGhost: false,
  cam: { yaw: 0.62, pitch: 0.54, zoom: 1.0, spinAngle: 0 },
  ready: false,
};

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.params && typeof saved.params.diameter_in === 'number') {
      state.params = { ...DEFAULT_PARAMS, ...saved.params };
    }
    if (saved.goal && typeof saved.goal.w_quiet === 'number') {
      state.goal = { ...DEFAULT_GOAL, ...saved.goal };
    }
    if (saved.activeGoalPreset) state.activeGoalPreset = saved.activeGoalPreset;
    if (saved.activeDronePreset) state.activeDronePreset = saved.activeDronePreset;
  } catch (_) { /* ignore corrupted storage */ }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      params: state.params,
      goal: state.goal,
      activeGoalPreset: state.activeGoalPreset,
      activeDronePreset: state.activeDronePreset,
    }));
  } catch (_) { /* ignore private mode quota */ }
}

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

// ---------------------------------------------------------------------------
// 4. Sync Controls <-> State
// ---------------------------------------------------------------------------
function syncControlsFromState() {
  const p = state.params;
  const g = state.goal;

  $('p-diameter').value = p.diameter_in;
  $('v-diameter').textContent = `${p.diameter_in.toFixed(2)} in (${(p.diameter_in * 25.4).toFixed(1)} mm)`;

  $('v-blades').textContent = `${p.blades} blades`;
  document.querySelectorAll('#blades-group .seg-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.blades) === p.blades);
  });

  $('p-pitch').value = p.pitch_in;
  $('v-pitch').textContent = `${p.pitch_in.toFixed(2)} in`;

  $('v-cw').textContent = p.cw ? 'CW (Clockwise)' : 'CCW (Counter-Clockwise)';
  document.querySelectorAll('#cw-group .seg-btn').forEach((b) => {
    b.classList.toggle('active', (b.dataset.cw === 'true') === p.cw);
  });

  $('p-hub').value = p.hub_ratio;
  $('v-hub').textContent = `${p.hub_ratio.toFixed(2)} (${(p.diameter_in * 25.4 * p.hub_ratio).toFixed(1)} mm Ø)`;

  $('p-bore').value = p.bore_mm;
  $('v-bore').textContent = `${p.bore_mm.toFixed(1)} mm${p.bore_mm === 5 ? ' (M5)' : ''}`;

  $('p-chord').value = p.chord_scale;
  $('v-chord').textContent = `${p.chord_scale.toFixed(2)}×`;

  $('p-root-chord').value = p.root_chord_ratio;
  $('v-root-chord').textContent = p.root_chord_ratio.toFixed(2);

  $('p-tip-chord').value = p.tip_chord_ratio;
  const tipTag = p.tip_chord_ratio >= 0.78 ? ' (Bullnose)' : p.tip_chord_ratio <= 0.42 ? ' (Tapered)' : '';
  $('v-tip-chord').textContent = `${p.tip_chord_ratio.toFixed(2)}${tipTag}`;

  $('p-washout').value = p.washout_deg;
  $('v-washout').textContent = `${p.washout_deg >= 0 ? '+' : ''}${p.washout_deg.toFixed(1)}°`;

  $('p-sweep').value = p.sweep_deg;
  $('v-sweep').textContent = `${p.sweep_deg >= 0 ? '+' : ''}${p.sweep_deg.toFixed(1)}°`;

  $('p-rake').value = p.rake_deg;
  $('v-rake').textContent = `${p.rake_deg >= 0 ? '+' : ''}${p.rake_deg.toFixed(1)}°`;

  $('p-camber').value = p.camber_pct;
  $('v-camber').textContent = `${p.camber_pct.toFixed(1)}%`;

  $('p-thick').value = p.thickness_pct;
  $('v-thick').textContent = `${p.thickness_pct.toFixed(1)}%`;

  $('p-rpm').value = p.rpm;
  $('v-rpm').textContent = `${Math.round(p.rpm).toLocaleString('en-US')} RPM`;

  $('p-airspeed').value = p.airspeed_ms;
  $('v-airspeed').textContent = p.airspeed_ms < 0.1
    ? '0.0 m/s (Hover)'
    : `${p.airspeed_ms.toFixed(1)} m/s (${(p.airspeed_ms * 3.6).toFixed(0)} km/h)`;

  $('p-altitude').value = p.altitude_m;
  $('v-altitude').textContent = p.altitude_m === 0 ? '0 m (ISA Sea Level)' : `${Math.round(p.altitude_m)} m`;

  $('p-material').value = String(p.material_id);
  const mat = MATERIALS[p.material_id] || MATERIALS[0];
  $('v-material').textContent = mat.meta;

  // Goal controls
  $('g-quiet').value = Math.round(g.w_quiet * 100);
  $('v-g-quiet').textContent = `${Math.round(g.w_quiet * 100)}%`;
  $('g-lift').value = Math.round(g.w_lift * 100);
  $('v-g-lift').textContent = `${Math.round(g.w_lift * 100)}%`;
  $('g-speed').value = Math.round(g.w_speed * 100);
  $('v-g-speed').textContent = `${Math.round(g.w_speed * 100)}%`;
  $('g-eff').value = Math.round(g.w_efficiency * 100);
  $('v-g-eff').textContent = `${Math.round(g.w_efficiency * 100)}%`;

  $('lock-dia').checked = g.lock_diameter;
  $('lock-blades').checked = g.lock_blades;
  $('lock-rpm').checked = g.lock_rpm;
  $('c-min-thrust').value = Math.round(g.min_thrust_g);
  $('c-max-mach').value = g.max_tip_mach.toFixed(2);
  $('c-min-sf').value = g.min_safety_factor.toFixed(1);

  document.querySelectorAll('#goal-presets .preset-btn').forEach((b) => {
    b.classList.toggle('selected', b.dataset.goal === state.activeGoalPreset);
  });
  document.querySelectorAll('#drone-presets .drone-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.drone === state.activeDronePreset);
  });

  // Viewport toggle chips
  $('btn-spin').textContent = state.spin ? 'Spin: ON' : 'Spin: OFF';
  $('btn-spin').classList.toggle('active', state.spin);
  $('btn-heatmap').classList.toggle('active-coral', state.showHeatmap);
  $('btn-ghost').disabled = !state.lastOpt;
  $('btn-ghost').classList.toggle('active', state.showGhost && !!state.lastOpt);
  $('btn-revert').disabled = !state.lastOpt;
}

// ---------------------------------------------------------------------------
// 5. Run Blood WASM Analysis & Update Telemetry
// ---------------------------------------------------------------------------
function setDeltaBadge(elId, diff, unit, higherIsBetter, precision = 1) {
  const el = $(elId);
  if (diff === null || Math.abs(diff) < Math.pow(10, -precision) * 0.6) {
    el.innerHTML = '';
    return;
  }
  const good = higherIsBetter ? diff > 0 : diff < 0;
  const cls = good ? 'delta-good' : 'delta-warn';
  const sign = diff > 0 ? '+' : '';
  el.innerHTML = `<span class="delta-pill ${cls}">${sign}${diff.toFixed(precision)}${unit}</span>`;
}

function updateTelemetryUI() {
  const p = state.params;
  const r = state.report;
  if (!r) return;

  const dirTag = p.cw ? 'CW' : 'CCW';
  $('vp-spec-title').textContent = `${p.diameter_in.toFixed(1)} × ${p.pitch_in.toFixed(1)} · ${p.blades}-Blade ${dirTag}`;
  $('vp-spec-sub').textContent = `${Math.round(p.rpm).toLocaleString('en-US')} RPM · Tip M ${r.tip_mach.toFixed(2)} · ${(r.tip_speed_ms).toFixed(0)} m/s`;

  $('kpi-thrust').textContent = Math.round(r.thrust_g).toLocaleString('en-US');
  $('kpi-thrust-n').textContent = `${r.thrust_n.toFixed(2)} N`;

  $('kpi-spl').textContent = r.spl_total_dba.toFixed(1);
  $('kpi-bpf').textContent = `BPF ${Math.round(r.bpf_hz)} Hz`;

  $('kpi-eff').textContent = r.efficiency_g_per_w.toFixed(2);
  $('kpi-fm').textContent = `FM ${(r.figure_of_merit * 100).toFixed(0)}%`;

  $('kpi-speed').textContent = Math.round(r.est_max_speed_kmh).toString();
  $('kpi-pitch-spd').textContent = `Pitch ${Math.round(r.pitch_speed_kmh)}`;

  $('kpi-power').textContent = Math.round(r.power_w).toLocaleString('en-US');
  $('kpi-mach').textContent = `M ${r.tip_mach.toFixed(2)}`;

  $('kpi-sf').textContent = r.safety_factor.toFixed(1);
  $('kpi-sf').style.color = r.safety_factor < 1.5 ? 'var(--bad)' : r.safety_factor < 2.2 ? 'var(--amber)' : 'var(--ok)';
  $('kpi-mass').textContent = `${r.prop_mass_g.toFixed(1)} g · ${r.root_stress_mpa.toFixed(0)} MPa`;

  const bef = state.lastOpt ? state.lastOpt.beforeReport : null;
  if (bef) {
    setDeltaBadge('delta-thrust', r.thrust_g - bef.thrust_g, 'g', true, 0);
    setDeltaBadge('delta-spl', r.spl_total_dba - bef.spl_total_dba, ' dB', false, 1);
    setDeltaBadge('delta-eff', r.efficiency_g_per_w - bef.efficiency_g_per_w, '', true, 2);
    setDeltaBadge('delta-speed', r.est_max_speed_kmh - bef.est_max_speed_kmh, '', true, 0);
    setDeltaBadge('delta-power', r.power_w - bef.power_w, 'W', false, 0);
    setDeltaBadge('delta-sf', r.safety_factor - bef.safety_factor, '×', true, 1);
  } else {
    ['delta-thrust', 'delta-spl', 'delta-eff', 'delta-speed', 'delta-power', 'delta-sf'].forEach((id) => { $(id).innerHTML = ''; });
  }

  $('chart-readout').textContent =
    `Solidity ${(r.solidity * 100).toFixed(1)}% · Disk ${r.disk_loading_g_cm2.toFixed(2)} g/cm² · Stall ${(r.stall_fraction * 100).toFixed(0)}% · Inertia ${r.inertia_g_cm2.toFixed(0)} g·cm²`;

  renderChart();
}

let analyzeQueued = false;
function scheduleAnalyze() {
  if (!state.ready) return;
  if (analyzeQueued) return;
  analyzeQueued = true;
  requestAnimationFrame(() => {
    analyzeQueued = false;
    runAnalyzeNow();
  });
}

function runAnalyzeNow() {
  if (!state.ready) return;
  try {
    state.report = engine.analyze(state.params);
    saveState();
    updateTelemetryUI();
    render3D();
  } catch (err) {
    console.error('Blood WASM analyze error:', err);
    showToast(`Analyze error: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// 6. Goal-Driven Auto-Optimizer (Blood WASM b_prop_optimize)
// ---------------------------------------------------------------------------
function runAutoOptimize() {
  if (!state.ready) return;
  const btn = $('btn-optimize');
  btn.disabled = true;
  btn.textContent = 'Optimizing in Blood WASM…';

  // Yield one paint frame so the button label updates smoothly
  setTimeout(() => {
    try {
      const beforeParams = { ...state.params };
      const goalReq = {
        ...state.goal,
        min_diameter_in: Math.max(2.0, state.params.diameter_in * 0.78),
        max_diameter_in: Math.min(16.0, state.params.diameter_in * 1.28),
      };
      const t0 = performance.now();
      const res = engine.optimize(beforeParams, goalReq);
      const elapsedMs = performance.now() - t0;

      state.params = { ...res.optimized };
      state.report = res.after;
      state.lastOpt = {
        beforeParams,
        beforeReport: res.before,
        afterParams: res.optimized,
        afterReport: res.after,
        elapsedMs,
        evaluations: res.evaluations,
        scoreBefore: res.score_before,
        scoreAfter: res.score_after,
        summary: res.summary,
      };
      state.showGhost = true;

      $('opt-meta').textContent = `Blood WASM solved in ${elapsedMs.toFixed(0)} ms · ${res.evaluations} BEMT evals`;
      $('opt-score').textContent = `Score ${res.score_before.toFixed(2)} → ${res.score_after.toFixed(2)}`;
      $('opt-summary').textContent = res.summary;
      $('opt-result').classList.add('visible');

      syncControlsFromState();
      saveState();
      updateTelemetryUI();
      render3D();
      showToast(`Optimized (${res.evaluations} evals in ${elapsedMs.toFixed(0)} ms)`);
    } catch (err) {
      console.error('Blood WASM optimize error:', err);
      showToast(`Optimizer error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Auto-Optimize Parameters';
    }
  }, 16);
}

// ---------------------------------------------------------------------------
// 7. Pure Canvas 3D Propeller Viewport (Lofted NACA Blades + Load Heatmap + Ghost)
// ---------------------------------------------------------------------------
const canvas3d = $('canvas-3d');
const ctx3d = canvas3d.getContext('2d');

function heatColor(norm, isStall) {
  if (isStall) return [255, 92, 108];
  const t = clamp(norm, 0, 1);
  // Deep steel-blue -> ice cyan -> warm amber -> hot coral
  if (t < 0.35) {
    const k = t / 0.35;
    return [lerp(56, 97, k), lerp(110, 197, k), lerp(168, 255, k)];
  }
  if (t < 0.72) {
    const k = (t - 0.35) / 0.37;
    return [lerp(97, 244, k), lerp(197, 172, k), lerp(255, 99, k)];
  }
  const k = (t - 0.72) / 0.28;
  return [lerp(244, 255, k), lerp(172, 122, k), lerp(99, 102, k)];
}

function projectPoint(x, y, z, sinY, cosY, sinP, cosP, cx, cy, scale, camDist) {
  // Orbit yaw around Z, then tilt pitch around X (Z-up propeller frame!)
  const rx = x * cosY - y * sinY;
  const ry = x * sinY + y * cosY;
  const rz = z;

  const vx = rx;
  const vy = ry * cosP - rz * sinP;
  const vz = ry * sinP + rz * cosP; // camera looks along -vy / depth = vy
  const depth = camDist + vy;
  const persp = camDist / Math.max(depth, 20);
  return {
    sx: cx + vx * scale * persp,
    sy: cy - vz * scale * persp,
    depth,
    vx, vy, vz,
  };
}

function render3D() {
  const wrap = $('vp-wrap');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = wrap.clientWidth;
  const h = wrap.clientHeight;
  if (w < 10 || h < 10) return;

  if (canvas3d.width !== Math.round(w * dpr) || canvas3d.height !== Math.round(h * dpr)) {
    canvas3d.width = Math.round(w * dpr);
    canvas3d.height = Math.round(h * dpr);
  }

  ctx3d.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx3d.clearRect(0, 0, w, h);

  const p = state.params;
  const rTipMm = p.diameter_in * 25.4 * 0.5;
  const cx = w * 0.5;
  const cy = w < 520 ? h * 0.49 : h * 0.53;
  const baseScale = (Math.min(w, h) * (w < 520 ? 0.37 : 0.40) * state.cam.zoom) / rTipMm;
  const camDist = rTipMm * 5.2;

  const sinY = Math.sin(state.cam.yaw);
  const cosY = Math.cos(state.cam.yaw);
  const sinP = Math.sin(state.cam.pitch);
  const cosP = Math.cos(state.cam.pitch);

  const proj = (pt) => projectPoint(pt[0], pt[1], pt[2], sinY, cosY, sinP, cosP, cx, cy, baseScale, camDist);

  // Subtle swept disk reference ring + rotation arrow (exact hub pivot (0,0,0))
  const diskR = rTipMm * 1.03;
  ctx3d.save();
  ctx3d.beginPath();
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const q = proj([diskR * Math.cos(a), diskR * Math.sin(a), 0]);
    if (i === 0) ctx3d.moveTo(q.sx, q.sy);
    else ctx3d.lineTo(q.sx, q.sy);
  }
  ctx3d.strokeStyle = 'rgba(97, 197, 255, 0.20)';
  ctx3d.setLineDash([5, 6]);
  ctx3d.lineWidth = 1.25;
  ctx3d.stroke();
  ctx3d.setLineDash([]);

  // Kinematic rotation sense arc + arrowhead on disk edge
  const dirSign = p.cw ? -1 : 1;
  const arcStart = 0.55;
  const arcEnd = arcStart + dirSign * 0.48;
  ctx3d.beginPath();
  for (let i = 0; i <= 16; i++) {
    const a = lerp(arcStart, arcEnd, i / 16);
    const q = proj([diskR * 1.06 * Math.cos(a), diskR * 1.06 * Math.sin(a), 0]);
    if (i === 0) ctx3d.moveTo(q.sx, q.sy);
    else ctx3d.lineTo(q.sx, q.sy);
  }
  ctx3d.strokeStyle = 'rgba(97, 197, 255, 0.72)';
  ctx3d.lineWidth = 2;
  ctx3d.stroke();
  const qTip = proj([diskR * 1.06 * Math.cos(arcEnd), diskR * 1.06 * Math.sin(arcEnd), 0]);
  const qPrev = proj([diskR * 1.06 * Math.cos(arcEnd - dirSign * 0.06), diskR * 1.06 * Math.sin(arcEnd - dirSign * 0.06), 0]);
  const ang = Math.atan2(qTip.sy - qPrev.sy, qTip.sx - qPrev.sx);
  ctx3d.fillStyle = '#61c5ff';
  ctx3d.beginPath();
  ctx3d.moveTo(qTip.sx, qTip.sy);
  ctx3d.lineTo(qTip.sx - 8 * Math.cos(ang - 0.45), qTip.sy - 8 * Math.sin(ang - 0.45));
  ctx3d.lineTo(qTip.sx - 8 * Math.cos(ang + 0.45), qTip.sy - 8 * Math.sin(ang + 0.45));
  ctx3d.closePath();
  ctx3d.fill();

  // +Z Thrust Axis Indicator from Hub Pivot
  const qHub0 = proj([0, 0, 0]);
  const qAxisZ = proj([0, 0, rTipMm * 0.36]);
  ctx3d.beginPath();
  ctx3d.moveTo(qHub0.sx, qHub0.sy);
  ctx3d.lineTo(qAxisZ.sx, qAxisZ.sy);
  ctx3d.strokeStyle = 'rgba(127, 231, 182, 0.55)';
  ctx3d.lineWidth = 1.5;
  ctx3d.stroke();
  ctx3d.fillStyle = '#7fe7b6';
  ctx3d.font = '600 10.5px ui-monospace, monospace';
  ctx3d.fillText('+Z Thrust', qAxisZ.sx + 5, qAxisZ.sy - 3);
  ctx3d.restore();

  // Optional Before-Optimization Ghost Wireframe
  if (state.showGhost && state.lastOpt) {
    const bp = state.lastOpt.beforeParams;
    ctx3d.save();
    ctx3d.strokeStyle = 'rgba(97, 197, 255, 0.38)';
    ctx3d.lineWidth = 1.1;
    ctx3d.setLineDash([4, 3]);
    for (let b = 0; b < bp.blades; b++) {
      const bAng = (b / bp.blades) * Math.PI * 2 + state.cam.spinAngle;
      const lePts = [];
      const tePts = [];
      for (let i = 0; i <= 14; i++) {
        const xi = lerp(bp.hub_ratio, 1.0, i / 14);
        lePts.push(proj(bladePoint3D(bp, xi, -0.30, 0, bAng)));
        tePts.push(proj(bladePoint3D(bp, xi, 0.70, 0, bAng)));
      }
      ctx3d.beginPath();
      lePts.forEach((q, idx) => (idx === 0 ? ctx3d.moveTo(q.sx, q.sy) : ctx3d.lineTo(q.sx, q.sy)));
      for (let i = tePts.length - 1; i >= 0; i--) ctx3d.lineTo(tePts[i].sx, tePts[i].sy);
      ctx3d.closePath();
      ctx3d.stroke();
    }
    ctx3d.restore();
  }

  // Collect 3D faces (hub + lofted cambered twisted blades) for painter's depth sort
  const faces = [];
  const lightDir = [0.36, -0.52, 0.77]; // normalized directional key light
  const matRgb = (MATERIALS[p.material_id] || MATERIALS[0]).rgb;

  // Map station aerodynamic load for heatmap coloring
  const stations = state.report ? state.report.stations : [];
  let maxDt = 1;
  for (const s of stations) if (s.dt_dr_n_per_m > maxDt) maxDt = s.dt_dr_n_per_m;

  function sampleStationHeat(xi) {
    if (!stations.length) return { norm: 0.4, stall: false };
    let best = stations[0];
    let bestD = Infinity;
    for (const s of stations) {
      const d = Math.abs(s.r_norm - xi);
      if (d < bestD) { bestD = d; best = s; }
    }
    return {
      norm: clamp(best.dt_dr_n_per_m / maxDt, 0, 1),
      stall: best.r_norm > 0.30 && (best.alpha_deg > 12.0 || best.alpha_deg < -8.0),
    };
  }

  function addQuad(p0, p1, p2, p3, rgb, edgeAlpha = 0.16, specGain = 0.28) {
    const q0 = proj(p0), q1 = proj(p1), q2 = proj(p2), q3 = proj(p3);
    // Surface normal in world space
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;

    // Two-sided Lambert + soft rim specular so both upper and lower camber read clearly
    const ndl = Math.abs(nx * lightDir[0] + ny * lightDir[1] + nz * lightDir[2]);
    const diff = 0.34 + 0.66 * ndl;
    const spec = Math.pow(ndl, 6) * specGain * 255;

    const r = Math.min(255, Math.round(rgb[0] * diff + spec));
    const g = Math.min(255, Math.round(rgb[1] * diff + spec));
    const b = Math.min(255, Math.round(rgb[2] * diff + spec));
    const depth = (q0.depth + q1.depth + q2.depth + q3.depth) * 0.25;
    faces.push({
      pts: [q0, q1, q2, q3],
      depth,
      fill: `rgb(${r},${g},${b})`,
      stroke: edgeAlpha > 0 ? `rgba(11,18,30,${edgeAlpha})` : null,
    });
  }

  // 1. Cylindrical Hub + Bore
  const rHubMm = Math.max(rTipMm * p.hub_ratio, p.bore_mm * 0.5 + 2.2);
  const rBoreMm = Math.min(p.bore_mm * 0.5, rHubMm - 1.4);
  const rootCMm = bladeChordM(p, p.hub_ratio) * 1000;
  const hubH = clamp(rootCMm * 0.34, 3.2, 8.5);
  const nHub = 24;
  const hubColor = [48, 66, 92];
  const hubTopColor = [72, 98, 130];

  for (let i = 0; i < nHub; i++) {
    const a0 = (i / nHub) * Math.PI * 2 + state.cam.spinAngle;
    const a1 = ((i + 1) / nHub) * Math.PI * 2 + state.cam.spinAngle;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    const ob0 = [rHubMm * c0, rHubMm * s0, -hubH];
    const ob1 = [rHubMm * c1, rHubMm * s1, -hubH];
    const ot0 = [rHubMm * c0, rHubMm * s0, hubH];
    const ot1 = [rHubMm * c1, rHubMm * s1, hubH];
    const it0 = [rBoreMm * c0, rBoreMm * s0, hubH];
    const it1 = [rBoreMm * c1, rBoreMm * s1, hubH];
    const ib0 = [rBoreMm * c0, rBoreMm * s0, -hubH];
    const ib1 = [rBoreMm * c1, rBoreMm * s1, -hubH];

    addQuad(ob0, ob1, ot1, ot0, hubColor, 0.14, 0.22);
    addQuad(it0, ot0, ot1, it1, hubTopColor, 0.12, 0.35);
    addQuad(ib0, it0, it1, ib1, [14, 21, 33], 0.08, 0.05);
  }

  // 2. Lofted NACA 4-Digit Twisted / Swept / Raked Blades
  const nRad = 14;
  const chordPts = [0.0, 0.16, 0.42, 0.72, 1.0]; // 4 chord panels upper + 4 lower
  const xiStart = Math.max(p.hub_ratio * 0.90, 0.09);

  for (let b = 0; b < p.blades; b++) {
    const bAng = (b / p.blades) * Math.PI * 2 + state.cam.spinAngle;
    const upperGrid = [];
    const lowerGrid = [];

    for (let i = 0; i <= nRad; i++) {
      const frac = i / nRad;
      const xi = xiStart + (1 - xiStart) * Math.sin(frac * Math.PI * 0.5);
      const thick = bladeThicknessPct(p, xi);
      const uRow = [];
      const lRow = [];
      for (let j = 0; j < chordPts.length; j++) {
        const [su, zu] = nacaPoint(chordPts[j], true, p.camber_pct, thick);
        const [sl, zl] = nacaPoint(chordPts[j], false, p.camber_pct, thick);
        uRow.push(bladePoint3D(p, xi, su, zu, bAng));
        lRow.push(bladePoint3D(p, xi, sl, zl, bAng));
      }
      upperGrid.push({ xi, row: uRow });
      lowerGrid.push({ xi, row: lRow });
    }

    for (let i = 0; i < nRad; i++) {
      const xiMid = 0.5 * (upperGrid[i].xi + upperGrid[i + 1].xi);
      let rgb = matRgb;
      if (state.showHeatmap) {
        const hInfo = sampleStationHeat(xiMid);
        rgb = heatColor(hInfo.norm, hInfo.stall);
      }
      for (let j = 0; j < chordPts.length - 1; j++) {
        // Upper surface panel
        addQuad(
          upperGrid[i].row[j],
          upperGrid[i + 1].row[j],
          upperGrid[i + 1].row[j + 1],
          upperGrid[i].row[j + 1],
          rgb,
          0.12,
          0.32
        );
        // Lower pressure surface panel (slightly cooler shade for depth readability)
        addQuad(
          lowerGrid[i].row[j + 1],
          lowerGrid[i + 1].row[j + 1],
          lowerGrid[i + 1].row[j],
          lowerGrid[i].row[j],
          [rgb[0] * 0.86, rgb[1] * 0.86, rgb[2] * 0.90],
          0.10,
          0.18
        );
      }
    }
  }

  // Painter's depth sort (farthest first)
  faces.sort((a, b) => b.depth - a.depth);
  for (const f of faces) {
    ctx3d.beginPath();
    ctx3d.moveTo(f.pts[0].sx, f.pts[0].sy);
    ctx3d.lineTo(f.pts[1].sx, f.pts[1].sy);
    ctx3d.lineTo(f.pts[2].sx, f.pts[2].sy);
    ctx3d.lineTo(f.pts[3].sx, f.pts[3].sy);
    ctx3d.closePath();
    ctx3d.fillStyle = f.fill;
    ctx3d.fill();
    if (f.stroke) {
      ctx3d.strokeStyle = f.stroke;
      ctx3d.lineWidth = 0.65;
      ctx3d.stroke();
    }
  }
}

// Calm spin animation loop (honors prefers-reduced-motion & pauses when hidden)
let lastFrameTs = 0;
let rafId = null;

function animLoop(ts) {
  rafId = null;
  if (document.hidden || !state.spin) return;
  const dt = lastFrameTs ? Math.min((ts - lastFrameTs) / 1000, 0.05) : 0.016;
  lastFrameTs = ts;
  // Gentle visual spin rate scaled smoothly with RPM & exact CW/CCW sign
  const dir = state.params.cw ? -1 : 1;
  const visualRadPerSec = 0.85 + clamp(state.params.rpm / 22000, 0.2, 2.0) * 1.4;
  state.cam.spinAngle = (state.cam.spinAngle + dir * visualRadPerSec * dt) % (Math.PI * 2);
  render3D();
  rafId = requestAnimationFrame(animLoop);
}

function updateSpinLoop() {
  if (state.spin && !document.hidden) {
    if (!rafId) {
      lastFrameTs = 0;
      rafId = requestAnimationFrame(animLoop);
    }
  } else if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

document.addEventListener('visibilitychange', () => {
  updateSpinLoop();
});

// Pointer Orbit + Pinch Zoom
function initViewportInteraction() {
  const wrap = $('vp-wrap');
  const pointers = new Map();
  let lastPinchDist = null;

  wrap.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    wrap.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    lastPinchDist = null;
  });

  wrap.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1) {
      state.cam.yaw += dx * 0.011;
      state.cam.pitch = clamp(state.cam.pitch + dy * 0.011, -1.35, 1.45);
      render3D();
    } else if (pointers.size === 2) {
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (lastPinchDist !== null && dist > 10) {
        state.cam.zoom = clamp(state.cam.zoom * (dist / lastPinchDist), 0.55, 2.1);
        render3D();
      }
      lastPinchDist = dist;
    }
  });

  const endPtr = (e) => {
    pointers.delete(e.pointerId);
    lastPinchDist = null;
  };
  wrap.addEventListener('pointerup', endPtr);
  wrap.addEventListener('pointercancel', endPtr);

  wrap.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 0.92 : 1.09;
    state.cam.zoom = clamp(state.cam.zoom * factor, 0.55, 2.1);
    render3D();
  }, { passive: false });

  wrap.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    resetCamera();
  });
}

function resetCamera() {
  state.cam.yaw = 0.62;
  state.cam.pitch = 0.54;
  state.cam.zoom = 1.0;
  render3D();
}

// ---------------------------------------------------------------------------
// 8. Analytical Charts (Planform + NACA Sections / Radial BEMT / RPM Sweep)
// ---------------------------------------------------------------------------
const chartCanvas = $('canvas-chart');
const chartCtx = chartCanvas.getContext('2d');

function setLegend(items) {
  $('chart-legend').innerHTML = items
    .map((it) => `<span class="legend-item"><span class="swatch" style="background:${it.color}"></span>${it.label}</span>`)
    .join('');
}

function renderChart() {
  const r = state.report;
  if (!r) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = chartCanvas.clientWidth;
  const h = chartCanvas.clientHeight;
  if (w < 40 || h < 40) return;

  if (chartCanvas.width !== Math.round(w * dpr) || chartCanvas.height !== Math.round(h * dpr)) {
    chartCanvas.width = Math.round(w * dpr);
    chartCanvas.height = Math.round(h * dpr);
  }
  chartCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  chartCtx.clearRect(0, 0, w, h);

  if (state.activeChart === 'planform') drawPlanformChart(chartCtx, w, h);
  else if (state.activeChart === 'radial') drawRadialChart(chartCtx, w, h, r);
  else drawRpmChart(chartCtx, w, h, r);
}

function drawPlanformChart(ctx, w, h) {
  const p = state.params;
  const rTipMm = p.diameter_in * 25.4 * 0.5;
  const splitX = Math.round(w * 0.60);

  // Subtle divider
  ctx.strokeStyle = 'rgba(148,179,219,0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(splitX, 8);
  ctx.lineTo(splitX, h - 8);
  ctx.stroke();

  // --- Left: Top-Down Single Blade Planform (mm) ---
  const padL = 36, padR = 16, padT = 26, padB = 26;
  const plotW = splitX - padL - padR;
  const plotH = h - padT - padB;
  const cy = padT + plotH * 0.52;

  // Estimate vertical span needed (chord + sweep)
  let maxHalfY = 12;
  for (let i = 0; i <= 20; i++) {
    const xi = lerp(p.hub_ratio, 1.0, i / 20);
    const c = bladeChordM(p, xi) * 1000;
    const sw = Math.abs(bladeSweepM(p, xi) * 1000);
    maxHalfY = Math.max(maxHalfY, c * 0.8 + sw + 3);
  }
  const scaleX = plotW / (rTipMm * 1.05);
  const scaleY = (plotH * 0.45) / maxHalfY;
  const pxScale = Math.min(scaleX, scaleY * 1.45);
  const x0 = padL;

  // Radial gridlines
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = '#667b99';
  ctx.textAlign = 'center';
  for (let frac = 0; frac <= 1.01; frac += 0.25) {
    const gx = x0 + frac * rTipMm * pxScale;
    ctx.strokeStyle = 'rgba(148,179,219,0.08)';
    ctx.beginPath();
    ctx.moveTo(gx, padT);
    ctx.lineTo(gx, h - padB);
    ctx.stroke();
    ctx.fillText(`${(frac * rTipMm).toFixed(0)}mm`, gx, h - 8);
  }

  // Pitch axis reference line
  ctx.strokeStyle = 'rgba(148,179,219,0.18)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(x0, cy);
  ctx.lineTo(x0 + rTipMm * pxScale, cy);
  ctx.stroke();
  ctx.setLineDash([]);

  // Hub circle arc
  ctx.strokeStyle = 'rgba(148,179,219,0.35)';
  ctx.beginPath();
  ctx.arc(x0, cy, rTipMm * p.hub_ratio * pxScale, -Math.PI * 0.45, Math.PI * 0.45);
  ctx.stroke();

  function tracePlanform(prm) {
    const rT = prm.diameter_in * 25.4 * 0.5;
    const le = [], te = [], mid = [];
    for (let i = 0; i <= 32; i++) {
      const xi = lerp(prm.hub_ratio, 1.0, i / 32);
      const rMm = xi * rT;
      const cMm = bladeChordM(prm, xi) * 1000;
      const swMm = bladeSweepM(prm, xi) * 1000;
      // Top-down view: LE up (-Y canvas), backward sweep down (+Y canvas)
      le.push([x0 + rMm * pxScale, cy - (0.30 * cMm - swMm) * pxScale]);
      te.push([x0 + rMm * pxScale, cy + (0.70 * cMm + swMm) * pxScale]);
      mid.push([x0 + rMm * pxScale, cy + swMm * pxScale]);
    }
    return { le, te, mid };
  }

  // Optional Before-Optimization Ghost Outline
  if (state.lastOpt) {
    const gP = tracePlanform(state.lastOpt.beforeParams);
    ctx.save();
    ctx.beginPath();
    gP.le.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt[0], pt[1]) : ctx.lineTo(pt[0], pt[1])));
    for (let i = gP.te.length - 1; i >= 0; i--) ctx.lineTo(gP.te[i][0], gP.te[i][1]);
    ctx.closePath();
    ctx.strokeStyle = 'rgba(147,167,196,0.45)';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();
  }

  // Active Blade Planform Fill + LE/TE strokes
  const cur = tracePlanform(p);
  ctx.beginPath();
  cur.le.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt[0], pt[1]) : ctx.lineTo(pt[0], pt[1])));
  for (let i = cur.te.length - 1; i >= 0; i--) ctx.lineTo(cur.te[i][0], cur.te[i][1]);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 132, 106, 0.22)';
  ctx.fill();
  ctx.strokeStyle = '#ff846a';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Leading Edge Highlight (ice-blue)
  ctx.beginPath();
  cur.le.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt[0], pt[1]) : ctx.lineTo(pt[0], pt[1])));
  ctx.strokeStyle = '#61c5ff';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Title left
  ctx.fillStyle = '#93a7c4';
  ctx.font = '600 11px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('Blade Planform (Hub → Tip, true scale)', padL, 16);

  // --- Right: 3 NACA Airfoil Cross-Sections (Root 25%, Mid 58%, Tip 88%) ---
  const rx = splitX + 14;
  const rw = w - rx - 10;
  ctx.fillStyle = '#93a7c4';
  ctx.fillText('Twisted NACA Sections', rx, 16);

  const slices = [
    { label: 'Root 25%', xi: Math.max(p.hub_ratio + 0.08, 0.25), color: '#7fe7b6' },
    { label: 'Mid 58%',  xi: 0.58, color: '#61c5ff' },
    { label: 'Tip 88%',  xi: 0.88, color: '#ff846a' },
  ];
  const rowH = (h - 32) / 3;

  slices.forEach((sl, idx) => {
    const scy = 30 + rowH * (idx + 0.52);
    const scx = rx + rw * 0.54;
    const cMm = bladeChordM(p, sl.xi) * 1000;
    const beta = bladePitchRad(p, sl.xi);
    const thick = bladeThicknessPct(p, sl.xi);
    const pxLen = Math.min(rw * 0.58, 92);

    // Horizon disk reference line
    ctx.strokeStyle = 'rgba(148,179,219,0.14)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(scx - pxLen * 0.55, scy);
    ctx.lineTo(scx + pxLen * 0.55, scy);
    ctx.stroke();
    ctx.setLineDash([]);

    // Airfoil closed polygon rotated by geometric pitch beta
    const cb = Math.cos(beta);
    const sb = Math.sin(beta);
    ctx.beginPath();
    const steps = 20;
    for (let k = 0; k <= steps; k++) {
      const [sn, zn] = nacaPoint(k / steps, true, p.camber_pct, thick);
      const sx = scx + (sn * cb + zn * sb) * pxLen;
      const sy = scy + (sn * sb - zn * cb) * pxLen;
      if (k === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    for (let k = steps; k >= 0; k--) {
      const [sn, zn] = nacaPoint(k / steps, false, p.camber_pct, thick);
      const sx = scx + (sn * cb + zn * sb) * pxLen;
      const sy = scy + (sn * sb - zn * cb) * pxLen;
      ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.fillStyle = `${sl.color}33`;
    ctx.fill();
    ctx.strokeStyle = sl.color;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.fillStyle = '#ebf2ff';
    ctx.font = '600 10.5px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(sl.label, rx, scy - 6);
    ctx.fillStyle = '#93a7c4';
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(`c=${cMm.toFixed(1)}mm · β=${(beta * 180 / Math.PI).toFixed(1)}°`, rx, scy + 9);
  });

  setLegend([
    { color: '#61c5ff', label: 'Leading Edge' },
    { color: '#ff846a', label: 'Active Planform' },
    ...(state.lastOpt ? [{ color: '#93a7c4', label: 'Before (Dashed)' }] : []),
    { color: '#7fe7b6', label: 'NACA Airfoil Sections' },
  ]);
}

function drawRadialChart(ctx, w, h, r) {
  const st = r.stations;
  if (!st || !st.length) return;

  const padL = 44, padR = 44, padT = 22, padB = 28;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const xMin = st[0].r_norm;
  const xMax = st[st.length - 1].r_norm;
  const xOf = (xi) => padL + ((xi - xMin) / Math.max(xMax - xMin, 0.01)) * pw;

  const maxDt = Math.max(10, ...st.map((s) => s.dt_dr_n_per_m)) * 1.15;
  const maxDeg = Math.max(25, ...st.map((s) => Math.max(s.pitch_deg, s.alpha_deg))) * 1.12;
  const minDeg = Math.min(-4, ...st.map((s) => s.alpha_deg));

  const yDt = (v) => padT + ph * (1 - clamp(v / maxDt, 0, 1));
  const yDeg = (v) => padT + ph * (1 - (v - minDeg) / Math.max(maxDeg - minDeg, 1));

  // Horizontal grid + Left/Right Axis ticks
  ctx.font = '10px ui-monospace, monospace';
  for (let i = 0; i <= 4; i++) {
    const gy = padT + (ph * i) / 4;
    ctx.strokeStyle = 'rgba(148,179,219,0.09)';
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(w - padR, gy);
    ctx.stroke();

    const dtVal = maxDt * (1 - i / 4);
    ctx.fillStyle = '#61c5ff';
    ctx.textAlign = 'right';
    ctx.fillText(dtVal.toFixed(0), padL - 6, gy + 3);

    const degVal = maxDeg - (maxDeg - minDeg) * (i / 4);
    ctx.fillStyle = '#f4ac63';
    ctx.textAlign = 'left';
    ctx.fillText(`${degVal.toFixed(0)}°`, w - padR + 6, gy + 3);
  }

  // X-axis ticks (r/R)
  ctx.fillStyle = '#667b99';
  ctx.textAlign = 'center';
  for (let i = 0; i <= 4; i++) {
    const xi = lerp(xMin, xMax, i / 4);
    ctx.fillText(`${Math.round(xi * 100)}% R`, xOf(xi), h - 8);
  }

  // Axis headers
  ctx.textAlign = 'left';
  ctx.fillStyle = '#61c5ff';
  ctx.fillText('dT/dr (N/m)', padL, 14);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#f4ac63';
  ctx.fillText('Pitch β / AoA α (°)', w - padR, 14);

  // Stall line at alpha = 11.5 deg
  const stallY = yDeg(11.5);
  ctx.strokeStyle = 'rgba(255, 123, 130, 0.48)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(padL, stallY);
  ctx.lineTo(w - padR, stallY);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#ff7b82';
  ctx.textAlign = 'right';
  ctx.fillText('Stall ~11.5°', w - padR - 4, stallY - 4);

  // dT/dr filled area + curve
  ctx.beginPath();
  st.forEach((s, i) => {
    const x = xOf(s.r_norm), y = yDt(s.dt_dr_n_per_m);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(xOf(st[st.length - 1].r_norm), padT + ph);
  ctx.lineTo(xOf(st[0].r_norm), padT + ph);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, padT, 0, padT + ph);
  grad.addColorStop(0, 'rgba(97,197,255,0.34)');
  grad.addColorStop(1, 'rgba(97,197,255,0.02)');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  st.forEach((s, i) => {
    const x = xOf(s.r_norm), y = yDt(s.dt_dr_n_per_m);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#61c5ff';
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Pitch angle beta(r)
  ctx.beginPath();
  st.forEach((s, i) => {
    const x = xOf(s.r_norm), y = yDeg(s.pitch_deg);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#f4ac63';
  ctx.lineWidth = 1.9;
  ctx.stroke();

  // Angle of attack alpha(r)
  ctx.beginPath();
  st.forEach((s, i) => {
    const x = xOf(s.r_norm), y = yDeg(s.alpha_deg);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#ff846a';
  ctx.lineWidth = 2.0;
  ctx.stroke();

  setLegend([
    { color: '#61c5ff', label: 'Thrust Loading dT/dr (N/m)' },
    { color: '#f4ac63', label: 'Blade Pitch β (°)' },
    { color: '#ff846a', label: 'Local AoA α (°)' },
    { color: '#ff7b82', label: 'Stall Limit (11.5°)' },
  ]);
}

function drawRpmChart(ctx, w, h, r) {
  const pts = r.rpm_curve;
  if (!pts || !pts.length) return;

  const padL = 48, padR = 46, padT = 22, padB = 28;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const rMin = pts[0].rpm;
  const rMax = pts[pts.length - 1].rpm;
  const xOf = (rpm) => padL + ((rpm - rMin) / Math.max(rMax - rMin, 1)) * pw;

  const maxThrust = Math.max(100, ...pts.map((p) => p.thrust_g)) * 1.12;
  const maxPower = Math.max(20, ...pts.map((p) => p.power_w)) * 1.12;
  const maxEff = Math.max(4, ...pts.map((p) => p.efficiency_g_per_w)) * 1.15;
  const minSpl = 45, maxSpl = 105;

  const yT = (v) => padT + ph * (1 - clamp(v / maxThrust, 0, 1));
  const yP = (v) => padT + ph * (1 - clamp(v / maxPower, 0, 1));
  const yE = (v) => padT + ph * (1 - clamp(v / maxEff, 0, 1));
  const yS = (v) => padT + ph * (1 - clamp((v - minSpl) / (maxSpl - minSpl), 0, 1));

  // Grid & Axes
  ctx.font = '10px ui-monospace, monospace';
  for (let i = 0; i <= 4; i++) {
    const gy = padT + (ph * i) / 4;
    ctx.strokeStyle = 'rgba(148,179,219,0.09)';
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(w - padR, gy);
    ctx.stroke();

    ctx.fillStyle = '#ff846a';
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(maxThrust * (1 - i / 4))}g`, padL - 6, gy + 3);

    ctx.fillStyle = '#61c5ff';
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(maxSpl - (maxSpl - minSpl) * (i / 4))}dB`, w - padR + 6, gy + 3);
  }

  ctx.fillStyle = '#667b99';
  ctx.textAlign = 'center';
  for (let i = 0; i < pts.length; i += 2) {
    ctx.fillText(`${(pts[i].rpm / 1000).toFixed(1)}k`, xOf(pts[i].rpm), h - 8);
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = '#ff846a';
  ctx.fillText('Thrust (g)', padL, 14);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#61c5ff';
  ctx.fillText('SPL (dBA)', w - padR, 14);

  function plotSeries(getter, yFn, color, width = 2) {
    ctx.beginPath();
    pts.forEach((pt, i) => {
      const x = xOf(pt.rpm), y = yFn(getter(pt));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  plotSeries((p) => p.power_w, yP, '#f4ac63', 1.8);
  plotSeries((p) => p.efficiency_g_per_w, yE, '#7fe7b6', 1.8);
  plotSeries((p) => p.spl_dba, yS, '#61c5ff', 2.0);
  plotSeries((p) => p.thrust_g, yT, '#ff846a', 2.3);

  // Active Operating RPM vertical marker
  const opX = xOf(state.params.rpm);
  ctx.strokeStyle = 'rgba(235,242,255,0.42)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(opX, padT);
  ctx.lineTo(opX, padT + ph);
  ctx.stroke();
  ctx.setLineDash([]);

  // Highlight dots at active operating RPM
  [
    { y: yT(r.thrust_g), c: '#ff846a' },
    { y: yS(r.spl_total_dba), c: '#61c5ff' },
    { y: yE(r.efficiency_g_per_w), c: '#7fe7b6' },
  ].forEach((dot) => {
    ctx.beginPath();
    ctx.arc(opX, dot.y, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = dot.c;
    ctx.fill();
    ctx.strokeStyle = '#090d16';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  });

  setLegend([
    { color: '#ff846a', label: 'Thrust (g)' },
    { color: '#61c5ff', label: 'Noise (dBA)' },
    { color: '#7fe7b6', label: 'Efficiency (g/W)' },
    { color: '#f4ac63', label: 'Shaft Power (W)' },
  ]);
}

// ---------------------------------------------------------------------------
// 9. Export Handlers (Binary STL from Blood WASM + Spec JSON)
// ---------------------------------------------------------------------------
function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function propFileSlug() {
  const p = state.params;
  const dir = p.cw ? 'CW' : 'CCW';
  return `blood_prop_${p.diameter_in.toFixed(1)}x${p.pitch_in.toFixed(1)}_${p.blades}B_${dir}`;
}

function handleExportStl() {
  if (!state.ready) return;
  try {
    const t0 = performance.now();
    const stlBytes = engine.generateStl(state.params);
    const ms = performance.now() - t0;
    const tris = new DataView(stlBytes.buffer, stlBytes.byteOffset, stlBytes.byteLength).getUint32(80, true);
    const filename = `${propFileSlug()}_mm.stl`;
    triggerDownload(new Blob([stlBytes], { type: 'application/octet-stream' }), filename);
    showToast(`Exported ${filename} (${tris} tris, ${(stlBytes.length / 1024).toFixed(1)} KB in ${ms.toFixed(1)} ms)`);
    window.__lastStlExport = { filename, bytes: stlBytes.length, tris, valid: stlBytes.length === 84 + tris * 50 };
  } catch (err) {
    console.error('STL export error:', err);
    showToast(`STL error: ${err.message}`);
  }
}

function handleExportJson() {
  const payload = {
    generator: 'Blood Prop Studio (Blood v0.0.23 WebAssembly)',
    params: state.params,
    goal: state.goal,
    analysis: state.report,
  };
  const filename = `${propFileSlug()}.json`;
  triggerDownload(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), filename);
  showToast(`Exported ${filename}`);
}

// ---------------------------------------------------------------------------
// 10. Wire UI Event Listeners & Keyboard Shortcuts
// ---------------------------------------------------------------------------
function bindEvents() {
  const rangeBindings = [
    ['p-diameter', 'diameter_in'],
    ['p-pitch', 'pitch_in'],
    ['p-hub', 'hub_ratio'],
    ['p-bore', 'bore_mm'],
    ['p-chord', 'chord_scale'],
    ['p-root-chord', 'root_chord_ratio'],
    ['p-tip-chord', 'tip_chord_ratio'],
    ['p-washout', 'washout_deg'],
    ['p-sweep', 'sweep_deg'],
    ['p-rake', 'rake_deg'],
    ['p-camber', 'camber_pct'],
    ['p-thick', 'thickness_pct'],
    ['p-rpm', 'rpm'],
    ['p-airspeed', 'airspeed_ms'],
    ['p-altitude', 'altitude_m'],
  ];

  for (const [id, key] of rangeBindings) {
    $(id).addEventListener('input', (e) => {
      state.params[key] = Number(e.target.value);
      state.activeDronePreset = '';
      syncControlsFromState();
      scheduleAnalyze();
    });
  }

  $('p-material').addEventListener('change', (e) => {
    state.params.material_id = Number(e.target.value);
    syncControlsFromState();
    scheduleAnalyze();
  });

  document.querySelectorAll('#blades-group .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.params.blades = Number(btn.dataset.blades);
      state.activeDronePreset = '';
      syncControlsFromState();
      scheduleAnalyze();
    });
  });

  document.querySelectorAll('#cw-group .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.params.cw = btn.dataset.cw === 'true';
      syncControlsFromState();
      scheduleAnalyze();
    });
  });

  // Drone presets
  document.querySelectorAll('#drone-presets .drone-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.drone;
      const preset = DRONE_PRESETS[key];
      if (!preset) return;
      state.params = { ...preset.params };
      state.goal.min_thrust_g = preset.min_thrust_g;
      state.activeDronePreset = key;
      state.lastOpt = null;
      state.showGhost = false;
      $('opt-result').classList.remove('visible');
      syncControlsFromState();
      runAnalyzeNow();
      showToast(`Loaded ${btn.textContent} preset`);
    });
  });

  // Goal presets
  document.querySelectorAll('#goal-presets .preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.goal;
      const preset = GOAL_PRESETS[key];
      if (!preset) return;
      Object.assign(state.goal, preset);
      state.activeGoalPreset = key;
      syncControlsFromState();
      saveState();
    });
  });

  // Goal weight sliders
  [
    ['g-quiet', 'w_quiet'],
    ['g-lift', 'w_lift'],
    ['g-speed', 'w_speed'],
    ['g-eff', 'w_efficiency'],
  ].forEach(([id, key]) => {
    $(id).addEventListener('input', (e) => {
      state.goal[key] = Number(e.target.value) / 100;
      state.activeGoalPreset = '';
      syncControlsFromState();
      saveState();
    });
  });

  // Constraints & Locks
  $('lock-dia').addEventListener('change', (e) => { state.goal.lock_diameter = e.target.checked; saveState(); });
  $('lock-blades').addEventListener('change', (e) => { state.goal.lock_blades = e.target.checked; saveState(); });
  $('lock-rpm').addEventListener('change', (e) => { state.goal.lock_rpm = e.target.checked; saveState(); });
  $('c-min-thrust').addEventListener('change', (e) => { state.goal.min_thrust_g = clamp(Number(e.target.value) || 100, 50, 6000); saveState(); });
  $('c-max-mach').addEventListener('change', (e) => { state.goal.max_tip_mach = clamp(Number(e.target.value) || 0.72, 0.30, 0.88); saveState(); });
  $('c-min-sf').addEventListener('change', (e) => { state.goal.min_safety_factor = clamp(Number(e.target.value) || 1.8, 1.1, 8.0); saveState(); });

  // Parameter tabs
  document.querySelectorAll('.param-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.param-tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.param-pane').forEach((pane) => {
        pane.classList.toggle('active', pane.id === `pane-${tab.dataset.pane}`);
      });
    });
  });

  // Chart tabs
  document.querySelectorAll('.chart-tabs .tab-btn').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.activeChart = tab.dataset.chart;
      document.querySelectorAll('.chart-tabs .tab-btn').forEach((t) => t.classList.toggle('active', t === tab));
      renderChart();
    });
  });

  // Viewport action chips
  $('btn-spin').addEventListener('click', () => {
    state.spin = !state.spin;
    syncControlsFromState();
    updateSpinLoop();
  });

  $('btn-heatmap').addEventListener('click', () => {
    state.showHeatmap = !state.showHeatmap;
    syncControlsFromState();
    render3D();
  });

  $('btn-ghost').addEventListener('click', () => {
    if (!state.lastOpt) return;
    state.showGhost = !state.showGhost;
    syncControlsFromState();
    render3D();
  });

  $('btn-cam-reset').addEventListener('click', resetCamera);

  // Optimizer & Topbar actions
  $('btn-optimize').addEventListener('click', runAutoOptimize);
  $('btn-revert').addEventListener('click', () => {
    if (!state.lastOpt) return;
    state.params = { ...state.lastOpt.beforeParams };
    state.lastOpt = null;
    state.showGhost = false;
    $('opt-result').classList.remove('visible');
    syncControlsFromState();
    runAnalyzeNow();
    showToast('Reverted to pre-optimization design');
  });

  $('btn-export-stl').addEventListener('click', handleExportStl);
  $('btn-export-json').addEventListener('click', handleExportJson);
  $('btn-reset').addEventListener('click', () => {
    state.params = { ...DEFAULT_PARAMS };
    state.goal = { ...DEFAULT_GOAL };
    state.activeGoalPreset = 'quiet';
    state.activeDronePreset = 'freestyle5';
    state.lastOpt = null;
    state.showGhost = false;
    $('opt-result').classList.remove('visible');
    syncControlsFromState();
    runAnalyzeNow();
    showToast('Reset to 5.1×4.3×3 baseline');
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === 'Space') {
      e.preventDefault();
      state.spin = !state.spin;
      syncControlsFromState();
      updateSpinLoop();
    } else if (e.key === 'h' || e.key === 'H') {
      state.showHeatmap = !state.showHeatmap;
      syncControlsFromState();
      render3D();
    } else if (e.key === 'g' || e.key === 'G') {
      if (state.lastOpt) {
        state.showGhost = !state.showGhost;
        syncControlsFromState();
        render3D();
      }
    } else if (e.key === 'r' || e.key === 'R') {
      resetCamera();
    } else if (e.key === 'o' || e.key === 'O') {
      runAutoOptimize();
    }
  });

  // Responsive canvas resize
  const ro = new ResizeObserver(() => {
    render3D();
    renderChart();
  });
  ro.observe($('vp-wrap'));
  ro.observe(chartCanvas);

  // Offline/Online indicator
  const syncOnline = () => {
    $('offline-badge').style.display = navigator.onLine ? 'none' : 'inline';
  };
  window.addEventListener('online', syncOnline);
  window.addEventListener('offline', syncOnline);
  syncOnline();
}

// ---------------------------------------------------------------------------
// 11. Boot & Service Worker Registration
// ---------------------------------------------------------------------------
async function boot() {
  loadSavedState();
  bindEvents();
  initViewportInteraction();
  syncControlsFromState();

  // Register offline-first Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('SW registration skipped:', err.message);
    });
  }

  try {
    const t0 = performance.now();
    await engine.init('./prop_engine.wasm');
    const loadMs = performance.now() - t0;
    state.ready = true;
    const pill = $('engine-pill');
    pill.classList.remove('loading');
    $('engine-status').textContent = `Blood v0.0.23 WASM (${(engine.wasmSizeBytes / 1024).toFixed(0)} KB · ${loadMs.toFixed(0)} ms)`;
    runAnalyzeNow();
    updateSpinLoop();
    // Expose debug handle for automated E2E verification
    window.__bloodPropStudio = { state, engine, runAnalyzeNow, runAutoOptimize, handleExportStl };
  } catch (err) {
    console.error('Failed to load Blood WASM:', err);
    const pill = $('engine-pill');
    pill.classList.remove('loading');
    pill.classList.add('error');
    $('engine-status').textContent = 'WASM Load Error';
    showToast(`Failed to load prop_engine.wasm: ${err.message}`);
  }
}

boot();
