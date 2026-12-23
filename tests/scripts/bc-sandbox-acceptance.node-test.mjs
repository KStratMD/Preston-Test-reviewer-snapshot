import assert from 'node:assert/strict';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main, persistEvidence } from '../../scripts/bc-sandbox-acceptance.mjs';
import * as acceptanceModule from '../../scripts/bc-sandbox-acceptance.mjs';

const companyId = '11111111-1111-1111-1111-111111111111';
const customerId = '22222222-2222-2222-2222-222222222222';
const tenantId = '33333333-3333-3333-3333-333333333333';
const clientId = '44444444-4444-4444-4444-444444444444';
const marker = 'PRESTON-ACCEPTANCE-TEST-RANDOM';
const env = {
  BC_ACCEPTANCE_TENANT_ID: tenantId,
  BC_ACCEPTANCE_CLIENT_ID: clientId,
  BC_ACCEPTANCE_CLIENT_SECRET: 'canary-client-secret',
  BC_ACCEPTANCE_ENVIRONMENT: 'Sandbox',
  BC_ACCEPTANCE_COMPANY_ID: companyId,
  BC_ACCEPTANCE_ALLOW_WRITES: 'YES',
};
const apiRoot = `https://api.businesscentral.dynamics.com/v2.0/${tenantId}/Sandbox/api/v2.0`;
const metadata = '<?xml version="1.0"?><edmx:Edmx><edmx:DataServices><Schema Namespace="Microsoft.NAV"><EntityType Name="customer"/></Schema></edmx:DataServices></edmx:Edmx>';
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', ...headers },
});
const xml = () => new Response(metadata, { status: 200, headers: { 'Content-Type': 'application/xml' } });

async function withEvidence(callback) {
  const directory = await mkdtemp(join(tmpdir(), 'bc-acceptance-test-'));
  const evidencePath = join(directory, 'receipt.json');
  try { await callback(evidencePath); } finally { await rm(directory, { recursive: true, force: true }); }
}

function dependencies(fetchImpl, extra = {}) {
  const output = [];
  return {
    fetchImpl,
    output: message => output.push(String(message)),
    sourceIdentity: () => ({ sourceSha: 'a'.repeat(40), dirty: false }),
    randomId: () => 'TEST-RANDOM',
    now: () => new Date('2026-11-12T00:00:00.000Z'),
    outputMessages: output,
    ...extra,
  };
}

function executeArgs(evidencePath) {
  return ['--execute', '--attest-sandbox', '--confirm-environment=Sandbox', `--evidence-file=${evidencePath}`];
}

test('live runner is not an exported entry point that bypasses sandbox attestation', () => {
  assert.equal(Object.hasOwn(acceptanceModule, 'runBusinessCentralAcceptance'), false);
});

test('default, help, missing attestation and literal production refuse all network calls', async () => {
  await withEvidence(async evidencePath => {
    let calls = 0;
    const deps = dependencies(async () => { calls++; throw new Error('must not call'); });
    assert.equal(await main([], env, deps), 0);
    assert.equal(await main(['--help'], env, deps), 0);
    assert.equal(await main(executeArgs(evidencePath).filter(arg => arg !== '--attest-sandbox'), env, deps), 1);
    assert.equal(await main(executeArgs(evidencePath), { ...env, BC_ACCEPTANCE_ENVIRONMENT: 'production' }, deps), 1);
    assert.equal(calls, 0);
  });
});

test('happy path requests token, metadata and customer CRUD with fresh ETags and redacted evidence', async () => {
  await withEvidence(async evidencePath => {
    const calls = [];
    let sawInitialEvidence = false;
    const replies = [
      json({ access_token: 'canary-access-token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201),
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"etag-1"' }),
      json({ id: customerId, displayName: `${marker}-UPDATED` }),
      json({ id: customerId, displayName: `${marker}-UPDATED`, '@odata.etag': 'W/"etag-2"' }),
      new Response(null, { status: 204 }), new Response(null, { status: 404 }),
    ];
    const deps = dependencies(async (url, init) => {
      if (!sawInitialEvidence) {
        const initial = JSON.parse(await readFile(evidencePath, 'utf8'));
        assert.equal(initial.result, 'incomplete');
        sawInitialEvidence = true;
      }
      if (init.method === 'POST' && String(url).endsWith('/customers')) {
        const pending = JSON.parse(await readFile(evidencePath, 'utf8'));
        assert.equal(pending.cleanupState, 'unknown');
        assert.equal(pending.manualReconciliationRequired, true);
      }
      if (init.method === 'DELETE') {
        const pending = JSON.parse(await readFile(evidencePath, 'utf8'));
        assert.equal(pending.cleanupState, 'delete_sent');
        assert.equal(pending.manualReconciliationRequired, true);
      }
      calls.push({ url: String(url), init });
      return replies.shift();
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 0);
    assert.equal(sawInitialEvidence, true);
    assert.equal(calls.length, 9);
    assert.equal(calls[0].url, `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.redirect, 'error');
    assert.deepEqual(new URLSearchParams(calls[0].init.body).getAll('scope'), ['https://api.businesscentral.dynamics.com/.default']);
    assert.equal(new URLSearchParams(calls[0].init.body).get('grant_type'), 'client_credentials');
    assert.equal(calls[1].url, `${apiRoot}/$metadata`);
    assert.equal(calls[2].url, `${apiRoot}/companies(${companyId})`);
    assert.equal(calls[3].url, `${apiRoot}/companies(${companyId})/customers`);
    assert.equal(calls[5].init.headers['If-Match'], 'W/"etag-1"');
    assert.equal(calls[7].init.headers['If-Match'], 'W/"etag-2"');
    for (const call of calls.slice(1)) {
      assert.equal(call.init.headers.Authorization, 'Bearer canary-access-token');
      assert.equal(call.init.redirect, 'error');
    }
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.result, 'pass');
    assert.equal(receipt.cleanupState, 'verified_absent');
    assert.equal(receipt.manualReconciliationRequired, false);
    assert.equal(receipt.sourceSha, 'a'.repeat(40));
    const serialized = JSON.stringify(receipt) + deps.outputMessages.join('');
    for (const secret of ['canary-client-secret', 'canary-access-token', tenantId, companyId, customerId]) {
      assert.equal(serialized.includes(secret), false);
    }
  });
});

test('ambiguous create failure leaves a searchable marker and no guessed delete', async () => {
  await withEvidence(async evidencePath => {
    let calls = 0;
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId })];
    const deps = dependencies(async () => {
      calls++;
      if (calls === 4) throw new Error(`canary-client-secret ${tenantId}/${companyId}`);
      return replies.shift();
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(calls, 4);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'unknown');
    assert.equal(receipt.manualReconciliationRequired, true);
    assert.equal(receipt.syntheticMarker, marker);
    const visible = JSON.stringify(receipt) + deps.outputMessages.join('');
    for (const secret of ['canary-client-secret', tenantId, companyId]) assert.equal(visible.includes(secret), false);
  });
});

test('evidence sync failure after a successful create still cleans up the returned customer', async () => {
  await withEvidence(async evidencePath => {
    const calls = [];
    let syncCount = 0;
    const replies = [
      json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201),
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"cleanup"' }),
      new Response(null, { status: 204 }), new Response(null, { status: 404 }),
    ];
    const deps = dependencies(async (url, init) => {
      calls.push({ url: String(url), method: init.method });
      return replies.shift();
    }, {
      openEvidence: async (...args) => {
        const handle = await open(...args);
        return {
          truncate: (...values) => handle.truncate(...values),
          write: (...values) => handle.write(...values),
          sync: async () => {
            syncCount++;
            if (syncCount === 7) throw new Error('simulated fsync failure');
            await handle.sync();
          },
          close: () => handle.close(),
        };
      },
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(syncCount >= 7, true);
    assert.deepEqual(calls.slice(4).map(call => call.method), ['GET', 'DELETE', 'GET']);
    assert.equal(calls[4].url, `${apiRoot}/companies(${companyId})/customers(${customerId})`);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.result, 'fail');
    assert.equal(receipt.cleanupState, 'verified_absent');
    assert.equal(receipt.manualReconciliationRequired, false);
    assert.equal(receipt.failureCode, 'evidence_write_failed');
    assert.equal(receipt.steps.filter(step => step.step === 'create').length, 1);
    assert.equal(receipt.steps.find(step => step.step === 'create').result, 'pass');
  });
});

test('persistent evidence sync failure does not block customer cleanup requests', async () => {
  await withEvidence(async evidencePath => {
    const methods = [];
    let syncCount = 0;
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201),
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"fresh"' }),
      new Response(null, { status: 204 }), new Response(null, { status: 404 }),
    ];
    const deps = dependencies(async (_url, init) => { methods.push(init.method); return replies.shift(); }, {
      openEvidence: async (...args) => {
        const handle = await open(...args);
        return {
          truncate: (...values) => handle.truncate(...values),
          write: (...values) => handle.write(...values),
          sync: async () => {
            syncCount++;
            if (syncCount >= 6) throw new Error('persistent fsync failure');
            await handle.sync();
          },
          close: () => handle.close(),
        };
      },
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.deepEqual(methods.slice(4), ['GET', 'DELETE', 'GET']);
  });
});

test('persistent receipt write failure preserves the marker and reports an orphan risk', async () => {
  await withEvidence(async evidencePath => {
    let writes = 0;
    let calls = 0;
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201)];
    const deps = dependencies(async () => {
      calls++;
      if (calls === 5) throw new Error('cleanup unavailable');
      return replies.shift();
    }, {
      openEvidence: async (...args) => {
        const handle = await open(...args);
        return {
          truncate: (...values) => handle.truncate(...values),
          write: async (...values) => {
            writes++;
            if (writes >= 6) throw new Error('persistent write failure');
            return handle.write(...values);
          },
          sync: () => handle.sync(),
          close: () => handle.close(),
        };
      },
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(calls, 5);
    assert.match(await readFile(evidencePath, 'utf8'), /PRESTON-ACCEPTANCE-TEST-RANDOM/);
    const summary = JSON.parse(deps.outputMessages.at(-1));
    assert.deepEqual(summary, {
      result: 'fail', cleanupState: 'unknown', manualReconciliationRequired: true,
      syntheticMarker: marker,
    });
  });
});

test('existing evidence file fails closed before network', async () => {
  await withEvidence(async evidencePath => {
    await writeFile(evidencePath, 'do not overwrite');
    let calls = 0;
    assert.equal(await main(executeArgs(evidencePath), env, dependencies(async () => { calls++; })), 1);
    assert.equal(calls, 0);
    assert.equal(await readFile(evidencePath, 'utf8'), 'do not overwrite');
  });
});

test('evidence rewrites start at zero and truncate old bytes', async () => {
  await withEvidence(async evidencePath => {
    const handle = await open(evidencePath, 'wx');
    try {
      await persistEvidence(handle, { value: 'a'.repeat(100) });
      await persistEvidence(handle, { value: 'b' });
    } finally { await handle.close(); }
    assert.deepEqual(JSON.parse(await readFile(evidencePath, 'utf8')), { value: 'b' });
  });
});

test('failed receipt rewrite leaves the previous complete receipt intact', async () => {
  await withEvidence(async evidencePath => {
    const handle = await open(evidencePath, 'wx');
    try {
      await persistEvidence(handle, { syntheticMarker: marker, cleanupState: 'unknown' });
      const before = await readFile(evidencePath, 'utf8');
      await assert.rejects(persistEvidence({
        truncate: (...values) => handle.truncate(...values),
        write: () => { throw new Error('disk full'); },
        sync: () => handle.sync(),
      }, { syntheticMarker: marker, cleanupState: 'created' }));
      assert.equal(await readFile(evidencePath, 'utf8'), before);
    } finally { await handle.close(); }
  });
});

test('receipt failure before POST does not claim a possible orphan', async () => {
  await withEvidence(async evidencePath => {
    let writes = 0;
    let calls = 0;
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId })];
    const deps = dependencies(async () => { calls++; return replies.shift(); }, {
      openEvidence: async (...args) => {
        const handle = await open(...args);
        return {
          truncate: (...values) => handle.truncate(...values),
          write: async (...values) => {
            writes++;
            if (writes === 5) throw new Error('pre-create write failure');
            return handle.write(...values);
          },
          sync: () => handle.sync(),
          close: () => handle.close(),
        };
      },
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(calls, 3);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'not_created');
    assert.equal(receipt.manualReconciliationRequired, false);
  });
});

test('source identity failure refuses the run without creating evidence or contacting ERP', async () => {
  await withEvidence(async evidencePath => {
    let calls = 0;
    const deps = dependencies(async () => { calls++; }, {
      sourceIdentity: () => { throw new Error(`canary-client-secret ${tenantId}`); },
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(calls, 0);
    assert.equal(deps.outputMessages.join('').includes('canary-client-secret'), false);
    await assert.rejects(readFile(evidencePath, 'utf8'), { code: 'ENOENT' });
  });
});

test('ambiguous create rejection redacts nested transport errors', async () => {
  await withEvidence(async evidencePath => {
    let calls = 0;
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId })];
    const deps = dependencies(async () => {
      calls++;
      if (calls === 4) throw new Error('network failed', { cause: new Error(`canary-client-secret ${apiRoot} ${companyId}`) });
      return replies.shift();
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    const visible = await readFile(evidencePath, 'utf8') + deps.outputMessages.join('');
    for (const secret of ['canary-client-secret', apiRoot, companyId]) assert.equal(visible.includes(secret), false);
    assert.equal(JSON.parse(await readFile(evidencePath, 'utf8')).manualReconciliationRequired, true);
  });
});

test('server error body cannot leak into receipt or console', async () => {
  await withEvidence(async evidencePath => {
    const deps = dependencies(async () => new Response(`<html>canary-client-secret ${tenantId} ${companyId}</html>`, { status: 503 }));
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.failureCode, 'http_status');
    assert.equal(receipt.steps[0].status, 503);
    const visible = JSON.stringify(receipt) + deps.outputMessages.join('');
    for (const secret of ['canary-client-secret', tenantId, companyId]) assert.equal(visible.includes(secret), false);
  });
});

test('company GUID comparison accepts uppercase configuration', async () => {
  await withEvidence(async evidencePath => {
    const mixedCompanyId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const replies = [json({ access_token: 'token' }), xml(), json({ id: mixedCompanyId }), json({ error: 'bad request' }, 400)];
    let calls = 0;
    const upperEnv = { ...env, BC_ACCEPTANCE_COMPANY_ID: mixedCompanyId.toUpperCase() };
    assert.equal(await main(executeArgs(evidencePath), upperEnv, dependencies(async () => { calls++; return replies.shift(); })), 1);
    assert.equal(calls, 4);
    assert.equal(JSON.parse(await readFile(evidencePath, 'utf8')).failureCode, 'http_status');
  });
});

test('absent company stops before any customer write', async () => {
  await withEvidence(async evidencePath => {
    const replies = [json({ access_token: 'token' }), xml(), json({ error: 'missing' }, 404)];
    let calls = 0;
    assert.equal(await main(executeArgs(evidencePath), env, dependencies(async () => { calls++; return replies.shift(); })), 1);
    assert.equal(calls, 3);
    assert.equal(JSON.parse(await readFile(evidencePath, 'utf8')).cleanupState, 'not_created');
  });
});

test('failed PATCH uses a fresh GET and ETag for cleanup', async () => {
  await withEvidence(async evidencePath => {
    const calls = [];
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201),
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"etag-1"' }),
      null,
      json({ id: customerId, displayName: `${marker}-UPDATED`, '@odata.etag': 'W/"etag-fresh"' }),
      new Response(null, { status: 204 }), new Response(null, { status: 404 }),
    ];
    const deps = dependencies(async (url, init) => {
      calls.push({ url: String(url), init });
      const reply = replies.shift();
      if (reply === null) throw new Error('ambiguous patch');
      return reply;
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(calls[7].init.method, 'DELETE');
    assert.equal(calls[7].init.headers['If-Match'], 'W/"etag-fresh"');
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'verified_absent');
    assert.equal(receipt.manualReconciliationRequired, false);
  });
});

test('a conflicting body/header ETag blocks PATCH and cleanup uses a later matching tag', async () => {
  await withEvidence(async evidencePath => {
    const calls = [];
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201),
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"body"' }, 200, { ETag: 'W/"header"' }),
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"fresh"' }),
      new Response(null, { status: 204 }), new Response(null, { status: 404 }),
    ];
    const deps = dependencies(async (url, init) => { calls.push({ url: String(url), init }); return replies.shift(); });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.deepEqual(calls.map(call => call.init.method), ['POST', 'GET', 'GET', 'POST', 'GET', 'GET', 'DELETE', 'GET']);
    assert.equal(calls[6].init.headers['If-Match'], 'W/"fresh"');
    assert.equal(JSON.parse(await readFile(evidencePath, 'utf8')).cleanupState, 'verified_absent');
  });
});

test('missing ETag blocks PATCH while cleanup obtains a fresh ETag', async () => {
  await withEvidence(async evidencePath => {
    const methods = [];
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201),
      json({ id: customerId, displayName: marker }),
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"fresh"' }),
      new Response(null, { status: 204 }), new Response(null, { status: 404 }),
    ];
    const deps = dependencies(async (_url, init) => { methods.push(init.method); return replies.shift(); });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.deepEqual(methods, ['POST', 'GET', 'GET', 'POST', 'GET', 'GET', 'DELETE', 'GET']);
    assert.equal(JSON.parse(await readFile(evidencePath, 'utf8')).cleanupState, 'verified_absent');
  });
});

test('invalid customer GUID cannot enter a URL or be auto-deleted', async () => {
  await withEvidence(async evidencePath => {
    const calls = [];
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }), json({ id: '../other', displayName: marker }, 201)];
    const deps = dependencies(async (url, init) => { calls.push({ url: String(url), init }); return replies.shift(); });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(calls.length, 4);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'unknown');
    assert.equal(receipt.manualReconciliationRequired, true);
  });
});

test('definite create 4xx is not recorded as a possible orphan', async () => {
  await withEvidence(async evidencePath => {
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }), json({ error: 'refused' }, 400)];
    let calls = 0;
    const deps = dependencies(async () => { calls++; return replies.shift(); });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(calls, 4);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'not_created');
    assert.equal(receipt.manualReconciliationRequired, false);
  });
});

for (const status of [408, 429]) test(`ambiguous create HTTP ${status} requires manual reconciliation`, async () => {
  await withEvidence(async evidencePath => {
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }), json({ error: 'wait' }, status)];
    const deps = dependencies(async () => replies.shift());
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'unknown');
    assert.equal(receipt.manualReconciliationRequired, true);
  });
});

test('create HTTP 503 with no ID requires manual reconciliation', async () => {
  await withEvidence(async evidencePath => {
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }), json({ error: 'unavailable' }, 503)];
    let calls = 0;
    assert.equal(await main(executeArgs(evidencePath), env, dependencies(async () => { calls++; return replies.shift(); })), 1);
    assert.equal(calls, 4);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'unknown');
    assert.equal(receipt.manualReconciliationRequired, true);
  });
});

test('post-delete verification failure still checks whether the record is absent', async () => {
  await withEvidence(async evidencePath => {
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201),
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"first"' }),
      json({ id: customerId, displayName: `${marker}-UPDATED` }),
      json({ id: customerId, displayName: `${marker}-UPDATED`, '@odata.etag': 'W/"second"' }),
      new Response(null, { status: 204 }), null, new Response(null, { status: 404 }),
    ];
    const calls = [];
    const deps = dependencies(async (_url, init) => {
      calls.push(init.method);
      const reply = replies.shift();
      if (reply === null) throw new Error('verification interrupted');
      return reply;
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.deepEqual(calls.slice(-3), ['DELETE', 'GET', 'GET']);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.result, 'fail');
    assert.equal(receipt.cleanupState, 'verified_absent');
    assert.equal(receipt.manualReconciliationRequired, false);
  });
});

test('failed DELETE checks whether the customer remains and records reconciliation need', async () => {
  await withEvidence(async evidencePath => {
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201),
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"first"' }),
      json({ id: customerId, displayName: `${marker}-UPDATED` }),
      json({ id: customerId, displayName: `${marker}-UPDATED`, '@odata.etag': 'W/"second"' }),
      json({ error: 'unavailable' }, 503),
      json({ id: customerId, displayName: `${marker}-UPDATED`, '@odata.etag': 'W/"third"' }),
      json({ error: 'unavailable' }, 503),
    ];
    const methods = [];
    const deps = dependencies(async (_url, init) => { methods.push(init.method); return replies.shift(); });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.deepEqual(methods.slice(-3), ['DELETE', 'GET', 'DELETE']);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'unknown');
    assert.equal(receipt.manualReconciliationRequired, true);
  });
});

test('cleanup failure reports manual reconciliation and never claims success', async () => {
  await withEvidence(async evidencePath => {
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201), null, null,
    ];
    let calls = 0;
    const deps = dependencies(async () => {
      calls++;
      const reply = replies.shift();
      if (reply === null) throw new Error('canary-client-secret');
      return reply;
    });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(calls, 6);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'unknown');
    assert.equal(receipt.manualReconciliationRequired, true);
    assert.equal((await readFile(evidencePath, 'utf8')).includes('canary-client-secret'), false);
  });
});

test('invalid token and malformed metadata stop before any customer write', async () => {
  for (const [replies, expectedCalls] of [
    [[json({ access_token: '' })], 1],
    [[json({ access_token: 'token' }), new Response('not xml', { status: 200 })], 2],
  ]) {
    await withEvidence(async evidencePath => {
      let calls = 0;
      const deps = dependencies(async () => { calls++; return replies.shift(); });
      assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
      assert.equal(calls, expectedCalls);
      const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
      assert.equal(receipt.cleanupState, 'not_created');
      assert.equal(receipt.result, 'fail');
    });
  }
});

test('an interrupted normal read still enters cleanup with a separate signal', async () => {
  await withEvidence(async evidencePath => {
    const controller = new AbortController();
    const replies = [json({ access_token: 'token' }), xml(), json({ id: companyId }),
      json({ id: customerId, displayName: marker }, 201), null,
      json({ id: customerId, displayName: marker, '@odata.etag': 'W/"fresh"' }),
      new Response(null, { status: 204 }), new Response(null, { status: 404 }),
    ];
    const deps = dependencies(async () => {
      const reply = replies.shift();
      if (reply === null) { controller.abort(); throw new Error('interrupted'); }
      return reply;
    }, { signal: controller.signal });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    const receipt = JSON.parse(await readFile(evidencePath, 'utf8'));
    assert.equal(receipt.cleanupState, 'verified_absent');
    assert.equal(receipt.result, 'fail');
  });
});

test('an already-aborted signal dispatches no token or ERP request', async () => {
  await withEvidence(async evidencePath => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const deps = dependencies(async () => { calls++; throw new Error('must not call'); }, { signal: controller.signal });
    assert.equal(await main(executeArgs(evidencePath), env, deps), 1);
    assert.equal(calls, 0);
    assert.equal(JSON.parse(await readFile(evidencePath, 'utf8')).cleanupState, 'not_created');
  });
});
