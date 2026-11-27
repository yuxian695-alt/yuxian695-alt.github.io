// 本机翻译：用 WebGPU 在 iPad 上跑一个小语言模型（WebLLM）。模型第一次用时下载一次，以后从本机读。
import * as webllm from '../vendor/web-llm/web-llm.js';
import { cleanTranslation, letterCount, termsIn } from './text.js';

// 可选的模型。mb 是大概的下载大小。chrf 是在 24 句课堂讲话上和参考译文的接近程度（越高越准，见 bench.html）。
export const MODELS = [
  { key: 'std', label: '标准', base: 'Qwen3.5-2B', think: true, mb: 1060, desc: '推荐：准确和速度比较平衡' },
  { key: 'best', label: '更准', base: 'Qwen3-4B', think: true, mb: 2260, desc: '最准，但下载更大、每句慢一些；iPad 内存紧时可能打不开' },
  { key: 'small', label: '省内存', base: 'Qwen2.5-1.5B-Instruct', think: false, mb: 870, desc: '最小，前两个打不开时用；准确度低一些' },
  { key: 'best35', label: '试验', base: 'Qwen3.5-4B', think: true, mb: 2500, desc: '试验中', hidden: true },
];

export const SYSTEM =
  '你是大学课堂的韩语→简体中文同声传译。把老师说的这句韩语翻译成自然、准确的简体中文。' +
  '只输出译文，不要解释，不要加引号或拼音。';

// 给模型看 3 个例子（不在测试句里），在电脑上测下来能译得更准一些
const SHOTS = [
  ['자, 그럼 출석 부르고 시작하겠습니다.', '好，那我先点名，然后开始上课。'],
  ['가격탄력성이 1보다 크면 탄력적이라고 합니다', '价格弹性大于1时，就叫作富有弹性。'],
  ['이거 시험에 나오니까 잘 적어 두세요', '这个考试会考，大家好好记下来。'],
];

export function buildMessages(ko, hitTerms = []) {
  let system = SYSTEM;
  if (hitTerms.length) system += '\n这些词必须用指定译名：' + hitTerms.map((t) => `${t.source}＝${t.target}`).join('；');
  const messages = [{ role: 'system', content: system }];
  for (const [k, z] of SHOTS) messages.push({ role: 'user', content: k }, { role: 'assistant', content: z });
  messages.push({ role: 'user', content: ko });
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
  }

  appConfig() {
    return { ...webllm.prebuiltAppConfig, model_list: webllm.prebuiltAppConfig.model_list };
  }

  async isDownloaded(model, f16) {
    try { return await webllm.hasModelInCache(modelIdFor(model, f16), this.appConfig()); } catch { return false; }
  }

  async deleteDownloaded(model, f16) {
    await webllm.deleteModelAllInfoInCache(modelIdFor(model, f16), this.appConfig());
  }

  /** 加载模型。onProgress({progress: 0..1, text})。 */
  async load(model, f16, onProgress) {
    await this.unload();
    const id = modelIdFor(model, f16);
    const cfg = { appConfig: this.appConfig(), initProgressCallback: (r) => onProgress?.(r) };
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
  async translate(ko, { terms = [], onPartial } = {}) {
    if (!this.ready) throw new Error('模型还没加载好');
    const req = {
      messages: buildMessages(ko, termsIn(ko, terms)),
      stream: true,
      temperature: 0,
      top_p: 0.01,
      max_tokens: Math.min(300, 24 + letterCount(ko) * 2),
    };
    if (this.model.think) req.extra_body = { enable_thinking: false };
    const t0 = performance.now();
    let first = 0;
    let text = '';
    const stream = await this.engine.chat.completions.create(req);
    for await (const chunk of stream) {
      const d = chunk.choices?.[0]?.delta?.content || '';
      if (!d) continue;
      if (!first) first = performance.now() - t0;
      text += d;
      // 译文只要一行：正文里出现换行就停，省时间（Qwen3 开头那段空的 <think></think> 不算）
      const visible = text.replace(/<think>[\s\S]*?<\/think>/g, '');
      if (!/<think>/.test(visible) && visible.trim().includes('\n')) { this.interrupt(); break; }
      onPartial?.(cleanTranslation(text));
    }
    return { zh: cleanTranslation(text), ms: Math.round(performance.now() - t0), firstMs: Math.round(first) };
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
      const r = await this.tr.translate(job.ko, { terms: this.getTerms(), onPartial: job.onPartial });
      // 预览被新句子打断时，结果不要
      if (!(job.preview && this.finals.length)) job.onDone?.(r);
    } catch (e) {
      job.onError?.(e);
    } finally {
      this.running = null;
      setTimeout(() => this.pump(), 0);
    }
  }
}
