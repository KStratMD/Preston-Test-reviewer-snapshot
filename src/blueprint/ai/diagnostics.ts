export type ReportFlags = Readonly<{
  reportOnSignal: boolean;
  reportOnFatalError: boolean;
  reportOnUncaughtException: boolean;
}>;

const SAFE_OPTIONS = new Set(['--no-deprecation', '--no-warnings', '--enable-source-maps']);

// Same ParseNodeOptionsEnvVar grammar as the independent worker heap policy.
function tokenizeNodeOptions(value: string): string[] | undefined {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const character = value[i];
    if (quoted && character === '\\') {
      if (i + 1 >= value.length) return undefined;
      current += value[++i];
      inToken = true;
    } else if (character === '"') {
      quoted = !quoted;
      inToken = true;
    } else if (character === ' ' && !quoted) {
      if (inToken) tokens.push(current);
      current = '';
      inToken = false;
    } else {
      current += character;
      inToken = true;
    }
  }
  if (quoted) return undefined;
  if (inToken) tokens.push(current);
  return tokens;
}

export function diagnosticsSafe(execArgv: readonly string[], env: NodeJS.ProcessEnv, report: ReportFlags): boolean {
  if (execArgv.length !== 0 || env.NODE_DEBUG || env.NODE_DEBUG_NATIVE
    || report.reportOnSignal || report.reportOnFatalError || report.reportOnUncaughtException) return false;
  const options = tokenizeNodeOptions(env.NODE_OPTIONS ?? '');
  return options !== undefined && options.every(option => SAFE_OPTIONS.has(option));
}

export function discardDeprecatedKeyVariables(env: NodeJS.ProcessEnv): boolean {
  let discarded = false;
  for (const name of Object.keys(env)) {
    const normalized = name.toUpperCase();
    if (normalized.startsWith('BLUEPRINT_') && normalized.endsWith('_API_KEY')) {
      delete env[name];
      discarded = true;
    }
  }
  return discarded;
}
