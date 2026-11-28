/** Accept only the observed Node proxy warning; preserve its complete raw output. */
const proxyWarning = /^\(node:[1-9]\d*\) \[UNDICI-EHPA\] Warning: EnvHttpProxyAgent is experimental, expect them to change at any time\.\n\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\n(?![\s\S])/;

export function expectSubprocessStderr(stderr: string): void {
  if (stderr === '') return;
  if (!proxyWarning.test(stderr)) {
    throw new Error(`Unexpected subprocess stderr: ${JSON.stringify(stderr)}`);
  }
  process.stderr.write(stderr);
}
