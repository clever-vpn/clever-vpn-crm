# 管理后台

> Last updated: 2026-12-15 — 契约/接口变更请同步本文件与 `docs/contract.md`。

定位：**单个管理员账号**的租户运营控制台。不是 SaaS 后台，不做多租户、不做角色模型。

## 1. 结构

同一个 Worker、同一个 D1，三个面：

| 路径 | 内容 | 鉴权 |
|---|---|---|
| `/` | **管理后台入口**（React + Vite SPA，产物落在 `web/dist/admin/`）；配了 `SITE_URL` 的自托管则 302 到官网，后台改挂 `/admin/` | Cookie 会话 |
| `/admin`, `/admin/*` | 302 到上面的规范路径（`/admin/plans` → `/plans`）。**真文件**（`/admin/assets/*`）不受影响 | 公开 |
| `/plans`, `/settings`, `/settings/security`, `/settings/audit` … | SPA 深链接，回落 `admin/index.html`，前端按 pathname 选页 | Cookie 会话 |
| `/api/admin/*` | 管理后台 API | Cookie 会话（`/bootstrap`、`/setup`、`/login*` 公开） |
| `/api/app/v1/*` | App 与静态站共用的接口（契约由内部维护） | Bearer 或 Cookie |

**官网不在这个 Worker 里。** 静态站（首页 / 定价 / 登录 / 我的 / 条款）独立部署，
可以是完全不同的域名，通过 `Authorization: Bearer <session_token>` 调 `/api/app/v1/*`。
模板见 [`../site-template/`](../site-template/README.md)。

这样做的好处：官网与后台**不同源**，租户（或 AI）在官网上写的脚本碰不到 `/api/admin/*`；
CRM 也不必应付各家浏览器的第三方 Cookie 政策。代价是登录态存在浏览器 `localStorage`
（见模板 README 的取舍说明）。

两个配置项决定它怎么工作（`wrangler.jsonc` 的 vars）：

| 变量 | 作用 |
|---|---|
| `SITE_URL` | 访问 CRM 根路径时 302 到官网。留空只显示部署提示 |

> **跨域不需要配置。** `/api/app/v1/*` 对所有 origin 回 `Access-Control-Allow-Origin: *`
> （不带 `Allow-Credentials`）。CORS 是浏览器规矩，不是信任名单 —— curl 能伪造一切，
> 白名单的唯一效果是"站点绑了新域名就读不到数据"。租户绑自定义域名时**不用改任何配置**。

### 1.1 侧栏与「应用」页的指南

侧栏（`web/src/pages/Shell.tsx` 的 `NAV`）：一级只放每天点的四项，其余四个分组按使用频率排：

`概览 · 客户 · 订单 · 套餐 · 营销▾ · 支付▾ · 工具▾ · 设置▾`

- **工具** = 网站 / 应用 / 域名。这三项在 CRM 里只提供**入口与开关**（网站/应用的实际编辑在
  设计器里，域名的实际绑定在 cf-api），初始化后偶发使用，不占一级位。
- **不叫「产品」**：VPN 业务里“产品”就是套餐，两个词会打架，零技术租户会把两组搞混。
- 分组判据：**本页只提供入口或开关、不在本页完成实际操作的**才进这一组；有实质业务的
  （营销 / 支付）进各自业务分组。不设“其他/杂项”。
- 默认展开的分组只有「营销」「支付」（每天会点）；「工具」「设置」默认收起 —— 四个分组全展开
  是 21 行，侧栏在 900px 高的屏幕上会切掉最后几项。当前页所在的分组由 `Shell` 的 effect
  自动展开，所以直接打开 `/app`、`/site` 不会找不到选中项；「设置」在头像菜单里另有直达入口。
- 「套餐」用价签图标：原来的 2×2 方格和「工具」分组图标几乎一样，零技术租户分不清。
- 应用页右上角的「使用指南」（`web/src/pages/AppGuide.tsx`，**居中弹窗**）：标题直接说
  "新建 App 需要绑定 GitHub 账号"，正文三步（登录/注册 → 安装我们的工具 → 回到设计器），
  中间嵌 `web/src/assets/github-app-install.png` —— **真实的 GitHub 安装页截图**，账号名
  已替换成「你的账号」，图上三个红圈对应"确认账号 / 保持默认 / 点绿色 Install"。
- 截图要更新时：重新截一张 → 覆盖 `assets/github-app-install.png` → 按同样三处重画红圈；
  文案只改 `web/src/pages/app-guide.ts`。
- 指南**不给 GitHub 安装页直链**：安装回调要校验一次性 state cookie，从 GitHub 直接装会撞
  「这次安装不是从刚才那一步发起的」。最后一步只能回面板点「新建 App」。
- 文案的唯一来源是 `web/src/pages/app-guide.ts`；`test/web/app-guide.test.ts` 会拦住
  实现词（仓库 / 分支 / PR / OAuth…）和"直链安装页"。

### 1.2 设置页组织

侧栏「设置」是分组，分以下页面，不再把所有内容堆在 `/settings`：

| 路径 | 页面 | 放什么 |
|---|---|---|
| `/settings` | 系统设置 | 邮件发送、每日发信配额、CF API 对接、实例 ID（高级） |
| `/settings/security` | 账号安全 | 修改密码、两步验证 + 登录设备摘要 |
| `/settings/security/devices` | 登录设备 | 账号安全摘要的详情页：完整会话列表、踢出、退出其它设备；不进侧栏 |
| `/settings/review-codes` | 审核码管理 | 查询/编辑 App Store 审核账号的备用登录码；默认只列已启用的，按邮箱可搜任意客户 |
| `/settings/audit` | 审计日志 | 只读的管理员操作记录，可刷新、选最近 50/100/200 条 |

账号安全也可从头像菜单直接进入。密码、2FA、会话属于“人”的安全操作，不是租户系统配置；
审计日志属于排查/追责入口，不是设置项。

## 2. 认证

- **一个账号**：`admin_users` 只有一行。需要多人时加 `role` 列即可（additive 迁移）。
- **密码**：PBKDF2-HMAC-SHA256，默认 5 万次迭代，存储格式
  `pbkdf2$sha256$<iters>$<salt>$<hash>`（salt/hash 为 base64url）。
  全站只有管理员登录会付这个 CPU 代价（App 用户无密码）；5 万次约 6ms，
  免费版 Workers 的单请求 CPU 就是 10ms。想要更硬：
  `wrangler secret put ADMIN_PBKDF2_ITERATIONS`（如 210000，最小 10000）。
  验证时按**存储里的迭代次数**计算，所以改默认值不会让旧密码失效。
- **会话**：`admin_sessions` 存 token 的 sha256，Cookie 为
  `crm_admin`（`HttpOnly; Secure; SameSite=Lax`，30 天滑动）。
  与 App 的 `Bearer session_token` **完全分离**，互不影响。
- **登录方式**：**密码**（永远可用）+ **邮箱验证码**（服务端配了发信才出现）。
  能力由 `GET /api/admin/bootstrap` 的 `methods` 上报，前端**不显示不可用的方式**。
  开发环境（`ENVIRONMENT != production`）验证码直接回显，不需要配邮件。
- **2FA（可选）**：TOTP（RFC 6238，SHA1/6 位/30 秒），绑定返回 secret 与
  `otpauth://` URI；前端用 URI **在浏览器本地生成二维码**，并保留可复制的 secret
  作为手动输入兜底，不展示原始 URI、不把 URI 发给第三方。开启后登录分两步：
  密码 → `crm_admin_pending`（5 分钟挑战）→ 6 位验证码。
  关闭 2FA 必须同时提供当前密码和当前 TOTP；只验密码等于第二因素可被密码绕过。
  **邮箱验证码登录也必须过这一步** —— 否则邮箱认证就成了绕过 2FA 的后门。
- **改密码**：可以用当前密码，也可以改用**发到当前绑定邮箱的验证码**（忘了旧密码时用）。
  改邮箱只能靠当前密码（验证码不能改邮箱，否则验证码=全权）。
- **CSRF**：所有写操作要求请求头 `x-crm-request: 1`（跨源请求无法静默携带自定义头，
  且本 Worker 不对 `/api/admin` 返回 CORS 头）。
- **限流 / 锁定**：同一账号连续 5 次密码错误锁定 15 分钟（429）。
- **人机校验（Cloudflare Turnstile，可选）**：**配了才生效**。
  - `TURNSTILE_SITE_KEY`（公开值，可放 `vars`）→ 通过 `/api/admin/bootstrap`
    的 `turnstile_site_key` 下发给前端；为 `null` 时前端**不渲染挂件**。
  - `TURNSTILE_SECRET`（`wrangler secret put TURNSTILE_SECRET`）→ 服务端校验。
    **未配置 = 完全不校验**，本地开发与不想开的自托管租户都不受影响。
  - 校验点：`/setup`、`/login`、`/login/email/start`、App 的 `/api/app/v1/auth/send-code`
    （都是"公开且能花钱或能枚举"的入口）。已登录后的接口不校验。
  - 只配 `TURNSTILE_SECRET` 不配 `TURNSTILE_SITE_KEY` 会让登录**必然失败**
    （服务端要校验、前端又拿不到 site key）——两个一起配。

## 3. 首次初始化

不采用"谁先访问谁是管理员"。`/setup` 必须提供 **`SETUP_TOKEN`**：

1. 生成一串随机值，配进仓库 secret（见 `docs/self-host.md`）：
   `openssl rand -hex 24`
2. 部署完成后打开 `https://<worker>/admin/`，填口令 + 邮箱 + 密码（≥12 位）。
3. 建完立即生效；之后再访问看到的是登录页。

`SETUP_TOKEN` 缺失时 `/api/admin/bootstrap` 返回 `setup_configured:false`，
`/setup` 返回 503 并给出提示。

### 3.1 开通预置（示例草稿 + 自测网关）

全新租户第一次进后台时，概览页会自动调一次 `POST /api/admin/onboarding/seed`（零点击、失败静默），
把三个空页面铺成"可编辑的示例"：

| 预置 | 状态 | 说明 |
|---|---|---|
| 套餐「示例套餐 · 月付 30 天 100GB」 | **draft** | 价格 30 元、100 GB/月、30 天、3 台。草稿不上架也不能买 |
| 新客券「示例 · 新客立减 10%（未启用）」 | **draft** | 注册 7 天内可用；送达方式为自动展示（角标「新客立减 10%」），发布后才生效 |
| 邀请奖励「示例 · 邀请奖励（未启用）」 | **draft** | 奖励值是占位（30 天），等租户自己定 |
| 自测网关「自测网关（仅白名单可见）」 | **live** | `driver=mock`，白名单 = 唯一管理员的邮箱，两个支付方式都开；无需先测试或发布 |

四条纪律（评审时别改回去）：

1. **示例业务数据只写 draft，测试网关直接 live**：mock 网关不产生真实扣款，而
   `visibleGateways()` 强制要求白名单非空，等于关在管理员自己身上；测试支付入口
   仍然保留，但不需要先测试再发布才能使用。
2. **只跑一次**：三表全空 + 恰好一个管理员 + 没有 `settings.onboarding_seeded`。
   写成功才落 marker；租户删光示例也不会复活。
3. **不造客户 / 订单 / 订阅**：管理员不是付费客户（客户是 `auth_id` + 邮箱的付费身份），
   造一个会让「客户 1 / 订单 0 / 收入 0」进统计。要验证支付，mock 网关够了。
4. **不覆盖任何已有数据**：任一表非空就整条跳过，返回 `{seeded:false, reason}`。

## 4. 账号恢复

> 只要 Cloudflare 账号在手，一切都能找回来。**没有 `/recover` 端点**：
> 少一个可被攻击的入口。
>
> 顺序：① 配了邮件 → 登录页「忘记密码」（邮箱验证码自助重设）；
> ② 邮件没配 / 邮箱也进不去 / 2FA 丢失 → **走下面的 D1 重置**（这一条永远有效，
> 因为它不依赖任何一个外部服务）。

### 4.1 忘记密码（自助，未登录可用）

登录页密码框下方有「忘记密码？」（**只有服务端真能发信时才显示**）：

```
POST /api/admin/password/forgot   { email, turnstile_token? }   → 恒返回 { ok:true, cooldown:60 }
POST /api/admin/password/reset    { email, code, next }          → { ok:true }
```

- `purpose = admin_reset`：与「邮箱验证码登录」（`admin_login`）、「已登录改密」
  （`admin_password`）**互不通用** —— 哈希入参含 purpose。
- 码 6 位 / 10 分钟 / 最多 5 次 / 60 秒冷却；只存哈希。
- 重置成功会 **① 踢掉所有会话**（重置的动机通常是"账号可能被别人用过"）
  **② 解除 `failed_attempts` / `locked_until`**（被锁 15 分钟的人正是最需要重置的人，
  而验证码已经证明了他就是本人）。
- `forgot` 是恒定响应：不泄露"这个邮箱是不是管理员"。

### 4.2 SaaS 开通时的初始密码

托管模式下租户拿不到 `SETUP_TOKEN`，所以管理员账号由 **cf-api 在开通时直接写进
租户 D1**（`admin_users` 一行），初始密码随后发到 `accounts.email`。

- 密码格式与本节 4.3 完全一致（`pbkdf2$sha256$50000$…`），cf-api 与本站
  `src/admin/crypto.ts` 的 `verifyPassword` 已做过跨仓验证。
- 这封信没收到 / 密码丢了 → 用 4.1 的「忘记密码」自己重设，**不需要** cf-api 介入。
- 因此 `bootstrap.needs_setup` 在托管租户里应为 `false`；只有自托管（自己拥有
  Cloudflare 账号）才走 `/setup` + `SETUP_TOKEN`。

### 4.3 最后的兜底：D1 重置

忘记密码 / 丢失 2FA / 账号被锁，在 D1 上执行（本地或 Dashboard 都行）：

```sql
-- 1) 解锁（忘记密码前先解锁，否则一直是 429）
UPDATE admin_users SET failed_attempts = 0, locked_until = NULL;

-- 2) 关闭 2FA（手机丢了）
UPDATE admin_users SET totp_enabled = 0, totp_secret = NULL;

-- 3) 重置密码：password_hash 必须先由本仓库生成
--    见下方命令；把输出整串贴到下面
UPDATE admin_users SET password_hash = '<pbkdf2$sha256$...>';

-- 4) 踢掉所有会话（**必做**：重置的意义之一就是让旧登录态失效）
DELETE FROM admin_sessions;
```

生成新哈希（在仓库里跑，纯本地计算，不联网）：

```bash
node --input-type=module -e '
const enc = new TextEncoder();
const salt = crypto.getRandomValues(new Uint8Array(16));
const b64 = (b) => Buffer.from(b).toString("base64url");
const key = await crypto.subtle.importKey("raw", enc.encode(process.argv[1]), "PBKDF2", false, ["deriveBits"]);
const bits = new Uint8Array(await crypto.subtle.deriveBits(
  { name: "PBKDF2", hash: "SHA-256", salt, iterations: 50000 }, key, 256));
console.log(`pbkdf2$sha256$50000$${b64(salt)}$${b64(bits)}`);' '新密码'
```

> 备份文件（`wrangler d1 export`）里的 `password_hash` 属于敏感数据：
> 按密码对待——不要进 git、不要发聊天工具、不要丢在公共网盘。

### 4.4 给 App Store 审核账号的登录码

只用于 App Store 审核：审核员拿不到账号邮箱，需要一个能登录的备用入口。

在「设置 → 审核码管理」里操作：页面默认只列出已经启用审核码的客户，按邮箱可以查找
任意客户并启用。填 6 位数字即启用（可重复使用），清空即停止。启用期间 `/auth/verify`
同时接受邮箱验证码和这个码；清空后只剩邮箱验证码。审核码只对已存在的客户生效，不会
用它建新客户；`POST /auth/send-code` 不变，审核员仍要点「发送验证码」进入输码步骤，
只是不需要收到那封邮件。

- 审核账号的订阅照常用客户页的「开通」按正常流程开好。
- 审核码明文存在 `customers.review_code`，后台能直接查看，方便复制进 App Store 审核备注。
- **审核结束后在审核码管理页清空审核码**；清空只阻止之后的新登录，已经登录的会话不会退出。
- 这是审核专用例外，不给普通用户当找回方式；账号价值低，不做防暴力尝试和过期。

## 5. API 一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/admin/bootstrap` | `{needs_setup, setup_configured}`（公开） |
| POST | `/api/admin/setup` | `{token,email,password}`（公开，一次性） |
| POST | `/api/admin/login` | `{email,password}` → `{ok}` 或 `{totp_required:true}` |
| POST | `/api/admin/login/totp` | `{code}` → 建正式会话 |
| POST | `/api/admin/logout` | 删当前会话 |
| GET | `/api/admin/me` | `{email, totp_enabled}` |
| POST | `/api/admin/password` | `{current,next}`；成功后踢掉其它会话 |
| GET | `/api/admin/sessions` | 会话列表（`sid` = 哈希前 8 位） |
| DELETE | `/api/admin/sessions/:sid` | 吊销指定会话 |
| POST | `/api/admin/2fa/enroll` | 返回 `{secret, uri}` |
| POST | `/api/admin/2fa/activate` | `{code}` 启用 |
| POST | `/api/admin/2fa/disable` | `{password, code}`；必须同时验证密码和当前 TOTP 后关闭 |
| GET | `/api/admin/audit?limit=50` | 审计日志（最多 200 条） |
| GET | `/api/admin/overview?since&until` | 概览聚合（客户/订阅/订单计数 + 最近订单 + 即将到期），口径见 §5.1 |
| GET | `/api/admin/marketing/report?since&until` | 营销报表：按活动聚合使用/领取 / 带动订单 / 实收 / 让利 / 新客 / 续费，口径见 §5.2 |
| * | `/api/admin/plans*` | 套餐设计器（CRUD / 发布 / 下线 / 预览），见 [plans.md](plans.md)  |
| GET/POST/POST/DELETE | `/api/admin/domains*` | 自定义域名（品牌网站 / 后台）：列表/绑定/解绑转发 cf-api；`POST /:hostname/check` 在 CRM 本地做 NS/DNS/HEAD 检查，见 [site-storage.md](site-storage.md) §5 |
| GET/POST | `/api/admin/customers` | 客户列表 / 建客户（本地联调与补单用）；GET 支持 `q`（邮箱搜索，最多 50 条）和 `review=1`（只看已启用审核码的客户） |
| GET/POST | `/api/admin/subscriptions` | 订阅历史 / 手工开通，见 [plans.md](plans.md) |
| POST | `/api/admin/subscriptions/settle` | 跑一轮额度结算（**默认 dry-run**；线上由 cron 每小时跑） |
| GET | `/api/admin/platform/lines` | 线路目录（只读直通 cf-api，不落库）；读不到时 502/400 + 可操作说明 |
| POST | `/api/admin/customers/:id/lines` | 改这个客户的可用线路 `{line_ids, reason}`（`[]` = 全部），写订阅快照并投影到 cf-api |
| POST | `/api/admin/customers/:id/review-code` | 设置/清空审核登录码 `{review_code}`（6 位数字；空 = 停止），见 §4.4 |

### 5.1 概览口径（`GET /api/admin/overview`）

- `since` / `until` 是 ISO-8601。**「今日」由前端按浏览器本地时区**算出（本地 00:00 → 次日 00:00）后传入；
  不传则退回 UTC 当天 00:00 → 现在。服务端只按窗口聚合，不猜时区。
- 收入 = 窗口内 `orders.amount_minor`（按 `paid_at`）− 窗口内 `refunds.amount_minor`
  （按 `refunds.at`，`status='done'`）；排除 `source in (mock, test, sandbox)`；
  **不含渠道手续费**（CRM 没有费率数据）。
- 有效订阅 = `platform_subscriptions` 总数 − 冻结 − 已到期 − 流量耗尽。口径与
  `src/plans/subscription.ts` 的 `statusOf()` 一致（SQL 分类只是同样的判定顺序），改口径必须两边一起改。
- 「即将到期」= 未来 7 天内到期、且 `statusOf()` 判为 `active` 的订阅 —— 冻结/流量耗尽的不提醒续费。

### 5.2 营销报表口径（`GET /api/admin/marketing/report`）

- 时间窗按 `redemptions.settled_at`；`since/until` 同样是 ISO，前端按浏览器本地时区算好；
  不传默认近 30 天。
- 只包含 `active` / `ended` 活动，草稿不出现。
- 使用/领取 = 窗口内已结算的核销行（优惠券/邀请 = 首单券使用，礼包 = 领取；礼包行 `order_id IS NULL`）。
- 实收 = `orders.amount_minor - orders.refunded_minor`；让利 = `redemptions.discount_minor`。
- **退款不撤销使用/领取与让利**，只冲减实收；不追回推荐礼包。
- 新客 / 续费：订单支付时此前是否付过钱（金额 > 0，状态含 refunded，排除 mock/test/sandbox）。
- 邀请只统计被邀请人的首单优惠券；推荐礼包不折金额。礼包没有订单，新客/续费占比为 `null`。

## 6. 审计

`audit_log` 记录：`setup` / `login` / `login_failed` / `login_totp_failed` /
`logout` / `password_changed` / `session_revoked` / `totp_enabled` / `totp_disabled`。
业务写操作（改客户、退款）落地时同样必须写一条，带 `target` 与变更前后值。
审核码的设置/清空记为 `review_code_set` / `review_code_cleared`（不记码本身）。

## 7. 开发

```bash
npm run dev        # 构建 SPA，再起 wrangler dev（:8788）
npm run dev:web    # 只跑 vite（:5273，/api 代理到 8788）
npm run typecheck  # Worker + web
npm test           # 单测（Node）+ 集成测试（workerd），见 local-dev.md §6.1
```

本地没有 `SETUP_TOKEN` 时可临时用 `wrangler dev --var SETUP_TOKEN:dev`。

## 8. 尚未实现

- 官网内容：不在本仓库构建产物里，见 `site-template/`（独立部署）。
