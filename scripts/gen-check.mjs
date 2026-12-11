#!/usr/bin/env node
/**
 * 生成 `src/site/check.run.generated.mjs`（平台检查的唯一实现）+ `check.meta.generated.ts`
 * （CHECK_ID / CHECK_SOURCE，供 `/api/site/check.mjs` 原样送出）。
 *
 *   node scripts/gen-check.mjs          写文件
 *   node scripts/gen-check.mjs --check  只校验（CI / 单测用）
 *
 * 依赖随 bundle 内联（acorn）；引擎由调用方传入，不在这里内联。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(root, 'src/site/check.ts');
const MJS = join(root, 'src/site/check.run.generated.mjs');
const TS = join(root, 'src/site/check.meta.generated.ts');
const DTS = join(root, 'src/site/check.run.generated.d.mts');

const result = await build({
  entryPoints: [ENTRY],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  write: false,
  logLevel: 'silent',
});
const source = result.outputFiles[0].text;
const sha = createHash('sha256').update(source).digest('hex');
const id = `sha256:${sha.slice(0, 16)}`;

const header = `/**
 * **生成文件，不要手改。** 由 \`npm run check:sync\` 产出，CI 校验一致性。
 *
 * \`CHECK_ID\` = check.generated.mjs 的 sha256 前 16 位；
 * \`CHECK_SOURCE\` 供 \`GET /api/site/check.mjs\` 原样送出（studio 用 Worker Loader 执行）。
 */
`;
const ts = `${header}export const CHECK_ID = "${id}";\n\nexport const CHECK_SHA256 = "${sha}";\n\nexport const CHECK_SOURCE = ${JSON.stringify(source)};\n`;
const dts = `import type { CheckInput, CheckResult, RenderFn } from './check/types';\n\nexport function runChecks(input: CheckInput, render: RenderFn): CheckResult;\n`;

if (process.argv.includes('--check')) {
  let currentMjs = '';
  let currentTs = '';
  try {
    currentMjs = readFileSync(MJS, 'utf8');
    currentTs = readFileSync(TS, 'utf8');
  } catch {
    console.error('✗ 缺少 check.run.generated.mjs/check.meta.generated.ts，跑 npm run check:sync');
    process.exit(1);
  }
  if (currentMjs !== source) {
    console.error('✗ check.run.generated.mjs 与 check.ts 不一致，跑 npm run check:sync');
    process.exit(1);
  }
  if (!currentTs.includes(`CHECK_ID = "${id}"`) || !currentTs.includes(JSON.stringify(source))) {
    console.error('✗ check.meta.generated.ts 与 check.ts 不一致，跑 npm run check:sync');
    process.exit(1);
  }
  console.log(`✓ CHECK_ID = ${id}`);
} else {
  writeFileSync(MJS, source);
  writeFileSync(TS, ts);
  writeFileSync(DTS, dts);
  console.log(`✓ CHECK_ID = ${id}`);
}
