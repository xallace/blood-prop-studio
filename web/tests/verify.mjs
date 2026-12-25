// Model & WebAssembly verification suite for Blood Prop Studio
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = path.join(HERE, '..', 'prop_engine.wasm');

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.error(`FAIL  ${name}${detail ? ': ' + detail : ''}`);
  }
}

const wasmBytes = fs.readFileSync(wasmPath);
const mod = new WebAssembly.Module(wasmBytes);
check('WASM module has zero host imports', WebAssembly.Module.imports(mod).length === 0);

const inst = new WebAssembly.Instance(mod, {});
const ex = inst.exports;
if (typeof ex.__wasm_call_ctors === 'function') ex.__wasm_call_ctors();

function callWasm(fn, payload, cap = 65536) {
  const inBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const inPtr = ex.blood_alloc(inBytes.length, 16) >>> 0;
  new Uint8Array(ex.memory.buffer, inPtr, inBytes.length).set(inBytes);
  let outCap = cap;
  let outPtr = ex.blood_alloc(outCap, 16) >>> 0;
  let n = fn(inPtr, inBytes.length, outPtr, outCap) >>> 0;
  if (n > outCap) {
    ex.blood_free(outPtr, outCap);
    outCap = n;
    outPtr = ex.blood_alloc(outCap, 16) >>> 0;
    n = fn(inPtr, inBytes.length, outPtr, outCap) >>> 0;
  }
  const out = Buffer.from(new Uint8Array(ex.memory.buffer, outPtr, n));
  ex.blood_free(inPtr, inBytes.length);
  ex.blood_free(outPtr, outCap);
  return out;
}

const base = {
  diameter_in: 5.1, blades: 3, pitch_in: 4.3, hub_ratio: 0.16,
  chord_scale: 1.0, root_chord_ratio: 0.88, tip_chord_ratio: 0.52,
  washout_deg: 2.0, sweep_deg: 6.0, rake_deg: 2.0, camber_pct: 3.5,
  thickness_pct: 9.0, rpm: 18500, airspeed_ms: 0.0, altitude_m: 0.0,
  material_id: 0, cw: false, bore_mm: 5.0,
};

const rep = JSON.parse(callWasm(ex.b_prop_analyze, base).toString('utf8'));
check('Baseline 5.1x4.3x3 thrust in physical range (450..1200 g)', rep.thrust_g > 450 && rep.thrust_g < 1200, `${rep.thrust_g}`);
check('Baseline SPL in anechoic range (65..88 dBA)', rep.spl_total_dba > 65 && rep.spl_total_dba < 88, `${rep.spl_total_dba}`);
check('Baseline root safety factor > 2.0', rep.safety_factor > 2.0, `${rep.safety_factor}`);
check('24 radial stations & 9 RPM curve points', rep.stations.length === 24 && rep.rpm_curve.length === 9);

const highRpm = JSON.parse(callWasm(ex.b_prop_analyze, { ...base, rpm: 24000 }).toString('utf8'));
check('Higher RPM monotonically raises thrust, power, and SPL',
  highRpm.thrust_g > rep.thrust_g && highRpm.power_w > rep.power_w && highRpm.spl_total_dba > rep.spl_total_dba);

const quietOpt = JSON.parse(callWasm(ex.b_prop_optimize, {
  params: base,
  goal: {
    w_quiet: 0.9, w_lift: 0.1, w_speed: 0.05, w_efficiency: 0.3,
    lock_diameter: true, lock_blades: false, lock_rpm: false,
    min_diameter_in: 4.9, max_diameter_in: 5.3,
    min_thrust_g: 550, max_tip_mach: 0.72, min_safety_factor: 1.8,
  },
}, 131072).toString('utf8'));
check('Quiet optimizer reduces SPL while preserving thrust floor',
  quietOpt.after.spl_total_dba < quietOpt.before.spl_total_dba - 1.0 && quietOpt.after.thrust_g >= 535,
  `${quietOpt.before.spl_total_dba.toFixed(1)} -> ${quietOpt.after.spl_total_dba.toFixed(1)} dBA, ${quietOpt.after.thrust_g.toFixed(0)} g`);

const speedOpt = JSON.parse(callWasm(ex.b_prop_optimize, {
  params: base,
  goal: {
    w_quiet: 0.0, w_lift: 0.15, w_speed: 1.0, w_efficiency: 0.05,
    lock_diameter: true, lock_blades: true, lock_rpm: false,
    min_diameter_in: 4.9, max_diameter_in: 5.3,
    min_thrust_g: 500, max_tip_mach: 0.85, min_safety_factor: 1.5,
  },
}, 131072).toString('utf8'));
check('Top Speed optimizer increases estimated max speed',
  speedOpt.after.est_max_speed_kmh > speedOpt.before.est_max_speed_kmh + 30);

const stl = callWasm(ex.b_prop_stl, base, 262144);
const tris = stl.readUInt32LE(80);
check('Binary STL header & triangle byte length exact',
  stl.length === 84 + tris * 50 && tris === 1632, `bytes=${stl.length}, tris=${tris}`);

console.log(`\nSummary: ${passed}/${passed + failed} checks passed.`);
if (failed > 0) process.exit(1);
