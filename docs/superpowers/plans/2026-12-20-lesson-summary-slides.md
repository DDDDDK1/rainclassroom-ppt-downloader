# 完整课件幻灯片数据源（lesson-summary 优先 + 课堂回顾回退）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 图片型课件（`type:'img'`）导出 PDF 时，优先从新版 `/api/v3/lesson-summary/student` 接口获取**完整课件幻灯片**（含课堂未展示页），支持一个课时多个 PPT 按序合并为一个 PDF；新版接口不可用时自动回退现有课堂回顾 `review → ppt` 旧链路。

**Architecture:** 解析与回退判定抽为 `src/logic.js` 纯函数（`extractPresentations` / `extractSlideCovers` / `shouldFallbackLessonSummary`，可单测）；`src/app.js` 增加新版接口方法（`Api.fetchLessonSummary` / `Api.fetchPresentation`）与三段编排（`fetchFullSlideCovers` / `fetchLegacySlideCovers` / `resolveSlideCovers`），`buildSlidesPdfBlob` 改接 `resolveSlideCovers`；`fetchSlidePages` / `buildSlidesPdf` / UI / 缓存零改动。

**Tech Stack:** 原生 JavaScript（油猴脚本，零依赖）；Node 内置 `node:test` 单测；`npm run build` 合并 `src/logic.js` + `src/app.js` 生成发布产物；Playwright（Chromium）mock 端到端验证。

**设计文档（策划书）：** `docs/superpowers/specs/2026-12-20-lesson-summary-slides-design.md`

## Global Constraints

- 最终产物 `rainclassroom-ppt-downloader.user.js`：UTF-8 无 BOM，元数据连续置顶
- `@match https://changjiang.yuketang.cn/*`；`@grant` 仅 `GM_setValue`/`GM_getValue`；无外部库、无 `@require`
- 中文 UI；无 eval/new Function；面板内容用 `textContent` 渲染外部数据
- 缓存 schema（`version:1`）、资源类型 `img`、增量唯一键 `courseId:classroomId:resourceId`、历史快照格式**均不改**
- 一个 leaf → 一个 PDF 文件（多 PPT 顺序合并，文件名仍 `sanitizeFilename(课件名).pdf`）
- 新版接口 404 / 业务 code=404 / 无 `presentations` / 空 / 全无 slides → 回退旧 `review → ppt`；**401 不回退**；其余错误重试后抛出
- 版本：`@version` 1.7.0 → 1.8.0；`package.json` `version` 同步
- 测试运行：`npm test`（`node --test`）；构建：`npm run build`
- 派发 subagent 一律用 haiku 模型（沿用开发日志约定）；仓库 PUBLIC，推送 / 合并 / PR 前需用户确认
- SDD 台账：`.superpowers/sdd/2026-12-20-lesson-summary-slides/progress.md`（git-ignored）

---

### Task 1: Logic 纯函数 —— `extractPresentations` / `extractSlideCovers` / `shouldFallbackLessonSummary`（TDD）

**Files:**
- Modify: `src/logic.js`（`snapshotHistoryRecord` 之后、`sanitizeFilename` 之前新增函数；return 导出对象补 3 项）
- Test: Create: `tests/lesson-summary.test.js`

**Interfaces:**
- Consumes: 无（纯函数，零依赖）
- Produces:
  - `RCLogic.extractPresentations(data) → Array<{ id: string, title: string }>`
    - `data`: 新版概览接口的 `data` 对象（`{ presentations: [{ id, title }] }`；也容错 null/其它）
    - 规则：仅取 `presentations` 数组中的有效项（`p && p.id != null && p.id !== ''`）；`id` 转 `String`；`title` 缺省为 `''`；保序；非法入参返回 `[]` 不抛错
  - `RCLogic.extractSlideCovers(data) → string[]`
    - `data`: 单个 PPT 接口的 `data` 对象（`{ slides: [{ cover }] }`）
    - 规则：按 `slides` 顺序输出 `typeof cover === 'string' && cover` 的非空字符串；非法入参返回 `[]`
  - `RCLogic.shouldFallbackLessonSummary(err) → boolean`
    - 规则：`!err` → false；`err.code === 401` → false；`err.status === 404 || err.bizCode === 404` → true；`err.message` 含 `/\b404\b/` 或 `/未找到.*PPT|not found/i` → true；其余 false

- [ ] **Step 1: 写失败测试**

创建 `tests/lesson-summary.test.js`：

```js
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/lesson-summary.test.js`
Expected: FAIL（`L.extractPresentations is not a function`）

- [ ] **Step 3: 实现三个纯函数**

在 `src/logic.js` 的 `snapshotHistoryRecord` 函数之后、`// 文件名净化` 注释之前新增：

```js
  // ===== 新版完整课件接口（lesson-summary）解析与回退判定 =====
  // 概览 data → 有效 presentations（id 必需，归一化为字符串；title 可空）
  function extractPresentations(data) {
    const list = data && Array.isArray(data.presentations) ? data.presentations : [];
    const out = [];
    for (const p of list) {
      if (!p || p.id == null || p.id === '') continue;
      out.push({ id: String(p.id), title: p.title == null ? '' : String(p.title) });
    }
    return out;
  }

  // 单个 PPT 的 data → 按序取非空封面 URL（slides[].cover）
  function extractSlideCovers(data) {
    const slides = data && Array.isArray(data.slides) ? data.slides : [];
    const out = [];
    for (const s of slides) {
      if (s && typeof s.cover === 'string' && s.cover) out.push(s.cover);
    }
    return out;
  }

  // 新版接口不适用 → 回退旧链路；401（登录失效）与其他错误不回退
  function shouldFallbackLessonSummary(err) {
    if (!err) return false;
    if (err.code === 401) return false;
    if (err.status === 404 || err.bizCode === 404) return true;
    const msg = String(err.message || '');
    return /\b404\b/.test(msg) || /未找到.*PPT|not found/i.test(msg);
  }
```

在 `src/logic.js` 底部 `return { ... }` 导出对象中（`snapshotHistoryRecord,` 之后）加入：

```js
    extractPresentations,
    extractSlideCovers,
    shouldFallbackLessonSummary,
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test tests/lesson-summary.test.js`
Expected: PASS（8/8）

- [ ] **Step 5: 提交**

```bash
git add src/logic.js tests/lesson-summary.test.js
git commit -m "feat: lesson-summary 纯逻辑——presentation/slide 解析与回退判定 + 单测"
```

---

### Task 2: app.js —— 新版接口 + 回退编排 + 构建产物

**Files:**
- Modify: `src/app.js`（API 常量、fetchJson、fetchWithRetry、新增 lessonHeaders + 2 个 Api 方法、新增 3 个取图编排函数、改写 `buildSlidesPdfBlob`）
- Build: `rainclassroom-ppt-downloader.user.js`（`npm run build` 重新生成）

**Interfaces:**
- Consumes: Task 1 的 `Logic.extractPresentations(summaryData)`、`Logic.extractSlideCovers(presentationData)`、`Logic.shouldFallbackLessonSummary(err)`；现有 `Api.fetchLeafInfo` / `Api.fetchReview` / `Api.fetchPpt`、`uvIdFromCookie()`、`fetchSlidePages(slideList, onProgress)`、`Logic.buildSlidesPdf(pages)`、`Logic.coursewareNoFileError()`
- Produces:
  - `Api.fetchLessonSummary(lessonId, classroomId, uvId) → Promise<data>`（`data.presentations[]`）
  - `Api.fetchPresentation(lessonId, presentationId, classroomId, uvId) → Promise<data>`（`data.slides[]`）
  - `resolveSlideCovers(coursewareId, classroomId) → Promise<string[]>`（新版优先 / 旧链路回退 / 空数组表示无课件）
  - `buildSlidesPdfBlob` 行为：img 课件 PDF 含完整 slides（多 PPT 合并）；新版不可用自动回退旧链路

- [ ] **Step 1: API 常量新增 2 项**

`src/app.js` 顶部 `API` 对象（`ppt: ...` 一行之后）：

```js
    review: '/api/v3/classroom-report/student/review',
    ppt: '/api/v3/classroom-report/student/ppt',
    lessonSummary: '/api/v3/lesson-summary/student',
    lessonPresentation: '/api/v3/lesson-summary/student/presentation'
```

- [ ] **Step 2: fetchJson 错误对象附加 `status` / `bizCode`**

`fetchJson` 中把：

```js
      if (res.status === 401) throw Object.assign(new Error('AUTH_EXPIRED'), { code: 401 });
      if (!res.ok) throw new Error('HTTP ' + res.status);
```

改为：

```js
      if (res.status === 401) throw Object.assign(new Error('AUTH_EXPIRED'), { code: 401 });
      if (!res.ok) {
        const httpErr = new Error('HTTP ' + res.status);
        httpErr.status = res.status;
        throw httpErr;
      }
```

并把业务 `code` 分支：

```js
      if (data && typeof data.code === 'number' && data.code !== 0) {
        throw new Error('业务错误 code=' + data.code + (data.msg ? '：' + data.msg : ''));
      }
```

改为：

```js
      if (data && typeof data.code === 'number' && data.code !== 0) {
        const bizErr = new Error('业务错误 code=' + data.code + (data.msg ? '：' + data.msg : ''));
        bizErr.bizCode = data.code;
        throw bizErr;
      }
```

- [ ] **Step 3: fetchWithRetry 对 404 不重试**

`fetchWithRetry` 的 catch 中，在 `if (err.code === 401) throw err;` 之后加一行：

```js
      } catch (err) {
        if (err.code === 401) throw err; // 登录失效不重试
        if (err.status === 404 || err.bizCode === 404) throw err; // 接口不存在不重试（新版接口回退判定）
        lastErr = err;
```

- [ ] **Step 4: 新增 `lessonHeaders` 与两个 Api 方法**

在 `const Api = {` 之前新增：

```js
  // 新版课件接口请求头：网页端同源请求约定（csrftoken/xtbz 由 fetchJson 统一附带）
  function lessonHeaders(classroomId, uvId) {
    return {
      'x-client': 'web',
      'xt-agent': 'web',
      ...(classroomId ? { 'classroom-id': String(classroomId) } : {}),
      ...(uvId ? { 'uv-id': String(uvId), 'university-id': String(uvId) } : {})
    };
  }
```

在 `Api.fetchPpt` 方法末尾补逗号并追加两个方法：

```js
      return data.data.slideList || [];
    },

    // 7. 新版课件概览 → presentations[]（完整课件，含课堂未展示页）
    async fetchLessonSummary(lessonId, classroomId, uvId) {
      const url = `${API.lessonSummary}?lesson_id=${encodeURIComponent(lessonId)}`;
      const data = await fetchWithRetry(url, { headers: lessonHeaders(classroomId, uvId) });
      return data.data;
    },

    // 8. 单个 PPT → slides[]（slides[].cover 为该页图片 URL）
    async fetchPresentation(lessonId, presentationId, classroomId, uvId) {
      const url = `${API.lessonPresentation}?presentation_id=${encodeURIComponent(presentationId)}&lesson_id=${encodeURIComponent(lessonId)}`;
      const data = await fetchWithRetry(url, { headers: lessonHeaders(classroomId, uvId) });
      return data.data;
    }
  };
```

- [ ] **Step 5: 重写取图编排（`buildSlidesPdfBlob` 区块整体替换）**

把 `src/app.js` 中从 `// 编排：API 懒加载链 → 拉取页面 → 合成 PDF；返回 { blob, failed }` 到 `buildSlidesPdfBlob` 函数结束的整段（原：

```js
  // 编排：API 懒加载链 → 拉取页面 → 合成 PDF；返回 { blob, failed }
  async function buildSlidesPdfBlob({ classroomId, leafId }, onProgress) {
    const leafInfo = await Api.fetchLeafInfo(classroomId, leafId, uvIdFromCookie());
    if (!leafInfo.courseware_id) throw Logic.coursewareNoFileError();
    const review = await Api.fetchReview(leafInfo.courseware_id);
    if (!review || !review.timelineList || !review.timelineList.length) throw Logic.coursewareNoFileError();
    const presentationId = review.timelineList[0].presentationId;
    const slideList = await Api.fetchPpt(leafInfo.courseware_id, presentationId);
    if (!slideList || !slideList.length) throw Logic.coursewareNoFileError();
    const { pages, failed } = await fetchSlidePages(slideList, onProgress);
    const pdf = Logic.buildSlidesPdf(pages);
    return { blob: new Blob([pdf], { type: 'application/pdf' }), failed };
  }
```

）整体替换为：

```js
  // ===== 幻灯片来源：新版 lesson-summary（完整课件）优先，旧课堂回顾链路回退 =====

  // 旧链路（回退）：课堂回顾 review → ppt，仅含课堂实际放映过的幻灯片
  async function fetchLegacySlideCovers(coursewareId) {
    const review = await Api.fetchReview(coursewareId);
    if (!review || !review.timelineList || !review.timelineList.length) return [];
    const presentationId = review.timelineList[0].presentationId;
    if (!presentationId) return [];
    const slideList = await Api.fetchPpt(coursewareId, presentationId);
    return (slideList || []).map((s) => s && s.cover).filter(Boolean);
  }

  // 新版链路：summary → 逐个 presentation → 完整 slides（一课时多 PPT 按序合并）；
  // 返回 null 表示「新版不适用 / 无结果」，由上层回退旧链路
  async function fetchFullSlideCovers(coursewareId, classroomId) {
    const uvId = uvIdFromCookie();
    const summary = await Api.fetchLessonSummary(coursewareId, classroomId, uvId);
    const presentations = Logic.extractPresentations(summary);
    if (!presentations.length) return null;
    const covers = [];
    for (const p of presentations) {
      try {
        const pres = await Api.fetchPresentation(coursewareId, p.id, classroomId, uvId);
        covers.push(...Logic.extractSlideCovers(pres));
      } catch (err) {
        if (err && err.code === 401) throw err;
        console.warn('[雨课堂PPT下载器] 新版接口 PPT 拉取失败，已跳过：' + p.id + ' — ' + (err && err.message || err));
      }
    }
    return covers.length ? covers : null;
  }

  // 解析某课件的全部幻灯片封面 URL：新版优先；不可用 / 无结果 → 回退旧课堂回顾链路
  async function resolveSlideCovers(coursewareId, classroomId) {
    try {
      const covers = await fetchFullSlideCovers(coursewareId, classroomId);
      if (covers) return covers;
      console.warn('[雨课堂PPT下载器] 新版课件接口无幻灯片，回退课堂回顾接口（可能缺少未展示页）');
    } catch (err) {
      if (err && err.code === 401) throw err;
      if (!Logic.shouldFallbackLessonSummary(err)) throw err;
      console.warn('[雨课堂PPT下载器] 新版课件接口不可用，回退课堂回顾接口（可能缺少未展示页）：' + (err && err.message || err));
    }
    return fetchLegacySlideCovers(coursewareId);
  }

  // 编排：API 懒加载链 → 拉取页面 → 合成 PDF；返回 { blob, failed }
  async function buildSlidesPdfBlob({ classroomId, leafId }, onProgress) {
    const leafInfo = await Api.fetchLeafInfo(classroomId, leafId, uvIdFromCookie());
    if (!leafInfo.courseware_id) throw Logic.coursewareNoFileError();
    const covers = await resolveSlideCovers(leafInfo.courseware_id, classroomId);
    if (!covers.length) throw Logic.coursewareNoFileError();
    const slideList = covers.map((cover) => ({ cover }));
    const { pages, failed } = await fetchSlidePages(slideList, onProgress);
    const pdf = Logic.buildSlidesPdf(pages);
    return { blob: new Blob([pdf], { type: 'application/pdf' }), failed };
  }
```

- [ ] **Step 6: 全量单测 + 构建 + 语法/一致性检查**

Run: `npm test`（预期 53 旧 + 8 新 = 61/61 全绿）
Run: `npm run build` → `node --check rainclassroom-ppt-downloader.user.js`
Run: `node -e "const fs=require('fs');const l=fs.readFileSync('src/logic.js','utf8'),a=fs.readFileSync('src/app.js','utf8');console.log(a.split('/* __LOGIC__ */').join(l)===fs.readFileSync('rainclassroom-ppt-downloader.user.js','utf8')?'一致':'不一致')"`（预期「一致」）

- [ ] **Step 7: 提交**

```bash
git add src/app.js rainclassroom-ppt-downloader.user.js
git commit -m "feat: 图片课件优先走新版 lesson-summary 完整幻灯片（多 PPT 顺序合并），旧课堂回顾链路回退"
```

---

### Task 3: Playwright mock 端到端验证（新版 / 多 PPT / 回退 / 401 / 回归）

**Files:**
- 无产品文件（验证脚本放会话临时目录 / git-ignored 目录，不提交）
- 如有缺陷：回到对应 Task 修复后重新 `npm run build` 并 commit

**Interfaces:**
- Consumes: Task 1 纯函数 + Task 2 构建产物 `rainclassroom-ppt-downloader.user.js`
- Produces: 各场景验证结论（写入台账）

- [ ] **Step 1: 搭建 mock 桩（真实 Chromium 加载构建产物）**

- 文档源：真实站点域名 `https://changjiang.yuketang.cn/v2/web/...`（`document.cookie` 可用：`csrftoken`、`uv_id=3612`），页面路由 fulfil 静态 HTML；`add_init_script` 注入 GM 存储桩（内存 Map）+ `window.fetch` 桩。
- 数字 ID（与真实 API 同构）：`course.id=90001`、`classroom_id=23516328`、`leaf.id=700001`、`courseware_id=500001`、`presentation.id` 为字符串或数字均可。
- 封面图：init 内用 canvas 生成 `data:image/jpeg` 图片（每页不同颜色/尺寸，便于验证页序）。
- 路由表（按路径精确区分，注意 `/student/presentation` 需先于 `/student` 判断）：

| 路径匹配 | 响应 |
|---|---|
| `/v2/api/web/courses/list` | 1 门课（数字 id，名称「内科学」，班级「临床1班」） |
| `/v2/api/web/classrooms/` | `{errcode:0,data:{course_sign:'s',uv_id:'3612'}}` |
| `/mooc-api/v1/lms/learn/course/chapter` | 1 个 `leaf_type:8` 的 leaf（id 700001） |
| `/edu_admin/leaf_level_info/` | `{courseware_id:500001}` |
| `/api/v3/lesson-summary/student/presentation` | 按 `presentation_id` 返回 `{code:0,data:{slides:[{cover:...}]}}` |
| `/api/v3/lesson-summary/student` | 按场景返回 `{code:0,data:{presentations:[{id,title}]}}` 或 HTTP 404 / 空数组 |
| `/api/v3/classroom-report/student/review` | 旧链路：`{code:0,data:{timelineList:[{presentationId:'legacy-p1'}]}}` |
| `/api/v3/classroom-report/student/ppt` | 旧链路：`{code:0,data:{slideList:[{cover:...}]}}` |

- 记录所有被请求的 URL（用于断言是否调用新版 / 旧链路）与请求头（`x-client` / `xt-agent` / `classroom-id` / `uv-id` / `university-id`）。

- [ ] **Step 2: 场景 1 —— 新版单 PPT（完整页，含未展示页）**

- 桩：`presentations=[{id:'p1',title:'第一章'}]`；p1 的 `slides` 3 页（旧链路仅有 1 页，且旧链路不应被调用）。
- 操作：展开课程 → 勾选该文件 → 下载选中。
- Expected：成功下载 1 个 PDF，`%PDF-1.4` 头，`/Count 3`（3 页）；请求记录**无** `classroom-report/student/review`、**无** `student/ppt`；新版请求带 `x-client:web`、`xt-agent:web`、`classroom-id:23516328`、`uv-id:3612`、`university-id:3612`。

- [ ] **Step 3: 场景 2 —— 一课时多 PPT 顺序合并**

- 桩：`presentations=[{id:'p1',title:'A'},{id:'p2',title:'B'}]`；p1 slides 2 页、p2 slides 1 页。
- Expected：1 个 PDF、`/Count 3`；页序 = p1 第 1 页 → p1 第 2 页 → p2 第 1 页（按嵌入 JPEG 字节顺序或页尺寸/颜色区分验证）；无旧链路请求。

- [ ] **Step 4: 场景 3 —— 新版 404 回退旧链路（且不重试）**

- 桩：`/api/v3/lesson-summary/student` 返回 HTTP 404；旧链路 `review → ppt` 返回 2 页。
- Expected：只请求新版 summary **1 次**（无 2s 重试等待）；随后调用 `review` + `ppt` 各 1 次；PDF `/Count 2`；console 含回退 warning（「回退课堂回顾接口」）。

- [ ] **Step 5: 场景 4 —— `presentations` 为空 → 回退旧链路**

- 桩：summary 返回 `{code:0,data:{presentations:[]}}`；旧链路返回 2 页。
- Expected：调用旧链路并生成 2 页 PDF；console 含「新版课件接口无幻灯片，回退课堂回顾接口」。

- [ ] **Step 6: 场景 5 —— 401 不回退**

- 桩：summary 返回 HTTP 401（`fetchJson` → `{code:401}`）。
- Expected：**不**请求 review/ppt；行内状态显示「失败」；无 PDF 下载。

- [ ] **Step 7: 场景 6 —— 回归（扫描 / 整门 / 行内单文件 / 选中新增 / 历史）**

- 新版链路开启情况下：整门勾选 → 成功下载全部文件的正确页数 PDF；行内单文件（上轮 collectSelection 修复）→ 成功；「选中新增」聚合列表下载 → 成功；「历史」记录 → 列表可打开且下载成功；扫描增量无报错。

- [ ] **Step 8: 记录结果到台账**

在 `.superpowers/sdd/2026-12-20-lesson-summary-slides/progress.md` 追加 Task 3 结果（各场景 PASS/FAIL、发现的问题）；若全部 PASS 无产品改动则无提交。

---

### Task 4: 版本 1.8.0 + README / docs/apis.md 同步 + 终审

**Files:**
- Modify: `src/app.js` 头部 `@version` 1.7.0 → 1.8.0
- Modify: `package.json` `version` 1.7.0 → 1.8.0
- Modify: `README.md`（功能特性 + 已知限制 + 开发者说明可选）
- Modify: `docs/apis.md`（新增 §8 新版接口 + 更新请求时序）
- Build: `rainclassroom-ppt-downloader.user.js`（重新生成，含 1.8.0）

- [ ] **Step 1: 版本号**

`src/app.js` 第 4 行 `// @version      1.7.0` → `// @version      1.8.0`；`package.json` `"version": "1.7.0"` → `"1.8.0"`。

- [ ] **Step 2: README 更新**

1. 「功能特性 → 可以做的 → 一键导出 PDF」条目（原文：「…脚本逐页拉取完整图片字节，在浏览器内**前端合成单个 PDF** 并自动下载——无需手动「另存为」，不会出现空白页。」）在「前端合成单个 PDF」后补充：「优先拉取完整课件幻灯片（含课堂未放映的页）；一节课包含多个 PPT 时按顺序合并为一个 PDF」。
2. 「已知限制」新增一条：

```markdown
- **完整页优先，旧接口回退**：导出优先使用新版完整课件接口（含课堂未放映页）；接口不可用时会自动回退课堂回顾接口（仅含课堂展示过的页），控制台会给出回退提示。
```

- [ ] **Step 3: docs/apis.md 更新**

在文件末尾追加 §8：

```markdown
## 8. 新版完整课件接口（2026-12-20 接入，优先）

> 接口来源：开源项目 rain-class-reviewer 的接口文档与实现（`references/yuketang-api.md`、`src/extract.js`）。旧 `classroom-report/student/review`（§5）仅作为新版不可用时的回退数据源。

### 8.1 课件概览（一次课时的全部 PPT）

- **URL**: `GET /api/v3/lesson-summary/student?lesson_id={courseware_id}`
- **响应**: `{code:0, data:{presentations:[{id, title}]}}`
- `presentations[]` → 该课时的全部 PPT（可能多个；按返回顺序）

### 8.2 单个 PPT 的全部幻灯片

- **URL**: `GET /api/v3/lesson-summary/student/presentation?presentation_id={id}&lesson_id={courseware_id}`
- **响应**: `{code:0, data:{slides:[{cover, ...}]}}`
- `slides[].cover` → 每页 PPT 图片 URL（**含未在课堂展示过的页面**）

### 8.3 请求头（新版接口）

`x-csrftoken`（Cookie `csrftoken`）、`xtbz: ykt`、`x-client: web`、`xt-agent: web`、`classroom-id: {classroom_id}`、`uv-id` / `university-id`（Cookie `uv_id`）。

### 8.4 取图策略（新版优先 → 旧链路回退）

- 新版：`lesson-summary/student` → 逐个 `lesson-summary/student/presentation` → 合并 `slides[].cover`（多 PPT 顺序合并为一个 PDF）
- 回退：新版 404 / 业务 code=404 / 无 `presentations` / 空 / 全部无 slides → 走 §5-§6 `review → ppt` 旧链路（仅课堂展示过的幻灯片，console.warn 提示）
- 401 不回退（登录失效直接抛）
```

并在 §7「API 链（懒加载，随下载按需请求）」小节开头加一行标注：「> 默认优先走 §8 新版完整课件接口；仅当新版不可用时回退以下 §5-§6 旧链路。」然后处理：

并把文末「请求时序（脚本模拟）」代码块替换为：

```text
【新版优先】课程列表 → 课程详情(拿 course_sign) → chapter(拿 leaf) → leaf_level_info(拿 courseware_id)
  → lesson-summary/student(拿 presentations[]) → 每个 PPT: lesson-summary/student/presentation(拿 slides[].cover)
  → fetch 封面字节 → buildSlidesPdf 合成 → Blob 下载
【回退】review(拿 presentationId) → ppt(拿 slideList) → fetch 封面字节 → buildSlidesPdf 合成 → Blob 下载
```

- [ ] **Step 4: 全量单测 + 构建 + 产物校验**

Run: `npm test`（预期 61/61）→ `npm run build` → 校验产物 `@version 1.8.0` 且与源码一致（同 Task 2 Step 6 一致性命令）；`git status --short` 仅 Task 4 文件改动。

- [ ] **Step 5: 提交**

```bash
git add src/app.js package.json README.md docs/apis.md rainclassroom-ppt-downloader.user.js
git commit -m "release: v1.8.0 完整课件幻灯片（lesson-summary 优先 + 旧链路回退）——README/apis/构建产物同步"
```

- [ ] **Step 6: 台账记录 + 终审**

- 在 `.superpowers/sdd/2026-12-20-lesson-summary-slides/progress.md` 追加 Task 4 完成记录。
- 整分支终审（`8ac9d60..HEAD`）：`npm test` 全绿、构建产物与源码一致、`@version 1.8.0`、无 eval/new Function、无无关文件改动、README/apis 与实现一致。
- 终审通过后**停下等待用户确认**（仓库 PUBLIC，推送 / PR / 合并前需用户确认）；附真实账号实测指引：选一节「课堂回顾页数 < 打印课件 PDF 页数」的课下载，核对页数一致。