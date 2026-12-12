/**
 * 平台知识（给 AI 的浓缩规范）：渲染指令 / 模板硬规则 / 图片 / 集成 / `window.SiteCrm`。
 *
 * 这是 **CRM 的资源**，不是 studio 的硬编码：引擎或 SDK 变了，改这里；
 * studio 运行期从 `GET /api/site/guidance` 取，注入 system 区。
 *
 * 只写**平台**知识；工具用法、审批流程、设计风格属于 studio 自己的 SITE_RULES。
 * `GUIDANCE_ID` 由内容派生，`meta.guidance_id` 与端点 ETag 用它。
 */

export const GUIDANCE_MD = `# 平台规则（来自 CRM）

## 渲染：只有三个指令

- \`{{path}}\`：取值。文本与属性都能用；值会做 HTML 转义。
- \`data-repeat="路径" data-as="名"\`：把元素当模板重复 N 次；条目里用 \`{{名.字段}}\`。
- \`data-if="路径"\`：值为空（null / undefined / "" / []）时整个元素连缩进一起消失。
- 指令之外的 \`{{...}}\` 不会留在输出里；取不到的路径会记为缺字段，发布会被拦。
- HTML 注释里的 \`{{...}}\` 是说明文字，不替换、也不判缺失。
- 只能引用平台提供的字段路径；**不能新增字段、不能自己写数据文件**。

## 模板硬规则

1. 每个 \`.html\` 都要有 \`<!doctype html>\`、\`<title>\`、\`<meta name="viewport" ...>\`。
2. 跟 CRM 说话的页面要有 \`<script src="/_crm/config.js"></script>\` 和
   \`<script src="/_crm/sdk.js"></script>\`，并且排在页面自己的脚本之前。
3. **不写内联 \`<script>\`**（JSON-LD 除外）：输出 CSP 会拦掉，线上静默不执行。
4. 不引用外域图片、字体、CDN；图片只用租户上传的 \`assets/\` 相对路径；
   不用 \`data:\` 内联大图（> 2 KB 会被拦）。
5. 每一页都要有 \`<link rel="icon" ... href=".../assets/favicon.png">\`；
   \`assets/favicon.png\` 与 \`assets/logo.png\` 是必备图，只能替换、不能改名/删除。
6. 站内链接必须指向文件集里真实存在的文件；不要新建 \`_crm/\` 下的文件。
7. 页面里**不许写死金额、GB、天数、折扣百分比**：业务数字只能来自数据字段或 \`window.SiteCrm\`。
8. 品牌名/介绍/客服邮箱/主题色等全站一份的值在 CRM 设置里，页面里保留 \`{{site.*}}\` 占位符，
   不要写死到某一页。

## window.SiteCrm（平台 SDK）

页面只通过它访问 CRM；它不暴露 token，页面不要自己拼金额、不要直接 fetch CRM。

- \`SiteCrm.version\`：SDK 版本。
- \`plans()\`：套餐列表；每项已格式化：\`{id,name,kind,kindLabel,price,compareAt,badge,specs,cta,priceNote,action,buyable,reason,method_options}\`。
- \`me()\`：未登录返回 \`null\`；登录返回 \`{user,referral,subscription}\`。
- \`orders({limit,cursor})\`：订单列表。
- \`sendCode(email)\` / \`verify(email,code,ref)\` / \`logout()\`：登录。
- \`checkout({planId,method?,promo?})\`：下单并在外部打开支付页；返回 \`{orderCode,payUrl,opened}\`。
- \`payStatus(orderCode)\` / \`redeem(code)\` / \`on("auth",cb)\` / \`escape(s)\` / \`error(code,message)\`。
- 失败抛 \`{code,message}\`，\`message\` 是给终端用户看的整句中文；页面只负责显示。
- 每个价格卡要有一个可点的 CTA（\`data-plan-cta="1"\`），这是闸门判据之一。

## 图片（只有租户上传的文件）

- 唯一来源：租户自己上传的文件。**不要生成图片**、不要引用外链 \`<img src="https://…">\`、
  不要把图片写成 \`data:\` 内联（> 2 KB 会被拦）。
- 路径一律 \`assets/\` 下的**相对路径**：根页面写 \`assets/x.png\`，子目录里的页面写 \`../assets/x.png\`
  —— 设计器预览把站点挂在子路径下，以 \`/\` 开头的地址会指到设计器自己身上。
- \`assets/favicon.png\` 与 \`assets/logo.png\` 是**必备图**：每页 \`<head>\` 都要引 favicon；
  只能用同一路径替换，**不要改名、不要删除**。
- 需要换图/加图：告诉用户用设计器画布/图片视图里的「换图」，不要编路径、不要拿占位图充数。

## 第三方统计 / 客服（唯一的内联例外）

- 只能是 \`<script src="https://…"></script>\`，**不许内联**、不许把代码贴进 HTML；
  **每一个 \`.html\` 都要加**，插在 \`</head>\` 之前（只加首页 = 只有首页有统计）。
- 带标记：\`data-studio-integration="ga4"\` / \`"crisp"\`；**缺 ID 就问，不要编**
  （GA4 是 \`G-XXXXXXX\`，Crisp 是 website id）。
- 加完告诉用户用浏览器 network 验证；「站点设置 → 集成」里只有一个 Zaraz 开关
  （要求域名在 Cloudflare 上）。

## 发布前的检查（硬项）

死链、内联脚本、写死金额/额度、缺 doctype/title/viewport、外域图片、\`_crm/\` 文件、
契约外字段、渲染后缺失、价格卡缺 CTA、文件类型/体积越界 —— 这些会被发布闸门拦。
改完用 \`check_draft\` 自查；它和发布用的是同一份检查。
`;

/** FNV-1a：只用于内容版本号（缓存/对账），不需要密码学强度 */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export const GUIDANCE_ID = `guidance:${fnv1a(GUIDANCE_MD)}`;
