import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import xml2js from 'xml2js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HELP = 'Business Central sandbox acceptance: set BC_ACCEPTANCE_TENANT_ID, BC_ACCEPTANCE_CLIENT_ID, BC_ACCEPTANCE_CLIENT_SECRET, BC_ACCEPTANCE_ENVIRONMENT, BC_ACCEPTANCE_COMPANY_ID, BC_ACCEPTANCE_ALLOW_WRITES=YES; then pass --execute --attest-sandbox --confirm-environment=<name> --evidence-file=<absolute path>. This creates, changes and deletes one synthetic customer.';

class AcceptanceFailure extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function safeFailure(error) {
  return error instanceof AcceptanceFailure ? error : new AcceptanceFailure('transport_error');
}

function apiBase(config) {
  return `https://api.businesscentral.dynamics.com/v2.0/${config.tenantId}/${encodeURIComponent(config.environment)}/api/v2.0`;
}

function tokenUrl(config) {
  return `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`;
}

function hasCustomerEntity(xml) {
  return xml2js.parseStringPromise(xml).then(document => {
    const schemas = document?.['edmx:Edmx']?.['edmx:DataServices']?.[0]?.Schema;
    return Array.isArray(schemas) && schemas.some(schema =>
      schema.EntityType?.some(entity => entity.$?.Name?.toLowerCase() === 'customer'));
  });
}

function requireGuid(value) {
  if (typeof value !== 'string' || !GUID.test(value)) throw new AcceptanceFailure('invalid_response');
  return value;
}

function requireEtag(reply) {
  const bodyTag = reply.body?.['@odata.etag'];
  const headerTag = reply.headers.get('ETag');
  if (bodyTag && headerTag && bodyTag !== headerTag) throw new AcceptanceFailure('conflicting_etag');
  const tag = bodyTag || headerTag;
  if (typeof tag !== 'string' || !tag.trim()) throw new AcceptanceFailure('missing_etag');
  return tag;
}

async function withDeadline(work, ms, signal) {
  if (signal?.aborted) throw new AcceptanceFailure('interrupted');
  const controller = new AbortController();
  let timer;
  let onAbort;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AcceptanceFailure('deadline'));
    }, ms);
    onAbort = () => {
      controller.abort();
      reject(new AcceptanceFailure('interrupted'));
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function persistEvidence(handle, evidence) {
  const bytes = Buffer.from(`${JSON.stringify(evidence, null, 2)}\n`);
  let written = 0;
  while (written < bytes.length) {
    const result = await handle.write(bytes, written, bytes.length - written, written);
    if (!Number.isInteger(result?.bytesWritten) || result.bytesWritten <= 0) throw new AcceptanceFailure('evidence_write_failed');
    written += result.bytesWritten;
  }
  await handle.truncate(bytes.length);
  await handle.sync();
}

async function runBusinessCentralAcceptance({ config, fetchImpl, now, randomId, sourceSha, dirty, signal, evidenceHandle }) {
  const originalMarker = `PRESTON-ACCEPTANCE-${randomId()}`;
  const evidence = {
    schemaVersion: 1,
    startedAt: now().toISOString(),
    sourceSha,
    dirty,
    syntheticMarker: originalMarker,
    result: 'incomplete',
    cleanupState: 'not_created',
    manualReconciliationRequired: false,
    steps: [],
  };
  const root = apiBase(config);
  let accessToken;
  let createdId;
  let failure;
  let evidenceWriteFailed = false;

  function setCleanupState(state) {
    evidence.cleanupState = state;
    evidence.manualReconciliationRequired = state !== 'not_created' && state !== 'verified_absent';
  }

  async function saveEvidence(bestEffort = false) {
    try {
      await persistEvidence(evidenceHandle, evidence);
    } catch {
      evidenceWriteFailed = true;
      if (!bestEffort) throw new AcceptanceFailure('evidence_write_failed');
    }
  }

  async function request(step, url, init, statuses, format = 'json', cleanupSignal = signal) {
    const start = performance.now();
    let status;
    let reply;
    try {
      reply = await withDeadline(async requestSignal => {
        const response = await fetchImpl(url, { ...init, redirect: 'error', signal: requestSignal });
        status = response.status;
        const body = format === 'none' || response.status === 404 || !statuses.includes(response.status)
          ? null : await response.text();
        return {
          status: response.status,
          headers: response.headers,
          body: format === 'json' && body ? JSON.parse(body) : body,
        };
      }, config.requestTimeoutMs ?? 10_000, cleanupSignal);
      if (!statuses.includes(reply.status)) throw new AcceptanceFailure('http_status', reply.status);
      // Retain the validated ID before evidence I/O can fail, so cleanup can still run.
      if (step === 'create') createdId = requireGuid(reply.body?.id);
    } catch (error) {
      const safe = safeFailure(error);
      evidence.steps.push({ step, ...(status === undefined ? {} : { status }), elapsedMs: Math.round(performance.now() - start), result: 'fail', code: safe.code });
      await saveEvidence(step.startsWith('cleanup_'));
      throw safe;
    }
    evidence.steps.push({ step, status: reply.status, elapsedMs: Math.round(performance.now() - start), result: 'pass' });
    await saveEvidence(step.startsWith('cleanup_'));
    return reply;
  }

  const apiHeaders = () => ({ Authorization: `Bearer ${accessToken}`, Accept: 'application/json' });
  const customerUrl = () => `${root}/companies(${config.companyId})/customers(${createdId})`;

  await persistEvidence(evidenceHandle, evidence);
  try {
    const form = new URLSearchParams({
      grant_type: 'client_credentials', client_id: config.clientId,
      client_secret: config.clientSecret, scope: 'https://api.businesscentral.dynamics.com/.default',
    });
    const token = await request('token', tokenUrl(config), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString(),
    }, [200]);
    accessToken = token.body?.access_token;
    if (typeof accessToken !== 'string' || !accessToken.trim()) throw new AcceptanceFailure('invalid_token');

    const metadataReply = await request('metadata', `${root}/$metadata`, { method: 'GET', headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/xml' } }, [200], 'text');
    if (!(await hasCustomerEntity(metadataReply.body))) throw new AcceptanceFailure('invalid_metadata');
    const companyReply = await request('company', `${root}/companies(${config.companyId})`, { method: 'GET', headers: apiHeaders() }, [200]);
    if (typeof companyReply.body?.id !== 'string' || companyReply.body.id.toLowerCase() !== config.companyId.toLowerCase()) {
      throw new AcceptanceFailure('invalid_company');
    }

    setCleanupState('unknown');
    try {
      await persistEvidence(evidenceHandle, evidence);
    } catch {
      // No POST was dispatched, so this run cannot have created a customer.
      setCleanupState('not_created');
      evidenceWriteFailed = true;
      throw new AcceptanceFailure('evidence_write_failed');
    }
    try {
      await request('create', `${root}/companies(${config.companyId})/customers`, {
        method: 'POST', headers: { ...apiHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: originalMarker, type: 'Company' }),
      }, [201]);
    } catch (error) {
      // Timeouts and throttling can leave the write outcome unknown.
      if (error instanceof AcceptanceFailure && [400, 401, 403, 404, 422].includes(error.status)) {
        setCleanupState('not_created');
      }
      throw error;
    }
    setCleanupState('created');
    await saveEvidence();

    const firstRead = await request('read_created', customerUrl(), { method: 'GET', headers: apiHeaders() }, [200]);
    if (firstRead.body?.displayName !== originalMarker || firstRead.body?.id !== createdId) throw new AcceptanceFailure('record_mismatch');
    const firstEtag = requireEtag(firstRead);
    await request('update', customerUrl(), {
      method: 'PATCH', headers: { ...apiHeaders(), 'Content-Type': 'application/json', 'If-Match': firstEtag },
      body: JSON.stringify({ displayName: `${originalMarker}-UPDATED` }),
    }, [200]);
    const updated = await request('read_updated', customerUrl(), { method: 'GET', headers: apiHeaders() }, [200]);
    if (updated.body?.displayName !== `${originalMarker}-UPDATED` || updated.body?.id !== createdId) throw new AcceptanceFailure('record_mismatch');
    const latestEtag = requireEtag(updated);
    setCleanupState('delete_sent');
    await saveEvidence();
    await request('delete', customerUrl(), { method: 'DELETE', headers: { ...apiHeaders(), 'If-Match': latestEtag } }, [204], 'none');
    await request('verify_absent', customerUrl(), { method: 'GET', headers: apiHeaders() }, [404], 'none');
    setCleanupState('verified_absent');
  } catch (error) {
    failure = safeFailure(error);
  } finally {
    if (createdId && evidence.cleanupState !== 'verified_absent') {
      const cleanupController = new AbortController();
      const cleanupTimer = setTimeout(() => cleanupController.abort(), config.cleanupTimeoutMs ?? 20_000);
      try {
        const current = await request('cleanup_read', customerUrl(), { method: 'GET', headers: apiHeaders() }, [200, 404], 'json', cleanupController.signal);
        if (current.status === 404) {
          setCleanupState('verified_absent');
        } else {
          if (current.body?.id !== createdId || !current.body?.displayName?.startsWith(originalMarker)) throw new AcceptanceFailure('record_mismatch');
          const currentEtag = requireEtag(current);
          await request('cleanup_delete', customerUrl(), { method: 'DELETE', headers: { ...apiHeaders(), 'If-Match': currentEtag } }, [204], 'none', cleanupController.signal);
          await request('cleanup_verify_absent', customerUrl(), { method: 'GET', headers: apiHeaders() }, [404], 'none', cleanupController.signal);
          setCleanupState('verified_absent');
        }
      } catch (error) {
        setCleanupState('unknown');
        failure ??= safeFailure(error);
      } finally {
        clearTimeout(cleanupTimer);
      }
    }
    evidence.result = !failure && !evidenceWriteFailed && evidence.cleanupState === 'verified_absent' ? 'pass' : 'fail';
    if (failure) evidence.failureCode = failure.code;
    evidence.finishedAt = now().toISOString();
    try {
      await persistEvidence(evidenceHandle, evidence);
    } catch {
      evidenceWriteFailed = true;
      evidence.result = 'fail';
      evidence.failureCode ??= 'evidence_write_failed';
      try { await persistEvidence(evidenceHandle, evidence); } catch { /* Console summary remains available. */ }
    }
  }
  return evidence;
}

function sourceIdentity() {
  const cwd = new URL('..', import.meta.url);
  const options = { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
  const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], options).trim();
  const dirty = execFileSync('git', ['status', '--porcelain'], options).trim().length > 0;
  if (!/^[0-9a-f]{40}$/i.test(sourceSha)) throw new Error('invalid source identity');
  return { sourceSha, dirty };
}

export async function main(argv = [], env = process.env, dependencies = {}) {
  const output = dependencies.output ?? console.log;
  if (argv.length === 0 || (argv.length === 1 && argv[0] === '--help')) {
    output(HELP);
    return 0;
  }
  const recognized = arg => arg === '--execute' || arg === '--attest-sandbox' || arg.startsWith('--confirm-environment=') || arg.startsWith('--evidence-file=');
  const confirmedEnvironment = argv.find(arg => arg.startsWith('--confirm-environment='))?.slice('--confirm-environment='.length);
  const evidencePath = argv.find(arg => arg.startsWith('--evidence-file='))?.slice('--evidence-file='.length);
  const config = {
    tenantId: env.BC_ACCEPTANCE_TENANT_ID, clientId: env.BC_ACCEPTANCE_CLIENT_ID,
    clientSecret: env.BC_ACCEPTANCE_CLIENT_SECRET, environment: env.BC_ACCEPTANCE_ENVIRONMENT,
    companyId: env.BC_ACCEPTANCE_COMPANY_ID,
  };
  if (argv.some(arg => !recognized(arg)) || !argv.includes('--execute') || !argv.includes('--attest-sandbox') ||
      env.BC_ACCEPTANCE_ALLOW_WRITES !== 'YES' || !confirmedEnvironment || confirmedEnvironment !== config.environment ||
      !config.environment || config.environment.toLowerCase() === 'production' ||
      !GUID.test(config.tenantId ?? '') || !GUID.test(config.clientId ?? '') || !GUID.test(config.companyId ?? '') ||
      !config.clientSecret || !evidencePath || !isAbsolute(evidencePath)) {
    output('Acceptance refused: verify sandbox attestation, configuration, and absolute evidence path.');
    return 1;
  }
  let identity;
  try {
    identity = await (dependencies.sourceIdentity ?? sourceIdentity)();
    if (!/^[0-9a-f]{40}$/i.test(identity.sourceSha) || typeof identity.dirty !== 'boolean') throw new Error('invalid source identity');
  } catch {
    output('Acceptance refused: source identity unavailable.');
    return 1;
  }
  let evidenceHandle;
  try {
    evidenceHandle = await (dependencies.openEvidence ?? open)(evidencePath, 'wx', 0o600);
  } catch {
    output('Acceptance refused: evidence file cannot be created exclusively.');
    return 1;
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const evidence = await runBusinessCentralAcceptance({
      config, fetchImpl: dependencies.fetchImpl ?? fetch,
      now: dependencies.now ?? (() => new Date()), randomId: dependencies.randomId ?? randomUUID,
      signal: dependencies.signal ?? controller.signal,
      evidenceHandle, ...identity,
    });
    output(JSON.stringify({ result: evidence.result, cleanupState: evidence.cleanupState,
      manualReconciliationRequired: evidence.manualReconciliationRequired, syntheticMarker: evidence.syntheticMarker }));
    return evidence.result === 'pass' ? 0 : 1;
  } catch {
    output('Acceptance failed: receipt or setup could not be completed.');
    return 1;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await evidenceHandle.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
