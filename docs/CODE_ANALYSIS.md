# 代码分析（code analysis）

面板「代码分析」页签把「读需求 + 读代码 → 划分业务/特殊功能模块 → 逐模块分析对外接口」这套动作拆成两次对话任务：一次生成模块骨架，一次分析单个子功能。所有产物写在代码文件夹内，目录结构是事实来源，`manifest.json` 只是增强。

## 用户流程

1. 选择**代码文件夹**和**需求文件**（都必须位于当前项目内）。
2. 点「开始分析」：宿主创建产物根、渲染首次提示词；面板新建工作区会话并直接把提示词送进去（发送失败则预填草稿）。
3. agent 在产物根写 `00-代码结构分析.md`、`manifest.json` 和 `功能模块/{业务功能模块,特殊功能模块}/<子功能>/00-功能综述.md`。
4. 面板点「刷新」读取产物，列出子功能；点「分析模块」生成接口分析提示词并送进新对话，产物为 `<子功能>/接口分析.md`。
5. 面板按 `接口分析.md`、`00-功能综述.md` 与回写的会话状态派生子功能状态（未分析 / 进行中 / 已停滞 / 已完成 / 有警告）。

## 产物目录

```text
<代码文件夹>/代码分析/<需求名>-<yyyyMMdd-HHmmss>/
├── 00-代码结构分析.md
├── manifest.json
└── 功能模块/
    ├── 业务功能模块/
    │   └── <子功能>/
    │       ├── 00-功能综述.md
    │       └── 接口分析.md
    └── 特殊功能模块/
        └── <子功能>/
            ├── 00-功能综述.md
            ├── 01-<步骤>.md        # 业务流程类可有多个步骤文件
            └── 接口分析.md
```

- 子功能目录名只允许单段，父目录必须与 `kind` 一致。
- 业务流程的每个步骤是子功能目录里的 `NN-<步骤>.md`，不再额外建两级目录。
- `接口分析.md` 必须由代码定位接口并给出 `文件:行` 证据；需求文档只用于确定范围与命名。

## manifest.json

```json
{
  "schema": "dsh-code-analysis.manifest/1",
  "taskId": "ca-20261124-143012-abcd",
  "generatedAt": "2026-11-24T06:30:12.000Z",
  "source": { "codeFolder": "src", "requirementFile": "requirements/需求.md" },
  "structureFile": "00-代码结构分析.md",
  "subfunctions": [
    {
      "kind": "business",
      "specialKind": null,
      "name": "订单查询",
      "dir": "功能模块/业务功能模块/订单查询",
      "domain": "订单",
      "description": "按条件分页查询订单。",
      "requirementRefs": ["需求 1.1"],
      "codeRefs": ["OrderController.java:20"],
      "match": "matched",
      "steps": [],
      "summaryFile": "功能模块/业务功能模块/订单查询/00-功能综述.md",
      "interfaceFile": "功能模块/业务功能模块/订单查询/接口分析.md"
    }
  ]
}
```

约束：

- 最多 300 条；`name` 1–60；`dir` 必须匹配 `^功能模块/(业务功能模块|特殊功能模块)/[^/]+$`，唯一且真实存在、非符号链接。
- `specialKind` 取 `null|scheduled|workflow|mq|batch|other`；`match` 取 `matched|requirement_only|code_only`。
- 清单缺失、JSON 损坏、schema 不匹配或条目非法时回退目录扫描（两个模块父目录的直接子目录），并把原因放进 `warnings`；任何清单异常都不会让接口 500。
- 子功能状态优先级：`done`（接口文件非空）→ `warning`（接口为空或综述缺失）→ `pending`（已提交会话且未超 30 分钟）→ `stalled` → `unanalyzed`。任务 phase：`missing/preparing/failed/submitted/incomplete/ready/idle`。

## HTTP API

所有接口均为 `POST /api/dsh-project-db/v1/code-analysis/*`，先解析当前项目；成功 `{ ok: true, ... }`，失败 `{ ok: false, error: { code, message, category } }`。

| 路径 | 请求 | 作用 |
| --- | --- | --- |
| `/browse` | `{ path?, mode: "dir"\|"file" }` | 列出项目内单层目录/文件（≤300），供选择器使用 |
| `/inspect` | `{ codeFolder, requirementFile }` | 预检两输入，返回路径、需求文件元信息、扫描统计、Git 基线、历史产物 |
| `/prepare` | 同上 | 创建产物根与任务记录，返回 `task`、`taskCard`（首次提示词）、`output` |
| `/state` | `{ taskId }` | 读取清单/目录并派生 phase、子功能状态、计数 |
| `/module-prompt` | `{ taskId, dir }` | 生成指定子功能的接口分析提示词与目标文件 |
| `/tasks` | `{}` | 当前项目最近 10 个任务（展示字段） |
| `/tasks/session` | `{ taskId, scope: "structure"\|"module", dir?, sessionId, status? }` | 回写会话 ID 与提交状态（`sent` 归一为 `submitted`） |

`taskId` 形如 `ca-20261124-143012-abcd`，只允许 `^ca-\d{8}-\d{6}-[a-z0-9]{4}$`。

## 错误码

| code | HTTP | 场景 |
| --- | --- | --- |
| `CODE_ANALYSIS_INPUT_REQUIRED` | 400 | 未选代码文件夹/需求文件 |
| `CODE_FOLDER_NOT_FOUND` | 400 | 代码文件夹不存在 |
| `CODE_FOLDER_NOT_DIR` | 400 | 代码文件夹不是目录 |
| `CODE_FOLDER_OUTSIDE_PROJECT` | 403 | 代码文件夹在项目外或经由符号链接逃逸 |
| `CODE_FOLDER_IS_OUTPUT` | 400 | 把 `代码分析` 产物目录当代码文件夹 |
| `REQUIREMENT_FILE_INVALID` | 400 | 需求文件缺失、非文件、空文件、`.doc` 或不在项目内 |
| `REQUIREMENT_TOO_LARGE` | 413 | 需求文件超过 20 MiB |
| `OUTPUT_CREATE_FAILED` | 500 | 产物根创建失败或路径超长 |
| `TASK_NOT_FOUND` | 404 | 任务不存在/不属于当前项目 |
| `TASK_OUTPUT_MISSING` | 410 | 任务存在但产物根已删除 |
| `MODULE_NOT_FOUND` | 404 | 清单/目录里没有该 `dir` |
| `PROMPT_RENDER_FAILED` | 500 | 模板变量缺失或残留 `{{` |
| `PROMPT_TOO_LARGE` | 500 | 提示词超过 64 KiB |
| `PATH_ESCAPE` | 400 | 路径含 `..`、绝对路径、非法字符或符号链接 |
| `BROWSE_LIMIT_EXCEEDED` | 400 | 浏览参数越界 |

## 安全与限制

- 项目根、代码根都用 `realpath`；两个输入逐段 `lstat`，拒绝任何符号链接；产物根逐段创建后再次 `realpath` 复验。
- 需求文件白名单 `.md/.txt/.docx/.pdf`；`.doc` 不解析。读取上限 20 MiB，接口分析结果读取上限 8 MiB。
- 扫描跳过 `.git`、`.idea`、`node_modules`、`vendor`、`dist`、`build`、`target` 等目录与所有以 `.` 开头的目录，也跳过代码根第一层的 `代码分析`；默认最多 50,000 文件、深度 24、1.5 秒。
- 提示词模板版本 `code-analysis.prompt/1`；渲染时所有 `{{...}}` 必须被替换。
- 审计只记录动作、任务、项目、结果与路径，不记录提示词全文或源码内容；`browse`/`tasks` 是纯读，不审计。
- 任务记录在宿主数据目录 `code-analysis/tasks.json`（0600，原子写，最多 100 条，按项目隔离；损坏文件重命名为 `.broken-<ts>` 后从空表继续）。

## 测试

```bash
node --test test/unit/code-analysis-core.test.js
node --test test/unit/code-analysis-state-service.test.js
node --test test/integration/code-analysis-http.test.js
npm test
```

真实样例可用 `测试代码/payrollstandard`（Java/Maven 多模块）走一遍：选代码根与 `requirements/*.md`，确认产物根、清单、子功能列表、模块提示词与 `接口分析.md` 的生成。