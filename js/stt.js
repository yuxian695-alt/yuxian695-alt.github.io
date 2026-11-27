// 听写：用 Safari 自带的语音识别（韩语）。识别由苹果完成，需要联网，免费。
// 它会时不时自己停下来（老师停顿、一分钟到了、网络抖了），这里自动接着听。

export const ERRORS = {
  'not-allowed': '没有麦克风权限。请点地址栏左边的“ᴀA” → 网站设置 → 麦克风 → 允许，然后再点“开始”。',
  'service-not-allowed': 'Safari 的语音识别被关掉了。请到 设置 → 通用 → 键盘，打开“启用听写”；再到 设置 → Siri，确认 Siri 可用（不用一直开着嘿 Siri）。',
  'audio-capture': '麦克风被别的 App 占用了。关掉正在录音或通话的 App 再试。',
  'network': '识别需要联网，刚才网断了，正在重连…',
  'language-not-supported': '这台 iPad 的 Safari 不支持韩语识别。请到 设置 → 通用 → 键盘 → 键盘，添加“韩语”键盘后再试。',
};

export function speechSupported() {
  return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export class Listener {
  /**
   * onInterim(text)：还在说的那句（会一直变）
   * onFinal(text)：识别引擎定稿的一段
   * onState('listening' | 'restarting' | 'stopped')
   * onError(code, message, fatal)
   */
  constructor({ lang = 'ko-KR', onInterim, onFinal, onState, onError }) {
    Object.assign(this, { lang, onInterim, onFinal, onState, onError });
    this.wanted = false;
    this.rec = null;
    this.lastInterim = '';
    this.failures = 0;
    this.timer = null;
    this.startedAt = 0;
  }

  start() {
    this.wanted = true;
    this.failures = 0;
    this._open();
  }

  stop() {
    this.wanted = false;
    clearTimeout(this.timer);
    this._flush();
    try { this.rec?.stop(); } catch {}
    this.rec = null;
    this.onState?.('stopped');
  }

  /** 识别停了以后，把最后那句没定稿的话也交出去。 */
  _flush() {
    if (this.lastInterim.trim()) this.onFinal?.(this.lastInterim);
    this.lastInterim = '';
    this.onInterim?.('');
  }

  _open() {
    if (!this.wanted) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new SR();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    this.rec = rec;
    let gotSomething = false;

    rec.onstart = () => {
      this.startedAt = performance.now();
      this.onState?.('listening');
    };
    rec.onresult = (e) => {
      if (this.rec !== rec) return;
      gotSomething = true;
      this.failures = 0;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0]?.transcript || '';
        if (r.isFinal) {
          this.lastInterim = '';
          if (text.trim()) this.onFinal?.(text);
        } else {
          interim += text;
        }
      }
      this.lastInterim = interim;
      this.onInterim?.(interim);
    };
    rec.onerror = (e) => {
      if (this.rec !== rec) return;
      const code = e.error || 'unknown';
      if (code === 'no-speech' || code === 'aborted') return; // 没人说话：自动接着听
      const fatal = code === 'not-allowed' || code === 'service-not-allowed' || code === 'language-not-supported';
      if (fatal) this.wanted = false;
      else this.failures++;
      this.onError?.(code, ERRORS[code] || `识别出错（${code}），正在重试…`, fatal);
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this._flush();
      if (!this.wanted) { this.onState?.('stopped'); return; }
      this.onState?.('restarting');
      // 连续失败就等久一点再试（最长 10 秒）
      const quick = gotSomething || performance.now() - this.startedAt > 3000;
      const delay = quick && this.failures === 0 ? 50 : Math.min(10000, 300 * 2 ** Math.min(this.failures, 5));
      this.timer = setTimeout(() => this._open(), delay);
    };
    try {
      rec.start();
    } catch (e) {
      this.failures++;
      this.timer = setTimeout(() => this._open(), 500);
    }
  }
}

/**
 * 模拟老师说话（测试用，?demo=1）：把句子一个字一个字地当成“正在说”发出来，句子之间停一下。
 */
export class FakeListener {
  constructor({ onInterim, onFinal, onState, sentences, charMs = 90, gapMs = 1600 }) {
    Object.assign(this, { onInterim, onFinal, onState, sentences, charMs, gapMs });
    this.wanted = false;
  }

  start() {
    this.wanted = true;
    this.onState?.('listening');
    this._run();
  }

  stop() {
    this.wanted = false;
    this.onState?.('stopped');
  }

  async _run() {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // 两句连着说、中间不停：考验“老师不停顿也能先切出一句”
    let buffer = '';
    for (let k = 0; k < this.sentences.length && this.wanted; k++) {
      const s = this.sentences[k];
      const chars = Array.from(s);
      for (let i = 1; i <= chars.length && this.wanted; i++) {
        this.onInterim?.((buffer ? buffer + ' ' : '') + chars.slice(0, i).join(''));
        await wait(this.charMs);
      }
      buffer = buffer ? buffer + ' ' + s : s;
      const runOn = k % 3 === 1; // 每三句里有一句接着下一句说
      if (!runOn) {
        await wait(this.gapMs);
        if (!this.wanted) break;
        this.onFinal?.(buffer);
        this.onInterim?.('');
        buffer = '';
      }
    }
    if (buffer && this.wanted) this.onFinal?.(buffer);
    this.wanted = false;
    this.onState?.('stopped');
  }
}
