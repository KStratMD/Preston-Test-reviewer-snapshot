import { BusinessCentralMcpClient } from '../../../../../../src/services/bc/mcp/BusinessCentralMcpClient';
import type { IMCPTokenProvider } from '../../../../../../src/services/mcp/IMCPTokenProvider';
import type { Logger } from '../../../../../../src/utils/Logger';

const endpoint = 'https://bc.example.invalid/mcp';
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as Logger;
const json = (value: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } });

describe('BusinessCentralMcpClient network health', () => {
  let tokenProvider: jest.Mocked<IMCPTokenProvider>;
  let fetchMock: jest.MockedFunction<typeof fetch>;

  beforeEach(() => {
    jest.useFakeTimers();
    tokenProvider = {
      tokenType: 'oauth2_client_credentials',
      getAccessToken: jest.fn().mockResolvedValue('synthetic-token'),
      invalidate: jest.fn(),
    };
    fetchMock = jest.fn();
  });

  afterEach(() => jest.useRealTimers());

  function client(enabled = true): BusinessCentralMcpClient {
    return new BusinessCentralMcpClient({ endpoint, tokenProvider, logger, enabled, fetchImpl: fetchMock });
  }

  // Only the network boundary is replaced; protocol parsing/negotiation stays real.
  function server(pingResponse?: (id: unknown) => Response, sse = false): void {
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      if (init?.method === 'GET') return new Response(null, { status: 405 });
      const request = JSON.parse(String(init?.body)) as { id?: unknown; method?: string };
      if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (request.method === 'initialize') {
        return json({ jsonrpc: '2.0', id: request.id, result: {
          protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'fixture', version: '1.0.0' },
        } }, 200, { 'Mcp-Session-Id': 'fixture-session' });
      }
      if (request.method === 'ping') {
        if (pingResponse) return pingResponse(request.id);
        const payload = { jsonrpc: '2.0', id: request.id, result: {} };
        return sse
          ? new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
          : json(payload);
      }
      throw new Error(`Unexpected health operation: ${request.method}`);
    });
  }

  it.each([false, true])('requires an authenticated MCP response (SSE: %s)', async sse => {
    server(undefined, sse);
    const health = await client().getHealth();

    expect(health.connected).toBe(true);
    const requests = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(requests.map(([, init]) => JSON.parse(String(init?.body)).method))
      .toEqual(['initialize', 'notifications/initialized', 'ping']);
    for (const [url, init] of requests) {
      expect(String(url)).toBe(endpoint);
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer synthetic-token');
    }
    expect(new Headers(requests[2][1]?.headers).get('Mcp-Session-Id')).toBe('fixture-session');
    const deletion = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(deletion).toBeDefined();
    expect(new Headers(deletion?.[1]?.headers).get('Authorization')).toBe('Bearer synthetic-token');
    expect(new Headers(deletion?.[1]?.headers).get('Mcp-Session-Id')).toBe('fixture-session');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not treat a local catalog as evidence that an unreachable server is connected', async () => {
    fetchMock.mockRejectedValue(new Error('unreachable'));
    const adapter = client();
    expect(await adapter.listTools()).not.toHaveLength(0);
    expect((await adapter.getHealth()).connected).toBe(false);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('rechecks the network after a previously successful probe', async () => {
    server();
    const adapter = client();
    expect((await adapter.getHealth()).connected).toBe(true);
    fetchMock.mockRejectedValue(new Error('connection lost'));
    expect((await adapter.getHealth()).connected).toBe(false);
  });

  it.each([401, 403])('reports unauthorized HTTP %s as disconnected and invalidates the token', async status => {
    fetchMock.mockResolvedValue(json({ error: 'denied' }, status));
    expect((await client().getHealth()).connected).toBe(false);
    expect(tokenProvider.invalidate).toHaveBeenCalledTimes(1);
  });

  it('does not invalidate credentials for a server failure', async () => {
    fetchMock.mockResolvedValue(json({ error: 'unavailable' }, 503));
    expect((await client().getHealth()).connected).toBe(false);
    expect(tokenProvider.invalidate).not.toHaveBeenCalled();
  });

  it('rejects an unsupported server protocol version', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method === 'GET') return new Response(null, { status: 405 });
      const request = JSON.parse(String(init?.body)) as { id: unknown };
      return json({ jsonrpc: '2.0', id: request.id, result: {
        protocolVersion: 'unsupported', capabilities: {}, serverInfo: { name: 'fixture', version: '1.0.0' },
      } });
    });
    expect((await client().getHealth()).connected).toBe(false);
  });

  it.each([
    ['HTTP failure', () => json({ error: 'unavailable' }, 503)],
    ['RPC error', (id: unknown) => json({ jsonrpc: '2.0', id, error: { code: -32603, message: 'failed' } })],
    ['malformed JSON', () => new Response('not json', { headers: { 'Content-Type': 'application/json' } })],
    ['invalid protocol response', () => json({ result: {} })],
  ] as const)('does not report healthy on %s', async (_label, response) => {
    server(response);
    const health = client().getHealth();
    await jest.advanceTimersByTimeAsync(5_000);
    expect((await health).connected).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('terminates an initialized session when ping returns an RPC error', async () => {
    server(id => json({ jsonrpc: '2.0', id, error: { code: -32603, message: 'failed' } }));
    const health = client().getHealth();
    await jest.advanceTimersByTimeAsync(5_000);
    expect((await health).connected).toBe(false);
    const deletion = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(deletion).toBeDefined();
    expect(new Headers(deletion?.[1]?.headers).get('Mcp-Session-Id')).toBe('fixture-session');
  });

  it('does not report connected when session termination exhausts the probe deadline', async () => {
    server();
    const respond = fetchMock.getMockImplementation();
    if (!respond) throw new Error('fixture server was not installed');
    fetchMock.mockImplementation((url, init) => init?.method === 'DELETE'
      ? new Promise<Response>(() => {})
      : respond(url, init));
    const health = client().getHealth();
    await jest.advanceTimersByTimeAsync(5_000);
    expect((await health).connected).toBe(false);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true);
  });

  it('does not contact the token provider or network when disabled', async () => {
    expect((await client(false).getHealth()).connected).toBe(false);
    expect(tokenProvider.getAccessToken).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['', '   '])('fails closed without usable credentials (%j)', async token => {
    tokenProvider.getAccessToken.mockResolvedValue(token);
    expect((await client().getHealth()).connected).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('bounds a stalled token provider and does not dispatch after a late token', async () => {
    let release: (token: string) => void = () => {};
    tokenProvider.getAccessToken.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const health = client().getHealth();
    await jest.advanceTimersByTimeAsync(5_000);
    expect((await health).connected).toBe(false);
    release('late-token');
    await jest.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('bounds stalled network requests and aborts their transport', async () => {
    let signal: AbortSignal | null | undefined;
    fetchMock.mockImplementation((_url, init) => {
      signal = init?.signal;
      return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    });
    const health = client().getHealth();
    await jest.advanceTimersByTimeAsync(5_000);
    expect((await health).connected).toBe(false);
    expect(signal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('connect rejects an unreachable server instead of accepting its local catalog', async () => {
    fetchMock.mockRejectedValue(new Error('unreachable'));
    await expect(client().connect()).rejects.toThrow('unreachable');
  });
});
