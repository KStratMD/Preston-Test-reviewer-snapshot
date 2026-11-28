import { spawnSync } from 'node:child_process';
import { expectSubprocessStderr } from '../../helpers/expectSubprocessStderr';

const warning = '(node:123) [UNDICI-EHPA] Warning: EnvHttpProxyAgent is experimental, expect them to change at any time.\n'
  + '(Use `node --trace-warnings ...` to show where the warning was created)\n';

it('accepts empty stderr and forwards the exact warning raw', () => {
  // Observe writes while delegating to the original stream: genuine warnings stay visible.
  const observer = jest.spyOn(process.stderr, 'write');
  try {
    expectSubprocessStderr('');
    expect(observer).not.toHaveBeenCalled();
    expectSubprocessStderr(warning);
    expect(observer).toHaveBeenCalledTimes(1);
    expect(observer).toHaveBeenCalledWith(warning);
  } finally {
    observer.mockRestore();
  }
});

it('rejects unexpected stderr from a real successful subprocess', () => {
  const result = spawnSync(process.execPath, ['-e', "process.stderr.write('UNEXPECTED_STDERR\\n')"], { encoding: 'utf8' });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(result.status).toBe(0);
  expect(result.stderr).toContain('UNEXPECTED_STDERR');
  // Forward any inherited environment warning as part of the complete raw diagnostic.
  process.stderr.write(result.stderr);
  expect(() => expectSubprocessStderr(result.stderr)).toThrow('Unexpected subprocess stderr');
});

it.each([
  'unexpected prefix\n' + warning,
  warning + 'unexpected suffix\n',
  warning + '\n',
  warning + warning,
  warning.split('\n')[0] + '\n',
  warning.replace('UNDICI-EHPA', 'OTHER-WARNING'),
  warning.replace('(node:123)', '(node:pid)'),
])('rejects stderr outside the exact two-line warning: %j', stderr => {
  expect(() => expectSubprocessStderr(stderr)).toThrow('Unexpected subprocess stderr');
});
