# 自托管指南

> 🤖 **用 agent 自动实施**：本仓库内置 skill `.github/skills/white-label-crm/SKILL.md`。
> 在 fork 里对 Copilot 说「按 white-label-crm skill 部署」，它会带你配完
> Secrets/Variables、跑 `deploy` 工作流并用 `/__version` 验收。
>
> **保证边界**：只保证缺省配置（只改 GitHub 里的 Secrets/Variables）下的部署正确。

> 目标：租户用自己的 Cloudflare 账号，把 CRM 跑在自己的域名下。**Workers Free 即可启动**（D1 免费额度：5 GB 存储、500 万行读/天、10 万行写/天）。

## 前置

- Cloudflare 账号（免费即可）
- 一个域名（可以稍后再配；先用 `*.workers.dev` 也能跑）
- 一个 **cf-api 租户 API Token**（`cv_api_…`）——**部署时不需要**，部署后在后台
  「设置 → cf-api 对接」里填。没有它 CRM 核心（登录 / 客户 / 套餐 / 订单）仍可用，但
  app-studio / site-studio、AI 配置助手、站点发布不可用；平台侧负责租户身份、计量与对账。
  不接平台不是支持的一种部署方式。
- 一个 **site-studio 地址**（`STUDIO_SITE_URL`）——**要做站点就必须接**（见下）

> **站点功能需要 studio，自部署也一样。** studio 不区分自部署/托管：它只认
> `STUDIO_CRM_BASE`（CRM 地址，会话里带）与 cf-api 的 `verify-tenant`（判租户），
> 而这两样你的部署已经有了。所以把 `STUDIO_SITE_URL` 指向你用的那个 studio 即可。
> **不接 studio = 站点发不出去、设置也改不了**：默认模板只是设计器里的起点，不会直接上线；
> 站点设置随草稿走，也只能在设计器里改；
> CRM 后台的「发布站点」只负责重发设计器里做过的站。其余功能（套餐、订单、客户）不受影响。

## 0. 为什么必须走 CI

**部署只有一条路径：GitHub Actions。** 不要在本地 `git clone` 后 build/deploy。

理由：租户大多是"不懂 Cloudflare 的运营者"，本地环境（Node 版本、wrangler 版本、
Cloudflare 登录态）每次都能踩坑；而 CI 是**可复现、可审计、可升级**的：
参数存在仓库里，谁点的、什么时候点的、部署了哪个 commit 都有记录。

本地只用于开发：`npm run dev` 起一个 `wrangler dev`（端口 8788）。

## 1. Fork

Fork `clever-vpn/clever-vpn-crm`。**建议设为 Private**（仓库里会出现你的租户参数），
Private fork 的 Actions 消耗你自己的分钟数（Free 额度 2000 分钟/月，CRM 一次部署约
1 分钟）。

## 2. 配置 Secrets / Variables

仓库 → **Settings → Secrets and variables → Actions**：

Secrets（加密，不可读回）：

| 名称 | 内容 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API Token，权限：**Workers Scripts:Edit** + **D1:Edit**（+ Account Settings:Read） |
| `APP_SECRET` | 随便一串 ≥32 字符的随机值，**唯一的主密钥**：① HMAC 一次性证明（退订链接 / mock 回调）② AES-GCM 加密落库（网关密钥 / 商店凭据 / cf-api token）。两个用途用派生后不同的字节。换掉 = 已发出的退订链接失效 + 已存的密钥全部要重填，**定了就别换** |
| `SETUP_TOKEN` | 管理后台首次初始化口令（`openssl rand -hex 24`）；不配则不能初始化管理员 |
| `RESEND_API_KEY` | 发信服务商 API key（与 `EMAIL` 绑定二选一，见下方"邮件"一节） |

Variables（明文）：

| 名称 | 必填 | 说明 |
|---|---|---|
| `DEPLOY_ENABLED` | ✅ | 自托管的 fork 设 `true`；上游仓库不设，deploy 工作流跳过。它不是租户 id/token |
| `CRM_TENANT_ID` | – | 可选 legacy override。新部署留空：保存 cf-api token 后点「测试」，CRM 会自动解析出租户 id |
| `CLOUDFLARE_ACCOUNT_ID` | ✅ | Cloudflare 账号 ID |
| `CF_API_BASE` | – | 默认 `https://api.clever-vpn.org`（我们的平台）。**部署前提就是接这个平台**；只有预发 / 灰度才改 |
| `D1_NAME` | – | 默认 `clever-vpn-crm` |
| `WORKER_NAME` | – | 默认 `clever-vpn-crm` |
| `EMAIL_FROM` | – | 发信人地址（如 `noreply@your-domain.com`，域名需验证）；**与传输一起才算"邮件就绪"** |
| `STUDIO_SITE_URL` | 站点必填 | site-studio 的地址（如 `https://site-studio.clever-vpn.org` 或你自己的）。**不配就没有站点上线路径** —— 后台「打开设计器」会报 `studio_not_configured` |
| `SITE_URL` | 站点必填 | 站点对外地址（`site-serve` 绑的域名）。只用于给租户一个「点开看线上」的链接；不配就是不给链接，**绝不拿 CRM 的 origin 冒充** |
| `CLOUDFLARE_GATEWAY_ID` | – | 可选：AI 配置助手用的 AI Gateway 名称（空 = 不启用，见 §2.6） |
| `CLOUDFLARE_AI_MODEL` | – | 可选：模型覆盖；空 = `deepseek/deepseek-flash` |

> `CLOUDFLARE_API_TOKEN` 建议单独建一把、只给这个仓库用；它是"能改你 Cloudflare
> 账号"的密钥，不要复用主账号 token。

## 2.5 邮件（App 登录的前提）

**App 是无密码登录（普通用户只有邮箱验证码）⇒ 没配邮件，用户就无法注册/登录。**
（管理员可为单个 App Store 审核账号另开审核码，见 `docs/admin.md` §4.4；不影响这条前提。）
所以这一节实际上不是可选项：

| 事项 | 配了 | 没配 |
|---|---|---|
| App 用户登录 | ✅ | ❌ `503 email_unavailable` |
| 管理后台登录 | 密码 **或** 邮箱验证码 | 只有密码 |
| 忘记后台密码 | 邮箱验证码自助重置 | 用 Cloudflare 账号进 D1 重置（`docs/admin.md` §4） |

两种传输二选一（**不需要额外开关，配置即生效**）：

1. **Cloudflare Email Service**：`wrangler.jsonc` 加 `send_email` 绑定，并设 `EMAIL_FROM`；
2. **Resend**：设 `RESEND_API_KEY`（secret）+ `EMAIL_FROM`。

配置完打开 **设置 → 邮件发送 → 发送测试邮件** 验一下——
"配了 binding"不等于"能发"（域名未验证、额度耗尽都会失败）。

### 礼包通知与配额（同一套发信通道）

礼包是**用户自己来领**的（货架，见 [`marketing.md` §0.3.1](marketing.md)）。领取成功后
可以给他发一封**收据**（默认**不发**：结果已经同步显示在页面上）。它走的是**同一个**
发信通道，所以要提前知道三件事：

| 项 | 说明 |
|---|---|
| **每日配额** | Cloudflare Email Service 有账号级日配额（示例 5000/天）。后台「设置 → 每日发信配额」填真实值，**缺省 5000**、软上限取 90% —— 留下的 10% 是给**验证码**的（App 是无密码登录，配额吃干净等于用户登不进来） |
| **配额用尽** | 不会丢：通知留在表里，**顺延到次日**再发；权益不受影响，只是晚点告诉他 |
| **退订** | 每封带 `List-Unsubscribe`（一键退订），只退**营销类**（礼包收据）；验证码与订单结果不受影响 |
| **退订链接的前置** | 需要 `SITE_URL`（退订页与"去领取"按钮都是绝对地址）和 `APP_SECRET`（签名）。没配 `SITE_URL` 时邮件里不放按钮和退订入口 —— 生产环境请务必配 |

> 合规提醒：Cloudflare Email Service **只用于交易类邮件**。不要拿它发促销群发
> （"全场 8 折""限时抢购"），那会打掉发信域名信誉，**连带验证码登录一起挂**。

## 2.6 AI 配置助手（可选）

后台「接口配置」里的「AI 配置助手」可以把厂商接口文档生成 v2 模板草稿。
**默认关闭**：与 site-studio 同一套 —— AI binding → Cloudflare **AI Gateway**，
厂商 key 只在网关的 **BYOK**，Worker 里没有任何厂商密钥。

开启步骤：

1. Cloudflare 控制台 → **AI → AI Gateway**，建一个网关（名字自取，如 `crm`）；
2. 在该网关里加 **DeepSeek BYOK key**，别名用 `default`
   （binding 路径只读 `default` 别名）；
3. 仓库 → Settings → Variables 设 `CLOUDFLARE_GATEWAY_ID` = 网关名；
> **AI 前会读账户状态 + 真实余额**：CRM 会调 cf-api 的
> `GET /api/v1/account/status`（用上面「cf-api 对接」里保存的租户 token）。
> 读不到、账户不是 `active`、或 `real_balance <= 0` 时 AI 会被暂停
> （`403 ai_account_blocked` / `ai_insufficient_balance`、`503 ai_gate_unreachable`），
> 其余功能不受影响。**没有保存 token 时 AI 也不可用**；token 是 AI 的前提，但不是部署的前提。

4. 重新跑一次 deploy（`ai` binding 已在 `wrangler.jsonc`；deploy 会把
   `CLOUDFLARE_GATEWAY_ID` 渲染成你设的 Variable，不设就是空 = 不启用）。
   本地 `npm run dev:local` 默认连线上网关 `studio`，需要先 `wrangler login`；
   自部署测试自己的网关时用 `CLOUDFLARE_GATEWAY_ID=<你的网关> npm run dev:local`。

模型默认 `deepseek/deepseek-flash`（`CLOUDFLARE_AI_MODEL` 可覆盖），走 **provider-native +
网关 BYOK**，用你自己的 DeepSeek key 即可，不需要 Cloudflare credits。每条请求都带 `metadata`：

| 键 | 值 |
|---|---|
| `tenant` | token 的 `/account/status` 解析出的 `accounts.id`（不再要求部署时 `CRM_TENANT_ID`） |
| `product` | `crm` |
| `task` | `gateway-mapping` |

**自托管的 AI 走你自己的 Cloudflare 账号/AI Gateway/BYOK**：cf-api 看不到这张网关的日志，
所以**不会产生 `ai_charged`、不扣你的平台余额**；平台只按上面的账户状态/余额决定
“能不能用”（ADR 0018）。托管 CRM/两个 studio 的 AI 才由 cf-api 按 `metadata.tenant`
聚合计费。请求还带 `cf-aig-collect-log-payload: false`，网关日志不存 prompt / response。

- 不配 `CLOUDFLARE_GATEWAY_ID` ⇒ 服务端 `ai_unavailable`，面板只显示「未配置」，
  模板导入/手填不受影响；
- 生成时会把**你粘贴的文档正文**经网关发给 DeepSeek；**别把凭据、商户号贴进文档**；
- 每小时最多生成 20 次；模型/上游失败只回稳定错误码，不回显厂商报文；
- AI 只产草稿：不自动保存、不自动发布，应用后仍要完成「创建 + 查单」测试（开启回调验证时还要真实回调）。

## 3. 跑一次 deploy

Actions → **deploy** → **Run workflow**（`main` 分支）。

工作流做的事（全部在 CI 里，你不需要本地执行任何命令）：

1. `npm ci` → `npm run typecheck` → `npm test`；
2. `wrangler d1 list` 找 `D1_NAME`，**不存在就 `wrangler d1 create`**（幂等）；
3. `node scripts/render-config.mjs` 把 D1 id 与租户参数渲染进 `wrangler.ci.jsonc`；
4. `wrangler deploy --config wrangler.ci.jsonc`；
5. `wrangler secret put APP_SECRET`；
6. 在 run 的 Summary 里打印 Worker URL 与验证命令。

因为第 4 步先于第 5 步，**首次部署后要再跑一次**（或等 secrets 生效后调用一次业务
路径）。正常升级时 secrets 已存在，一次即可。

验证：

```bash
curl -s https://<worker>.workers.dev/health      # {"status":"ok"}
curl -s https://<worker>.workers.dev/__version   # code/contract/tenant
```

`tenant` 应等于 token 解析出的 cf-api 租户 ID；`null` = 还没保存 token/测试，或旧一次部署的地址。

建管理员：打开 `https://<worker>.workers.dev/admin/`，用 `SETUP_TOKEN` + 邮箱 + 密码（≥12 位）
创建唯一的管理员账号；之后可自行开启 TOTP 两步验证。若忘记密码/丢失 2FA，见
[`docs/admin.md`](admin.md) §4（用 Cloudflare 账号直接改 D1）。

建表由 deploy 工作流里的 `wrangler d1 migrations apply --remote` 完成（先迁移、再部署），
无需手工执行 SQL。


## 4. 绑定域名（可选）

在你自己的 Cloudflare zone 里给这个 Worker 添加 **Custom Domain**（不是 route），
证书由 Cloudflare 自动签发。这是**后台域名**。

品牌网站域名同理：给 `site-serve` 那个 Worker 添加 Custom Domain，并让
`KV[host:<域名>]` 指向 `{ tenant_id, slot, status }`。自部署没有「平台代绑」，
后台的「域名」页只显示这些说明。

## 5. 升级

同步上游仓库后 merge 到 `main`（或在 Actions 里对 `main` 重跑 **deploy**）。
**不要**在本地 deploy：CI 会用同一套参数、同一份渲染逻辑重新部署。

升级时工作流会先应用增量迁移（迁移必须向后兼容；见 `migrations/`
顶部约束）。

## 6. 备份与迁移

- 快照（在本地可执行，只是只读导出）：
  `npx wrangler d1 export clever-vpn-crm --remote --output backup.sql`
- Cloudflare 控制台的 D1 页面有 **Time Travel**（Free 7 天 / Paid 30 天）可回滚
- 想搬到我们的托管 CRM：把 `backup.sql` 交给我们导入即可（schema 同版本）

> **从托管 Panel 迁到自部署**：Panel 页「导出数据」下载 `*.sql` → 新建空 D1 后
> `npx wrangler d1 execute <db> --remote --file=backup.sql` → 用**新的** `APP_SECRET`
> 部署；支付/商店/cf-api token 的密文解不开，需在后台重填。

## 常见问题

| 现象 | 原因 |
|---|---|
| deploy 工作流一直 **skipped** | 没配 Variable `DEPLOY_ENABLED=true`（上游仓库不设，空值即跳过） |
| `Authentication error` / `Authentication failed` | `CLOUDFLARE_API_TOKEN` 缺 **D1:Edit** 或 **Workers Scripts:Edit** |
| `A worker with this name already exists` | `WORKER_NAME` 被别的项目占用；换一个名字 |
| 部署成功但 `/__version` 里 `tenant` 为 `null` | 还没在「设置 → cf-api 对接」保存 token 并点「测试」；测试后自动解析，无需重跑部署 |
| 业务接口 401 / 502 | Worker secrets 没写入（首次部署需再跑一次） |
| 付款成功但订单一直「待落账」 | 后台**设置 → cf-api 对接**里没填 token，或 token 已删；填好后点「重试卡住的订单」 |
| `D1_ERROR: no such table` | 首次请求还没触发迁移；访问一次 `/health` 之外的路径，或检查 D1 是否绑到了正确的 `database_id` |
| 调用 cf-api 返回 401 | 后台里填的 token 不是租户 token，或已在 cf-api 侧删除 |
| 调用 cf-api 返回 403 | 访问了未开 `apiAccess` 的模块；当前只有 `customers` 可用 |
| 激活码兑换失败 | 码就是 `customers.code`（16 位）；客户被冻结/过期会被 App 报 `CustomerFrozen`。语义见 `docs/contract.md` 指向的权威契约 |

## 附：不用 CI 的等价命令（仅排障用）

CI 挂掉又急着上线时才这么干，事后请把参数补回 Variables，否则下次 CI 会盖掉：

```bash
npm ci
npx wrangler d1 create clever-vpn-crm     # 已存在会报错，忽略
D1_DATABASE_ID=<uuid> node scripts/render-config.mjs
npx wrangler deploy --config wrangler.ci.jsonc
printf '%s' "$APP_SECRET" | npx wrangler secret put APP_SECRET --config wrangler.ci.jsonc
```

