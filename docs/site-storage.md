# 站点存储布局（R2 + KV）

Last updated: 2026-12-12
Status: `as-built`（本仓内部实现说明，**不是跨仓契约**）

> 写这份东西的是 `src/site/publish.ts`，读它的是 `workers/site/src/index.ts`
> （`site-serve`）—— **两个都在本仓**，所以按
> [`clever-vpn-docs/docs/contracts/README.md`](https://github.com/clever-vpn/clever-vpn-docs/blob/main/docs/contracts/README.md) §2 的规则，它不进契约目录。
>
> **若 `site-serve` 将来独立成仓，本页升格为契约**，届时迁到
> `clever-vpn-docs/docs/contracts/`。

## 1. R2：两个前缀，一个桶

桶名由 `wrangler.jsonc` 的 `SITES` 绑定决定（生产用 `clever-sites`，与 `site-serve`
共用同一个桶）。

```
tpl/<template_sha>/…      模板的**内容寻址**存储（studio 发布时交上来）
  files/<包内路径>        模板里的静态文件（html/css/js/图片）
cfg/<tenant>/<settings_sha>.json  设置快照（内容寻址；发布时写入）
art/<output_sha>/…      渲染输出，**内容寻址**（渲染后的全部文件 + 素材 + _crm/*）
staging/<tenant>/<批次>/… 发布暂存区（临时）
```

> R2 前缀 `art/` 是历史键名（内容 = 输出 / output）；改名要迁所有对象，故保留。

- **默认模板**是 `site-template/` 编译进 Worker 的 `src/site/default-template.generated.ts`
  （`npm run template:gen` / `template:check`），**不经过 R2**：它只在"这个租户还没有
  发布过模板"时被读一次。
- **模板**由 `storeTemplate()` 写入 `tpl/<template_sha>/files/`。它是渲染的输入；
  草稿是它的一份工作副本，发布记录里的 `template_sha` 是它的快照。
- **输出**由**渲染**写入 `art/<output_sha>/`（内容寻址）：把模板整体渲染一遍再写，
  写的时候做两件事（**只在渲染时做，运行时不改**）：
  - 写三个平台文件 `_crm/{config,sdk,return.html}`（`config.js` 里是本次渲染的
    `window.CRM_API_BASE`；模板里**没有** `_crm/`，出现了 L0 直接拒）
  - 所有文本输出做 `{{site.*}}` 占位符替换（品牌设置，见下）
- **输出不可变**：目录名就是整版内容的 sha，写完就不再改（同内容只占一份，不同内容
  绝不同目录）。**发布** = 渲染 + 记账 + 切指针；**回滚** = 切指针（字节已经在了）；
  **保存设置**只改 studio 草稿，不渲染、不动指针。

### 1.1 `tpl/<template_sha>/`：模板（内容寻址，不是版本）

studio 发布时交上来的模板走这一层。**键不是版本号，而是内容 sha**：

| | `tpl/<template_sha>/` | `site_releases.seq` |
|---|---|---|
| 是什么 | 一份模板文件集的内容地址 | 发布记录（vN） |
| 谁写 | `storeTemplate()`（studio 发布） | `publishSite()`（发布成功时插一行） |
| 键 | **内容 sha256** | 租户内自增序号 |
| 语义 | 同一份内容只占一份；可被多个发布记录引用 | **唯一的版本号** |

三条纪律（`src/site/template-store.ts`）：

1. **内容寻址**：同内容 → 同 sha → 同前缀。两个租户交同样的模板只占一份。
2. **不可变**：写进去的 `tpl/<sha>/` 永不修改；改模板 = 新 sha = 新键。
3. **幂等**：同内容重复交返回已有 sha，不新增字节 —— 所以 sha 里不能有时间戳。

**没有 `site_templates` / `template_version`**：模板本身没有版本；版本号只在
`site_releases.seq`。一次发布记录引用一份 `template_sha`，二者是"版本 → 模板快照"
的关系，不是"模板版本"。

**存模板 ≠ 上线**：`storeTemplate()` 只把模板写进 R2；上线仍然走 `publishSite()`
（渲染 + 注入 SDK + 写 `art/…` + 切 KV 指针）。

## 2. KV：指针，只有一把

同一个 `HOSTS` namespace（与 cf-api 共用，见 `contracts/services/cf-api/hosting.md` §4）：

```
host:<hostname>        { tenant_id, slot, shard, status }   写：cf-api
site:<tenant>:active   { release_seq, output_sha,         写：本仓发布 / 回滚
                         rendered_at }
```

- `site-serve` 先读 `host:*` 拿到租户，再读 `site:*:active` 拿到 `output_sha`，
  最后拼 R2 key `art/<output_sha>/<路径>`（`release_seq` 只用于展示与排障）。
- **为什么是两个字段**：`release_seq` 回答"线上是哪一次发布"，`output_sha` 回答
  "线上跑的是哪份字节"。发布记录是不可变快照，所以回滚只切指针、不重渲染；
  线上永远等于当前记录的输出，不再有"设置改了但版本没变"的中间态。
- **旧值不读**：`artifactSha` / `bakedAt`（输出侧改名之前写下的）不再兼容；上线时把
  `site:<tenant>:active` 重写成 `outputSha` / `renderedAt`（`outputSha` 取旧值、`renderedAt`
  取旧 `bakedAt`），或让租户重新发布一次。改名前后的 `output_sha` 算法相同，重写不用重渲染。
- **键前缀即所有权**：本仓只写 `site:*`，绝不写 `host:*`（那是 cf-api 的）。
- 指针缓存 5 秒 ⇒ 发布后最多 5 秒生效。

## 3. 版本号的权威在 D1，不在 KV

`site_releases(tenant_id, seq, template_sha, output_sha, default_template_sha, files, bytes, idem_key, created_by, created_at)`，
`seq` 在租户内唯一（发布记录 append-only）。

- `default_template_sha` 是**发布时部署的默认模板**的内容指纹（血缘戳，不是父指针）。
- `seq` 是 `MAX(seq)+1`，唯一索引挡住并发撞号（撞了就返回 `version_conflict`）
- 回滚前校验"这个 `seq` 真实存在过"，防止指针指向从未发布的版本（那会 404 且难排查）
- 保留策略未实现（契约 `site-studio.md` §9.3 定的是最近 30 版 + blob mark-and-sweep）

## 4. 设置：草稿数据 + 发布快照

设置**不再**是本仓的全局行。它随 studio 的草稿走（DO），发布时作为发布记录的一部分
快照下来：

```
草稿（studio DO）{ values, collections }
  → POST /api/site/publish { settings }
  → 校验（capabilities / 长度 / 颜色 / 下载条目）
  → settings_sha = canonical JSON 的 sha256
  → 写 cfg/<tenant>/<settings_sha>.json
  → 渲染（buildScope(settings)）
  → site_releases(template_sha, settings_sha, output_sha, …) → 切指针
```

- `site_releases.settings_sha`：每次发布都有（模板 + 设置的完整快照）。
- **保存设置不触发线上**：studio 的设置表单只写草稿；点「发布」才产生版本。
- **回滚不重渲染**：直接用该版 `output_sha`；该版输出字节里已经有当时的设置。
- `POST /api/site/scope`：给 studio 校验草稿设置并生成 `buildScope` 的作用域，不落库。
- 字段清单、校验、派生值仍在本仓 `src/site/settings.ts`；`capabilities` 是对外形态。

## 5. 域名

- **`MODE=single`（自部署）**：域名不归本仓管。租户在 Cloudflare 里给 `site-serve`
  加 Custom Domain，给 CRM Worker 加后台 Custom Domain，并自己写 `KV[host:<域名>]`。
- **`MODE=multi`（SaaS）**：**绑定/解绑**走 cf-api（它才持有云凭据，契约
  `cf-api/hosting.md` §5.6）；**状态检查/诊断**在 CRM 自己做。两种 kind：
  - `site`：品牌网站（`brand.com` / `www.brand.com`），CNAME 到 `origin-site.<SAAS_ZONE>`；
  - `crm`：后台登录域（`crm.brand.com`），CNAME 到 `origin-crm.<SAAS_ZONE>`，同时
    custom hostname 带 `custom_origin_server=origin-crm.<SAAS_ZONE>`。
- 托管绑定由 cf-api 写 registry `tenant_hosts` 与 `HOSTS` KV；CRM 只存 cf-api token，
  **不直接调 Cloudflare**。自部署的页面只展示说明，不出现「添加」按钮。
- **状态检查在 CRM**：`POST /api/admin/domains/:hostname/check` 先调 cf-api 单域名
  `?refresh=1` 拿原始状态，再查 NS、DNS（Cloudflare + Google DoH）、HEAD 网站；结论写
  CRM D1 `domain_checks`。cf-api 不提供 check/DoH/HEAD。
- **证书验证统一走 DCV Delegation**：后台只展示 `_acme-challenge` CNAME（DNS only），
  不提供手动 TXT 路径。CF 没返回 DCV 委派记录时，检查结果为 `manual`（联系客服），
  不会退化成手动 TXT。
- **归属验证不是必做步骤**：`_cf-custom-hostname` TXT 只在「访问记录已通、hostname 仍不是
  `active`」时作为备用出现（折叠在最后），且不参与总状态判断 —— 它给建议，不改结论。
  依据：CF 在客户加好 CNAME 后会自己做实时归属验证；我们也没有实现
  `/.well-known/cf-custom-hostname-challenge/` 的服务端路径，所以这条 TXT 只在
  「卡住很久 / 迁移零停机 / zone 被配成 HTTP 验证」时才用得上。
- 列表每行只有「状态检查」「删除」。
- **状态页是操作卡，不是说明书**：一条记录一行（类型 / 主机 / 值 / 两个复制 / 代理 chip），
  **主机与记录值各自可复制**；记录行在**所有状态**都显示（验证通过后仍要能对照），
  状态只决定追加什么：`todo` 给一句动作（≤30 字），`wait` 标「等生效」，`done` 标 ✓。
  不写“为什么需要这条记录”。
- 原始解析值（`actual`）**只在 `failed` / `manual` / `unknown` 出现**，标题「当前 DNS 解析结果」，
  并明确标注“不是要你添加的记录” —— 常态下它长得很像待添加项，会误导。
  改文案时按这几条挑，别加解释性段落。
