/** 平台检查的输入/输出形状；studio 与 CRM 共用 */
export type Severity = 'hard' | 'soft';

export interface L0Issue {
  code: string;
  severity: Severity;
  message: string;
  file?: string;
}

export interface L0Result {
  issues: L0Issue[];
  passed: boolean;
}

export interface Limits {
  fileBytes: number;
  totalBytes: number;
  files: number;
}

export interface CheckField {
  kind?: string;
  max?: number;
  values?: readonly string[];
}

export interface CheckCapability {
  path: string;
  kind: string;
  max?: number;
  values?: readonly string[];
  default?: string;
  derived?: boolean;
  items?: { max?: number; fields?: Record<string, CheckField> };
}

export type Scope = Record<string, unknown>;

export type RenderFn = (text: string, scope: Scope) => { html: string; missing: string[] };

export interface CheckInput {
  files: Record<string, string>;
  blobs: { path: string; bytes: number }[];
  caps: CheckCapability[];
  limits: Limits;
  /** 不给 = 用合成 scope（草稿自查）；发布时传真实 settings scope */
  scope?: Scope;
}

export interface CheckResult {
  issues: L0Issue[];
  passed: boolean;
}
