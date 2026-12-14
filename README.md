# Clever VPN CRM

> 开源租户 CRM（White-label customer backend）· [Clever VPN SaaS 平台](https://www.clever-vpn.org) 的一部分

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![validate](https://github.com/clever-vpn/clever-vpn-crm/actions/workflows/validate.yml/badge.svg)](https://github.com/clever-vpn/clever-vpn-crm/actions/workflows/validate.yml)
![Node](https://img.shields.io/badge/node-22-339933)

**English summary** — The open-source tenant CRM of the Clever VPN SaaS platform. The platform
(<https://www.clever-vpn.org>) is the business foundation: lines, licences, activation codes and
billing are issued there. This CRM runs your customer-facing side — signup, login, orders,
subscriptions and payments. Deploy it in your own Cloudflare account and connect it to the
platform with a tenant API token.

## 和平台的关系

[Clever VPN SaaS 平台](https://www.clever-vpn.org) 是它的**业务底座**：账号体系、线路、许可与激活码由平台签发；
本 CRM 负责你的终端用户侧——注册、登录、订单、订阅、收款。

| 部分 | 谁提供 | 说明 |
|---|---|---|
| 终端用户侧（本仓库） | 开源 | 账号 / 订单 / 订阅 / 支付 / 站点 |
| 平台 cf-api | 平台 | 客户 / 线路 / 许可 / 激活码 / 计费 |
| 设计控制面（site-studio / app-studio） | 平台产品 | 站点与 App 的设计、闸门、发布 |
| 部署 | 你的 Cloudflare 账号 | 用租户 API Token 接平台 |

终端用户在 **App** 里注册/登录/付费；账号、订单与订阅由本 CRM 承载。CRM 通过**租户 API Token** 调 cf-api 完成：
建账号 → 签发激活码 → 查询订阅与许可。App 拿到激活码后直接向 cf-api 换取设备许可，
**许可不经过 CRM**。

```
终端用户 ──下载──▶ App ──注册/付费──▶ 本 CRM ──租户 API Token──▶ cf-api
                    │                                              │
                    │◀────────────── 激活码 ───────────────────────┘
                    └──激活码──▶ cf-api ──▶ 设备许可 ──▶ 连接 VPN
```

用户只面对一个 App，不需要知道 CRM / cf-api 的存在。
登录成功时 App 同时拿到 `crm_token`（会话）与 `platform_token`（= 激活码），**登录即持码**；
激活码用户既看不到也不需要输入/保管，退出登录时两者一起删除。

## 它不是什么

- **不是** cf-api 的模块（代码上）：CRM 不 import cf-api，只通过租户 API Token 调平台，
  可以部署在你自己的 Cloudflare 账号；**但平台是必要条件**，不接平台不是支持的部署方式
  （`CF_API_BASE` 默认 `https://api.clever-vpn.org`，见 [`docs/self-host.md`](docs/self-host.md)）。
- **不是**完整的 VPN 服务：线路、许可与连接由平台提供，CRM 不签发许可。
- **不是**面向终端用户的网站：没有 App 的品牌里，用户拿不到登录/收银台页面 —— 这些流程都在 App 内
  （客户端见 [`clever-vpn-app`](https://github.com/clever-vpn/clever-vpn-app)）。
- **不碰租户的钱**：支付走租户自己的商户号（支付适配器可插拔）；
- **不存 cf-api 的客户数据**：只保存"终端用户 ↔ 激活码 ↔ 订阅状态"。

## 环境要求

- **Node.js 22**（见 `.nvmrc`）、npm
- 本地开发用 wrangler（`npm ci` 安装）

## 本地开发

```bash
npm ci
npm run dev          # 构建后台 SPA + wrangler dev（后台 /admin/，接口 /api/*）
npm run dev:web      # 只起后台 SPA 的 Vite 开发服务器（5181，/api 代理到 8788）
npm run dev:local    # 本地全链：Vite 5181 + wrangler dev 8788（不启 Caddy）

npm run typecheck
npm test             # engine:check + check:check + 单元测试 + Workers 测试
npm run check:migrations
npm run template:check
npm run db:embed:check
```

本地联调环境（域名 + 反代 + 验证码回显）见 [`docs/local-dev.md`](docs/local-dev.md) 与
[`docs/local-dev-single.md`](docs/local-dev-single.md)。**不要在本地 deploy**，部署只走 GitHub Actions。

## 自托管（fork + CI，Workers Free 即可）

**部署只走 GitHub Actions，不在本地 build / deploy。**

1. Fork 本仓库。
2. 配 Secrets / Variables（Settings → Secrets and variables → Actions）：

| 类型 | 名称 | 说明 |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | Workers Scripts:Edit + D1:Edit（+ Account Settings:Read） |
| Secret | `APP_SECRET` | 随便一串 ≥32 长随机值，**唯一主密钥**：HMAC 一次性证明（退订链接 / mock 回调）+ AES-GCM 加密落库（网关密钥 / 商店凭据 / cf-api token）。换掉 = 已存的都要重填 |
| Secret | `SETUP_TOKEN` | **首次初始化管理员**的口令（如 `openssl rand -hex 24`）；不配则无法初始化管理员 |
| Secret | `RESEND_API_KEY` | 发信服务商 API key（与 Cloudflare Email Service 二选一，否则 App 无法登录） |
| Variable | `DEPLOY_ENABLED` | 自托管的 fork 设 `true`（上游仓库不设，工作流跳过） |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账号 ID |
| Variable | `EMAIL_FROM` | 发信人地址（域名需验证） |
| Variable | `STUDIO_SITE_URL` / `SITE_URL` | 站点必填：site-studio 地址与站点对外地址 |
| Variable | `CRM_TENANT_ID` | 可选 legacy override；新部署留空，token 测试后自动解析 |
| Variable | `D1_NAME` / `WORKER_NAME` / `CF_API_BASE` / `CLOUDFLARE_GATEWAY_ID` | 可选，有默认值（`CLOUDFLARE_GATEWAY_ID` 空 = AI 配置助手不启用） |

3. Actions → **deploy** → Run workflow。首次会自动 `wrangler d1 create`、创建 KV，
   并用 `scripts/render-config.mjs` 把参数渲染进 `wrangler.ci.jsonc` 再部署。
4. 打开 `https://<worker>/admin/`，用 `SETUP_TOKEN` 完成管理员初始化（邮箱 + ≥12 位密码）。
5. 打开输出的 `https://<worker>.workers.dev/__version` 核对 `code`；`tenant` 在后台保存 token 并测试后自动出现。
6. 进后台 **设置 → cf-api 对接**，粘贴 cf-api 后台「API 访问」页新建的 token
   （加密存进你自己的 D1；填好后点「测试连接」）。

部署与**数据库迁移**都由 GitHub Actions 执行（deploy 工作流先 `wrangler d1 migrations apply`
再部署），无需手工执行 SQL。

详细步骤、邮件/站点/AI 配置与排障见 [`docs/self-host.md`](docs/self-host.md)。
用 agent 自动实施可参考内置 skill [`.github/skills/white-label-crm/SKILL.md`](.github/skills/white-label-crm/SKILL.md)。

## 托管形态

不走自托管时，同一份代码由 Clever VPN 运营方以 Workers for Platforms 的分片方式托管：
每个租户一个 User Worker + 一个 D1，与自托管跑的是同一份 `src/` 与迁移链；托管侧不含任何业务代码。

## 目录

```
src/index.ts          Worker 入口（/health、/__version、/api/* 路由）
src/admin/            管理后台 API（认证 / 2FA / 会话 / 审计）
src/db.ts             数据库就绪探测（只读兜底；迁移谁执行见 docs/schema.md §1）
src/db/schema.ts      Drizzle schema（表结构的唯一来源）
src/db/schema-guard.ts 多租户门禁：租户第一次请求时按需迁移（single 不启用）
src/db/migrations.generated.ts 内嵌迁移 bundle（npm run db:embed 生成，勿手改）
migrations/           生产迁移链（drizzle-kit 生成；自部署由 CI 应用）
migrations-dev/       开发迁移链（reset 脚本生成，不入库）
web/                  管理后台 SPA（React + Vite，产物 web/dist/admin）
site-template/       官网静态站模板（独立部署，不进 CRM 构建；见其 README）
docs/                  全部文档见下表
```

### 文档

| 文档 | 内容 |
|---|---|
| [`docs/admin.md`](docs/admin.md) | 管理后台说明（认证、初始化、恢复、API） |
| [`docs/contract.md`](docs/contract.md) | 实现侧须知（契约正文由内部维护，不随本仓发布） |
| [`docs/domain.md`](docs/domain.md) | 领域模型（客户 / 订单 / 订阅 / 退款 / 礼品包） |
| [`docs/payments.md`](docs/payments.md) | 支付域（词表 / 状态机 / 网关与映射） |
| [`docs/payment-templates.md`](docs/payment-templates.md) | 支付模板与 [schema](docs/payment-templates.schema.json) |
| [`docs/protocols/`](docs/protocols/) | 可插拔支付协议（ai / prague / qwgua / xarrpay-native / yihong） |
| [`docs/plans.md`](docs/plans.md) | 套餐模型与残值换购（销售策略的唯一出处） |
| [`docs/promotion.md`](docs/promotion.md) | 促销（两层模型 + 必要性判断 + 不做什么） |
| [`docs/marketing.md`](docs/marketing.md) | **租户营销手册**（按场景查配置：用什么 / 怎么设 / 注意什么） |
| [`docs/schema.md`](docs/schema.md) | 表结构（Drizzle + D1，字段/索引/迁移） |
| [`docs/site-storage.md`](docs/site-storage.md) | 站点存储布局（R2 + KV） |
| [`docs/release.md`](docs/release.md) | 发布与版本（tag 规则） |
| [`docs/local-dev.md`](docs/local-dev.md) | 本地联调环境（域名 + 反代 + 验证码回显） |
| [`docs/local-dev-single.md`](docs/local-dev-single.md) | 单租户本地全链 |
| [`docs/self-host.md`](docs/self-host.md) | 自托管部署指南 |
| [`docs/app-crm-history.md`](docs/app-crm-history.md) · [`docs/contract-review.md`](docs/contract-review.md) | 历史与契约评审记录 |

## 契约与兼容性

- 对外接口：`/api/app/v1/*`（App / Site 使用，路径内只加不改）与 `/__version`。
- CRM ⇄ cf-api 的契约由内部维护，不随本仓发布；[`docs/contract.md`](docs/contract.md) 只保留实现侧须知。
- 新增能力先在内部契约确认，再改实现；实现侧事实变化时同步更新 `docs/contract.md`。

## 测试与检查

| 命令 | 跑什么 |
|---|---|
| `npm run typecheck` | `tsc --noEmit`（Worker + 后台 SPA） |
| `npm run engine:check` | 站点渲染器编译产物与源码一致 |
| `npm run template:check` | 默认站点模板与 `site-template/` 一致 |
| `npm run db:embed:check` | 内嵌迁移 bundle 与 `migrations/` 一致 |
| `npm run check:migrations` | 迁移链结构 / 不可变 / 与 schema 同步 |
| `npm test` | `engine:check` + `check:check` + 单元测试 + Workers 测试 |

PR 上 `validate` 工作流跑上面全部检查并额外验证后台 SPA 可编译。

## 参与贡献

- 先读 [`CONTRIBUTING.md`](CONTRIBUTING.md)；issue 用模板提。
- **安全漏洞不要开 issue**，见 [`SECURITY.md`](SECURITY.md)。
- `main` 要求 PR 且 `validate` 通过。

## License

[AGPL-3.0](LICENSE)。注意 AGPL §13：修改后通过网络向用户提供服务的，需要向这些用户提供对应源码。
