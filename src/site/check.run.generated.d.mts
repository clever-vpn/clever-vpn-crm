import type { CheckInput, CheckResult, RenderFn } from './check/types';

export function runChecks(input: CheckInput, render: RenderFn): CheckResult;
