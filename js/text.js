// 纯文本工具：断句、去重复、对齐、术语表。和 iPad 原生版 TextTools.swift 是同一套规则。
// 不碰网页，可以直接用 node 测（tests/text.test.mjs）。

const LETTER = /[\p{L}\p{M}\p{N}]/u;
const ENDERS = new Set(['.', '?', '!', '。', '？', '！', '…']);
const KOREAN_ENDS = ['다', '요', '죠', '까'];
const FILLERS = new Set(['음', '어', '그', '아', '에', '네', '예', '음음', '어어', 'uh', 'um']);

export const chars = (s) => Array.from(s);

const hasBatchimB = (syl) => {
  const c = syl.codePointAt(0) - 0xac00;
  return c >= 0 && c < 11172 && c % 28 === 17; // 收音是 ㅂ：합니까、갑니까
};

/**
 * 这个韩语词是不是一句话的结尾（…다 / …요 / …죠 / …까）。
 * 排除常见的“看着像结尾其实没说完”：-보다（比……）、-니까（因为……），但 -습니까/-ㅂ니까 是问句结尾。
 */
export function isKoreanSentenceEnd(word) {
  if (!KOREAN_ENDS.some((e) => word.endsWith(e))) return false;
  if (word.endsWith('보다')) return false;
  if (word.endsWith('니까')) {
    const cs = chars(word);
    const before = cs[cs.length - 3];
    return !!before && hasBatchimB(before);
  }
  return true;
}
export const prefix = (s, n) => chars(s).slice(0, n).join('');
export const isLetter = (ch) => LETTER.test(ch);
export function letterCount(text) {
  let n = 0;
  for (const c of text) if (LETTER.test(c)) n++;
  return n;
}
const isAscii = (ch) => ch.codePointAt(0) < 128;

/** "수요=需求" 一行一个；也接受 → -> 和制表符，分号也能分行。 */
export function parseTerms(text) {
  const out = [];
  for (const raw of (text || '').split(/[\n;；]/)) {
    let row = raw.trim();
    if (!row) continue;
    row = row.replaceAll('->', '=').replaceAll('→', '=').replaceAll('\t', '=');
    const i = row.indexOf('=');
    const source = (i < 0 ? row : row.slice(0, i)).trim();
    const target = i < 0 ? '' : row.slice(i + 1).trim();
    if (!source) continue;
    out.push({ source, target });
  }
  return out;
}

/** 这句话里出现了哪些术语（长的先认，认过的部分不再重复认）。 */
export function termsIn(text, terms) {
  const lower = (text || '').toLowerCase();
  let rest = lower;
  const hit = [];
  const usable = terms.filter((t) => t.source && t.target).sort((a, b) => b.source.length - a.source.length);
  for (const t of usable) {
    const s = t.source.toLowerCase();
    if (rest.includes(s)) {
      hit.push(t);
      rest = rest.split(s).join('\u0000');
    }
  }
  return hit;
}

/** 把术语原文换成指定译名（长的先换，不分大小写）。 */
export function applyGlossary(text, terms) {
  let result = text;
  const usable = terms.filter((t) => t.source && t.target).sort((a, b) => b.source.length - a.source.length);
  for (const t of usable) {
    const re = new RegExp(t.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    result = result.replace(re, t.target);
  }
  return result;
}

/** 识别结果里最多保留两次连着的重复（“네 네 네 네” → “네 네”）。 */
export function collapseRepeats(text) {
  const words = text.split(' ').filter((w) => w.length > 0);
  if (words.length <= 2) return text;
  const out = [];
  let i = 0;
  const same = (a, b) => a.length === b.length && a.every((x, k) => x === b[k]);
  while (i < words.length) {
    let matched = false;
    for (let n = 1; n <= 3 && i + n * 3 <= words.length; n++) {
      const unit = words.slice(i, i + n);
      let reps = 1;
      while (i + (reps + 1) * n <= words.length && same(words.slice(i + reps * n, i + (reps + 1) * n), unit)) reps++;
      if (reps >= 3) {
        out.push(...unit, ...unit);
        i += reps * n;
        matched = true;
        break;
      }
    }
    if (!matched) { out.push(words[i]); i++; }
  }
  return out.join(' ');
}

/** 只有语气词、标点，或者空白：不值得单独成一句。 */
export function isFiller(text) {
  const compact = chars(text).filter(isLetter).join('');
  if (!compact) return true;
  return FILLERS.has(compact.toLowerCase());
}

export function clean(text) {
  const spaced = text.replaceAll('\n', ' ').replaceAll('  ', ' ');
  return collapseRepeats(spaced.trim());
}

/** 一次定稿的话可能有好几句：按句号切开，太短的并到后一句。 */
export function splitSentences(text, minLength = 8) {
  const pieces = [];
  let current = '';
  const cs = chars(text);
  cs.forEach((ch, i) => {
    current += ch;
    const nextIsSpaceOrEnd = i + 1 >= cs.length || cs[i + 1] === ' ';
    if (ENDERS.has(ch) && nextIsSpaceOrEnd) {
      const piece = current.trim();
      if (piece) pieces.push(piece);
      current = '';
    }
  });
  const rest = current.trim();
  if (rest) pieces.push(rest);
  const merged = [];
  let carry = '';
  for (const p of pieces) {
    const joined = carry ? carry + ' ' + p : p;
    if (letterCount(joined) < minLength) carry = joined;
    else { merged.push(joined); carry = ''; }
  }
  if (carry) {
    if (merged.length) merged.push(merged.pop() + ' ' + carry);
    else merged.push(carry);
  }
  return merged;
}

/** 一段还在说的话里，最后一个“这句话说完了”的位置（第几个字之后）。 */
export function lastSentenceEnd(text, minLetters = 10, limit = undefined) {
  const cs = chars(text);
  const lim = limit ?? cs.length;
  let best = null;
  let letters = 0;
  let wordStart = 0;
  for (let i = 0; i < cs.length; i++) {
    const ch = cs[i];
    if (isLetter(ch)) letters++;
    const next = i + 1 < cs.length ? cs[i + 1] : null;
    let boundary = false;
    if (ENDERS.has(ch)) {
      // “3.5” 这种数字里的点不算；后面是空格、结尾或中日韩文字才算
      boundary = next === null ? true : next === ' ' || (!isAscii(next) && isLetter(next));
    } else if (next === ' ' && i - wordStart >= 1) {
      boundary = isKoreanSentenceEnd(cs.slice(wordStart, i + 1).join(''));
    }
    if (boundary && letters >= minLetters && i + 1 <= lim) best = i + 1;
    if (ch === ' ') wordStart = i + 1;
  }
  return best;
}

/** 实在找不到句尾时，在最后一个空格处切（前面至少 minLetters 个字）。 */
export function lastWordBreak(text, minLetters) {
  const cs = chars(text);
  let best = null;
  let letters = 0;
  cs.forEach((ch, i) => {
    if (isLetter(ch)) letters++;
    if (ch === ' ' && letters >= minLetters) best = i;
  });
  return best;
}

export function commonPrefix(a, b) {
  const x = chars(a), y = chars(b);
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return x.slice(0, n).join('');
}

/** 去掉开头已经处理过的那部分（按字数对齐，不怕标点和空格变了），返回剩下的。 */
export function dropAligned(text, pre) {
  if (!pre) return text;
  const need = letterCount(pre);
  const cs = chars(text);
  let seen = 0;
  let i = 0;
  while (i < cs.length && seen < need) {
    if (isLetter(cs[i])) seen++;
    i++;
  }
  // 切在一个词中间时，丢掉这个词剩下的半截（宁可少半个词，也不重复）
  if (i > 0 && i < cs.length && isLetter(cs[i - 1]) && isLetter(cs[i])) {
    while (i < cs.length && cs[i] !== ' ') i++;
  }
  while (i < cs.length && !isLetter(cs[i])) i++;
  return cs.slice(i).join('');
}

export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/**
 * 识别引擎有时要等老师停很久才“定稿”。这里看“正在说”的文字：开头那部分已经 1 秒没变、
 * 而且到了句尾，就先把它当成一句定下来去翻译，不用干等。引擎真正定稿时，再把已经切走的部分去掉。
 */
export class SoftCommitter {
  constructor(stableFor = 1.0, pauseFor = 1.3) {
    this.stableFor = stableFor;
    this.pauseFor = pauseFor;
    this.committed = '';
    this.history = [];
    this.lastRest = '';
    this.lastChange = 0;
  }

  /** 收到一版临时结果（t 是秒）。返回这次要先定下来的一句（可能没有）和剩下还在说的部分。 */
  volatile(text, t) {
    let rest = dropAligned(text, this.committed);
    if (rest !== this.lastRest) this.lastChange = t;
    this.lastRest = rest;
    this.history.push({ at: t, text: rest });
    this.history = this.history.filter((h) => t - h.at <= 5);
    let old = null;
    for (const h of this.history) if (t - h.at >= this.stableFor) old = h;
    if (!old) return { commit: null, rest };
    const stable = chars(commonPrefix(rest, old.text)).length;
    let cut = lastSentenceEnd(rest, 10, stable);
    if (cut === null && letterCount(rest) >= 70) cut = lastWordBreak(prefix(rest, stable), 40);
    if (cut === null) return { commit: null, rest };
    const piece = prefix(rest, cut).trim();
    if (letterCount(piece) === 0) return { commit: null, rest };
    this.committed = this.committed ? this.committed + ' ' + piece : piece;
    rest = dropAligned(rest, piece);
    this.lastRest = rest;
    this.history = this.history.map((h) => ({ at: h.at, text: dropAligned(h.text, piece) }));
    return { commit: piece, rest };
  }

  /** 定时调用：老师停下来超过 pauseFor 秒，引擎却还没定稿，就把还在显示的那段整个定下来。 */
  idle(t) {
    if (letterCount(this.lastRest) < 2 || t - this.lastChange < this.pauseFor) return null;
    const piece = this.lastRest;
    this.committed = this.committed ? this.committed + ' ' + piece : piece;
    this.lastRest = '';
    this.history = [];
    return piece;
  }

  /** 收到定稿：去掉已经先切走的部分，返回剩下的，然后从头开始。 */
  final(text) {
    const rest = dropAligned(text, this.committed);
    this.reset();
    return rest;
  }

  reset() {
    this.committed = '';
    this.history = [];
    this.lastRest = '';
  }
}

/** 模型的回答只留第一行译文，去掉“译文：”、引号、思考块。 */
export function cleanTranslation(out) {
  let s = (out || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/<\/?think>/g, '').trim();
  s = s.split('\n').map((l) => l.trim()).find((l) => l) || '';
  s = s.replace(/^(译文|翻译|中文|Translation)\s*[:：]\s*/i, '');
  s = s.replace(/^["“「『'‘]+/, '').replace(/["”」』'’]+$/, '');
  return s.trim();
}

/** 一节课导出成 Markdown。 */
export function toMarkdown(session) {
  const d = new Date(session.startedAt);
  const lines = [`# ${session.title || '课堂记录'}`, '', `${d.toLocaleString('zh-CN')}，共 ${session.lines.length} 句`, ''];
  for (const l of session.lines) {
    lines.push(`**${clock(l.t)}**${l.star ? ' ⭐' : ''} ${l.zh || ''}  `);
    lines.push(`${l.ko}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** 临时结果里，已经稳定的开头部分不必重复翻译：只在新增了足够多字的时候才再翻。 */
export function worthRetranslating(old, now, minNewLetters = 3) {
  if (now === old) return false;
  if (!now.startsWith(old)) return true;
  return letterCount(now.slice(old.length)) >= minNewLetters;
}
