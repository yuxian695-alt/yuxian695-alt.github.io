import * as T from './text.js';
import { Listener, FakeListener, speechSupported } from './stt.js';
import { MODELS, Translator, TranslateQueue, probeGPU, modelIdFor } from './mt.js';
import * as db from './db.js';
import { DEMO_SENTENCES } from './demo.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const AUTO = params.has('auto'); // 测试用：自动下载模型、自动开始

// ---------- 设置（存在这台设备上） ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const opts = {
  font: store.get('font', 24),
  showKo: store.get('showKo', true),
  preview: store.get('preview', false),
  model: params.get('model') || store.get('model', 'best'),
  course: store.get('course', ''),
};
const modelOf = (key) => MODELS.find((m) => m.key === key) || MODELS[0];

function applyDisplay() {
  document.documentElement.style.setProperty('--fs', opts.font + 'px');
  document.body.classList.toggle('hide-ko', !opts.showKo);
}

// ---------- 状态 ----------
let session = null; // { id, title, course, startedAt, endedAt, lines: [] }
let listening = false;
let gpu = null;
const translator = new Translator();
const queue = new TranslateQueue(translator, { getTerms: () => currentTerms() });
const committer = new T.SoftCommitter(1.0, 1.3);
let listener = null;
let wakeLock = null;
const t0 = performance.now();
const nowSec = () => (performance.now() - t0) / 1000;
const timings = [];
let lastFinal = { text: '', at: 0 };
let lastPreviewKo = '';

// ---------- 术语表（每门课一份） ----------
function termsKey(course) { return 'terms:' + (course || '').trim(); }
function currentTerms() { return T.parseTerms(store.get(termsKey(opts.course), '')); }

// ---------- 画面 ----------
const linesEl = $('lines');
let stickToBottom = true;

function nearBottom() {
  return linesEl.scrollHeight - linesEl.scrollTop - linesEl.clientHeight < 80;
}
linesEl.addEventListener('scroll', () => {
  stickToBottom = nearBottom();
  $('jump').hidden = stickToBottom;
});
$('jump').onclick = () => { linesEl.scrollTop = linesEl.scrollHeight; stickToBottom = true; $('jump').hidden = true; };
function follow() {
  if (stickToBottom) linesEl.scrollTop = linesEl.scrollHeight;
  else $('jump').hidden = false;
}

function lineEl(line, { onStar } = {}) {
  const el = document.createElement('div');
  el.className = 'line' + (line.star ? ' starred' : '');
  el.dataset.id = line.id;
  const time = document.createElement('time');
  time.textContent = T.clock(line.t);
  const text = document.createElement('div');
  const zh = document.createElement('div');
  zh.className = 'zh';
  const ko = document.createElement('div');
  ko.className = 'ko';
  ko.textContent = line.ko;
  text.append(zh, ko);
  const star = document.createElement('button');
  star.className = 'star';
  star.textContent = line.star ? '★' : '☆';
  star.setAttribute('aria-label', '加星');
  star.onclick = () => {
    line.star = !line.star;
    el.classList.toggle('starred', line.star);
    star.textContent = line.star ? '★' : '☆';
    onStar?.(line);
  };
  el.append(time, text, star);
  setZh(el, line);
  return el;
}

function setZh(el, line, partial) {
  const zh = el.querySelector('.zh');
  zh.classList.remove('pending', 'failed');
  if (line.zh) zh.textContent = line.zh;
  else if (line.err) { zh.textContent = '翻译失败：' + line.err; zh.classList.add('failed'); }
  else if (partial) { zh.textContent = partial; zh.classList.add('pending'); }
  else { zh.textContent = translator.ready ? '…' : gpu && !gpu.ok ? '（这台设备不能翻译）' : '（翻译模型还没准备好）'; zh.classList.add('pending'); }
}

function renderSession() {
  linesEl.querySelectorAll('.line').forEach((e) => e.remove());
  $('empty').hidden = !!(session && session.lines.length);
  if (session) for (const l of session.lines) linesEl.append(lineEl(l, { onStar: saveSoon }));
  linesEl.scrollTop = linesEl.scrollHeight;
}

function setStatus(text, kind) {
  $('statusText').textContent = text;
  $('statusDot').className = 'dot' + (kind ? ' ' + kind : '');
}

function setMtStatus(text, bad) {
  $('mtStatus').textContent = text;
  $('mtStatus').classList.toggle('bad', !!bad);
}

function refreshMtStatus() {
  if (!translator.ready) return;
  const last = timings.slice(-5).map((x) => x.ms);
  const med = T.median(last);
  const backlog = queue.pending;
  let s = `翻译（${modelOf(opts.model).label}）`;
  if (med) s += ` · 每句约 ${(med / 1000).toFixed(1)} 秒`;
  if (backlog > 1) s += ` · 排队 ${backlog - 1} 句`;
  setMtStatus(s);
}

// ---------- 保存 ----------
let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { if (session) db.saveSession(session).catch(() => {}); }, 800);
}

function newSession() {
  const d = new Date();
  const course = opts.course.trim();
  const date = `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  session = {
    id: 's' + d.getTime(),
    title: (course ? course + ' · ' : '') + date,
    course,
    startedAt: d.getTime(),
    endedAt: null,
    lines: [],
  };
  renderSession();
  saveSoon();
}

// ---------- 识别结果 → 句子 → 翻译 ----------
let lineSeq = 0;
function addLine(ko) {
  ko = T.clean(ko);
  if (!ko || T.isFiller(ko)) return;
  if (!session) newSession();
  const line = { id: 'l' + Date.now().toString(36) + (lineSeq++).toString(36), t: (Date.now() - session.startedAt) / 1000, ko, zh: '' };
  session.lines.push(line);
  $('empty').hidden = true;
  const el = lineEl(line, { onStar: saveSoon });
  linesEl.append(el);
  follow();
  saveSoon();
  queue.clearPreview();
  $('nowZh').textContent = '';
  lastPreviewKo = '';
  enqueue(line, el);
  refreshMtStatus();
}

function enqueue(line, el) {
  queue.addFinal({
    ko: line.ko,
    line,
    onPartial: (zh) => { setZh(el, line, zh); follow(); },
    onDone: (r) => {
      line.zh = r.zh || '（没有译文）';
      line.ms = r.ms;
      const wait = session ? (Date.now() - session.startedAt) / 1000 - line.t : 0;
      timings.push({ ko: line.ko, zh: r.zh, ms: r.ms, firstMs: r.firstMs, wait });
      setZh(el, line);
      follow();
      saveSoon();
      refreshMtStatus();
    },
    onError: (e) => { line.err = String(e.message || e).slice(0, 80); setZh(el, line); },
  });
  refreshMtStatus();
}

function showNow(rest) {
  $('nowKo').textContent = rest;
  if (!rest) { $('nowZh').textContent = ''; lastPreviewKo = ''; queue.clearPreview(); return; }
  if (!opts.preview || !translator.ready) return;
  if (T.letterCount(rest) < 6 || !T.worthRetranslating(lastPreviewKo, rest, 4)) return;
  if (queue.pending > 0) return; // 有句子在排队时不做预览
  lastPreviewKo = rest;
  queue.setPreview({
    ko: rest,
    onPartial: (zh) => { if ($('nowKo').textContent) $('nowZh').textContent = zh; },
    onDone: (r) => { if ($('nowKo').textContent) $('nowZh').textContent = r.zh; },
  });
}

function onInterim(text) {
  const { commit, rest } = committer.volatile(T.clean(text), nowSec());
  if (commit) addLine(commit);
  showNow(rest);
}

function onFinal(text) {
  const cleaned = T.clean(text);
  // Safari 偶尔会把同一段定稿发两次
  if (cleaned === lastFinal.text && nowSec() - lastFinal.at < 5) return;
  lastFinal = { text: cleaned, at: nowSec() };
  const rest = committer.final(cleaned);
  for (const s of T.splitSentences(rest)) addLine(s);
  showNow('');
}

setInterval(() => {
  if (!listening) return;
  const piece = committer.idle(nowSec());
  if (piece) { addLine(piece); showNow(''); }
  if (session) $('clock').textContent = T.clock((Date.now() - session.startedAt) / 1000);
}, 250);

// ---------- 开始 / 暂停 / 结束 ----------
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && !wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && listening) keepAwake();
});

function makeListener() {
  const handlers = {
    onInterim,
    onFinal,
    onState: (s) => {
      if (!listening) return;
      if (s === 'listening') setStatus('正在听', 'on');
      else if (s === 'restarting') setStatus('接着听…', 'on');
      else if (s === 'stopped') { listening = false; updateButtons(); setStatus('已暂停'); }
    },
    onError: (code, msg, fatal) => {
      setStatus(msg, fatal ? 'bad' : 'warn');
      if (fatal) { listening = false; updateButtons(); }
    },
  };
  if (DEMO) return new FakeListener({ ...handlers, sentences: DEMO_SENTENCES });
  return new Listener({ lang: 'ko-KR', ...handlers });
}

function updateButtons() {
  $('btnStart').textContent = listening ? '暂停' : session && session.lines.length ? '继续听' : '开始听课';
  $('btnStart').classList.toggle('primary', !listening);
  $('btnEnd').disabled = !session || !session.lines.length;
}

function start() {
  if (!DEMO && !speechSupported()) {
    setStatus('这个浏览器没有语音识别。请用 iPad 上的 Safari 打开这个网址。', 'bad');
    return;
  }
  if (!session) newSession();
  listener = listener || makeListener();
  listening = true;
  committer.reset();
  setStatus('正在打开麦克风…', 'on');
  listener.start();
  keepAwake();
  updateButtons();
}

function pause() {
  listening = false;
  listener?.stop();
  setStatus('已暂停');
  wakeLock?.release?.();
  updateButtons();
}

async function endSession() {
  if (listening) pause();
  if (session) {
    session.endedAt = Date.now();
    await db.saveSession(session).catch(() => {});
  }
  session = null;
  listener = null;
  renderSession();
  $('clock').textContent = '00:00';
  setStatus('这节课已保存到“记录”');
  updateButtons();
}

$('btnStart').onclick = () => (listening ? pause() : start());
$('btnEnd').onclick = () => { if (confirm('结束这节课？内容会保存在“记录”里。')) endSession(); };

// ---------- 课程名 ----------
const courseEl = $('course');
courseEl.value = opts.course;
courseEl.addEventListener('change', () => {
  opts.course = courseEl.value.trim();
  store.set('course', opts.course);
  if (session && !session.lines.length) { session.course = opts.course; }
});
async function fillCourseList() {
  const names = new Set(store.get('courses', []));
  $('courseList').replaceChildren(...[...names].map((n) => Object.assign(document.createElement('option'), { value: n })));
}
function rememberCourse(name) {
  if (!name) return;
  const list = store.get('courses', []).filter((n) => n !== name);
  list.unshift(name);
  store.set('courses', list.slice(0, 20));
  fillCourseList();
}
courseEl.addEventListener('change', () => rememberCourse(courseEl.value.trim()));

// ---------- 术语表 ----------
$('btnTerms').onclick = () => {
  $('termsCourse').textContent = opts.course ? '· ' + opts.course : '· 未填课程名';
  $('termsText').value = store.get(termsKey(opts.course), '');
  $('dlgTerms').showModal();
};
$('termsSave').onclick = () => { store.set(termsKey(opts.course), $('termsText').value); };

// ---------- 翻译模型 ----------
let loading = false;
const SMALLER = { max: 'best', best: 'std', std: 'small' };

// ---------- 模型被系统收回（多半是 iPad 内存紧张）：自动重新载入，第二次就建议换小模型 ----------
let lostTimes = [];
let lastLostAt = 0;
function onModelGone(info) {
  const now = Date.now();
  if (now - lastLostAt < 8000) return; // 同一次的几条消息只处理一次
  lastLostAt = now;
  lostTimes = [...lostTimes.filter((t) => now - t < 15 * 60e3), now];
  const detail = info && (info.reason || info.message) ? `${info.reason || ''} ${info.message || ''}`.trim() : '';
  if (lostTimes.length >= 2 && SMALLER[opts.model]) {
    const next = modelOf(SMALLER[opts.model]);
    $('setup').hidden = false;
    $('setupText').innerHTML = `<span class="err">翻译模型又被系统收回了，这台 iPad 的内存可能不够跑“${escapeHtml(modelOf(opts.model).label)}”模型。</span><br>建议换成“${escapeHtml(next.label)}”模型（${(next.mb / 1000).toFixed(1)} GB，第一次要下载）。没翻的句子换好后会自动补上。` + (detail ? `<br><span class="hint">${escapeHtml(detail.slice(0, 160))}</span>` : '');
    $('btnSmaller').hidden = false;
    $('btnSmaller').textContent = `换成“${next.label}”模型`;
    $('btnRetry').hidden = false;
    setMtStatus('翻译暂停：模型被系统收回', true);
    return;
  }
  setMtStatus('翻译模型被系统收回了，正在重新载入…', true);
  setTimeout(() => setupModel({ allowDownload: false }), 300);
}
translator.onGpuEvent = (info) => { if (info.type === 'lost') onModelGone(info); };
queue.onModelGone = (e) => onModelGone({ reason: 'gone', message: String((e && e.message) || e).slice(0, 120) });

async function setupModel({ allowDownload = false, fromBoot = false } = {}) {
  if (loading) return;
  const setup = $('setup');
  const text = $('setupText');
  const bar = $('setupBar');
  $('btnDownload').hidden = true;
  $('btnRetry').hidden = true;
  $('btnSmaller').hidden = true;
  setup.hidden = false;
  gpu = gpu || (await probeGPU());
  if (!gpu.ok) {
    text.innerHTML = '<span class="err">这台设备的浏览器不能在本机跑翻译模型（没有 WebGPU）。</span><br>请把 iPad 升级到 iPadOS 26 或更新，并用 Safari 打开。现在只能显示韩语。';
    setMtStatus('翻译不可用', true);
    return;
  }
  const model = modelOf(opts.model);
  const have = await translator.isDownloaded(model, gpu.f16);
  if (!have && !allowDownload) {
    text.innerHTML = `第一次用要先下载翻译模型（<b>${model.label}</b>，约 <b>${(model.mb / 1000).toFixed(1)} GB</b>）。只下载这一次，以后上课不用再下。建议连着 Wi‑Fi。<br><span class="hint">下载时别关这个页面。没下好也能先点“开始听课”看韩语。</span>`;
    $('btnDownload').hidden = false;
    setMtStatus('翻译模型未下载');
    return;
  }
  // 上次载入到一半页面就重新打开了：多半是 iPad 内存不够，Safari 把页面关掉了。别自动再试，免得一直崩。
  const last = store.get('loadingModel', null);
  if (fromBoot && have && last && last.key === model.key && last.cached && Date.now() - last.at < 7 * 86400e3) {
    text.innerHTML = `<span class="err">上次载入“${model.label}”模型时页面被关掉重开了，可能是 iPad 内存不够。</span><br>可以先关掉其他标签页和 App 再试一次，或者换一个小一点的模型。`;
    $('btnRetry').hidden = false;
    if (SMALLER[model.key]) { $('btnSmaller').hidden = false; $('btnSmaller').textContent = `换成“${modelOf(SMALLER[model.key]).label}”模型`; }
    setMtStatus('翻译模型没载入', true);
    return;
  }
  store.set('loadingModel', { key: model.key, cached: have, at: Date.now() });
  loading = true;
  bar.hidden = false;
  bar.firstElementChild.style.width = '0%';
  text.textContent = have ? '正在载入翻译模型…' : '正在下载翻译模型…';
  setMtStatus('翻译模型准备中');
  const started = performance.now();
  try {
    await translator.load(model, gpu.f16, (r) => {
      const p = Math.round((r.progress || 0) * 100);
      bar.firstElementChild.style.width = p + '%';
      const fetching = /fetch|下载|Fetching/i.test(r.text || '') && !have;
      text.textContent = (fetching ? `正在下载翻译模型 ${p}%` : `正在载入翻译模型 ${p}%`) + (fetching ? '（只下载这一次）' : '');
    });
    store.set('loadingModel', null);
    // 先翻一句热身：第一次要编译显卡程序，比较慢，别让老师的第一句等
    text.textContent = '翻译模型热身中…';
    try { await translator.translate('안녕하세요.'); } catch {}
    if (!translator.ready) {
      const g = translator.lastGpuEvent;
      throw new Error('Device was lost' + (g ? `（${g.reason} ${g.message}）` : ''));
    }
    setup.hidden = true;
    loadMs = Math.round(performance.now() - started);
    refreshMtStatus();
    // 之前没翻的句子（刷新过页面、或者模型还没好时说的）补上
    if (session) {
      linesEl.querySelectorAll('.line').forEach((el) => {
        const line = session.lines.find((l) => l.id === el.dataset.id);
        if (!line || line.zh) return;
        line.err = '';
        if (queue.finals.some((j) => j.line === line)) setZh(el, line);
        else enqueue(line, el);
      });
    }
    queue.pump();
  } catch (e) {
    console.error(e);
    const msg = String(e.message || e);
    let why = msg;
    if (/memory|OOM|Device was lost|lost/i.test(msg)) why = '内存不够。可以在“设置”里换“更快”的小模型，或者关掉其他标签页和 App 再试。';
    else if (/fetch|network|Failed to fetch|NetworkError/i.test(msg)) why = '下载断了（网络不稳）。点“再试一次”会接着下，已经下好的部分不用重下。';
    store.set('loadingModel', null);
    text.innerHTML = `<span class="err">翻译模型没能准备好：</span>${why}<br><span class="hint">${escapeHtml(msg.slice(0, 200))}</span>`;
    $('btnRetry').hidden = false;
    if (SMALLER[model.key]) { $('btnSmaller').hidden = false; $('btnSmaller').textContent = `换成“${modelOf(SMALLER[model.key]).label}”模型`; }
    setMtStatus('翻译模型出错', true);
    loadError = msg;
  } finally {
    loading = false;
    bar.hidden = true;
  }
}
let loadMs = 0;
let loadError = '';
$('btnDownload').onclick = () => { db.askPersist(); setupModel({ allowDownload: true }); };
$('btnRetry').onclick = () => { store.set('loadingModel', null); setupModel({ allowDownload: true }); };
$('btnSmaller').onclick = () => {
  const next = SMALLER[opts.model];
  if (!next) return;
  opts.model = next;
  store.set('model', next);
  store.set('loadingModel', null);
  lostTimes = [];
  setupModel({ allowDownload: true });
};

function escapeHtml(s) { return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- 设置 ----------
$('btnSettings').onclick = async () => {
  const box = $('modelChoices');
  box.replaceChildren();
  for (const m of MODELS) {
    const have = gpu?.ok ? await translator.isDownloaded(m, gpu.f16) : false;
    const lab = document.createElement('label');
    lab.className = 'choice';
    lab.innerHTML = `<input type="radio" name="model" value="${m.key}" ${m.key === opts.model ? 'checked' : ''}>
      <div><div><b>${m.label}</b> · 约 ${(m.mb / 1000).toFixed(1)} GB ${have ? '· 已下载' : ''}</div><div class="desc">${m.desc}</div></div>`;
    box.append(lab);
  }
  $('modelInfo').textContent = gpu?.ok ? `本机显卡：${gpu.gpu || 'Apple GPU'}${gpu.f16 ? '' : '（不支持 16 位，用 32 位版）'}` : '';
  $('optFont').value = opts.font;
  $('optFontVal').textContent = opts.font;
  $('optKo').checked = opts.showKo;
  $('optPreview').checked = opts.preview;
  const u = await db.usage();
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  $('storageInfo').textContent = u ? `已用 ${(u.usage / 1e9).toFixed(2)} GB（模型和记录）${persisted ? '，已设为不自动清理' : ''}。` : '';
  $('dlgSettings').showModal();
};
$('modelChoices').addEventListener('change', (e) => {
  if (e.target.name !== 'model') return;
  opts.model = e.target.value;
  store.set('model', opts.model);
  setupModel();
});
$('optFont').addEventListener('input', (e) => { opts.font = +e.target.value; $('optFontVal').textContent = opts.font; store.set('font', opts.font); applyDisplay(); });
$('optKo').addEventListener('change', (e) => { opts.showKo = e.target.checked; store.set('showKo', opts.showKo); applyDisplay(); });
$('optPreview').addEventListener('change', (e) => { opts.preview = e.target.checked; store.set('preview', opts.preview); if (!opts.preview) $('nowZh').textContent = ''; });
$('btnDeleteModel').onclick = async () => {
  if (!gpu?.ok) return;
  if (!confirm('删除这台 iPad 上下载的所有翻译模型？以后要用还得重新下载。')) return;
  await translator.unload();
  for (const m of MODELS) { try { await translator.deleteDownloaded(m, gpu.f16); } catch {} }
  $('dlgSettings').close();
  setupModel();
};

// ---------- 记录 ----------
$('btnRecords').onclick = showRecords;
$('recBack').onclick = () => { $('records').hidden = true; };
async function showRecords() {
  if (session) await db.saveSession(session).catch(() => {});
  const all = await db.listSessions();
  const list = $('recList');
  list.replaceChildren();
  if (!all.length) list.innerHTML = '<p class="empty">还没有记录。上完一节课后会出现在这里。</p>';
  for (const s of all) {
    const b = document.createElement('button');
    b.className = 'rec';
    const dur = s.endedAt ? (s.endedAt - s.startedAt) / 1000 : s.lines.length ? s.lines[s.lines.length - 1].t : 0;
    const stars = s.lines.filter((l) => l.star).length;
    b.innerHTML = `<div class="grow"><div class="t"></div><div class="m"></div></div><span>›</span>`;
    b.querySelector('.t').textContent = s.title + (session && s.id === session.id ? '（正在上）' : '');
    b.querySelector('.m').textContent = `${s.lines.length} 句 · ${T.clock(dur)}${stars ? ` · ⭐ ${stars}` : ''}`;
    b.onclick = () => showDetail(s);
    list.append(b);
  }
  $('records').hidden = false;
}

let detailSession = null;
function showDetail(s) {
  detailSession = s;
  $('detTitle').textContent = s.title;
  $('detSearch').value = '';
  $('detStar').checked = false;
  renderDetail();
  $('detail').hidden = false;
}
function renderDetail() {
  const s = detailSession;
  const q = $('detSearch').value.trim().toLowerCase();
  const onlyStar = $('detStar').checked;
  const box = $('detLines');
  box.replaceChildren();
  for (const l of s.lines) {
    if (onlyStar && !l.star) continue;
    if (q && !(l.ko.toLowerCase().includes(q) || (l.zh || '').toLowerCase().includes(q))) continue;
    const el = lineEl(l, { onStar: () => db.saveSession(s).catch(() => {}) });
    if (q) for (const sel of ['.zh', '.ko']) highlight(el.querySelector(sel), q);
    box.append(el);
  }
  if (!box.children.length) box.innerHTML = '<p class="empty">没有找到。</p>';
}
function highlight(node, q) {
  const t = node.textContent;
  const i = t.toLowerCase().indexOf(q);
  if (i < 0) return;
  node.replaceChildren(t.slice(0, i), Object.assign(document.createElement('mark'), { textContent: t.slice(i, i + q.length) }), t.slice(i + q.length));
}
$('detSearch').addEventListener('input', renderDetail);
$('detStar').addEventListener('change', renderDetail);
$('detBack').onclick = () => { $('detail').hidden = true; showRecords(); };
$('detDelete').onclick = async () => {
  if (!confirm(`删除“${detailSession.title}”？删了就找不回来了。`)) return;
  await db.deleteSession(detailSession.id);
  if (session && session.id === detailSession.id) { session = null; listener?.stop(); listening = false; renderSession(); updateButtons(); }
  $('detail').hidden = true;
  showRecords();
};
$('detExport').onclick = async () => {
  const md = T.toMarkdown(detailSession);
  const name = detailSession.title.replace(/[\\/:*?"<>|]/g, '-') + '.md';
  const file = new File([md], name, { type: 'text/markdown' });
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: detailSession.title }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};

// ---------- 启动 ----------
async function boot() {
  applyDisplay();
  fillCourseList();
  // 刷新页面不丢：3 小时内没结束的那节课接着用
  try {
    const all = await db.listSessions();
    const open = all.find((s) => !s.endedAt && Date.now() - s.startedAt < 3 * 3600 * 1000);
    if (open) { session = open; renderSession(); }
  } catch {}
  updateButtons();
  if ('serviceWorker' in navigator && !DEMO) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!DEMO && !speechSupported()) setStatus('这个浏览器没有语音识别，请用 iPad 的 Safari 打开', 'bad');
  await setupModel({ allowDownload: AUTO, fromBoot: true });
  if (AUTO && DEMO) start();
}

// 给自动测试看的：模拟“显卡被系统收回、模型被卸掉”
window.__simulateLost = async () => { try { await translator.engine.unload(); } catch {} translator._gpuEvent({ type: 'lost', reason: 'test', message: 'simulated' }); };
window.__state = () => ({
  ready: translator.ready, inWorker: translator.inWorker, modelId: translator.modelId, gpu, loadMs, loadError,
  listening, lines: session?.lines || [], timings,
});

boot();
