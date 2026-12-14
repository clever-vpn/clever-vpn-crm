# 协作规则

## 环境

- Node.js 22（见 `.nvmrc`）、npm；本地开发用 `npm ci` 安装依赖。
- 部署只走 GitHub Actions；本地只跑 `npm run dev`（或 `npm run dev:local`），**不要本地 deploy**。

## 分支与合并

- **禁止直接推 `main`**：GitHub 上 `main` 要求 PR + `validate` 通过；本地钩子也会在 `pre-push` 拦下。
- 一个改动 = 一个分支 + 一个 PR。
- 分支命名：`feat/xxx`、`fix/xxx`、`docs/xxx`、`chore/xxx`。

先启用本地钩子：

```bash
git config core.hooksPath .githooks
```

## 提交信息

Conventional Commits，**中文描述**，合并后带 PR 号：

```
feat(admin): 开通预置示例草稿
fix(domains): 主机与记录值分开复制
docs(self-host): 补 SETUP_TOKEN 说明
```

类型：`feat` `fix` `chore` `docs` `refactor` `test` `perf`。

## PR 必须通过的检查

`validate` 工作流（PR / push main）跑：

- `npm run typecheck`（Worker + 后台 SPA）
- `npm run engine:check`（站点渲染器编译产物与源码一致）
- `npm run template:check`（默认站点模板与 `site-template/` 一致）
- `npm run db:embed:check`（内嵌迁移 bundle 与 `migrations/` 一致）
- `npm run check:migrations`（迁移链结构 / 不可变 / 与 schema 同步）
- `npm test`（`engine:check` + `check:check` + 单元测试 + Workers 测试）
- `npm run build:web`（后台 SPA 可编译）

本地等价命令见 README「测试与检查」。

## 生成物纪律

改动下面这些源码后必须重新生成，否则 CI 会红：

- 改 `src/db/schema.ts` → `npm run db:generate`，再 `npm run db:embed`
- 改站点渲染器 → `npm run engine:sync`
- 改 `site-template/` → `npm run template:gen`

对应的 `--check` 版本都在 `validate` 里，不要靠记性。

## 契约

- 对外接口：`/api/app/v1/*`（路径内只加不改）与 `/__version`。
- CRM ⇄ cf-api 的契约由内部维护，不随本仓发布；新增能力先在内部契约确认，再改实现，
  并同步 [`docs/contract.md`](docs/contract.md) 的实现侧须知。
- 表结构以 `src/db/schema.ts` 为唯一来源；迁移动 `migrations/`，不要手改已发布的迁移。

## 目录所有权

| 目录 | 谁能改 |
|---|---|
| `docs/`、`site-template/` | 任何贡献者 |
| `src/`、`migrations/`、`web/`、`workers/` | 任何贡献者，需过 `validate` 与维护者审核（见 `CODEOWNERS`） |

## 发布

线上跑的就是最新 tag，自动发布只 bump patch。规则见 [`docs/release.md`](docs/release.md)。

## 安全

安全漏洞**不要开公开 issue**，按 [`SECURITY.md`](SECURITY.md) 私下报告。
