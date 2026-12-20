// tests/lesson-summary.test.js
// 新版完整课件接口（lesson-summary）解析与回退判定——纯函数单测
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/logic.js');

test('extractPresentations 多 PPT → 按顺序取 id/title（id 归一化为字符串）', () => {
  const data = {
    presentations: [
      { id: 101, title: '第一章' },
      { id: '102', title: '第二章（补充）' }
    ]
  };
  assert.deepEqual(L.extractPresentations(data), [
    { id: '101', title: '第一章' },
    { id: '102', title: '第二章（补充）' }
  ]);
});

test('extractPresentations 跳过无效项（null / 空对象 / 空 id），保留 id=0 与缺省 title', () => {
  const data = { presentations: [null, {}, { id: '' }, { id: 0, title: '零' }, { id: 103 }] };
  assert.deepEqual(L.extractPresentations(data), [
    { id: '0', title: '零' },
    { id: '103', title: '' }
  ]);
});

test('extractPresentations 非法入参 → [] 不抛错', () => {
  assert.deepEqual(L.extractPresentations(null), []);
  assert.deepEqual(L.extractPresentations(undefined), []);
  assert.deepEqual(L.extractPresentations({}), []);
  assert.deepEqual(L.extractPresentations({ presentations: null }), []);
  assert.deepEqual(L.extractPresentations('x'), []);
});

test('extractSlideCovers 按序取非空 cover，过滤缺失项', () => {
  const data = {
    slides: [
      { cover: 'https://cdn/1.jpg' },
      { cover: '' },
      { cover: null },
      null,
      { cover: 'https://cdn/2.jpg' }
    ]
  };
  assert.deepEqual(L.extractSlideCovers(data), ['https://cdn/1.jpg', 'https://cdn/2.jpg']);
});

test('extractSlideCovers 非法入参 → [] 不抛错', () => {
  assert.deepEqual(L.extractSlideCovers(null), []);
  assert.deepEqual(L.extractSlideCovers({}), []);
  assert.deepEqual(L.extractSlideCovers({ slides: 'x' }), []);
});

test('shouldFallbackLessonSummary 401 → 不回退', () => {
  assert.equal(L.shouldFallbackLessonSummary(Object.assign(new Error('AUTH_EXPIRED'), { code: 401 })), false);
});

test('shouldFallbackLessonSummary 404（HTTP status / bizCode / 消息 / 未找到 PPT）→ 回退', () => {
  assert.equal(L.shouldFallbackLessonSummary(Object.assign(new Error('HTTP 404'), { status: 404 })), true);
  assert.equal(L.shouldFallbackLessonSummary(Object.assign(new Error('业务错误 code=404：not found'), { bizCode: 404 })), true);
  assert.equal(L.shouldFallbackLessonSummary(new Error('HTTP 404')), true);
  assert.equal(L.shouldFallbackLessonSummary(new Error('业务错误 code=404')), true);
  assert.equal(L.shouldFallbackLessonSummary(new Error('未找到任何 PPT')), true);
  assert.equal(L.shouldFallbackLessonSummary(new Error('接口 not found')), true);
});

test('shouldFallbackLessonSummary 其他错误/空 → 不回退', () => {
  assert.equal(L.shouldFallbackLessonSummary(new Error('请求超时：x')), false);
  assert.equal(L.shouldFallbackLessonSummary(new Error('HTTP 500')), false);
  assert.equal(L.shouldFallbackLessonSummary(new Error('业务错误 code=50014：xxx')), false);
  assert.equal(L.shouldFallbackLessonSummary(null), false);
  assert.equal(L.shouldFallbackLessonSummary(undefined), false);
});