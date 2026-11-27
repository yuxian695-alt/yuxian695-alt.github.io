// node --test tests/   和原生版 TextToolsTests.swift 同样的用例
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../js/text.js';

const cut = (t, n) => (n === null ? null : T.prefix(t, n));

test('parseTerms', () => {
  assert.deepEqual(T.parseTerms('수요=需求\n공급 -> 供给；한계효용→边际效用\nGDP\t国内生产总值\n\n  \n오직원문'), [
    { source: '수요', target: '需求' },
    { source: '공급', target: '供给' },
    { source: '한계효용', target: '边际效用' },
    { source: 'GDP', target: '国内生产总值' },
    { source: '오직원문', target: '' },
  ]);
});

test('glossary longest first, case-insensitive', () => {
  const terms = [{ source: '효용', target: '效用' }, { source: '한계효용', target: '边际效用' }, { source: 'gdp', target: '国内生产总值' }];
  assert.equal(T.applyGlossary('한계효용은 감소한다', terms), '边际效用은 감소한다');
  assert.equal(T.applyGlossary('GDP가 늘었다', terms), '国内生产总值가 늘었다');
  assert.equal(T.applyGlossary('효용', [{ source: '효용', target: '' }]), '효용');
  assert.deepEqual(T.termsIn('한계효용은 감소한다', terms).map((t) => t.target), ['边际效用']);
  assert.deepEqual(T.termsIn('GDP와 효용', terms).map((t) => t.target), ['国内生产总值', '效用']);
  assert.deepEqual(T.termsIn('오늘', terms), []);
});

test('collapseRepeats', () => {
  assert.equal(T.collapseRepeats('네 네 네 네 알겠습니다'), '네 네 알겠습니다');
  assert.equal(T.collapseRepeats('그래서 이제 그래서 이제 그래서 이제 시작'), '그래서 이제 그래서 이제 시작');
  assert.equal(T.collapseRepeats('오늘 수업은 여기까지'), '오늘 수업은 여기까지');
});

test('filler', () => {
  assert.ok(T.isFiller('음...'));
  assert.ok(T.isFiller(' 네. '));
  assert.ok(T.isFiller('。'));
  assert.ok(!T.isFiller('네, 시작합시다'));
});

test('splitSentences', () => {
  assert.deepEqual(T.splitSentences('오늘은 수요와 공급을 배웁니다. 네. 가격이 오르면 수요는 줄어듭니다! 맞죠?'),
    ['오늘은 수요와 공급을 배웁니다.', '네. 가격이 오르면 수요는 줄어듭니다! 맞죠?']);
  assert.deepEqual(T.splitSentences('3.5퍼센트 올랐습니다'), ['3.5퍼센트 올랐습니다']);
  assert.deepEqual(T.splitSentences('짧다.'), ['짧다.']);
});

test('clock / median', () => {
  assert.equal(T.clock(65.9), '01:05');
  assert.equal(T.clock(3725), '1:02:05');
  assert.equal(T.clock(-3), '00:00');
  assert.equal(T.median([3, 1, 2]), 2);
  assert.equal(T.median([4, 1, 2, 3]), 2.5);
  assert.equal(T.median([]), null);
});

test('lastSentenceEnd', () => {
  const t = '오늘은 수요와 공급을 배웁니다 지난 시간에 기회비용을';
  assert.equal(cut(t, T.lastSentenceEnd(t)), '오늘은 수요와 공급을 배웁니다');
  assert.equal(T.lastSentenceEnd('오늘은 수요와 공급을 배웁니다'), null);
  const p = '가격이 오르면 수요는 줄어듭니다. 그리고';
  assert.equal(cut(p, T.lastSentenceEnd(p)), '가격이 오르면 수요는 줄어듭니다.');
  assert.equal(T.lastSentenceEnd('3.5퍼센트 올랐 습니'), null);
  const z = '今天我们学习供求关系。价格上涨';
  assert.equal(cut(z, T.lastSentenceEnd(z)), '今天我们学习供求关系。');
  assert.equal(T.lastSentenceEnd('네 그렇죠 그래서'), null);
});

test('dropAligned', () => {
  assert.equal(T.dropAligned('안녕하세요 여러분 오늘은 수요', '안녕하세요 여러분'), '오늘은 수요');
  assert.equal(T.dropAligned('안녕하세요, 여러분. 오늘은 수요와 공급', '안녕하세요 여러분'), '오늘은 수요와 공급');
  assert.equal(T.dropAligned('안녕하세요 여러분들 오늘은', '안녕하세요 여러분'), '오늘은');
  assert.equal(T.dropAligned('abc', ''), 'abc');
  assert.equal(T.dropAligned('짧다', '훨씬 더 긴 앞부분'), '');
});

test('soft commit while teacher keeps talking', () => {
  const s = new T.SoftCommitter(1.0);
  assert.equal(s.volatile('오늘은 수요와', 0).commit, null);
  assert.equal(s.volatile('오늘은 수요와 공급을 배웁니다', 0.5).commit, null);
  assert.equal(s.volatile('오늘은 수요와 공급을 배웁니다 지난', 1.0).commit, null);
  const r = s.volatile('오늘은 수요와 공급을 배웁니다 지난 시간에', 1.6);
  assert.equal(r.commit, '오늘은 수요와 공급을 배웁니다');
  assert.equal(r.rest, '지난 시간에');
  assert.equal(s.volatile('오늘은 수요와 공급을 배웁니다 지난 시간에 기회비용을', 2.0).rest, '지난 시간에 기회비용을');
  assert.equal(s.final('오늘은 수요와 공급을 배웁니다. 지난 시간에 기회비용을 배웠죠.'), '지난 시간에 기회비용을 배웠죠.');
  assert.equal(s.committed, '');
});

test('no commit while text still changing', () => {
  const s = new T.SoftCommitter(1.0);
  s.volatile('가격이 오르면 수량은 줄어듭니다 그', 0);
  assert.equal(s.volatile('가격이 오르면 수요량은 줄어듭니다 그리고', 1.2).commit, null);
});

test('commit on pause before engine finalizes', () => {
  const s = new T.SoftCommitter(1.0, 1.3);
  s.volatile('오늘은 수요와 공급을', 0);
  s.volatile('오늘은 수요와 공급을 배웁니다', 0.4);
  s.volatile('오늘은 수요와 공급을 배웁니다', 0.8);
  assert.equal(s.idle(1.2), null);
  assert.equal(s.idle(1.8), '오늘은 수요와 공급을 배웁니다');
  assert.equal(s.idle(3.0), null);
  assert.equal(s.volatile('오늘은 수요와 공급을 배웁니다', 3.1).rest, '');
  assert.equal(s.final('오늘은 수요와 공급을 배웁니다.'), '');
});

test('cleanTranslation', () => {
  assert.equal(T.cleanTranslation('<think>\n\n</think>\n\n今天学习供求。'), '今天学习供求。');
  assert.equal(T.cleanTranslation('译文：“今天学习供求。”\n（解释）'), '今天学习供求。');
  assert.equal(T.cleanTranslation('\n\n好的'), '好的');
});

test('worthRetranslating', () => {
  assert.ok(!T.worthRetranslating('가격이', '가격이'));
  assert.ok(!T.worthRetranslating('가격이', '가격이 오'));
  assert.ok(T.worthRetranslating('가격이', '가격이 오르면'));
  assert.ok(T.worthRetranslating('가격이', '가격은'));
});

test('Korean sentence-end words', () => {
  for (const w of ['배웁니다', '그렇죠', '하세요', '합니까', '있습니까', '할까']) assert.ok(T.isKoreanSentenceEnd(w), w);
  for (const w of ['한계수익보다', '하니까', '쉬우니까', '그리고', '배웠는데']) assert.ok(!T.isKoreanSentenceEnd(w), w);
  // “比……”和“因为……”后面不切
  const t = '한계비용이 한계수익보다 크면 기업은 생산을 줄이는 게 합리적이에요 이 부분은 헷갈리기 쉬우니까 꼭';
  assert.equal(cut(t, T.lastSentenceEnd(t)), '한계비용이 한계수익보다 크면 기업은 생산을 줄이는 게 합리적이에요');
});
