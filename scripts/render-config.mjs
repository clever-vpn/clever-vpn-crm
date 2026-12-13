#!/usr/bin/env node
/**
 * 把仓库里的 `wrangler.jsonc` 渲染成 `wrangler.ci.jsonc`。
 *
 * 为什么需要这一步：`wrangler.jsonc` 不支持环境变量占位符，而 fork 之后
 * D1 的 `database_id` 与租户参数只能来自 GitHub 的 Secrets / Variables。
 * CI 里先渲染一份临时配置再 `wrangler deploy --config wrangler.ci.jsonc`。
 *
 * 用法（通常由 `.github/workflows/deploy.yml` 调用；本地排障也可用）：
 *
 *   D1_DATABASE_ID=xxxx \
 *   CLOUDFLARE_API_TOKEN=... npx wrangler deploy --config wrangler.ci.jsonc
 *
 * 必需：`D1_DATABASE_ID`、`HOSTS_KV_ID`；`CRM_TENANT_ID` 可选（legacy override，
 * 新部署留空，后台 token 测试后自动解析）。
 * 可选：`WORKER_NAME`、`D1_NAME`、`CF_API_BASE`、`CRM_CODE_VERSION`、
 *       `CRM_CONTRACT_VERSION`、`STUDIO_SITE_URL`、`STUDIO_APP_URL`、
 *       `CLOUDFLARE_GATEWAY_ID`（AI 配置助手用的 AI Gateway，空 = 不开放）
 *
 * 这个文件里**没有也不应该有**任何密钥；token 一律走 `wrangler secret put`。
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const TEMPLATES = ["wrangler.jsonc", "wrangler.example.jsonc"];
const OUT = "wrangler.ci.jsonc";

const DEFAULTS = {
  WORKER_NAME: "clever-vpn-crm",
  D1_NAME: "clever-vpn-crm",
  HOSTS_KV_ID: "",
  CRM_TENANT_ID: "",
  CF_API_BASE: "https://api.clever-vpn.org",
  CRM_CONTRACT_VERSION: "1",
  CRM_CODE_VERSION: (process.env.GITHUB_SHA ?? "").slice(0, 7) || "ci",
};

const REQUIRED = ["D1_DATABASE_ID", "HOSTS_KV_ID"];

const value = (key) => {
  const raw = process.env[key];
  return raw !== undefined && raw !== "" ? raw : DEFAULTS[key];
};

const missing = REQUIRED.filter((key) => !value(key));
if (missing.length > 0) {
  console.error(
    `[render-config] 缺少必需的环境变量：${missing.join(", ")}\n` +
      `  在 GitHub 仓库 Settings → Secrets and variables → Actions 里配置：\n` +
      `    Variables: DEPLOY_ENABLED, CLOUDFLARE_ACCOUNT_ID, D1_NAME(可选), WORKER_NAME(可选)\n` +
      `    CRM_TENANT_ID 可选（legacy override，新部署留空）\n` +
      `  其中 D1_DATABASE_ID 由部署工作流自动解析/创建后注入。`,
  );
  process.exit(1);
}

const template = TEMPLATES.find((file) => existsSync(file));
if (!template) {
  console.error(`[render-config] 找不到配置模板：${TEMPLATES.join(" / ")}`);
  process.exit(1);
}

let source = readFileSync(template, "utf8");

/** 只替换同名键的字符串值，避免误伤注释里的同名文字。 */
function setString(jsKey, replacement) {
  const re = new RegExp(`("${jsKey}"\\s*:\\s*)"[^"]*"`);
  if (!re.test(source)) {
    console.warn(`[render-config] 模板里没有键 ${jsKey}，已跳过`);
    return;
  }
  source = source.replace(re, `$1${JSON.stringify(replacement)}`);
}

setString("name", value("WORKER_NAME"));
setString("database_name", value("D1_NAME"));
setString("database_id", value("D1_DATABASE_ID"));
// 站点指针用的 KV（部署工作流里按名字查找/创建）
setString("id", value("HOSTS_KV_ID"));
// 本地模板指向 migrations-dev（reset 脚本生成的临时链）；
// CI 用生产链，必须在渲染时改回来。
setString("migrations_dir", "migrations");
setString("CRM_TENANT_ID", value("CRM_TENANT_ID"));
setString("CF_API_BASE", value("CF_API_BASE"));
// studio 票据的跳转落点（GitHub Actions Variables；空值表示该产品还没上线）
setString("STUDIO_SITE_URL", process.env.STUDIO_SITE_URL ?? "");
setString("STUDIO_APP_URL", process.env.STUDIO_APP_URL ?? "");
// AI 配置助手：只渲染网关名（AI binding 已在 wrangler.jsonc）。空 = 不开放。
setString("CLOUDFLARE_GATEWAY_ID", process.env.CLOUDFLARE_GATEWAY_ID ?? "");
// 可选模型覆盖；空 = deepseek/deepseek-flash
setString("CLOUDFLARE_AI_MODEL", process.env.CLOUDFLARE_AI_MODEL ?? "");
setString("CRM_CODE_VERSION", value("CRM_CODE_VERSION"));

setString("CRM_CONTRACT_VERSION", value("CRM_CONTRACT_VERSION"));

writeFileSync(OUT, source);

console.log(
  `[render-config] ${template} → ${OUT}\n` +
    `  worker=${value("WORKER_NAME")} d1=${value("D1_NAME")} ` +
    `tenant=${value("CRM_TENANT_ID") || "(由 token 解析)"} api=${value("CF_API_BASE")} ` +
    `code=${value("CRM_CODE_VERSION")}`,
);
