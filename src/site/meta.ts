/**
 * `GET /api/site/meta` —— 平台对外的**数据契约**。
 *
 * 契约：`clever-vpn-docs/docs/contracts/services/crm/site-studio.md` §3 / §4.4（v15）
 * 标准：`clever-vpn-docs/docs/standards/site-template.md` §3
 *
 * 一句话：**字段清单只有一份，就住在这里。** 模板（studio 产出的那包静态文件）
 * 只**引用**这些路径，不声明、不扩展；AI 也不能新增字段。
 *
 * 平台字段：
 *
 * | 字段 | 是什么 | 谁用它 |
 * |---|---|---|
 * | `api_version` | studio⇄CRM HTTP API 版本 | studio 的兼容检查 |
 * | `contract` | 数据契约版本（字段增删改语义才 +1） | 发布时协商：模板引用的字段在不在 |
 * | `engine` | 渲染引擎 = `render.mjs` 的 sha256 前 16 位 | studio 运行期取 `engine.mjs`，Loader 执行 |
 * | `guidance_id` | 平台知识（AI 规则）的内容版本 | studio 注入 system 区 |
 * | `sdk_version` | `window.SiteCrm` 版本 | 预览/线上对账 |
 * | `capabilities` | 字段路径 + kind + 上限 + 标签 + 提示 | studio 的规则注入、两个设置表单 |
 * | `palettes` | 成套配色建议（**不落库**） | 表单"一键填五个色" |
 * | `limits` | 体积上限（**唯一口径 = 整版字节**） | studio 的闸门 / 上传、CRM 的模板与输出校验 |
 *
 * **故意不含**：套餐、订阅、订单、登录态（`plans` / `orders` / `subscription` / `me`）。
 * 那是运行期数据，只能经 `window.SiteCrm` 取，不能变成可填字段 —— 否则谁都能
 * 新增一个"价格"设置项，H7（业务数字不许写死）就形同虚设。
 *
 * 这个端点**不需要鉴权也不读库**：它是平台能力的广告，不含任何租户数据。
 */

import { ENGINE_ID } from "./engine.generated";
import { GUIDANCE_ID } from "./guidance";
import { CHECK_ID } from "./check.meta.generated";
import { SITE_LIMITS } from "./limits";
import { SDK_VERSION } from "./sdk";
import {
  DEFAULT_COLORS,
  DOWNLOAD_KINDS,
  PRESET_COLORS,
  DOWNLOAD_PLATFORMS,
  SETTING_FIELDS,
  THEME_COLORS,
} from "./settings";

/**
 * 数据契约版本。
 *
 * 什么时候 +1：**删字段、改 kind、改上限、改语义**（破坏性）。
 * 只新增字段不算破坏性，但也要 +1 —— 老模板仍然能渲染，新模板需要新版才可用，
 * 所以发布时比对的是">= 本版本"里的**字段存在性**，不是数字相等。
 */
export const SITE_CONTRACT = 8;

/** studio⇄CRM HTTP API 的版本；与 `contract`（数据字段契约）分开。 */
export const SITE_API_VERSION = 3;

export type CapabilityKind =
  | "text"
  | "color"
  | "email"
  | "enum"
  | "asset"
  | "url"
  | "collection";

export interface CapabilityField {
  kind: CapabilityKind;
  max?: number;
  values?: readonly string[];
  /**
   * 与 `values` 一一对应的**人话标签**（`light` → 「浅色」）。
   *
   * 用途只有一个：表单里不该出现 `light` / `dark` 这种给代码看的词。
   * 缺省时表单回退到 `values` 本身。
   */
  value_labels?: readonly string[];
  label: string;
}

export interface Capability extends CapabilityField {
  path: string;
  /** 留空时用这个（只对文本类有意义） */
  default?: string;
  /**
   * 表单里那句**人话说明**（"用在浏览器标签页标题和页脚版权行"）。
   *
   * 放这里而不是各自的表单里：CRM 后台与 studio 面板是两张表单、一份清单，
   * 说明写在代码里就必然一边有一边没有。
   */
  hint?: string;
  /**
   * **派生值**：渲染时由引擎算出来，不存在库里、也不能填。
   *
   * 模板可以引用（`{{site.footer}}`），设置表单必须跳过（否则租户会看到一个
   * 改了也无效的输入框）。标准 `site-template.md` §3 的 `derived` 就是这几项 ——
   * 但**必须是清单的一部分**：闸门用清单判"这个路径能不能用"，漏掉就等于
   * 把一个合法模板判死（`{{site.footer}}` 就踩过这个坑）。
   */
  derived?: true;
  /** `kind === "collection"` 时：条目上限 + 每条有哪些字段 */
  items?: {
    max: number;
    fields: Record<string, CapabilityField>;
  };
}

/**
 * 人话标签。**只有这一处**：后台表单、studio 设置面板、错误提示都从这里取。
 * 新加字段时，`SETTING_FIELDS`（kind/上限）与这里（标签）一起改。
 */
const LABELS: Record<string, string> = {
  "site.name": "站点名",
  "site.legal_name": "法务主体",
  "site.contact_email": "客服邮箱",
  "site.hero.title": "首屏标题",
  "site.hero.sub": "首屏副标题",
  "site.tagline": "一句话介绍",
  "site.theme.preset": "主题",
  "site.theme.color.primary": "主色",
  "site.theme.color.accent": "强调色",
  "site.theme.color.background": "底色",
  "site.theme.color.surface": "卡片色",
  "site.theme.color.text": "正文色",
};

/**
 * 表单里那句说明。**为什么一句话要由服务端给**：同一份清单要喂两个表单
 * （CRM 后台、studio 面板），说明留在各自的组件里就等于两份措辞，迟早不一致。
 */
const HINTS: Record<string, string> = {
  "site.name": "浏览器标签页、页头与页脚都用它；短一点更好看",
  "site.legal_name": "页脚署名用，要跟工商登记一致；留空就用站点名",
  "site.contact_email": "页脚与下载页的『联系我们』；留空则不显示入口",
  "site.hero.title": "首页第一屏的大标题",
  "site.hero.sub": "大标题下面那句话，说清「是什么、给谁用」",
  "site.tagline": "只用于搜索引擎摘要与分享卡片，不进首屏",
  "site.theme.preset": "整套中性色（底色 / 卡片 / 边框）一次换好",
  "site.theme.color.primary": "按钮与强调用的品牌色；太浅会看不清白字，保存时会被拦",
  "site.theme.color.accent": "次要强调色（标签、标记、图表）",
  "site.theme.color.background": "页面底色；留空则跟随主题（浅色白底 / 深色深蓝底）",
  "site.theme.color.surface": "卡片 / 弹层底色；留空则跟随主题",
  "site.theme.color.text": "正文文字颜色；留空则跟随主题，自定义时要和底色对比足够",
};

/** 一条下载入口最多多少个渠道（与 `settings.ts` 的校验保持一致） */
const MAX_DOWNLOADS = 20;

/**
 * 表单里显示的默认值。
 *
 * 只给 `primary` / `accent`：这两个在深浅两套主题里含义相同，给个值方便租户上手。
 * **另外三个刻意不给** —— 它们的"空"含义是**跟随主题**（浅色 / 深色各一套），
 * 任意一个固定值都会让选了深色主题的站花屏。表单里留空、提示"跟随主题"才是对的。
 */
const DEFAULTS: Record<string, string> = {
  "site.theme.preset": "light",
  "site.theme.color.primary": DEFAULT_COLORS.primary,
  "site.theme.color.accent": DEFAULT_COLORS.accent,
};

/** 枚举值的人话（顺序与 `SETTING_FIELDS` 里的 `values` 一致） */
const ENUM_LABELS: Record<string, readonly string[]> = {
  "site.theme.preset": ["浅色", "深色"],
};

const DOWNLOAD_LABELS: Record<string, string> = {
  platform: "平台",
  kind: "类型",
  label: "按钮文字",
  url: "链接",
};

/** 设置字段清单（kind / 上限 / 枚举值 全部来自 `SETTING_FIELDS`，不重复一遍） */
function settingsCapabilities(): Capability[] {
  // internal = 站点工程配置（如 Zaraz 开关）：不进模板，也不该出现在内容表单的能力清单里
  return Object.entries(SETTING_FIELDS).filter(([, spec]) => spec.internal !== true).map(([path, spec]) => {
    const spec2 = spec as { kind: CapabilityKind; max?: number; values?: readonly string[] };
    return {
      path,
      kind: spec2.kind,
      ...(spec2.max !== undefined ? { max: spec2.max } : {}),
      ...(spec2.values ? { values: spec2.values } : {}),
      ...(ENUM_LABELS[path] ? { value_labels: ENUM_LABELS[path]! } : {}),
      label: LABELS[path] ?? path,
      ...(DEFAULTS[path] ? { default: DEFAULTS[path]! } : {}),
      ...(HINTS[path] ? { hint: HINTS[path]! } : {}),
    };
  });
}

const PLATFORM_LABEL: Record<string, string> = {
  ios: "iOS",
  android: "Android",
  windows: "Windows",
  macos: "macOS",
};

/**
 * 集合（渲染进输出的一小张表）：下载入口。
 *
 * **路径是 `site.download.<平台>`，不是 `downloads`。** 数据库里叫 `downloads`，但
 * `buildScope()` 会按平台分组 —— 模板真正能引用的是渲染作用域里的那个形状。
 * 这一点必须写成"scope 的路径"，否则闸门会放行一个渲染出来是空白的路径
 * （或者拦下一个本来能用的）。
 */
function collectionCapabilities(): Capability[] {
  const fields = {
    platform: { kind: "enum" as const, values: DOWNLOAD_PLATFORMS, label: DOWNLOAD_LABELS.platform! },
    kind: { kind: "enum" as const, values: DOWNLOAD_KINDS, label: DOWNLOAD_LABELS.kind! },
    label: { kind: "text" as const, max: 24, label: DOWNLOAD_LABELS.label! },
    url: { kind: "url" as const, max: 300, label: DOWNLOAD_LABELS.url! },
  };
  return DOWNLOAD_PLATFORMS.map((platform) => ({
    path: `site.download.${platform}`,
    kind: "collection" as const,
    label: `下载入口 · ${PLATFORM_LABEL[platform] ?? platform}`,
    items: { max: MAX_DOWNLOADS, fields },
  }));
}

/**
 * 派生值：由引擎算，不进库、不可填。与标准 `site-template.md` §3 的 `derived` 对齐。
 *
 * 为什么要把它们放进 `capabilities`：闸门判"模板能不能引用这个路径"用的就是这份
 * 清单。漏声明 = 把一份**合法**模板判成 `unknown_path`（`{{site.footer}}` 就是这么
 * 被拦的）。
 *
 * 只有 `site.footer` 一项（`© <年> <法务主体或站名>`）。`contact_link` 曾经也派生过，
 * 后来去掉了：渲染器对所有取值统一转义，值里带 `<a>` 只会变成 `&lt;a`。
 *
 * 不留旧路径别名：产品是正式发布、没有历史包袱，`contract: 7` 的 `site.theme.brand`
 * 随主色一起删掉（现在是 `site.theme.color.primary`）。
 */
function derivedCapabilities(): Capability[] {
  return [{ path: "site.footer", kind: "text", label: "页脚版权行（自动）", derived: true }];
}

/**
 * 一套配色建议，**不落库**（存的是色值，不是方案名）。
 *
 * `preset` 与 `colors` 里的中性三色是**同一套**：应用一套方案 = 写 `preset` +
 * `primary` + `accent`，中性三色保持"跟随主题"（不写进库）—— 这样租户之后换深浅，
 * 底色/卡片色/正文色还会跟着变，不会被方案钉死。
 */
export interface Palette {
  id: string;
  label: string;
  preset: "light" | "dark";
  colors: Record<(typeof THEME_COLORS)[number], string>;
}

/**
 * 成套配色建议。表单拿它当"一键填五个色"，租户改哪个色都不影响这里。
 *
 * 为什么要有：五个令牌是**一套**（标准 §3.2 判据 4），让非技术租户从零挑五个
 * 互不打架的颜色是不现实的；给几套现成的，他只需要选"像不像我"。
 */
const PALETTES: readonly Palette[] = [
  { id: "indigo", label: "靛蓝", preset: "light", colors: { ...PRESET_COLORS.light } },
  {
    id: "ocean",
    label: "海洋",
    preset: "light",
    colors: { ...PRESET_COLORS.light, primary: "#0369a1", accent: "#0891b2" },
  },
  {
    id: "forest",
    label: "森林",
    preset: "light",
    colors: { ...PRESET_COLORS.light, primary: "#047857", accent: "#0d9488" },
  },
  {
    id: "midnight",
    label: "夜色",
    preset: "dark",
    colors: { ...PRESET_COLORS.dark },
  },
];

/** 全部可引用路径。顺序稳定（设置字段 → 集合 → 派生值）。 */
export function siteCapabilities(): Capability[] {
  return [...settingsCapabilities(), ...collectionCapabilities(), ...derivedCapabilities()];
}

export interface SiteMeta {
  /** HTTP API 版本；studio 遵循它 */
  api_version: number;
  contract: number;
  engine: string;
  /** 平台 SDK 的版本（`/_crm/sdk.js` 里的 `SiteCrm.version`）—— 预览与线上对账用 */
  sdk_version: string;
  /** 平台知识（`GET /api/site/guidance`）的内容版本 */
  guidance_id: string;
  /** 平台检查（`GET /api/site/check.mjs`）的内容版本 */
  check_id: string;
  capabilities: Capability[];
  /** 成套配色建议：表单用，**不落库** */
  palettes: Palette[];
  /**
   * 体积上限：**唯一口径 = 整版字节**（文本 + 素材）。
   *
   * 放在这里而不是各自写常量：studio 的闸门/上传与 CRM 的模板/输出校验必须同一个数，
   * 分开写就是几份会漂移的常量（标准 `site-template.md` §9）。
   */
  limits: typeof SITE_LIMITS;
}

/** 端点的响应体。纯函数 —— 没有 env、没有 DB，所以永远不会有"500 因为库挂了" */
export function siteMeta(): SiteMeta {
  return {
    api_version: SITE_API_VERSION,
    contract: SITE_CONTRACT,
    engine: ENGINE_ID,
    // 与 `/_crm/sdk.js` 同一个常量：租户排障时"这个站跑的是哪版 SDK"一眼可查；
    // studio 预览用它证明"预览与线上是同一份 SDK"（clients.md §5）。
    sdk_version: SDK_VERSION,
    guidance_id: GUIDANCE_ID,
    check_id: CHECK_ID,
    capabilities: siteCapabilities(),
    palettes: [...PALETTES],
    limits: SITE_LIMITS,
  };
}
