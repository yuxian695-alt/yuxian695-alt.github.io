// 本机翻译：用 WebGPU 在 iPad 上跑一个小语言模型（WebLLM）。模型第一次用时下载一次，以后从本机读。
import * as webllm from '../vendor/web-llm/web-llm.js';
import { cleanTranslation, letterCount, termsIn } from './text.js';
import { watchGPU } from './gpu-watch.js';

/** 模型被系统卸掉了（显卡被收回）。 */
export const isModelGone = (e) => /ModelNotLoaded|DeviceLost|Device was lost|not loaded|already been disposed|disposed/i.test(String((e && (e.name + ' ' + e.message)) || e));

// 可选的模型。mb 是下载大小。括号里是在 GitHub 的苹果电脑（Chrome）上实测：24 句课堂讲话的 chrF（越高越准）和每句用时。
// context：带上文接着算（Qwen3-4B 带上文快了将近一半、准确度不变；Qwen3.5-4B 带上文反而不准，所以不带）。
export const MODELS = [
  { key: 'best', label: '推荐', base: 'Qwen3-4B', think: true, context: true, mb: 2260, desc: '准确，速度也够（实测 chrF 47.5，每句约 1.7 秒）' },
  { key: 'max', label: '最准', base: 'Qwen3.5-4B', think: true, context: false, mb: 2370, desc: '最准，但每句要 4 秒左右，老师说得快时会排队（chrF 53.9）' },
  { key: 'std', label: '更快', base: 'Qwen3.5-2B', think: true, context: true, mb: 1060, desc: '下载小一半、每句更快，但错得多一些（chrF 38.2，每句约 1.5 秒）' },
  { key: 'small', label: '省内存', base: 'Qwen2.5-1.5B-Instruct', think: false, context: true, mb: 870, desc: '最小，前面几个打不开时用（chrF 38.4）' },
]

export const SYSTEM =
  '你是大学课堂的韩语→简体中文同声传译。把老师说的这句韩语翻译成自然、准确的简体中文。' +
  '只输出译文，不要解释，不要加引号或拼音。';

// 给模型看 3 个例子（不在测试句里），在电脑上测下来能译得更准一些
const SHOTS = [
  ['자, 그럼 출석 부르고 시작하겠습니다.', '好，那我先点名，然后开始上课。'],
  ['가격탄력성이 1보다 크면 탄력적이라고 합니다', '价格弹性大于1时，就叫作富有弹性。'],
  ['이거 시험에 나오니까 잘 적어 두세요', '这个考试会考，大家好好记下来。'],
];

// 测试用的开关：?shots=0 不给例句；?ctx=0 不带上文
const URLP = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
export const USE_SHOTS = URLP.get('shots') !== '0';
export const USE_CONTEXT = URLP.has('ctx') ? URLP.get('ctx') !== '0' : true;

/** 发给模型的这句话。术语提示放在句子后面（放在系统提示里会让每句的开头都不一样，没法接着上文算）。 */
export function userContent(ko, hitTerms = []) {
  if (!hitTerms.length) return ko;
  return ko + '\n（术语：' + hitTerms.map((t) => `${t.source}＝${t.target}`).join('；') + '）';
}

/** history：前面几句 [{user, out}]，让模型知道上文；也让它接着上次算到的地方算，不用每句从头读一遍。 */
export function buildMessages(content, history = []) {
  const messages = [{ role: 'system', content: SYSTEM }];
  if (USE_SHOTS) for (const [k, z] of SHOTS) messages.push({ role: 'user', content: k }, { role: 'assistant', content: z });
  for (const h of history) messages.push({ role: 'user', content: h.user }, { role: 'assistant', content: h.out });
  messages.push({ role: 'user', content });
  return messages;
}

export function modelIdFor(m, f16) {
  return `${m.base}-${f16 ? 'q4f16_1' : 'q4f32_1'}-MLC`;
}

/** 看看这台设备能不能跑：有没有 WebGPU、支不支持 16 位小数（更省内存）。 */
export async function probeGPU() {
  if (!('gpu' in navigator)) return { ok: false, why: 'no-webgpu' };
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { ok: false, why: 'no-adapter' };
    let info = {};
    try { info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : {}); } catch {}
    return {
      ok: true,
      f16: adapter.features.has('shader-f16'),
      maxBuffer: adapter.limits.maxBufferSize,
      gpu: [info.vendor, info.architecture, info.description].filter(Boolean).join(' '),
    };
  } catch (e) {
    return { ok: false, why: String(e) };
  }
}

/** 后台线程里能不能用显卡（Safari 有的版本不行）。 */
function workerHasWebGPU() {
  return new Promise((resolve) => {
    let w;
    try {
      const url = URL.createObjectURL(new Blob(['postMessage(!!(self.navigator && self.navigator.gpu))'], { type: 'text/javascript' }));
      w = new Worker(url);
      const done = (v) => { clearTimeout(timer); try { w.terminate(); } catch {} resolve(v); };
      const timer = setTimeout(() => done(false), 3000);
      w.onmessage = (e) => done(!!e.data);
      w.onerror = () => done(false);
    } catch {
      resolve(false);
    }
  });
}

export class Translator {
  constructor() {
    this.engine = null;
    this.model = null;
    this.modelId = null;
    this.ready = false;
    this.inWorker = false;
    this.history = [];
  }

  appConfig() {
    // 模型的显卡程序用本站放好的那份（models/lib/），不去 raw.githubusercontent.com（国内常打不开）
    const ours = new Set(MODELS.flatMap((m) => ['q4f16_1', 'q4f32_1'].map((q) => m.base + '-' + q + '-MLC')));
    const model_list = webllm.prebuiltAppConfig.model_list.map((r) => {
      if (!ours.has(r.model_id)) return r;
      const file = r.model_lib.split('/').pop();
      return { ...r, model_lib: new URL('../models/lib/' + file, import.meta.url).href };
    });
    return { ...webllm.prebuiltAppConfig, model_list };
  }

  async isDownloaded(model, f16) {
    try { return await webllm.hasModelInCache(modelIdFor(model, f16), this.appConfig()); } catch { return false; }
  }

  async deleteDownloaded(model, f16) {
    await webllm.deleteModelAllInfoInCache(modelIdFor(model, f16), this.appConfig());
  }

  /** 加载模型。onProgress({progress: 0..1, text})。 */
  /** 显卡被收回时调用 onGpuEvent({type:'lost'|'error', reason, message})。 */
  _gpuEvent(info) {
    if (info.type === 'lost') this.ready = false;
    this.lastGpuEvent = info;
    this.onGpuEvent?.(info);
  }

  async load(model, f16, onProgress) {
    await this.unload();
    const id = modelIdFor(model, f16);
    watchGPU((info) => this._gpuEvent(info)); // 在页面里跑时
    const cfg = {
      appConfig: this.appConfig(),
      initProgressCallback: (r) => {
        if (typeof r?.text === 'string' && r.text.startsWith('__gpu__')) { this._gpuEvent(JSON.parse(r.text.slice(7))); return; }
        onProgress?.(r);
      },
    };
    // Safari 有的版本后台线程里没有 WebGPU：那就在页面里跑
    const forceMain = new URLSearchParams(location.search).has('noworker');
    this.engine = null;
    if (!forceMain && (await workerHasWebGPU())) {
      const worker = new Worker(new URL('./mt-worker.js', import.meta.url), { type: 'module' });
      try {
        this.engine = await webllm.CreateWebWorkerMLCEngine(worker, id, cfg);
        this.inWorker = true;
      } catch (e) {
        worker.terminate();
        // 后台线程里显卡用不了：换到页面里跑；下载断了之类的错误照常报出去
        if (!/webgpu|adapter|gpu|worker/i.test(String(e && (e.message || e)))) throw e;
        console.warn('worker WebGPU failed, using main thread', e);
      }
    }
    if (!this.engine) {
      this.engine = await webllm.CreateMLCEngine(id, cfg);
      this.inWorker = false;
    }
    this.model = model;
    this.modelId = id;
    this.history = [];
    this.ready = true;
  }

  async unload() {
    this.ready = false;
    if (this.engine) { try { await this.engine.unload(); } catch {} }
    this.engine = null;
  }

  interrupt() {
    try { this.engine?.interruptGenerate(); } catch {}
  }

  /** 翻译一句。onPartial(已经出来的那部分译文)。返回 {zh, ms}。 */
  /** 上文清空（比如换了一节课）。 */
  resetContext() {
    this.history = [];
  }

  /**
   * 翻译一句。onPartial(已经出来的那部分译文)。返回 {zh, ms, firstMs}。
   * context：把这句记进上文（定下来的句子用；“正在说”的预览不用）。
   */
  async translate(ko, { terms = [], onPartial, context = false } = {}) {
    if (!this.ready) throw new Error('模型还没加载好');
    const useCtx = context && USE_CONTEXT && this.model.context !== false;
    const content = userContent(ko, termsIn(ko, terms));
    const history = useCtx ? this.history : [];
    // 不带上文的这一次会把模型那边的上文冲掉：下次从短的开头算，比从头读一长串上文快
    if (!useCtx) this.history = [];
    const req = {
      messages: buildMessages(content, history),
      stream: true,
      temperature: 0,
      top_p: 0.01,
      max_tokens: Math.min(300, 24 + letterCount(ko) * 2),
    };
    if (this.model.think) req.extra_body = { enable_thinking: false };
    const t0 = performance.now();
    let first = 0;
    let text = '';
    let finish = null;
    let cut = false;
    try {
      const stream = await this.engine.chat.completions.create(req);
      for await (const chunk of stream) {
        const c = chunk.choices?.[0];
        if (c?.finish_reason) finish = c.finish_reason;
        const d = c?.delta?.content || '';
        if (!d) continue;
        if (!first) first = performance.now() - t0;
        text += d;
        // 译文只要一行：正文里出现换行就停，省时间（Qwen3 开头那段空的 <think></think> 不算）
        const visible = text.replace(/<think>[\s\S]*?<\/think>/g, '');
        if (!/<think>/.test(visible) && visible.trim().includes('\n')) { cut = true; this.interrupt(); break; }
        onPartial?.(cleanTranslation(text));
      }
    } finally {
      if (useCtx) {
        // 正常说完才能接着算；被打断的话，模型那边的上文已经对不上了，下次从头来（上文也清空，免得从头读太长）
        if (!cut && finish === 'stop') {
          this.history = [...history, { user: content, out: text }];
          if (this.history.length >= 16) this.history = [];
        } else {
          this.history = [];
        }
      }
    }
    return { zh: cleanTranslation(text), ms: Math.round(performance.now() - t0), firstMs: Math.round(first), finish };
  }
}

/**
 * 翻译排队：定下来的句子优先；“正在说”的预览只在空闲时翻，有新句子来就让路。
 */
export class TranslateQueue {
  constructor(translator, { getTerms } = {}) {
    this.tr = translator;
    this.getTerms = getTerms || (() => []);
    this.finals = [];
    this.preview = null;
    this.running = null;
  }

  /** job: { ko, onPartial(zh), onDone({zh, ms}), onError(e) } */
  addFinal(job) {
    this.finals.push(job);
    if (this.running && this.running.preview) this.tr.interrupt();
    this.pump();
  }

  setPreview(job) {
    this.preview = job;
    this.pump();
  }

  clearPreview() {
    this.preview = null;
  }

  get pending() {
    return this.finals.length + (this.running && !this.running.preview ? 1 : 0);
  }

  async pump() {
    if (this.running || !this.tr.ready) return;
    let job = this.finals.shift();
    if (!job && this.preview) { job = { ...this.preview, preview: true }; this.preview = null; }
    if (!job) return;
    this.running = job;
    try {
      const r = await this.tr.translate(job.ko, { terms: this.getTerms(), onPartial: job.onPartial, context: !job.preview });
      // 预览被新句子打断时，结果不要
      if (!(job.preview && this.finals.length)) job.onDone?.(r);
    } catch (e) {
      if (isModelGone(e)) {
        // 模型被系统卸掉了：这句放回队首，等重新载入后再翻
        this.tr.ready = false;
        if (!job.preview) this.finals.unshift(job);
        this.onModelGone?.(e);
      } else {
        job.onError?.(e);
      }
    } finally {
      this.running = null;
      setTimeout(() => this.pump(), 0);
    }
  }
}
