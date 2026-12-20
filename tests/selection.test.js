// tests/selection.test.js
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/logic.js');

function makeCache() {
  return {
    version: 1,
    courses: [
      {
        courseId: 'c1', classroomId: 'k1', className: '高数A班', courseName: '高数',
        resources: [
          { resourceId: 'r1', name: '第1章.pdf', type: 'pdf', url: 'u1' },
          { resourceId: 'r2', name: '第2章.pdf', type: 'pdf', url: 'u2' }
        ],
        scanTime: 1
      },
      {
        courseId: 'c1', classroomId: 'k2', className: '高数B班', courseName: '高数',
        resources: [{ resourceId: 'r3', name: '第3章.pdf', type: 'pdf', url: 'u3' }],
        scanTime: 1
      }
    ]
  };
}

test('collectSelection 只传 courseRefs → 展开该课全部资源', () => {
  const files = L.collectSelection(makeCache(), [{ courseId: 'c1', classroomId: 'k1' }], null);
  assert.equal(files.length, 2);
  assert.deepEqual(files.map((f) => f.resource.resourceId).sort(), ['r1', 'r2']);
  assert.equal(files[0].courseName, '高数');
  assert.equal(files[0].className, '高数A班');
});

test('collectSelection 只传 resourceRefs → 返回具体文件', () => {
  const files = L.collectSelection(makeCache(), null, [{ courseId: 'c1', classroomId: 'k2', resourceId: 'r3' }]);
  assert.equal(files.length, 1);
  assert.equal(files[0].resource.resourceId, 'r3');
});

test('collectSelection 两级混合 → 去重合并（同一文件不重复）', () => {
  const files = L.collectSelection(
    makeCache(),
    [{ courseId: 'c1', classroomId: 'k1' }],
    [{ courseId: 'c1', classroomId: 'k1', resourceId: 'r1' }]
  );
  assert.equal(files.length, 2); // r1 在课程展开与具体引用中只出现一次
});

test('collectSelection 未知引用 → 忽略不报错', () => {
  const files = L.collectSelection(
    makeCache(),
    [{ courseId: 'nope', classroomId: 'x' }],
    [{ courseId: 'c1', classroomId: 'k1', resourceId: 'no-such' }]
  );
  assert.equal(files.length, 0);
});

test('collectSelection 空输入 → 空数组', () => {
  assert.deepEqual(L.collectSelection(makeCache(), null, null), []);
  assert.deepEqual(L.collectSelection(makeCache(), [], []), []);
});

// 回归（v1.7.0 行内展开单文件下载）：真实 API 的 course.id / classroom_id 为数字，
// 缓存里也是数字；而文件行引用取自 DOM dataset（恒为字符串）。strict === 会导致匹配不到。
function makeNumericCache() {
  return {
    version: 1,
    courses: [
      {
        courseId: 90001, classroomId: 23516328, className: '临床1班', courseName: '内科学',
        resources: [
          { resourceId: '700001', name: '第一章', type: 'img', url: null },
          { resourceId: '700002', name: '第二章', type: 'img', url: null }
        ],
        scanTime: 1
      },
      {
        courseId: 90002, classroomId: 23516329, className: '临床2班', courseName: '外科学',
        resources: [{ resourceId: '700003', name: '第一章', type: 'img', url: null }],
        scanTime: 1
      }
    ]
  };
}

test('collectSelection 数字 ID 缓存 + dataset 字符串引用 → 命中具体文件', () => {
  const files = L.collectSelection(makeNumericCache(), null, [
    { courseId: '90001', classroomId: '23516328', resourceId: '700001' }
  ]);
  assert.equal(files.length, 1);
  assert.equal(files[0].resource.resourceId, '700001');
  assert.equal(files[0].courseName, '内科学');
  assert.equal(files[0].classroomId, 23516328); // 输出仍是缓存原值
});

test('collectSelection 数字 ID 缓存 + 数字引用（整门）→ 展开全部资源', () => {
  const files = L.collectSelection(makeNumericCache(), [{ courseId: 90002, classroomId: 23516329 }], null);
  assert.equal(files.length, 1);
  assert.equal(files[0].resource.resourceId, '700003');
});

test('collectSelection 数字 ID 缓存 + 整门与单文件混合 → 去重合并', () => {
  const files = L.collectSelection(
    makeNumericCache(),
    [{ courseId: 90001, classroomId: 23516328 }],
    [{ courseId: '90001', classroomId: '23516328', resourceId: '700001' }]
  );
  assert.equal(files.length, 2); // 700001 只出现一次
  assert.deepEqual(files.map((f) => f.resource.resourceId).sort(), ['700001', '700002']);
});
