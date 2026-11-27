// 测速页：在这台设备上加载翻译模型，翻 24 句课堂讲话，看每句多快、译得准不准（chrF，越高越准）。
import { MODELS, Translator, probeGPU, modelIdFor } from './mt.js';
import { BENCH } from './demo.js';
import { median } from './text.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const log = (s) => { $('log').textContent += s + '\n'; };

/** chrF（和 sacrebleu 的算法一样：字符 1～6 元，β=2，不算空格）。 */
export function chrf(hyps, refs, order = 6, beta = 2) {
  const stats = Array.from({ length: order }, () => [0, 0, 0]);
  const grams = (s, n) => {
    const cs = Array.from(s.replace(/\s+/g, ''));
    const m = new Map();
    for (let i = 0; i + n <= cs.length; i++) { const g = cs.slice(i, i + n).join(''); m.set(g, (m.get(g) || 0) + 1); }
    return m;
  };
  hyps.forEach((h, k) => {
    for (let n = 1; n <= order; n++) {
      const hg = grams(h, n), rg = grams(refs[k], n);
      let match = 0, nh = 0, nr = 0;
      for (const [g, c] of hg) { nh += c; match += Math.min(c, rg.get(g) || 0); }
      for (const c of rg.values()) nr += c;
      stats[n - 1][0] += nh; stats[n - 1][1] += nr; stats[n - 1][2] += match;
    }
  });
  const f = beta * beta;
  let score = 0, eff = 0;
  for (const [nh, nr, m] of stats) {
    if (nh > 0 && nr > 0) eff++;
    const p = nh ? m / nh : 1e-16, r = nr ? m / nr : 1e-16;
    const d = f * p + r;
    score += d > 0 ? ((1 + f) * p * r) / d : 1e-16;
  }
  return eff ? (100 * score) / eff : 0;
}

async function run(key) {
  const model = MODELS.find((m) => m.key === key) || MODELS[0];
  const result = { key, model: model.base, ok: false };
  window.__bench = result;
  const gpu = await probeGPU();
  result.gpu = gpu;
  log(`显卡：${JSON.stringify(gpu)}`);
  if (!gpu.ok) { result.error = 'no webgpu'; document.title = 'DONE'; return; }
  const tr = new Translator();
  const t0 = performance.now();
  try {
    await tr.load(model, gpu.f16, (r) => { $('prog').textContent = `${Math.round((r.progress || 0) * 100)}% ${r.text || ''}`; });
  } catch (e) {
    result.error = String(e.stack || e);
    log('加载失败：' + result.error);
    document.title = 'DONE';
    return;
  }
  result.modelId = tr.modelId;
  result.inWorker = tr.inWorker;
  result.loadMs = Math.round(performance.now() - t0);
  log(`模型 ${tr.modelId} 加载 ${(result.loadMs / 1000).toFixed(1)} 秒（${tr.inWorker ? '后台线程' : '页面线程'}）`);
  await tr.translate('안녕하세요.'); // 预热（第一次要编译显卡程序，比较慢）
  const rows = [];
  const tbody = $('rows');
  for (const { ko, zh } of BENCH) {
    const r = await tr.translate(ko, { context: true });
    rows.push({ ko, ref: zh, out: r.zh, ms: r.ms, firstMs: r.firstMs, finish: r.finish });
    const tr_ = document.createElement('tr');
    tr_.innerHTML = '<td></td><td></td><td></td><td class="n"></td>';
    tr_.children[0].textContent = ko;
    tr_.children[1].textContent = r.zh;
    tr_.children[2].textContent = zh;
    tr_.children[3].textContent = (r.ms / 1000).toFixed(2);
    tbody.append(tr_);
  }
  result.rows = rows;
  result.chrf = chrf(rows.map((r) => r.out), rows.map((r) => r.ref));
  result.medianMs = median(rows.map((r) => r.ms));
  result.medianFirstMs = median(rows.map((r) => r.firstMs));
  result.flags = location.search;
  result.ok = true;
  $('summary').textContent = `${model.label}模型：chrF ${result.chrf.toFixed(1)}，每句中位数 ${(result.medianMs / 1000).toFixed(2)} 秒（第一个字 ${(result.medianFirstMs / 1000).toFixed(2)} 秒），加载 ${(result.loadMs / 1000).toFixed(1)} 秒`;
  await tr.unload();
  document.title = 'DONE';
}

const sel = $('model');
for (const m of MODELS) sel.append(Object.assign(document.createElement('option'), { value: m.key, textContent: `${m.label}（约 ${(m.mb / 1000).toFixed(1)} GB）` }));
sel.value = params.get('model') || 'best';
$('go').onclick = () => { $('go').disabled = true; run(sel.value); };
if (params.has('auto')) run(sel.value);
