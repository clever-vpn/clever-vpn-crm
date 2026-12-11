/** 模板作用域：`{ site: {...}, plans: [...] }`，与 `data.schema.json` 的路径一致 */
export type Scope = Record<string, unknown>;

export interface RenderResult {
  html: string;
  /** 取值失败的路径（去重后）：发布时据此拒绝，避免线上露出 `{{x}}` */
  missing: string[];
}

export function renderTemplate(src: string, scope: Scope): RenderResult;
