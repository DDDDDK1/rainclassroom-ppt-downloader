# 完整课件幻灯片数据源（lesson-summary 优先 + 课堂回顾回退）— 设计文档（策划书）

> 日期：2026-12-20
> 状态：待确认（策划书；确认后按 SDD 实施）
> 分支：`feature/lesson-summary-slides`（基于 master @ 8ac9d60，含行内单文件下载修复）
> 目标产物：油猴脚本 `rainclassroom-ppt-downloader.user.js`（@version 1.7.0 → 1.8.0）
> 实现计划：`docs/superpowers/plans/2026-12-20-lesson-summary-slides.md`

## 一、背景与目标

### 现象（用户实测）

图片型课件（`type:'img'`）导出的 PDF 页数**少于**官方「真实课件版块 → 打印课件」导出的 PDF。

### 根因（已确认）

- 现链路：`leafInfo → courseware_id → classroom-report/student/review → timelineList[0].presentationId → classroom-report/student/ppt → slideList`。
- `review` 返回的是**课堂实际放映过的时间线**：老师跳过的页、下课前没放映到的后半部分、未展示页（`visible:false`）都不在其中；且只取 `timelineList[0].presentationId`，一个课时若包含多个 PPT，其余 PPT 的页全部缺失。
- 官方「打印课件」基于完整课件生成（包含未在课堂展示的页面）。雨课堂另有新版接口：
  - `GET /api/v3/lesson-summary/student?lesson_id={lessonId}` → `data.presentations[]`（该课时全部 PPT）
  - `GET /api/v3/lesson-summary/student/presentation?presentation_id={id}&lesson_id={lessonId}` → `data.slides[].cover`（单个 PPT 的**全部幻灯片，含未展示页**）
  - 开源项目 `rain-class-reviewer`（`references/yuketang-api.md` / `docs/design.md` / `src/extract.js`）已采用该链路优先取完整 PPT，旧 `review` 仅作回退并提示「仅提取到课堂展示过的幻灯片」。

### 目标

1. `img` 课件导出 PDF **优先走新版 lesson-summary 接口**，拿到完整幻灯片（含课堂未展示页）。
2. **一课时多个 PPT**：按 `presentations[]` 顺序逐个拉取，`slides` 按序合并进**同一个 PDF**（一个 leaf 仍对应一个 PDF 文件、文件名不变）。
3. 新版接口不可用 / 无结果时**自动回退**现有 `review → ppt` 旧链路，旧行为保底。
4. 其余不动：扫描 / 缓存 schema / 增量判定 / 「选中新增」/ 历史 / 设置 / UI / `fetchSlidePages` / `buildSlidesPdf`。

### 非目标

- 不拆分为多个 PDF 文件（多 PPT 合并为一个，不保留 PPT 标题分隔）。
- 不新增 `/classroom-report/student/detail` 总页数校验（可选诊断，本版不做）。
- 不改 UI 文案 / 徽标 / 进度显示（回退只在 console 提示）。
- 不引入任何运行时依赖、不改 `@grant` / `@match`。

## 二、决策点（请确认）

| # | 决策点 | 结论 |
|---|--------|------|
| 1 | 数据源优先级 | 新版 `lesson-summary` 优先；旧 `review → ppt` 仅作回退 |
| 2 | 回退触发条件 | 新版接口 HTTP 404 / 业务 `code=404` / 结构不符（无 `presentations` 数组）/ `presentations` 为空 / 所有 PPT 均无 slides（含全部拉取失败）→ 回退旧链路；**401 直接抛，不回退**；其余错误（5xx / 超时 / 网络）按现有重试后抛出，不回退 |
| 3 | 多 PPT 输出 | 按 `presentations[]` 顺序合并为**同一个 PDF**（文件名仍 `sanitizeFilename(课件名).pdf`） |
| 4 | 单个 PPT 拉取失败 | 非 401：`console.warn` 并跳过该 PPT，继续其余；最终无任何 slides → 触发回退 |
| 5 | 新版请求头 | 在现有 `x-csrftoken` + `xtbz:ykt` 基础上补 `x-client:web`、`xt-agent:web`、`classroom-id`、`uv-id`、`university-id`（后两者取 Cookie `uv_id`） |
| 6 | 404 重试 | `fetchWithRetry` 对 HTTP 404 / 业务 404 不重试（避免回退前白等 ~4s 重试间隔） |
| 7 | 回退提示 | 回退旧链路时 `console.warn` 一条说明（可能缺少未展示页）；不弹窗、不中断下载 |
| 8 | 版本 | 新功能 `@version` 1.7.0 → 1.8.0；`package.json` 同步 |

## 三、方案

### 3.1 取图链路（新版优先 → 旧链路回退）

```
buildSlidesPdfBlob({ classroomId, leafId })
  ├─ Api.fetchLeafInfo → courseware_id（无 → coursewareNoFileError「此课堂无文件」）
  ├─ resolveSlideCovers(courseware_id, classroomId)
  │    ├─ 新版 fetchFullSlideCovers：
  │    │    GET /api/v3/lesson-summary/student?lesson_id={courseware_id}
  │    │      → data.presentations[]（id/title，可能多个）
  │    │    for 每个 presentation（顺序）:
  │    │      GET /api/v3/lesson-summary/student/presentation?presentation_id={id}&lesson_id={courseware_id}
  │    │        → data.slides[].cover（完整幻灯片，含未展示页）
  │    │    合并全部 cover（顺序 = presentations 顺序 × slides 顺序）
  │    ├─ 新版不可用/无结果（404、结构不符、空、全失败）→ 回退 fetchLegacySlideCovers：
  │    │    classroom-report/student/review → timelineList[0].presentationId
  │    │      → classroom-report/student/ppt → slideList[].cover
  │    └─ 仍为空 → coursewareNoFileError（行内「此课堂无文件」，行为同旧版）
  ├─ fetchSlidePages(covers.map(cover => ({ cover })), onProgress)   // 现有：并发 5 / 逐页失败隔离 / JPEG 归一化
  └─ Logic.buildSlidesPdf(pages) → Blob 下载                        // 现有：手写 PDF（DCTDecode 直嵌）
```

### 3.2 纯逻辑（`src/logic.js`，可单测）

| 函数 | 输入 | 输出 / 规则 |
|------|------|-------------|
| `extractPresentations(data)` | 新版概览 `data.data`（`{presentations:[{id,title}]}`） | `[{id: string, title: string}]`；跳过无效项（null / 无 id）；`id` 归一化字符串；非法入参 → `[]` |
| `extractSlideCovers(data)` | 单个 PPT `data.data`（`{slides:[{cover}]}`） | 按序返回非空字符串 `cover` 数组；非法入参 → `[]` |
| `shouldFallbackLessonSummary(err)` | 错误对象 | `err.code===401` → `false`；`err.status===404` / `err.bizCode===404` / 消息含 `404` 或「未找到…PPT / not found」→ `true`；其余 → `false` |

### 3.3 脚本层（`src/app.js`）

- `API` 新增常量：`lessonSummary`、`lessonPresentation`（集中管理接口路径，便于平台变更时一处调整）。
- `fetchJson`：HTTP 非 ok 错误附加 `err.status`；业务 `code` 非 0 错误附加 `err.bizCode`（供回退判定与不重试）。
- `fetchWithRetry`：遇 `401` / HTTP 404 / 业务 404 不重试，直接抛。
- `lessonHeaders(classroomId, uvId)`：组装新版接口请求头。
- `Api.fetchLessonSummary(lessonId, classroomId, uvId)` / `Api.fetchPresentation(lessonId, presentationId, classroomId, uvId)`：走 `fetchWithRetry`，返回 `data.data`。
- `fetchLegacySlideCovers(coursewareId)`：原 `review → ppt` 逻辑原样迁入，返回 cover 数组（空返回 `[]`）。
- `fetchFullSlideCovers(coursewareId, classroomId)`：新版链路；逐 PPT 失败隔离；无结果返回 `null`（触发回退）。
- `resolveSlideCovers(coursewareId, classroomId)`：新版优先 → 异常按回退判定处理 → 回退旧链路；回退时 `console.warn`。
- `buildSlidesPdfBlob`：改用 `resolveSlideCovers`，其余（`fetchSlidePages` / `buildSlidesPdf` / Blob）不变。
- 其他函数（`fetchSlideBytes` / `normalizeSlidePage` / `fetchSlidePages` / `buildSlidesPdf` / UI / 缓存 / 历史 / 设置）零改动。

### 3.4 请求量与兼容性

- 旧链路：每文件 2 个 API（review + ppt）+ N 张图片。
- 新链路：每文件 1（summary）+ P（presentation，P=该课时 PPT 数，通常 1）+ N 张图片；回退时仍为旧 2 个 + N。请求量无明显放大；PPT 逐个串行、图片仍并发 5。
- 缓存 schema / 资源类型 `img` / 增量唯一键 / 历史快照格式全部不变，存量缓存无需迁移。

## 四、测试与验证

- **单测**（新增 `tests/lesson-summary.test.js`，TDD）：`extractPresentations`（多 PPT 保序/id 归一化/无效项跳过/非法入参）、`extractSlideCovers`（保序/filter/非法入参）、`shouldFallbackLessonSummary`（401 不回退；404 各种形态回退；5xx/超时/空不回退）。
- **回归**：`npm test`（现有 53 条 + 新增全绿）；`npm run build` 产物与源码一致；`node --check` 语法检查。
- **Playwright mock 端到端**（真实 Chromium 加载构建产物；GM + fetch 桩；数字 ID 与真实 API 同构）：
  1. 新版单 PPT：summary → 1 个 presentation → 3 页 slides → PDF 3 页；未调用 review / ppt；新版请求带约定头；
  2. 多 PPT：2 个 presentations（2+1 页）→ 合并 PDF 3 页，页序 P1 → P2；
  3. 回退 404：summary 返回 404 → 仅请求 1 次（不重试）→ 调 review/ppt → PDF 按旧 slides 生成；console 有回退 warning；
  4. `presentations` 为空 → 回退旧链路；
  5. 401：不回退（无 review/ppt 请求），行内标「失败」；
  6. 回归：整门课程下载、行内单文件下载（上轮修复）、「选中新增」、历史、扫描/增量无回归。
- **用户真实账号实测**：选一节「课堂回顾页数 < 打印课件 PDF 页数」的课下载，页数应与官方打印课件一致；PDF 可打开、页序正确。

## 五、风险与边界（含备选方案）

- **新版接口契约来源**：来自开源项目 `rain-class-reviewer` 的文档与实现（2026-12 查询），尚未在本用户账号实测。若路径 / 字段 / 鉴权有出入：接口路径集中在 `API` 常量，请求头集中在 `lessonHeaders`，Task 3 真实账号实测时按实际响应快速修正；最坏情况新接口持续失败会自动回退旧链路，不劣于现状。
- **多 PPT 顺序**：按接口 `presentations[]` 数组顺序合并；若接口顺序与教师使用顺序不一致，页面顺序可能不同（不会丢页）。
- **备选方案**：多 PPT 拆分为多个 PDF（文件名加序号/标题）—— 体验更接近原 PPT 但改动 UI/下载语义/进度显示，本版不采用，作为后续可选需求。
- **回退静默**：回退旧链路只在 console 提示，UI 无「可能缺页」标识（刻意不打扰；如后续需要可在行内状态加「(旧接口)」提示）。
- **401 / 403**：鉴权异常不被回退逻辑吞掉（401 语义与现有扫描一致）。

## 六、SDD 执行安排

- **分支**：`feature/lesson-summary-slides`
- **计划**：`docs/superpowers/plans/2026-12-20-lesson-summary-slides.md`
- **台账**：`.superpowers/sdd/2026-12-20-lesson-summary-slides/progress.md`（git-ignored）
- **任务**：
  1. Task 1 — `logic.js` 纯逻辑 + 单测（TDD）
  2. Task 2 — `app.js` 新版接口 + 回退编排 + 构建产物
  3. Task 3 — Playwright mock 端到端验证（新版 / 多 PPT / 回退 / 401 / 回归）
  4. Task 4 — 版本 1.8.0 + README / `docs/apis.md` 同步 + 终审
- **流程**：每任务「实现 → 任务审查 → 修复循环（≤5 轮）」→ 整分支终审；台账逐任务记录（完成 / deferred minor / note）。
- **发布约定**：仓库 PUBLIC，任何推送 / 合并 / PR 操作前需用户确认；派发 subagent 一律 haiku 模型（沿用开发日志约定）。