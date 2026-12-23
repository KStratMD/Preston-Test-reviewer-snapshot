// Worker heap policy (design: docs/superpowers/specs/2026-11-16-blueprint-worker-heap-configuration-design.md).
// Node lets a process-wide maximum-heap option override a Worker's resourceLimits, so a launch carrying one cannot
// uphold the reviewed worker budget. The parent refuses such launches before any Worker exists; each production worker
// entry also checks its effective ceiling before it reads submitted data. Nothing here changes flags or environment,
// and no option text is echoed.
import { getHeapStatistics } from 'node:v8';

/** The combined V8 heap ceiling a Worker gets from resourceLimits old 128 / young 32 MiB on Node 22 and 24+:
 *  184,549,376 bytes (176 MiB), measured on Windows 22.23.1 and Linux 22.22.2, 22.23.4 and 24.22.3. */
export const WORKER_HEAP_BUDGET_BYTES = 184_549_376;

/** V8 maximum-heap families. V8 treats '-' and '_' in flag names alike and matches names case-sensitively. The value is
 *  matched whatever it contains: Node applies values with a leading newline, space or plus sign. */
const HEAP_FLAG = /^--?max[-_](?:old[-_]space[-_]size(?:[-_]percentage)?|semi[-_]space[-_]size|heap[-_]size)(?:=([\s\S]*))?$/;

/** Splits NODE_OPTIONS as Node does (ParseNodeOptionsEnvVar): spaces separate tokens outside double quotes; inside
 *  quotes a backslash escapes the next character. Returns undefined where Node would reject the string. */
function tokenizeNodeOptions(value: string): string[] | undefined {
  const tokens: string[] = [];
  let current = '', inToken = false, quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quoted && c === '\\') {
      if (i + 1 >= value.length) return undefined;
      current += value[++i]; inToken = true; continue;
    }
    if (c === '"') { quoted = !quoted; inToken = true; continue; }
    if (c === ' ' && !quoted) { if (inToken) tokens.push(current); current = ''; inToken = false; continue; }
    current += c; inToken = true;
  }
  if (quoted) return undefined;
  if (inToken) tokens.push(current);
  return tokens;
}

/** 'override' for any visible maximum-heap option, 'malformed' for a matching option Node would not apply cleanly or
 *  an unparseable NODE_OPTIONS, else 'none'. Pure: reads only its arguments. */
export function findHeapOverride(execArgv: readonly string[], nodeOptions: string | undefined): 'none' | 'override' | 'malformed' {
  const options = nodeOptions === undefined ? [] : tokenizeNodeOptions(nodeOptions);
  if (options === undefined) return 'malformed';
  let result: 'none' | 'override' | 'malformed' = 'none';
  for (const token of [...execArgv, ...options]) {
    const match = HEAP_FLAG.exec(token);
    if (!match) continue;
    const value = match[1];
    if (value === undefined || !/^\d+(?:\.\d+)?$/.test(value)) result = 'malformed';
    else if (result === 'none') result = 'override';
  }
  return result;
}

/** Read-only check of this process's launch options. */
export function checkLaunchHeapPolicy(): 'ok' | 'refused' {
  return findHeapOverride(process.execArgv, process.env.NODE_OPTIONS) === 'none' ? 'ok' : 'refused';
}

/** For production worker entries: throws a fixed, non-secret error when the effective heap ceiling exceeds the
 *  budget. A combined-ceiling backstop; it does not attest each generation separately. */
export function assertWorkerHeapBudget(budgetBytes = WORKER_HEAP_BUDGET_BYTES): void {
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes <= 0 || getHeapStatistics().heap_size_limit > budgetBytes) {
    throw new Error('Worker heap budget unsupported');
  }
}
