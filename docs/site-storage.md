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
art/<output_sha>/…      渲染输出，**内容寻址**（渲染后的全部文件 + 素材 + _crm/*）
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
  绝不同目录）。发布、保存设置、回滚**都只是重新渲染 + 换指针**，没有"原地覆盖"。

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
site:<tenant>:active   { release_seq, output_sha,         写：本仓发布 / 渲染 / 回滚
                         rendered_at, settings_rev }
```

- `site-serve` 先读 `host:*` 拿到租户，再读 `site:*:active` 拿到 `output_sha`，
  最后拼 R2 key `art/<output_sha>/<路径>`（`release_seq` 只用于展示与排障）。
- **为什么是两个字段**：`release_seq` 回答"线上是哪一次发布"，`output_sha` 回答
  "线上跑的是哪份字节"。换主色只换后者（不占版本号）；回滚发布只换前者 + 重渲染。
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

## 4. 设置：渲染进输出（保存即重渲染）

`site_settings`（本仓 D1，**单行 JSON**）：`values`（键就是模板里写的路径）+
`collections`（下载入口）+ `rev`（乐观锁）。字段清单只有一份，住
`src/site/settings.ts` 的 `SETTING_FIELDS`，对外形态是 `/api/site/meta` 的
`capabilities`（契约 `site.md` `contract: 8`、标准 `site-template.md` §3）。

| 路径 | 上限 | 说明 |
|---|---|---|
| `site.name` | 24 | 站名 |
| `site.legal_name` | 40 | 法务主体（页脚署名优先用它） |
| `site.contact_email` | 120 | 客服邮箱 |
| `site.hero.title` / `site.hero.sub` | 24 / 60 | 首屏大标题与副标题 |
| `site.tagline` | 120 | **只做 SEO / 分享卡片**，不进首屏 |
| `site.theme.preset` | `light` / `dark` | 中性色底盘 |
| `site.theme.color.{primary,accent,background,surface,text}` | `#rrggbb` | 品牌色令牌（一套五个） |

**派生值**（渲染时算，不存库、不可填）：`site.footer` = `© <年> <legal_name 或 name>`。

`contract: 7` 的 `site.theme.brand` **已删除**（产品是正式发布，不留旧路径别名）——
主色只有一个名字：`site.theme.color.primary`。

校验：格式 / 枚举 / 上限，外加 `primary` 与白字的对比度 ≥ 3:1（`bad_contrast`）。
空值不写进库，渲染时由 `buildScope()` 兜默认（`DEFAULT_COLORS`）—— 留空会让
`--brand: ;` 变成非法 CSS，整份样式失效。

输出里若残留**未定义**的 `{{site.xxx}}` ⇒ 发布直接失败（`template_token_unknown`），
不让它漏到线上。

**体积上限**：唯一口径是**整版字节**（文本 + 素材）
`{fileBytes: 2 MB, totalBytes: 32 MB, files: 200}`，唯一出处 `src/site/limits.ts`，
对外是 `/api/site/meta` 的 `limits`（studio 读同一份，不各自维护常量）。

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
  不提供手动 TXT 路径；归属验证优先 HTTP，`_cf-custom-hostname` TXT 只在 pending 时作为
  备用展示。CF 没返回 DCV 委派记录时，检查结果为 `manual`（联系客服），不会退化成手动 TXT。
- 列表每行只有「状态检查」「删除」；检查结果会告诉租户缺哪条、类型/值错在哪、怎么改。
