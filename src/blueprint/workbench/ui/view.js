/* global self */
(function (globalRoot, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else globalRoot.WorkbenchView = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[i] = c >>> 0;
    }
    return table;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function buildStoredZip(files) {
    const encoder = new TextEncoder();
    const entries = Object.keys(files).sort().map(name => {
      const nameBytes = encoder.encode(name);
      const raw = files[name];
      const data = typeof raw === 'string' ? encoder.encode(raw) : raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      return { nameBytes, data, crc: crc32(data) };
    });
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;
    for (const entry of entries) {
      const local = new Uint8Array(30 + entry.nameBytes.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0x0021, true);
      lv.setUint32(14, entry.crc, true);
      lv.setUint32(18, entry.data.length, true);
      lv.setUint32(22, entry.data.length, true);
      lv.setUint16(26, entry.nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(entry.nameBytes, 30);
      localChunks.push(local, entry.data);

      const central = new Uint8Array(46 + entry.nameBytes.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0x0021, true);
      cv.setUint32(16, entry.crc, true);
      cv.setUint32(20, entry.data.length, true);
      cv.setUint32(24, entry.data.length, true);
      cv.setUint16(28, entry.nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      central.set(entry.nameBytes, 46);
      centralChunks.push(central);
      offset += local.length + entry.data.length;
    }
    const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);
    const totalLength = offset + centralSize + eocd.length;
    const out = new Uint8Array(totalLength);
    let cursor = 0;
    for (const chunk of [...localChunks, ...centralChunks, eocd]) {
      out.set(chunk, cursor);
      cursor += chunk.length;
    }
    return out;
  }
  function packageZipName(audience, baselineRef) {
    if (audience !== 'internal_full' && audience !== 'external_review') return null;
    const slug = audience === 'external_review' ? 'external-review' : 'internal';
    const ref = typeof baselineRef === 'string' && /^[a-zA-Z0-9_-]+$/.test(baselineRef) ? baselineRef : 'baseline';
    return `blueprint-${slug}-${ref}.zip`;
  }
  // Labels only. Keep exact values in edit fields, option values and attribution details.
  function displayIdentifier(value) {
    return (value ?? '').replace(/_/g, ' ').replace(/^[a-z]/, first => first.toUpperCase());
  }
  const sharingLabel = record => record.shareable ? 'Shareable' : 'Private';

  function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
  }
  const coveredSections = {
    context: 'Engagement', discovery: 'Discovery', scope: 'Scope', delivery: 'Delivery',
    technical: 'Design and tests', evidence: 'Evidence', decisions: 'Decisions',
    links: 'Links', capabilities: 'Capabilities', attachmentDigests: 'Attachments',
  };
  function changedSections(doc, baseline) {
    const frozen = baseline?.coveredContent;
    const changed = [];
    if (frozen) {
      // Same covered fields as engagement/baselines.ts. Ignore revision,
      // storage and approval bookkeeping, including new history entries.
      const now = { ...doc, attachmentDigests: doc.attachments.map(({ id, kind, sha256 }) => ({ id, kind, sha256 })) };
      for (const field of new Set([...Object.keys(frozen), ...Object.keys(coveredSections)])) {
        if (canonicalJson(now[field]) !== canonicalJson(frozen[field])) changed.push(coveredSections[field] ?? 'Document details');
      }
    }
    return changed;
  }
  function formatBaselineLabel(baseline, index, total, doc) {
    const date = new Date(baseline?.createdAt ?? '');
    const time = Number.isFinite(date.getTime()) ? ' · ' + date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) +
      ', ' + date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '';
    const version = index !== total - 1 ? 'older' : !doc ? 'latest' : changedSections(doc, baseline).length ? 'latest, draft changed' : 'matches draft';
    return 'Baseline ' + (index + 1) + time + ' (' + version + ')';
  }
  function proposeDesignBindings(doc,catalog) {
    return doc.technical.objects.filter(object=>object.status==='active').map(object=>({objectId:object.id,candidates:object.apiObject?.trim()?catalog.systems.flatMap(system=>system.objects.filter(candidate=>candidate.apiObject.trim() && candidate.apiObject===object.apiObject).map(candidate=>({systemKey:system.systemKey,objectKey:candidate.objectKey}))):[]}));
  }
  function designNotice(result) {
    const notices={
      draft_array_index_limit:'Draft array index exceeds the advisory limit. Continue with the manual editor.',
      draft_array_property_conflict:'Draft paths write a named field into a list. Continue with the manual editor.',
      draft_array_size_limit:'Draft array size exceeds the advisory limit. Continue with the manual editor.',
      draft_path_depth_limit:'Draft path depth exceeds the advisory limit. Continue with the manual editor.',
      design_response_limit:'The complete advisory response exceeds its limit. Continue with the manual editor.',
      design_diagnostic_work_limit:'The diagnostic traversal exceeds its work limit. Continue with the manual editor.',
      design_result_unavailable:'Design aids are unavailable. Continue with the manual editor.',
      invalid_catalog:'The catalog was refused. Continue with the manual editor.',catalog_too_large:'The catalog exceeds 2 MiB. Continue with the manual editor.',
      invalid_bindings:'These bindings were refused. Continue with the manual editor.',check_missing:'Run current mapping and contract checks before recording a review.',stale_check:'Run current checks before recording a review.',review_ineligible:'Review requires current passing synthetic checks and an explicit reviewer role and statement.',
      document_too_large:'The review exceeds the document limit. Use the ordinary repair workflow.',commit_failed:'The review could not be recorded. Continue with the manual editor.'
    };
    return result?.stale?'The design context changed. Discard the old result and request a fresh one.':result?.needsEdits?'Apply or discard pending manual edits first.':result?.capacity?'The existing worker limit is ten golden cases. Continue with the manual editor.':result?.evidencePresent?'Review and explicitly clear existing evidence before applying this edit. Your input was kept.':(Object.hasOwn(notices,result?.code)?notices[result.code]:undefined) ?? (Object.hasOwn(notices,result?.error)?notices[result.error]:undefined) ?? 'The action was refused. Check the current session. Continue with the manual editor.';
  }
  const RECORD_CONTENT_PATHS = {
    requirement: ['scope', 'requirements', 'statement'],
    unknown: ['scope', 'unknowns', 'statement'],
    assumption: ['scope', 'assumptions', 'statement'],
    inclusion: ['scope', 'inclusions', 'statement'],
    exclusion: ['scope', 'exclusions', 'statement'],
    outcome: ['scope', 'outcomes', 'statement'],
    option: ['scope', 'options', 'statement'],
    constraint: ['scope', 'constraints', 'statement'],
    dependency: ['scope', 'dependencies', 'statement'],
    risk: ['scope', 'risks', 'statement'],
    deliverable: ['delivery', 'deliverables', 'title'],
    milestone: ['delivery', 'milestones', 'title'],
    acceptance_criterion: ['delivery', 'acceptanceCriteria', 'statement'],
    change_request: ['delivery', 'changeRequests', 'statement'],
    question: ['discovery', 'questions', 'text'],
    response: ['discovery', 'responses', 'text'],
    follow_up: ['discovery', 'followUps', 'text'],
    followup: ['discovery', 'followUps', 'text'],
    system: ['technical', 'systems', 'vendor'],
    object: ['technical', 'objects', 'apiObject'],
    rule: ['technical', 'rules', 'description'],
    security_requirement: ['technical', 'securityRequirements', 'statement'],
  };
  function truncateSummaryText(raw, maxLength = 80) {
    if (typeof raw !== 'string') return '';
    const collapsed = raw.replace(/\s+/g, ' ').trim();
    if (!collapsed) return '';
    const chars = [...collapsed];
    return chars.length > maxLength ? `${chars.slice(0, maxLength - 1).join('').trimEnd()}\u2026` : collapsed;
  }
  function createRecordIndex() {
    const cache = new Map();
    return (list, id) => {
      if (!Array.isArray(list) || id === undefined || id === null || id === '') return undefined;
      let byId = cache.get(list);
      if (!byId) {
        byId = new Map();
        for (const item of list) {
          const itemId = item?.id;
          if (itemId !== undefined && itemId !== null && !byId.has(itemId)) byId.set(itemId, item);
        }
        cache.set(list, byId);
      }
      return byId.get(id);
    };
  }
  function resolveRecordLabel(doc, ref, findRecord) {
    if (!doc || !ref || !ref.type || !ref.id) return '';
    const findById = (list, id) => {
      if (id === undefined || id === null || id === '') return undefined;
      return findRecord ? findRecord(list, id) : (Array.isArray(list) ? list.find(item => item?.id === id) : undefined);
    };
    if (Object.hasOwn(RECORD_CONTENT_PATHS, ref.type)) {
      const [group, collection, field] = RECORD_CONTENT_PATHS[ref.type];
      const record = findById(doc[group]?.[collection], ref.id);
      return truncateSummaryText(record?.[field]);
    }
    if (ref.type === 'decision') {
      const record = findById(doc.decisions, ref.id);
      return truncateSummaryText(record?.statement?.trim() ? record.statement : record?.selectedValue);
    }
    if (ref.type === 'evidence') {
      return truncateSummaryText(findById(doc.evidence, ref.id)?.statement);
    }
    if (ref.type === 'capability') {
      return truncateSummaryText(findById(doc.capabilities, ref.id)?.capability);
    }
    if (ref.type === 'contradiction') {
      const record = findById(doc.discovery?.contradictions, ref.id);
      const question = record?.questionId ? findById(doc.discovery?.questions, record.questionId) : undefined;
      return truncateSummaryText(question?.text);
    }
    if (ref.type === 'mapping') {
      const record = findById(doc.technical?.mappings, ref.id);
      if (!record) return '';
      const objects = doc.technical?.objects ?? [];
      const src = mappingObjectLabel(findById(objects, record.sourceObjectId)?.apiObject?.trim());
      const dst = mappingObjectLabel(findById(objects, record.targetObjectId)?.apiObject?.trim());
      if (src && dst) return truncateSummaryText(`${src} \u2192 ${dst}`);
      return truncateSummaryText(src || dst || '');
    }
    if (ref.type === 'ownership') {
      const record = findById(doc.technical?.ownership, ref.id);
      if (!record) return '';
      const obj = findById(doc.technical?.objects, record.objectId)?.apiObject?.trim();
      const vendor = findById(doc.technical?.systems, record.ownerSystemId)?.vendor?.trim();
      if (obj && vendor) return truncateSummaryText(`${obj} (${vendor})`);
      return truncateSummaryText(obj || vendor || '');
    }
    if (ref.type === 'transport') {
      const record = findById(doc.technical?.transports, ref.id);
      if (!record) return '';
      const product = truncateSummaryText(record.product);
      if (product) return product;
      const systems = doc.technical?.systems ?? [];
      const fromVendor = findById(systems, record.fromSystemId)?.vendor?.trim();
      const toVendor = findById(systems, record.toSystemId)?.vendor?.trim();
      if (fromVendor && toVendor) return truncateSummaryText(`${fromVendor} \u2192 ${toVendor}`);
      return truncateSummaryText(fromVendor || toVendor || '');
    }
    if (ref.type === 'attachment') {
      const record = findById(doc.attachments, ref.id);
      return truncateSummaryText(record?.filename || record?.title || '');
    }
    return '';
  }
  function formatRecordRefText(ref, label) {
    const kind = String(ref.type).replace(/_/g, ' ');
    if (label) return `${kind} "${label}"`;
    return ref.id ? `${ref.type} ${ref.id}` : kind;
  }
  function describeRecordRef(doc, ref, findRecord) {
    if (!ref || !ref.type) return '';
    return formatRecordRefText(ref, resolveRecordLabel(doc, ref, findRecord));
  }
  function formatTileFindingText(doc, finding, findRecord) {
    const records = finding?.records ?? [];
    let base = String(finding?.message ?? '');
    for (const ref of records) {
      if (ref?.id && resolveRecordLabel(doc, ref, findRecord)) base = base.replace(' ' + ref.id + ' ', ' ');
    }
    const isRiskDisposition = finding?.code === 'risk_without_disposition';
    const baseForKind = isRiskDisposition ? 'Decide how to handle this risk' : base;
    const resolved = [];
    let hasHumanLabel = false;
    for (const ref of records) {
      if (!ref || !ref.type) { resolved.push(''); continue; }
      const human = resolveRecordLabel(doc, ref, findRecord);
      if (human) hasHumanLabel = true;
      const kind = String(ref.type).replace(/_/g, ' ');
      const repeatsKind = Boolean(human) && new RegExp(`\\b${kind.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(baseForKind);
      resolved.push(repeatsKind ? `"${human}"` : formatRecordRefText(ref, human));
    }
    if (isRiskDisposition && hasHumanLabel) return 'Decide how to handle this risk \u2014 ' + resolved.join(', ');
    if (!resolved.length) return base;
    if (!hasHumanLabel && records.every(ref => !ref?.id || base.includes(ref.id))) return base;
    return `${base} \u2014 ${resolved.join(', ')}`;
  }
  const reasons = {
    purpose_missing: 'Reviewers need a shared goal to judge whether the proposed work solves the right problem.',
    outcomes_missing: 'An outcome gives the team a concrete way to tell whether the work helped.',
    requirement_or_deliverable_missing: 'Reviewers need at least one specific commitment to assess.',
    inclusions_exclusions_missing: 'Both sides need to know what is included and what falls outside the agreement.',
    responsibility_missing: 'Without a responsible role, nobody knows who should answer a question or check a result.',
    acceptance_criteria_missing: 'A reviewer needs an observable test for when a deliverable is acceptable.',
    commercial_inputs_undispositioned: 'An empty price could be mistaken for a commitment. Record what is known or defer the decision.',
    contradiction_open: 'Two answers disagree. A person must choose which one to use and explain why.',
    critical_unknown_unresolved: 'This open question could change the scope or the design. The team needs a decision it can trace.',
    no_baseline: 'A reviewer needs a fixed copy so that a later edit cannot change what they reviewed.',
    requirement_uncovered: 'The team needs to see how this requirement will be delivered or tested.',
    risk_without_disposition: 'The next person needs to know how the team will handle this risk and why.',
    tolerance_unspecified: 'People may disagree about a result unless the acceptable difference is explicit.',
    change_request_open: 'This request may affect commitments, tests or the work a reviewer has already seen.',
  };
  // Draft questions are private, editable starting points. Never infer a person,
  // a commercial commitment or an answer from a readiness result.
  const followUpQuestions = {
    purpose_missing: 'Which business problem should this work solve, and for whom?',
    outcomes_missing: 'What measurable outcome would show that this work helped?',
    requirement_or_deliverable_missing: 'What must the team deliver for the first review?',
    inclusions_exclusions_missing: 'What belongs in this scope, and what should stay out?',
    responsibility_missing: 'Which role should own this decision, and who can confirm it?',
    acceptance_criteria_missing: 'What observable result would show that the deliverable meets the requirement?',
    commercial_inputs_undispositioned: 'Which commercial terms are agreed, and which still need a decision?',
    contradiction_open: 'Which of these conflicting answers should we use, and what supports that choice?',
    critical_unknown_unresolved: 'What evidence would settle the open question before we agree on scope?',
    no_baseline: 'Which version should the team freeze and review together?',
    requirement_uncovered: 'Which deliverable and test will cover this requirement?',
    risk_without_disposition: 'How should the team handle this risk, and why?',
    tolerance_unspecified: 'What difference between the two results is acceptable, and in which units?',
    change_request_open: 'How would the proposed change affect scope, tests and earlier commitments?',
  };
  function localReason(stage, code) {
    if (Object.hasOwn(reasons, code)) return reasons[code];
    if (stage === 'scope_acceptance_recorded') return 'The recorded response must match the exact version and scope being reviewed.';
    if (stage === 'technical_handoff_ready') return 'The implementation team needs a traceable design and repeatable checks before handoff.';
    return 'Reviewers need an explicit record of this point so they can check the scope without guessing.';
  }
  function formatStageBadge(stage) {
    const count = stage?.findings?.length ?? 0;
    if (stage?.status === 'met') return 'Met';
    if (stage?.status === 'blocked') return count ? `Blocked \u00b7 ${count}` : 'Blocked';
    if (stage?.status === 'unavailable') return 'Unavailable';
    return `Status: ${stage?.status ?? 'unknown'}`;
  }
  function sameFindingList(bList, aList) {
    if (bList.length !== aList.length) return false;
    const refToken = r => {
      const t = String(r?.type ?? '');
      const id = String(r?.id ?? '');
      return `${t.length}:${t}:${id.length}:${id}`;
    };
    const toEntries = list => list.map(f => ({
      refs: (f?.records ?? []).map(refToken).sort(),
      msg: String(f?.message ?? ''),
    }));
    const compareStringArrays = (a, b) => {
      if (a.length !== b.length) return a.length - b.length;
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
      }
      return 0;
    };
    const cmp = (x, y) => {
      const refCmp = compareStringArrays(x.refs, y.refs);
      if (refCmp !== 0) return refCmp;
      return x.msg === y.msg ? 0 : x.msg < y.msg ? -1 : 1;
    };
    const bEntries = toEntries(bList).sort(cmp);
    const aEntries = toEntries(aList).sort(cmp);
    return bEntries.every((entry, idx) => cmp(entry, aEntries[idx]) === 0);
  }
  function describeFindingLabel(doc, finding, findRecord) {
    const records = finding?.records ?? [];
    if (records.length > 0) return records.map(r => describeRecordRef(doc, r, findRecord)).join(', ');
    return truncateSummaryText(finding?.message ?? finding?.code ?? '', 120);
  }
  function describeReadinessDelta(beforeReadiness, afterReadiness, beforeDoc, afterDoc, stageLabels = {}) {
    const bStages = beforeReadiness?.stages;
    const aStages = afterReadiness?.stages;
    if (!bStages || !aStages) return '';
    const findBefore = createRecordIndex();
    const findAfter = createRecordIndex();
    const stageKeys = [];
    for (const key of Object.keys(aStages)) stageKeys.push(key);
    for (const key of Object.keys(bStages)) if (!Object.hasOwn(aStages, key)) stageKeys.push(key);
    const groupByCode = list => {
      const map = new Map();
      for (const f of list ?? []) {
        const code = String(f?.code ?? '');
        const group = map.get(code);
        if (group) group.push(f); else map.set(code, [f]);
      }
      return map;
    };
    const countBy = (items, getKey) => {
      const map = new Map();
      for (const item of items) {
        const k = getKey(item);
        const bucket = map.get(k);
        if (bucket) bucket.push(item); else map.set(k, [item]);
      }
      return map;
    };
    const parts = [];
    for (const name of stageKeys) {
      const bStage = bStages[name];
      const aStage = aStages[name];
      if (!bStage && !aStage) continue;
      if (!bStage || !aStage) {
        const label = Object.hasOwn(stageLabels, name) ? stageLabels[name] : name;
        parts.push(`${label}: ${bStage ? formatStageBadge(bStage) : 'None'} \u2192 ${aStage ? formatStageBadge(aStage) : 'None'}`);
        continue;
      }
      const bCodes = groupByCode(bStage.findings);
      const aCodes = groupByCode(aStage.findings);
      const codes = new Set([...bCodes.keys(), ...aCodes.keys()]);
      let changed = bStage.status !== aStage.status;
      const clearedUnique = [];
      const addedUnique = [];
      const retainedLabels = new Set();
      let ambiguousRemoved = 0;
      let ambiguousAdded = 0;
      for (const code of codes) {
        const bList = bCodes.get(code) ?? [];
        const aList = aCodes.get(code) ?? [];
        if (bList.length !== aList.length) changed = true;
        const bRefMap = countBy(bList.flatMap(f => f?.records ?? []), r => `${r?.type ?? ''}:${r?.id ?? ''}`);
        const aRefMap = countBy(aList.flatMap(f => f?.records ?? []), r => `${r?.type ?? ''}:${r?.id ?? ''}`);
        if (bRefMap.size > 0 || aRefMap.size > 0) {
          const refKeys = new Set([...bRefMap.keys(), ...aRefMap.keys()]);
          for (const rk of refKeys) {
            const bRefs = bRefMap.get(rk) ?? [];
            const aRefs = aRefMap.get(rk) ?? [];
            if (bRefs.length > 0 && aRefs.length > 0) {
              retainedLabels.add(describeRecordRef(beforeDoc, bRefs[0], findBefore));
              retainedLabels.add(describeRecordRef(afterDoc, aRefs[0], findAfter));
            }
            if (bRefs.length === aRefs.length) continue;
            changed = true;
            if (bRefs.length === 1 && aRefs.length === 0) clearedUnique.push(describeRecordRef(beforeDoc, bRefs[0], findBefore));
            else if (bRefs.length > aRefs.length) ambiguousRemoved += bRefs.length - aRefs.length;
            if (bRefs.length === 0 && aRefs.length === 1) addedUnique.push(describeRecordRef(afterDoc, aRefs[0], findAfter));
            else if (aRefs.length > bRefs.length) ambiguousAdded += aRefs.length - bRefs.length;
          }
        } else {
          const bMsgMap = countBy(bList, f => String(f?.message ?? ''));
          const aMsgMap = countBy(aList, f => String(f?.message ?? ''));
          const msgKeys = new Set([...bMsgMap.keys(), ...aMsgMap.keys()]);
          for (const mk of msgKeys) {
            const bMsgs = bMsgMap.get(mk) ?? [];
            const aMsgs = aMsgMap.get(mk) ?? [];
            if (bMsgs.length > 0 && aMsgs.length > 0) {
              retainedLabels.add(describeFindingLabel(beforeDoc, bMsgs[0], findBefore));
              retainedLabels.add(describeFindingLabel(afterDoc, aMsgs[0], findAfter));
            }
            if (bMsgs.length === aMsgs.length) continue;
            changed = true;
            if (bMsgs.length === 1 && aMsgs.length === 0) clearedUnique.push(describeFindingLabel(beforeDoc, bMsgs[0], findBefore));
            else if (bMsgs.length > aMsgs.length) ambiguousRemoved += bMsgs.length - aMsgs.length;
            if (bMsgs.length === 0 && aMsgs.length === 1) addedUnique.push(describeFindingLabel(afterDoc, aMsgs[0], findAfter));
            else if (aMsgs.length > bMsgs.length) ambiguousAdded += aMsgs.length - bMsgs.length;
          }
        }
        if (!changed && !sameFindingList(bList, aList)) changed = true;
      }
      if (!changed) continue;
      const label = Object.hasOwn(stageLabels, name) ? stageLabels[name] : name;
      let line = `${label}: ${formatStageBadge(bStage)} \u2192 ${formatStageBadge(aStage)}`;
      const details = [];
      const hasDuplicate = list => new Set(list).size !== list.length;
      const showCleared = clearedUnique.length > 0 && ambiguousRemoved === 0 && clearedUnique.length <= 2
        && !hasDuplicate(clearedUnique)
        && !clearedUnique.some(entry => addedUnique.includes(entry) || retainedLabels.has(entry));
      const showAdded = addedUnique.length > 0 && ambiguousAdded === 0 && addedUnique.length <= 2
        && !hasDuplicate(addedUnique)
        && !addedUnique.some(entry => clearedUnique.includes(entry) || retainedLabels.has(entry));
      if (showCleared) {
        details.push(`Resolved: ${clearedUnique.join(', ')}`);
      }
      if (showAdded) {
        details.push(`New: ${addedUnique.join(', ')}`);
      }
      if (details.length) line += ` (${details.join('; ')})`;
      parts.push(line);
    }
    return parts.join('. ');
  }
  // Source: acb1ca4456. Only fixed selectors are used; finding text and IDs are inert.
  // Each route fixes both the control and the option type/resolution rule.
  const findingTargets = {
    purpose_missing: ['#context-form [name="purpose"]', 'none'], outcomes_missing: ['[name="outcome.statement"]', 'none'],
    requirement_or_deliverable_missing: ['[name="deliverable.title"]', 'none'], inclusions_exclusions_missing: ['[name="inclusion.statement"]', 'none'],
    responsibility_missing: ['#context-form [name="responsibleStaffRole"]', 'none'], acceptance_criteria_missing: ['[name="criterion.statement"]', 'none'],
    commercial_inputs_undispositioned: ['[name="commercial.disposition"]', 'none'], imported_findings_undispositioned: ['#import-disposition', 'none'],
    change_request_open: ['#change-disposition', 'change_request'], no_baseline: ['#create-baseline', 'none'],
    none_recorded: ['#acceptance-baseline', 'none'], revoked_or_superseded: ['#acceptance-baseline', 'none'],
    rejected: ['#acceptance-baseline', 'none'], awaiting_reconfirmation: ['#acceptance-baseline', 'none'], conditional: ['#condition-select', 'none'],
    audience_digest_unavailable: ['#acceptance-baseline', 'none'], audience_digest_mismatch: ['#acceptance-baseline', 'none'], draft_changed_since_baseline: ['#create-baseline', 'none'],
    inclusion_unlinked: ['#disposition-inclusion', 'inclusion'], inclusion_unresolved_incomplete: ['#disposition-inclusion', 'inclusion'],
    contradiction_open: ['#resolve-contradiction', 'contradiction'], critical_unknown_unresolved: ['#resolve-unknown', 'unknown'],
    requirement_uncovered: ['#trace-requirement', 'requirement'], tolerance_unspecified: ['#tolerance-criterion', 'acceptance_criterion'], risk_without_disposition: ['#risk-disposition-select', 'risk'],
    profile_conflict_selected_mapping: ['[name="profile.value"]', 'none'], not_applicable_reason_missing: ['[name="technicalApplicability.reason"]', 'none'], not_applicable_conflicts_profile: ['[name="profile.value"]', 'none'],
    systems_missing: ['[name="system.vendor"]', 'none'], objects_missing: ['[name="object.system"]', 'none'], no_mapping_selected: ['#mapping-delivery-select', 'none'],
    system_incomplete: ['#edit-system-select', 'system'], object_system_unresolved: ['#object-system', 'object_system'], object_api_missing: ['#object-system', 'object_system'], object_key_missing: ['#object-keys-select', 'object'],
    ownership_unresolved: ['#ownership-object', 'ownership_object'], ownership_missing: ['#ownership-object', 'mapping_target'], transport_unresolved: ['#transport-from', 'transport_system'],
    mapping_tests_not_applicable_while_selected: ['#mapping-delivery-select', 'mapping'], design_reference_unresolved: ['#mapping-select', 'mapping'],
    mapping_contract_invalid: ['#field-edit-choice', 'mapping_field'], golden_cases_missing: ['#golden-mapping', 'mapping'],
    synthetic_tests_not_run: ['#mapping-select', 'mapping'], synthetic_tests_stale: ['#mapping-select', 'mapping'], synthetic_tests_failed: ['#mapping-select', 'mapping'],
    contract_semantic_issue: ['#technical-heading', 'none'], contract_not_projectable: ['#mapping-select', 'none'],
    contract_validation_not_run: ['#test-mapping', 'none'], contract_validation_stale: ['#test-mapping', 'none'], contract_validation_failed: ['#test-mapping', 'none'],
    records: {
    question: ['#response-question', 'question'], follow_up: ['#followup-edit-select', 'follow_up'],
    requirement: ['#requirement-edit-select', 'requirement'], deliverable: ['#edit-deliverable-select', 'deliverable'], inclusion: ['#edit-inclusion-select', 'inclusion'],
    contradiction: ['#resolve-contradiction', 'contradiction'], unknown: ['#resolve-unknown', 'unknown'], change_request: ['#change-disposition', 'change_request'],
    mapping: ['#mapping-select', 'mapping'], system: ['#edit-system-select', 'system'], object: ['#object-keys-select', 'object'], ownership: ['#consumer-add-ownership', 'ownership'],
    acceptance_criterion: ['#tolerance-criterion', 'acceptance_criterion'], risk: ['#risk-detail-select', 'risk']
    }
  };
  const detailEditors = {
    objectKeys: ['object-keys-select', 'technical', 'objects', ['keyFields'], 'apiObject'],
    securityEdit: ['security-edit-select', 'technical', 'securityRequirements', ['statement'], 'statement'],
    deliverableRole: ['deliverable-role-select', 'delivery', 'deliverables', ['responsibleRole'], 'title'],
    milestoneTarget: ['milestone-target-select', 'delivery', 'milestones', ['target'], 'title'],
    riskDisposition: ['risk-disposition-select', 'scope', 'risks', ['disposition'], 'statement'],
    transportEdit: ['transport-edit-select', 'technical', 'transports', ['product'], 'product'],
    mappingDelivery: ['mapping-delivery-select', 'technical', 'mappings', ['selectedForDelivery'], 'id'],
    criterionDelivery: ['criterion-delivery-select', 'delivery', 'acceptanceCriteria', ['deliverableId'], 'statement'],
    followupEdit: ['followup-edit-select', 'discovery', 'followUps', ['ownerRole', 'condition'], 'text'],
    unknownEdit: ['unknown-edit-select', 'scope', 'unknowns', ['ownerRole', 'resolutionCondition', 'critical', 'blocks'], 'statement'],
    systemAuth: ['system-auth-select', 'technical', 'systems', ['authModel'], 'vendor'],
    ruleEdit: ['rule-edit-select', 'technical', 'rules', ['description'], 'description'],
    retireOwnership: ['retire-ownership-select', 'technical', 'ownership', ['reason'], 'id'],
  };
  function detailFieldDefault(record, field) {
    if (['critical', 'selectedForDelivery'].includes(field)) return record?.[field] ? 'yes' : 'no';
    if (field === 'keyFields') return (record?.keyFields ?? []).join('\n');
    if (field === 'blocks') return record?.blocks?.length === 2 ? 'both' : record?.blocks?.[0] ?? 'none';
    return record?.[field] ?? '';
  }
  function hasModifiedDetailEditor(section, pending, doc, currentId) {
    const spec = detailEditors[section];
    if (!spec) return false;
    const [, group, collection, fields] = spec;
    const record = (doc?.[group]?.[collection] ?? []).find(item => item.id === currentId);
    return Object.keys(pending).some(key => {
      if (!key.startsWith(`${section}.`) || key === `${section}.id`) return false;
      const field = key.slice(section.length + 1);
      if (!fields.includes(field)) return true;
      return pending[key] !== detailFieldDefault(record, field);
    });
  }
  // Only the summary label changes. Catalog matching uses the exact API object.
  const mappingObjectLabel = name => name === 'salesorder' ? 'sales order' : name;
  function mappingNames(technical) {
    const systems = new Map((technical?.systems ?? []).map(row => [row.id, row.vendor]));
    const objects = new Map((technical?.objects ?? []).map(row => [
      row.id, [systems.get(row.systemId), mappingObjectLabel(row.apiObject)].filter(Boolean).join(' '),
    ]));
    const labels = new Map();
    const totals = new Map();
    for (const mapping of technical?.mappings ?? []) {
      const source = objects.get(mapping.sourceObjectId);
      const target = objects.get(mapping.targetObjectId);
      const label = source && target ? source + ' → ' + target : 'Mapping';
      labels.set(mapping.id, label);
      totals.set(label, (totals.get(label) ?? 0) + 1);
    }
    return record => {
      const label = labels.get(record.id) ?? 'Mapping';
      const number = (technical?.mappings ?? []).findIndex(row => row.id === record.id) + 1;
      return totals.get(label) > 1 || label === 'Mapping' ? label + ' ' + number : label;
    };
  }
  function catalogObject(root, design, id) {
    const binding = id && design?.bindingsConfirmed && design.bindings?.[id];
    const selections = root.querySelector('#design-bindings')?.querySelectorAll?.('select') ?? [];
    const choice = [...selections].find(select => select.dataset?.objectId === id);
    if (selections.length && (!choice || choice.value !== JSON.stringify(binding))) return null;
    return binding && design.catalog?.systems.find(system => system.systemKey === binding.systemKey)
      ?.objects.find(object => object.objectKey === binding.objectKey);
  }
  // The selected record is a concurrency guard, not an editable field.
  function pendingFields(pending) {
    return Object.keys(pending ?? {}).filter(name => name !== 'riskDisposition.id');
  }
  const emptyChoices = {
    'milestone-target-select': 'No milestone targets yet', 'package-artifact': 'Generate a package first',
    'materials-before': 'No earlier baseline yet', 'condition-select': 'No acceptance conditions yet',
    'revoke-select': 'No responses to revoke', 'resolve-contradiction': 'No open contradictions',
    'change-disposition': 'No open change requests', 'import-disposition': 'No imports awaiting a decision',
    'override-remove-choice': 'No field overrides yet', 'consumer-remove-choice': 'No consumers yet',
    'resolve-unknown': 'No open questions', 'assumption-unknown': 'No open questions',
    'resolving-assumption': 'No assumptions yet', 'risk-disposition-select': 'Add a risk first',
    'deliverable-role-select': 'Add a deliverable first', 'criterion-delivery-select': 'Add a criterion first',
  };
  function syncEmptySubmit(select, isEmpty) {
    const form = select.form;
    if (!form) return;
    const submit = form.querySelector?.('button[type="submit"]');
    if (!submit) return;
    const requiredSelects = [...(form.querySelectorAll?.('select[required]') ?? [])];
    if (!requiredSelects.includes(select)) return;
    const targetInput = form.dataset.section === 'milestoneTarget'
      ? form.querySelector?.('[name="milestoneTarget.target"]')
      : null;
    if (isEmpty) {
      submit.dataset.emptyDisabled = 'true';
      submit.disabled = true;
      if (targetInput) { targetInput.dataset.emptyDisabled = 'true'; targetInput.disabled = true; }
    } else if (submit.dataset.emptyDisabled === 'true') {
      const anyStillEmpty = requiredSelects.some(s => s.dataset.emptyChoice === 'true');
      if (!anyStillEmpty) {
        delete submit.dataset.emptyDisabled;
        submit.disabled = false;
        if (targetInput && targetInput.dataset.emptyDisabled === 'true') {
          delete targetInput.dataset.emptyDisabled;
          targetInput.disabled = false;
        }
      }
    }
  }
  function formatRiskDispositionDraft(decision, owner, rationale) {
    const d = String(decision ?? '').trim();
    const o = String(owner ?? '').trim();
    const why = String(rationale ?? '').trim();
    if (!d || !o || !why) return '';
    return `${d}. Owner: ${o}. ${why}${/[.!?]$/.test(why) ? '' : '.'}`;
  }
  function buildRowEditPlan(kind, record, draft = {}) {
    const id = record?.id ?? '';
    const changes = [];
    const commands = [];
    const invalidFields = [];
    if (kind === 'requirement') {
      const cur = record?.statement ?? '';
      const next = String(draft.statement ?? cur);
      if (next !== cur) {
        changes.push({ label: 'Statement', current: cur, proposed: next });
        if (next.trim()) commands.push({ section: 'requirement', label: 'statement', fields: { 'requirement.id': id, 'requirement.statement': next } });
        else invalidFields.push('statement');
      }
    } else if (kind === 'risk') {
      const curStmt = record?.statement ?? '';
      const nextStmt = String(draft.statement ?? curStmt);
      const stmtChanged = nextStmt !== curStmt;
      if (stmtChanged) {
        changes.push({ label: 'Risk statement', current: curStmt, proposed: nextStmt });
        if (!nextStmt.trim()) invalidFields.push('risk statement');
      }
      const curDisp = record?.disposition ?? '';
      const nextDisp = String(draft.disposition ?? curDisp);
      const dispChanged = nextDisp !== curDisp;
      if (dispChanged) {
        changes.push({ label: 'Handling decision', current: curDisp || '(none recorded)', proposed: nextDisp || '(empty)' });
      }
      if (!invalidFields.length) {
        if (stmtChanged && dispChanged) {
          commands.push({ section: 'riskDisposition', label: 'risk', fields: { 'riskDisposition.id': id, 'riskDisposition.statement': nextStmt, 'riskDisposition.disposition': nextDisp } });
        } else if (stmtChanged) {
          commands.push({ section: 'edit.risk', label: 'risk statement', fields: { 'edit.risk.id': id, 'edit.risk.value': nextStmt } });
        } else if (dispChanged) {
          commands.push({ section: 'riskDisposition', label: 'handling decision', fields: { 'riskDisposition.id': id, 'riskDisposition.disposition': nextDisp } });
        }
      }
    } else if (kind === 'follow_up') {
      const curOwner = record?.ownerRole ?? '';
      const nextOwner = String(draft.ownerRole ?? curOwner);
      const curCond = record?.condition ?? '';
      const nextCond = String(draft.condition ?? curCond);
      if (nextOwner !== curOwner) changes.push({ label: 'Owner role', current: curOwner, proposed: nextOwner });
      if (nextCond !== curCond) changes.push({ label: 'Condition', current: curCond, proposed: nextCond });
      if (changes.length) {
        if (!nextOwner.trim()) invalidFields.push('owner role');
        if (!nextCond.trim()) invalidFields.push('condition');
        if (!invalidFields.length) {
          commands.push({ section: 'followupEdit', label: 'follow-up', fields: { 'followupEdit.id': id, 'followupEdit.ownerRole': nextOwner, 'followupEdit.condition': nextCond } });
        }
      }
    } else if (kind === 'deliverable') {
      const curTitle = record?.title ?? '';
      const nextTitle = String(draft.title ?? curTitle);
      const curRole = record?.responsibleRole ?? '';
      const nextRole = String(draft.responsibleRole ?? curRole);
      const titleChanged = nextTitle !== curTitle;
      const roleChanged = nextRole !== curRole;
      if (titleChanged) {
        changes.push({ label: 'Deliverable title', current: curTitle, proposed: nextTitle });
        if (!nextTitle.trim()) invalidFields.push('deliverable title');
      }
      if (roleChanged) {
        changes.push({ label: 'Responsible role', current: curRole || '(not set)', proposed: nextRole || '(empty)' });
      }
      if (!invalidFields.length) {
        if (titleChanged && roleChanged) {
          commands.push({ section: 'deliverableRole', label: 'deliverable', fields: { 'deliverableRole.id': id, 'deliverableRole.title': nextTitle, 'deliverableRole.responsibleRole': nextRole } });
        } else if (titleChanged) {
          commands.push({ section: 'edit.deliverable', label: 'deliverable title', fields: { 'edit.deliverable.id': id, 'edit.deliverable.value': nextTitle } });
        } else if (roleChanged) {
          commands.push({ section: 'deliverableRole', label: 'responsible role', fields: { 'deliverableRole.id': id, 'deliverableRole.responsibleRole': nextRole } });
        }
      }
    }
    return { kind, id, changes, invalidFields, commands: invalidFields.length ? [] : commands };
  }
  function buildRequirementTraceRows(doc, readiness, technicalChecks) {
    const requirements = doc?.scope?.requirements ?? [];
    const links = doc?.links ?? [];
    const responses = new Map((doc?.discovery?.responses ?? []).map(r => [r.id, r]));
    const deliverables = new Map((doc?.delivery?.deliverables ?? []).map(d => [d.id, d]));
    const evidenceMap = new Map((doc?.evidence ?? []).map(e => [e.id, e]));
    const mappingsById = new Map((doc?.technical?.mappings ?? []).map(m => [m.id, m]));
    const mapLabelFor = mappingNames(doc?.technical);
    const stageList = Object.values(readiness?.stages ?? {});
    const allFindings = stageList.flatMap(stage => stage?.findings ?? []);
    return requirements.map(req => {
      const outgoing = links.filter(l => l.from?.type === 'requirement' && l.from?.id === req.id);
      const sources = outgoing.filter(l => l.kind === 'derived_from' && l.to?.type === 'response').map(l => {
        const resp = responses.get(l.to.id);
        if (!resp) return { id: l.to.id, available: false, label: 'Linked answer unavailable' };
        const by = resp.respondentRole ? ` · ${displayIdentifier(resp.respondentRole)}` : '';
        const src = resp.sourceRef ? ` (${resp.sourceRef})` : '';
        return { id: resp.id, available: true, label: `${truncateSummaryText(resp.text, 120)}${by}${src}` };
      });
      const delivs = outgoing.filter(l => l.kind === 'satisfied_by' && l.to?.type === 'deliverable').map(l => {
        const del = deliverables.get(l.to.id);
        if (!del) return { id: l.to.id, available: false, label: 'Linked deliverable unavailable' };
        const role = del.responsibleRole ? ` · ${displayIdentifier(del.responsibleRole)}` : '';
        return { id: del.id, available: true, label: `${del.title}${role}` };
      });
      const tests = outgoing.filter(l => l.kind === 'tested_by' && l.to?.type === 'mapping').map(l => {
        const mapping = mappingsById.get(l.to.id);
        if (!mapping) return { id: l.to.id, available: false, label: 'Linked mapping unavailable' };
        const label = mapLabelFor(mapping);
        const check = technicalChecks?.[l.to.id];
        const statusText = check
          ? `${check.ok ? 'passed' : 'failed'} (${check.goldenPassed}/${check.goldenTotal} examples)`
          : 'not run in this session';
        return { id: l.to.id, available: true, label: `${label} · ${statusText}` };
      });
      const evidences = outgoing.filter(l => l.kind === 'evidenced_by' && l.to?.type === 'evidence').map(l => {
        const ev = evidenceMap.get(l.to.id);
        if (!ev) return { id: l.to.id, available: false, label: 'Linked evidence unavailable' };
        return { id: ev.id, available: true, label: `${truncateSummaryText(ev.statement, 100)} (${displayIdentifier(ev.label)})` };
      });
      const reqFindings = allFindings
        .filter(f => (f.records ?? []).some(r => r.type === 'requirement' && r.id === req.id))
        .map(f => formatTileFindingText(doc, f));
      const retired = req.status === 'retired';
      const missing = [];
      if (!retired && !sources.length) missing.push('source');
      if (!retired && !delivs.length) missing.push('deliverable');
      if (!retired && !tests.length) missing.push('test');
      return {
        id: req.id,
        statement: req.statement,
        kind: displayIdentifier(req.kind),
        status: displayIdentifier(req.status),
        sharing: req.shareable ? 'Shareable' : 'Private',
        retired,
        sources,
        deliverables: delivs,
        tests,
        evidences,
        findings: reqFindings,
        missing,
      };
    });
  }
  function explainEmpty(select) {
    const hasRealOption = [...select.options].some(o => !o.disabled);
    if (hasRealOption) {
      if (select.dataset.emptyChoice === 'true') {
        delete select.dataset.emptyChoice;
        select.disabled = false;
      }
      syncEmptySubmit(select, false);
      return;
    }
    if (!select.options.length) {
      const key = select.id;
      const editor = /^edit-([a-z]+)-select$/.exec(key);
      const text = emptyChoices[key] || (key.includes('baseline') ? 'No frozen baseline yet'
        : editor ? 'No ' + editor[1] + ' to edit yet'
        : 'No matching records yet');
      const option = select.ownerDocument.createElement('option');
      option.textContent = text;
      option.value = '';
      option.disabled = true;
      option.selected = true;
      select.append(option);
    }
    select.dataset.emptyChoice = 'true';
    select.disabled = true;
    syncEmptySubmit(select, true);
  }
  function mount(root, adapter, { statusElement, businessLesson = false, allowLocalDrafts = false, formatRole = value => /^[a-z]+(?:_[a-z]+)+$/.test(value) ? displayIdentifier(value) : value, formatReference = value => value, formatInterviewNotes = value => value, formatSuccessMessage = message => message, acceptanceLabel = '', aiRemediation, maxVerificationBytes = 5 * 1024 * 1024, delivery, onSubmitStart, onSubmitDispatch, onSubmitEnd, onExplainFinding, onSuggestMapping, onRunChecks, getMappingAidStatus, linkRanker, onPendingRowChange } = {}) {
    const verificationLimitLabel = maxVerificationBytes >= 1024 * 1024 && maxVerificationBytes % (1024 * 1024) === 0
      ? `${maxVerificationBytes / (1024 * 1024)} MiB`
      : maxVerificationBytes >= 1024 && maxVerificationBytes % 1024 === 0
        ? `${maxVerificationBytes / 1024} KiB`
        : `${maxVerificationBytes} bytes`;
    const document = root.ownerDocument;
    function inputValue(element) {
      if (element.name === 'deliverableRole.responsibleRole') {
        const id = scope.getElementById('deliverable-role-select').value;
        const role = adapter.snapshot().document.delivery.deliverables.find(row => row.id === id)?.responsibleRole;
        if (role && element.value === formatRole(role)) return role;
      }
      if (element.name === 'discovery.notes') {
        const original = adapter.snapshot().document?.discovery?.interviewNotes ?? '';
        if (element.value === formatInterviewNotes(original)) return original;
      }
      if (!element.dataset?.timeControl || !element.value) return element.value;
      const time = scope.getElementById(element.dataset.timeControl).value;
      if (!time) return element.value;
      return element.value + 'T' + time + (time.length === 5 ? ':00' : '') + 'Z';
    }
    function recordRow(record, type, tag = 'li') {
      const row = document.createElement(tag);
      row.dataset.recordId = record.id;
      if (type) row.dataset.recordType = type;
      return row;
    }
    const scope = { getElementById: id => root.querySelector(`#${id}`), querySelector: selector => root.querySelector(selector), querySelectorAll: selector => root.querySelectorAll(selector) };
    const readinessRoot = scope.getElementById('readiness-list');
    const summarySection = scope.getElementById('readiness-summary');
    const summaryList = scope.getElementById('readiness-summary-list');
    const summaryChange = scope.getElementById('readiness-change');
    const summaryLink = scope.getElementById('readiness-summary-link');
    const hasSummary = !!(summarySection && summaryList && summaryLink);
    const stageLabels = {
      draft_preservable: 'Draft can be saved',
      business_review_ready: 'Business review ready',
      scope_acceptance_recorded: 'Scope acceptance recorded',
      technical_handoff_ready: 'Technical handoff ready',
      platform_preparation: 'Platform preparation',
    };
    const blockingLabels = {
      draft_preservable: 'Before saving a draft',
      business_review_ready: 'Before business review',
      scope_acceptance_recorded: 'Before recording acceptance',
      technical_handoff_ready: 'Before technical handoff',
    };
    const status = statusElement ?? scope.querySelector('[data-workbench-status]') ?? { textContent: '' };
    let buttonListeners = [];
    let mounted = true;
    let sectionPages = null;
    let lastNavigatedStage = null;
    let lastChangeText = '';
    let lastDocKey = null;
    let lastDocRef = null;
    let lastDocDigest = null;
    let pendingInputDepth = 0;
    let trackedMutationDepth = 0;
    let acceptanceSubmitting = false;
    let acceptanceTarget = {};
    // Only a host that can check deliveries offers these fields. Practice does not.
    const deliveryFields = scope.getElementById('acceptance-delivery');
    if (deliveryFields) { deliveryFields.hidden = !delivery; deliveryFields.disabled = !delivery; }
    const issueReceiptFile = () => delivery ? scope.getElementById('acceptance-issue-receipt')?.files?.[0] ?? null : null;
    const responseDate = () => delivery ? scope.getElementById('acceptance-response-date')?.value ?? '' : '';
    const clearDeliveryFields = () => { for (const id of ['acceptance-issue-receipt', 'acceptance-response-date']) { const element = scope.getElementById(id); if (element) element.value = ''; } };
    const rememberAcceptanceTarget = () => {
      const form = scope.getElementById('acceptance-form');
      acceptanceTarget = Object.fromEntries(['acceptance.baselineId', 'acceptance.audience'].map(name => [name, form?.elements.namedItem(name)?.value ?? '']));
    };
    const renderedFieldValue = new WeakMap();
    let applicabilityPreset = null;
    let lastDryRunDocKey = null;
    let lastDryRunPendingVersion = null;
    let lastDryRunEvidenceDigest = null;
    let lastDryRunEpoch = null;
    const dryRunBoxes = [];
    function clearAllDryRunBoxes() {
      for (const box of dryRunBoxes) box.clear();
    }
    function clearDryRunBoxesForForm(form) {
      for (const box of dryRunBoxes) if (!form || box.form === form) box.clear();
    }
    function runPendingInput(fn) {
      pendingInputDepth++;
      try { return fn(); } finally { pendingInputDepth--; }
    }
    function clearDocCache() {
      lastDocKey = null;
      lastDocRef = null;
      lastDocDigest = null;
    }
    let returnBar = null;
    let returnButton = null;
    let returnNote = null;
    let returnHandler = null;
    function feedHash(h, text) {
      const s = String(text ?? '');
      let a = h[0];
      let b = h[1];
      for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        a = Math.imul(a ^ code, 16777619) >>> 0;
        b = Math.imul(b ^ ((code + i) & 0xffff), 2246822519) >>> 0;
      }
      h[0] = a;
      h[1] = b;
      h[2] += s.length;
    }
    function feedValueHash(h, value, seen = new Set()) {
      if (value === null) { feedHash(h, 'null\u0000'); return; }
      const kind = typeof value;
      if (kind === 'string') {
        feedHash(h, 's:');
        feedHash(h, String(value.length));
        feedHash(h, ':');
        feedHash(h, value);
        feedHash(h, '\u0000');
        return;
      }
      if (kind === 'number' || kind === 'boolean' || kind === 'bigint' || kind === 'undefined') {
        feedHash(h, kind);
        feedHash(h, ':');
        feedHash(h, String(value));
        feedHash(h, '\u0000');
        return;
      }
      if (kind !== 'object') { feedHash(h, `${kind}\u0000`); return; }
      if (seen.has(value)) { feedHash(h, '[circular]\u0000'); return; }
      seen.add(value);
      if (Array.isArray(value)) {
        feedHash(h, '[');
        feedHash(h, String(value.length));
        feedHash(h, ':');
        for (let i = 0; i < value.length; i++) {
          feedValueHash(h, value[i], seen);
          feedHash(h, '\u001f');
        }
        feedHash(h, ']');
      } else {
        const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
        feedHash(h, '{');
        feedHash(h, String(keys.length));
        feedHash(h, ':');
        for (const key of keys) {
          feedHash(h, String(key.length));
          feedHash(h, ':');
          feedHash(h, key);
          feedHash(h, '=');
          feedValueHash(h, value[key], seen);
          feedHash(h, '\u001e');
        }
        feedHash(h, '}');
      }
      seen.delete(value);
    }
    function hashSummary(fn) {
      const h = [2166136261, (2166136261 ^ 0x9e3779b9) >>> 0, 0];
      fn(h);
      return `${h[2]}:${h[0].toString(16)}:${h[1].toString(16)}`;
    }
    function readinessKey(readiness) {
      const stages = readiness?.stages;
      if (!stages || typeof stages !== 'object') return null;
      return Object.entries(stages).map(([name, stage]) => {
        const findings = stage?.findings ?? [];
        const summary = hashSummary(h => {
          for (const f of findings) {
            feedHash(h, f?.code ?? '');
            feedHash(h, '\u0000');
            feedHash(h, f?.message ?? '');
            feedHash(h, '\u0000');
            const recs = (f?.records ?? []).map(r => `${r?.type ?? ''}:${r?.id ?? ''}`).sort();
            for (const rec of recs) {
              feedHash(h, rec);
              feedHash(h, '\u001f');
            }
            feedHash(h, '\u001e');
          }
        });
        return [name, stage?.status ?? '', findings.length, summary];
      });
    }
    function stateDocKey(state) {
      if (!state?.document) return null;
      const sessionMeta = state.session && typeof state.session === 'object'
        ? Object.keys(state.session).sort().map(key => [key, state.session[key]])
        : null;
      const snap = state.snapshot ?? state.design?.snapshot ?? null;
      const hasSnapIdentity = !!(snap && typeof snap === 'object' && snap.digest != null && snap.generation != null);
      const snapKey = snap && typeof snap === 'object'
        ? [snap.digest ?? null, snap.generation ?? null]
        : null;
      let docDigest = null;
      if (hasSnapIdentity) {
        lastDocRef = null;
        lastDocDigest = null;
      } else if (lastDocDigest !== null && (state.document === lastDocRef || pendingInputDepth > 0)) {
        docDigest = lastDocDigest;
      } else {
        docDigest = hashSummary(h => feedValueHash(h, state.document));
        lastDocRef = state.document;
        lastDocDigest = docDigest;
      }
      return JSON.stringify([
        snapKey,
        state.design?.activation?.[0] ?? null,
        state.document.engagementId ?? null,
        docDigest,
        readinessKey(state.readiness),
        state.revision ?? null,
        sessionMeta,
      ]);
    }
    function syncChangeNotice() {
      if (summaryChange) {
        const nextHidden = !lastChangeText;
        if (summaryChange.textContent !== lastChangeText) summaryChange.textContent = lastChangeText;
        if (summaryChange.hidden !== nextHidden) summaryChange.hidden = nextHidden;
      }
      if (returnNote && lastNavigatedStage) {
        const stageLabel = Object.hasOwn(stageLabels, lastNavigatedStage) ? stageLabels[lastNavigatedStage] : lastNavigatedStage;
        let nextNote = lastChangeText || `Reviewing ${stageLabel}`;
        if (returnBar?.dataset?.fromHome) {
          const stage = adapter.snapshot().readiness?.stages?.business_review_ready;
          const count = stage?.findings?.length;
          returnBar.dataset.status = stage?.status ?? 'unavailable';
          if (stage?.status === 'met') nextNote = 'Ready for business review. Acceptance is a separate step.';
          else if (stage?.status === 'blocked' && count) nextNote = count + (count === 1 ? ' business review finding remains' : ' business review findings remain') + ' in the applied draft.';
          else nextNote = 'Check the current draft in Milestones.';
        }
        if (returnNote.textContent !== nextNote) returnNote.textContent = nextNote;
      }
    }
    function clearReturnBar() {
      if (returnButton && returnHandler) returnButton.removeEventListener('click', returnHandler);
      if (typeof returnBar?.remove === 'function') returnBar.remove();
      returnBar = null;
      returnButton = null;
      returnNote = null;
      returnHandler = null;
      lastNavigatedStage = null;
    }
    function openBusinessFinding(finding) {
      const target = navigateFinding(finding);
      if (target) activateReturnTarget('business_review_ready', target, true);
    }
    function activateReturnTarget(stageName, target, fromHome = false) {
      clearReturnBar();
      if (!stageName || !hasSummary) return;
      lastNavigatedStage = stageName;
      lastDocKey = stateDocKey(adapter.snapshot());
      const host = target?.form ?? null;
      const canInsertHostAfter = !!(host && typeof host.insertAdjacentElement === 'function');
      const canAppendHost = !canInsertHostAfter && !!(host && typeof host.append === 'function');
      const canInsertTargetAfter = !canInsertHostAfter && !canAppendHost && !!(target && typeof target.insertAdjacentElement === 'function');
      if (!canInsertHostAfter && !canAppendHost && !canInsertTargetAfter) return;
      returnBar = document.createElement('div');
      returnBar.className = 'bp-return-bar';
      if (typeof returnBar.setAttribute === 'function') returnBar.setAttribute('data-readiness-return', stageName);
      returnNote = document.createElement('span');
      returnNote.className = 'bp-return-note';
      returnButton = document.createElement('button');
      returnButton.type = 'button';
      returnButton.className = 'bp-link bp-back-to-summary';
      returnButton.textContent = 'Back to readiness summary';
      returnHandler = () => {
        const findStageTile = stage => {
          for (const child of summaryList?.children ?? []) {
            const val = typeof child.getAttribute === 'function' ? child.getAttribute('data-stage') : null;
            if ((val ?? child.dataset?.stage ?? child.attributes?.['data-stage']) === stage) return child;
          }
          return null;
        };
        const destination = (lastNavigatedStage ? findStageTile(lastNavigatedStage) : null)
          ?? scope.getElementById('readiness-summary-heading')
          ?? summarySection;
        if (!destination || destination.hidden || destination.closest?.('[hidden]')) return;
        if (typeof destination.hasAttribute === 'function' && !destination.hasAttribute('tabindex')) {
          destination.tabIndex = -1;
        }
        sectionPages?.reveal?.(destination);
        sectionPages?.scrollClear?.(destination, { focus: true, includeHeading: false });
      };
      returnButton.addEventListener('click', returnHandler);
      returnBar.append(returnNote, ' ', returnButton);
      if (fromHome) {
        returnBar.dataset.fromHome = 'true';
        const next = document.createElement('a');
        next.href = '#next-step';
        next.textContent = 'See next step';
        returnBar.append(next);
      }
      syncChangeNotice();
      if (canInsertHostAfter) host.insertAdjacentElement('afterend', returnBar);
      else if (canAppendHost) host.append(returnBar);
      else target.insertAdjacentElement('afterend', returnBar);
    }
    async function runTrackedMutation(action) {
      const before = adapter.snapshot();
      const beforeDocKey = stateDocKey(before);
      trackedMutationDepth++;
      let result;
      try {
        result = await action();
      } finally {
        trackedMutationDepth--;
      }
      if (!mounted) return result;
      const after = adapter.snapshot();
      lastDocRef = null;
      lastDocDigest = null;
      const afterDocKey = stateDocKey(after);
      const sameDoc = !!before.document && !!after.document && (before.document.engagementId ?? null) === (after.document.engagementId ?? null);
      const revOk = after.revision === null || before.revision === null || after.revision >= before.revision;
      if (result?.ok && sameDoc && revOk) {
        lastChangeText = describeReadinessDelta(before.readiness, after.readiness, before.document, after.document, stageLabels);
        syncChangeNotice();
      } else if (afterDocKey !== beforeDocKey) {
        lastChangeText = '';
        clearReturnBar();
        syncChangeNotice();
      }
      if (afterDocKey !== beforeDocKey) clearAllDryRunBoxes();
      if (lastChangeText || lastNavigatedStage) lastDocKey = afterDocKey;
      else clearDocCache();
      return result;
    }
  function navigateFinding(finding) {
    const records = finding.records ?? [];
    const fallback = records.find(record => Object.hasOwn(findingTargets.records, record.type));
    const hasMissingDeliverableRole = finding.code === 'responsibility_missing'
      && records.some(record => record.type === 'deliverable')
      && Boolean(String(adapter.snapshot().document?.context?.responsibleStaffRole ?? '').trim());
    const incompleteSystemId = finding.code === 'system_incomplete' ? records.find(record => record.type === 'system')?.id : null;
    const incompleteSystem = incompleteSystemId ? adapter.snapshot().document?.technical?.systems?.find(row => row.id === incompleteSystemId) : null;
    const missingAuthOnly = Boolean(incompleteSystem && String(incompleteSystem.vendor ?? '').trim() && !String(incompleteSystem.authModel ?? '').trim());
    const route = hasMissingDeliverableRole
      ? ['#deliverable-role-select', 'deliverable']
      : missingAuthOnly
        ? ['#system-auth-select', 'system']
        : (finding.code !== 'records' && Object.hasOwn(findingTargets, finding.code) ? findingTargets[finding.code] : fallback && findingTargets.records[fallback.type]);
    let target = route ? scope.querySelector(route[0]) : null;
    if (!target || target.disabled || target.closest('[hidden]')) target = scope.getElementById('readiness-heading');
    const rule = route?.[1];
    const technical = adapter.snapshot().document?.technical;
    const ref = type => records.find(record => record.type === type);
    let selectedId;
    if (rule === 'object_system') selectedId = technical?.objects?.find(row => row.id === ref('object')?.id)?.systemId;
    else if (rule === 'ownership_object') selectedId = technical?.ownership?.find(row => row.id === ref('ownership')?.id)?.objectId;
    else if (rule === 'mapping_target') selectedId = technical?.mappings?.find(row => row.id === ref('mapping')?.id)?.targetObjectId;
    else if (rule === 'transport_system') selectedId = technical?.transports?.find(row => row.id === ref('transport')?.id)?.fromSystemId;
    else if (rule === 'mapping_field') {
      const mapping = technical?.mappings?.find(row => row.id === ref('mapping')?.id);
      if (mapping?.fieldMappings?.length) selectedId = `${mapping.id}:0`;
      else target = scope.getElementById('readiness-heading');
    } else if (target.id === 'acceptance-baseline') selectedId = adapter.snapshot().document?.history?.baselines?.at(-1)?.id;
    else if (rule && rule !== 'none') selectedId = ref(rule)?.id;
    if (finding.code === 'not_applicable_reason_missing' && target.name === 'technicalApplicability.reason') {
      const pending = adapter.snapshot().pending;
      const conflict = Object.keys(pending).some(key => key.startsWith('technicalApplicability.')
        && !(key === 'technicalApplicability.section' && pending[key] === 'integration_design')
        && !(key === 'technicalApplicability.value' && pending[key] === 'not_applicable'));
      if (conflict) { status.textContent = 'Apply or discard the pending form before choosing the referenced record.'; return null; }
      applicabilityPreset = { docKey: stateDocKey(adapter.snapshot()), section: 'integration_design', value: 'not_applicable' };
      if (typeof clearDryRunBoxesForForm === 'function') clearDryRunBoxesForForm(target.form);
      renderAuthoring();
      if (document.defaultView) readinessRoot.dispatchEvent(new document.defaultView.Event('workbench-navigation'));
    }
    const isUnresolved = Boolean(finding.code?.endsWith('_unresolved'));
    const referencedInactive = isUnresolved && Boolean(selectedId) && (
      ((rule === 'object_system' || rule === 'transport_system') && technical?.systems?.some(s => s.id === selectedId && s.status && s.status !== 'active'))
      || (rule === 'ownership_object' && technical?.objects?.some(o => o.id === selectedId && o.status && o.status !== 'active'))
    );
    if (target.tagName === 'SELECT' && isUnresolved && (!selectedId || referencedInactive || ![...target.options].some(option => option.value === selectedId))) {
      status.textContent = 'Referenced record is missing or inactive; add a valid entry below or inspect the list above.';
      if (typeof sectionPages !== 'undefined' && sectionPages?.scrollClear) {
        sectionPages.reveal?.(target);
        sectionPages.scrollClear(target, { focus: true, includeHeading: true });
      } else {
        target.focus();
        target.scrollIntoView({ block: 'center' });
      }
      return target;
    }
    if (target.tagName === 'SELECT' && selectedId) {
      if (![...target.options].some(option => option.value === selectedId)) {
        status.textContent = 'The referenced record is unavailable in this control.'; return null;
      }
      const pending = adapter.snapshot().pending;
      const doc = adapter.snapshot().document;
      const sectionKey = { 'disposition-inclusion': 'editInclusion.id', 'tolerance-criterion': 'editTolerance.id', 'risk-detail-select': 'riskDetail.id', 'risk-disposition-select': 'riskDisposition.id', 'deliverable-role-select': 'deliverableRole.id', 'object-keys-select': 'objectKeys.id', 'system-auth-select': 'systemAuth.id', 'mapping-delivery-select': 'mappingDelivery.id' }[target.id];
      const editType = target.id.startsWith('edit-') && target.id.endsWith('-select') ? target.id.slice(5, -7) : '';
      const editPaths = { system: ['technical','systems','vendor'], deliverable: ['delivery','deliverables','title'], inclusion: ['scope','inclusions','statement'] };
      const prefillMeta = target.id === 'requirement-edit-select'
        ? { idKey: 'requirement.id', valueKey: 'requirement.statement', readDefault: id => doc?.scope?.requirements?.find(item => item.id === id)?.statement ?? '' }
        : (editType && Object.hasOwn(editPaths, editType)
          ? { idKey: `edit.${editType}.id`, valueKey: `edit.${editType}.value`, readDefault: id => doc?.[editPaths[editType][0]]?.[editPaths[editType][1]]?.find(item => item.id === id)?.[editPaths[editType][2]] ?? '' }
          : null);
      if (target.value !== selectedId || (target.id === 'acceptance-baseline' && pending['acceptance.baselineId'] !== selectedId)) {
        const section = target.form?.dataset.section;
        const allowedKeys = target.id === 'field-edit-choice'
          ? ['fieldEdit.mapping', 'fieldEdit.index']
          : (prefillMeta ? [prefillMeta.idKey] : (sectionKey ? [sectionKey] : (target.name ? [target.name] : [])));
        const conflict = target.id === 'acceptance-baseline'
          ? Object.keys(pending).some(key => key.startsWith('acceptance.') && (key !== target.name || pending[key] !== selectedId))
          : section && Object.hasOwn(detailEditors, section)
            ? hasModifiedDetailEditor(section, pending, doc, pending[`${section}.id`] ?? target.value)
            : section && Object.keys(pending).some(key => {
              if (!key.startsWith(section+'.') || allowedKeys.includes(key)) return false;
              if (prefillMeta && key === prefillMeta.valueKey) {
                const currentId = pending[prefillMeta.idKey] ?? target.value;
                return pending[key] !== prefillMeta.readDefault(currentId);
              }
              return true;
            });
        if (conflict) { status.textContent = 'Apply or discard the pending form before choosing the referenced record.'; return null; }
        target.value = selectedId;
        if (typeof clearDryRunBoxesForForm === 'function') clearDryRunBoxesForForm(target.form);
        if (target.id === 'field-edit-choice') {
          const [id, index] = selectedId.split(':');
          adapter.setPending('fieldEdit.mapping', id);
          adapter.setPending('fieldEdit.index', index);
        } else if (sectionKey) {
          if (section && Object.hasOwn(detailEditors, section)) {
            if (Object.hasOwn(pending, sectionKey)) {
              adapter.setPending(sectionKey, selectedId);
              const [, group, collection, fields] = detailEditors[section];
              const nextRecord = (doc?.[group]?.[collection] ?? []).find(item => item.id === selectedId);
              for (const field of fields) {
                if (Object.hasOwn(pending, `${section}.${field}`)) {
                  adapter.setPending(`${section}.${field}`, detailFieldDefault(nextRecord, field));
                }
              }
            }
          } else {
            adapter.setPending(sectionKey, selectedId);
          }
        } else if (target.id === 'requirement-edit-select') {
          const record = doc?.scope?.requirements?.find(item => item.id === selectedId);
          if (record && (finding.code !== 'open_record' || Object.hasOwn(pending, 'requirement.id'))) { adapter.setPending('requirement.id', selectedId); adapter.setPending('requirement.statement', record.statement); }
        } else if (editType) {
          const path = editPaths[editType];
          const record = path && doc?.[path[0]]?.[path[1]]?.find(item => item.id === selectedId);
          if (record && (finding.code !== 'open_record' || Object.hasOwn(pending, `edit.${editType}.id`))) { adapter.setPending(`edit.${editType}.id`, selectedId); adapter.setPending(`edit.${editType}.value`, record[path[2]] ?? ''); }
        } else if (target.name && (finding.code !== 'open_record' || Object.hasOwn(pending, target.name))) adapter.setPending(target.name, selectedId);
        renderAuthoring();
        if (document.defaultView) readinessRoot.dispatchEvent(new document.defaultView.Event('workbench-navigation'));
      }
    }
    if (!target.hasAttribute('tabindex') && target.tagName === 'H2') target.tabIndex = -1;
    if (typeof sectionPages !== 'undefined' && sectionPages?.scrollClear) {
      sectionPages.reveal?.(target);
      sectionPages.scrollClear(target, { focus: true, includeHeading: true });
    } else {
      target.focus();
      target.scrollIntoView({ block: 'center' });
    }
    return target;
  }
    function render() {
      if (!mounted) return;
      for (const [button, handler] of buttonListeners) button.removeEventListener('click', handler);
      buttonListeners = [];
      const state = adapter.snapshot();
      if (!state.document) {
        readinessRoot.replaceChildren();
        clearDocCache();
        lastChangeText = '';
        clearReturnBar();
        clearAllDryRunBoxes();
        lastDryRunDocKey = null;
        lastDryRunPendingVersion = null;
        lastDryRunEvidenceDigest = null;
        lastDryRunEpoch = null;
        if (hasSummary) {
          summaryList.replaceChildren();
          summarySection.hidden = true;
          syncChangeNotice();
        }
        sectionPages?.schedule();
        return;
      }
      if (trackedMutationDepth === 0) {
        if (lastChangeText || lastNavigatedStage) {
          const currentDocKey = stateDocKey(state);
          if (lastDocKey !== null && currentDocKey !== lastDocKey) {
            lastChangeText = '';
            clearReturnBar();
            clearDocCache();
          } else {
            lastDocKey = currentDocKey;
          }
        } else {
          clearDocCache();
        }
        const dryDocKey = stateDocKey(state);
        const dryEvidenceDigest = state.evidenceDigest ?? null;
        const dryRunEpoch = state.dryRunEpoch ?? null;
        const dryStateChanged = lastDryRunDocKey !== null
          && (dryDocKey !== lastDryRunDocKey
            || dryEvidenceDigest !== lastDryRunEvidenceDigest
            || dryRunEpoch !== lastDryRunEpoch
            || (pendingInputDepth === 0 && state.pendingVersion !== lastDryRunPendingVersion));
        if (state.blocked || dryStateChanged) clearAllDryRunBoxes();
        lastDryRunDocKey = dryDocKey;
        lastDryRunPendingVersion = state.pendingVersion;
        lastDryRunEvidenceDigest = dryEvidenceDigest;
        lastDryRunEpoch = dryRunEpoch;
      }
      readinessRoot.replaceChildren();
      const stageEntries = Object.entries(state.readiness?.stages ?? {}).filter(([name]) =>
        !businessLesson || name !== 'technical_handoff_ready');
      updateSectionCounts(stageEntries, state);
      const findRecord = createRecordIndex();
      if (hasSummary) { summarySection.hidden = false; summaryList.replaceChildren(); }
      const seenOccurrences = new Map();
      const explainPayload = (stageName, f, occIdx) => ({
        sessionSnapshotDigest: state.snapshot?.digest ?? state.design?.snapshot?.digest ?? null,
        technicalEvidenceDigest: state.technicalEvidenceDigest ?? null,
        stage: stageName,
        findingCode: f?.code ?? '',
        message: f?.message ?? '',
        nextAction: f?.nextAction ?? '',
        recordRefs: (f?.records ?? []).map(r => ({ type: r?.type ?? '', id: r?.id ?? '' })),
        occurrenceIndex: occIdx,
      });
      let totalFindings = 0;
      for (const [name, stage] of stageEntries) {
        const findings = stage.findings ?? [];
        if (name === 'platform_preparation' && stage.status === 'unavailable' && !findings.length) continue;
        const occurrenceIndices = findings.map(f => {
          const occKey = hashSummary(h => {
            feedHash(h, name);
            feedHash(h, '\u0000');
            feedHash(h, f?.code ?? '');
            feedHash(h, '\u0000');
            feedHash(h, f?.message ?? '');
            feedHash(h, '\u0000');
            feedHash(h, f?.nextAction ?? '');
            feedHash(h, '\u0000');
            for (const r of f?.records ?? []) {
              feedHash(h, r?.type ?? '');
              feedHash(h, ':');
              feedHash(h, r?.id ?? '');
              feedHash(h, '\u001f');
            }
          });
          const occIdx = seenOccurrences.get(occKey) ?? 0;
          seenOccurrences.set(occKey, occIdx + 1);
          return occIdx;
        });
        totalFindings += findings.length;
        const item = document.createElement('li');
        item.setAttribute?.('data-stage', name);
        item.tabIndex = -1;
        item.hidden = !findings.length;
        const title = document.createElement('strong');
        title.textContent = Object.hasOwn(blockingLabels, name) ? blockingLabels[name] : name + ': ' + stage.status;
        item.append(title);
        const list = document.createElement('ul');
        list.className = 'bp-stage-findings';
        for (const [idx, finding] of findings.entries()) {
          const entry=document.createElement('li');
          entry.textContent = formatTileFindingText(state.document, finding, findRecord) + ' ';
          const button=document.createElement('button'); button.type='button'; button.textContent='Fix this';
          button.className = 'bp-stage-go';
          const context = title.textContent + ', ' + (idx + 1) + ' of ' + findings.length + '. ' + entry.textContent;
          button.setAttribute?.('aria-label', 'Fix this. ' + context);
          const handler=()=>{const target=navigateFinding(finding); if (target) activateReturnTarget(name, target);};
          button.addEventListener('click',handler); buttonListeners.push([button,handler]); entry.append(button);
          if (typeof onExplainFinding === 'function') {
            const explainBtn = document.createElement('button');
            explainBtn.type = 'button';
            explainBtn.className = 'bp-explain-finding';
            explainBtn.textContent = 'Ask AI to explain';
            explainBtn.setAttribute?.('aria-label', explainBtn.textContent + '. ' + context);
            const payload = explainPayload(name, finding, occurrenceIndices[idx]);
            const explainHandler = () => onExplainFinding(payload);
            explainBtn.addEventListener('click', explainHandler);
            buttonListeners.push([explainBtn, explainHandler]);
            entry.append(' ', explainBtn);
          }
          const explanation = document.createElement('details');
          explanation.className = 'bp-local-why';
          const summary = document.createElement('summary');
          summary.textContent = 'Explain this finding';
          summary.setAttribute?.('aria-label', summary.textContent + '. ' + context);
          const why = document.createElement('p');
          why.textContent = 'Why it matters. ' + localReason(name, finding.code);
          const next = document.createElement('p');
          next.textContent = 'What to do. ' + finding.nextAction;
          explanation.append(summary, why, next);
          const ids = (finding.records ?? []).map(record => record.id).filter(Boolean);
          if (ids.length) {
            const references = document.createElement('code');
            references.textContent = ids.join(', ');
            explanation.append(references);
          }
          entry.append(explanation);
          if (allowLocalDrafts) {
            const area = document.createElement('details');
            area.className = 'bp-followup-draft';
            const open = document.createElement('summary');
            open.textContent = 'Draft a follow-up question';
            open.setAttribute('aria-label', open.textContent + '. ' + context);
            const source = document.createElement('p');
            source.textContent = 'Source · ' + title.textContent + ' · ' + finding.message;
            const question = document.createElement('blockquote');
            question.textContent = Object.hasOwn(followUpQuestions, finding.code) ? followUpQuestions[finding.code]
              : 'What would resolve this finding before the next review? “' + finding.message + '” What evidence should we record?';
            const apply = document.createElement('button');
            apply.type = 'button';
            apply.textContent = 'Apply to follow-up form';
            apply.setAttribute('aria-label', apply.textContent + '. ' + context);
            const note = document.createElement('p');
            note.setAttribute('role', 'status');
            note.textContent = 'Local draft only. Review the question and choose the role and condition before adding it.';
            const basis = [state.sessionEpoch, state.revision, state.snapshot?.digest, state.technicalEvidenceDigest];
            const fill = () => {
              const current = adapter.snapshot();
              const field = scope.querySelector('[name="followup.text"]');
              if (!mounted || !field || current.blocked || current.busy ||
                [current.sessionEpoch, current.revision, current.snapshot?.digest, current.technicalEvidenceDigest].some((value, i) => value !== basis[i])) {
                note.textContent = 'The work changed. Check the current finding and try again.';
                return;
              }
              if (field.value || current.pending?.['followup.text']) {
                note.textContent = 'Keep or clear the existing follow-up text before applying a draft.';
                return;
              }
              if (question.textContent.length > field.maxLength) {
                note.textContent = 'This draft is too long. Write a shorter question in Follow-ups.';
                return;
              }
              field.value = question.textContent;
              field.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
              sectionPages?.reveal?.(field);
              sectionPages?.scrollClear?.(field, { focus: true, includeHeading: true });
            };
            apply.addEventListener('click', fill);
            buttonListeners.push([apply, fill]);
            area.append(open, source, question, apply, note);
            entry.append(area);
          }
          list.append(entry);
        }
        item.append(list);
        readinessRoot.append(item);
        if (hasSummary) {
          const tile = document.createElement('li');
          tile.className = 'bp-stage';
          tile.tabIndex = -1;
          const rawStatus = String(stage.status ?? '');
          if (typeof tile.setAttribute === 'function') {
            tile.setAttribute('data-status', rawStatus);
            tile.setAttribute('data-stage', name);
            tile.setAttribute('tabindex', '-1');
          } else if (tile.dataset) {
            tile.dataset.status = rawStatus;
            tile.dataset.stage = name;
          }
          const label = document.createElement('strong');
          label.textContent = Object.hasOwn(stageLabels, name) ? stageLabels[name] : name;
          tile.append(label);
          const badge = document.createElement('span');
          badge.className = 'bp-badge';
          badge.textContent = formatStageBadge(stage);
          tile.append(badge);
          if (stage.limit) {
            const limit = document.createElement('p');
            limit.className = 'bp-limit';
            limit.textContent = stage.limit;
            tile.append(limit);
          }
          if (findings.length) {
            const review = document.createElement('button');
            review.type = 'button';
            review.className = 'bp-review-stage';
            review.textContent = findings.length === 1 ? 'Review 1 finding' : 'Review ' + findings.length + ' findings';
            review.setAttribute?.('aria-label', review.textContent + '. ' + label.textContent);
            const show = () => {
              sectionPages?.reveal?.(item);
              sectionPages?.scrollClear?.(item, { focus: true, includeHeading: false });
            };
            review.addEventListener('click', show);
            buttonListeners.push([review, show]);
            tile.append(review);
          }
          const techDetails = document.createElement('details');
          techDetails.className = 'bp-tech-details';
          const techSummary = document.createElement('summary');
          techSummary.textContent = 'Technical details';
          const key = document.createElement('code');
          key.className = 'bp-key';
          key.textContent = name;
          techDetails.append(techSummary);
          techDetails.append(key);
          if (findings.length) {
            const codes = findings.map(f => f?.code).filter(Boolean).join(', ');
            if (codes) {
              const codeNote = document.createElement('p');
              codeNote.className = 'bp-hint';
              codeNote.textContent = `Codes: ${codes}`;
              techDetails.append(codeNote);
            }
          }
          tile.append(techDetails);
          summaryList.append(tile);
        }
      }
      if (hasSummary) {
        syncChangeNotice();
        const clear = scope.getElementById('readiness-clear');
        if (clear) clear.hidden = totalFindings !== 0;
        summaryLink.textContent = totalFindings === 0 ? 'View readiness details' : totalFindings === 1 ? 'Review 1 finding' : `Review ${totalFindings} findings`;
      }
      sectionPages?.schedule();
    }
    const window = document.defaultView;
    const contextForm = scope.getElementById('context-form');
    const acceptanceForm = scope.getElementById('acceptance-form');
    const sectionForms = contextForm ? [...scope.querySelectorAll('form[data-section]')] : [];
    let questionBank = [];
    const listeners = [];
    let dynamicListeners = [];
    function listen(element, type, handler) { element.addEventListener(type, handler); listeners.push([element, type, handler]); }
    if (typeof adapter.previewReadinessDryRun === 'function') {
      const attachDryRun = (form, targetKey) => {
        if (!form) return;
        const previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'bp-dry-run-btn';
        previewBtn.textContent = 'Preview readiness impact';
        const previewBox = document.createElement('div');
        previewBox.className = 'bp-dry-run-preview';
        previewBox.hidden = true;
        previewBox.setAttribute?.('role', 'status');
        let drySeq = 0;
        const clear = () => { drySeq++; previewBox.hidden = true; previewBox.replaceChildren(); };
        dryRunBoxes.push({ form, clear });
        const submit = form.querySelector?.('button[type="submit"]');
        if (submit?.before) {
          const actions = document.createElement('div');
          actions.className = 'bp-finish-actions';
          submit.before(actions);
          actions.append(submit, previewBtn);
          form.append(previewBox);
          listen(form, 'focusin', () => {
            for (const other of root.querySelectorAll('.bp-impact-context')) other.classList.remove('bp-impact-context');
            form.classList.add('bp-impact-context');
          });
        } else form.append(previewBtn, previewBox);
        listen(form, 'input', clear);
        listen(form, 'change', clear);
        listen(previewBtn, 'click', async () => {
          const reqSeq = ++drySeq;
          const snapBefore = adapter.snapshot();
          let draftValues;
          let selectionMismatch = false;
          if (targetKey !== 'context' && !['deliveryDetails','technicalDetails'].includes(targetKey)) {
            const curPending = snapBefore.pending;
            draftValues = { ...curPending };
            const mismatchKey = (key, expected) => {
              if (Object.hasOwn(curPending, key) && curPending[key] !== '' && curPending[key] !== expected) selectionMismatch = true;
            };
            const setIfMissing = (name, val) => {
              if (val !== undefined && val !== '' && !Object.hasOwn(draftValues, name)) draftValues[name] = val;
            };
            if (Object.hasOwn(detailEditors, targetKey)) {
              const val = scope.getElementById(detailEditors[targetKey][0])?.value;
              mismatchKey(`${targetKey}.id`, val);
              setIfMissing(`${targetKey}.id`, val);
            } else if (targetKey.startsWith('edit.')) {
              const val = scope.getElementById(`edit-${targetKey.slice(5)}-select`)?.value;
              mismatchKey(`${targetKey}.id`, val);
              setIfMissing(`${targetKey}.id`, val);
            } else {
              const colonChoiceIds = {
                goldenValue: ['golden-value-choice', 'mapping', 'index'],
                goldenRename: ['golden-rename-choice', 'mapping', 'index'],
                configEdit: ['config-edit-choice', 'mapping', 'index'],
                fieldEdit: ['field-edit-choice', 'mapping', 'index'],
                consumerRemove: ['consumer-remove-choice', 'ownership', 'index'],
                overrideRemove: ['override-remove-choice', 'ownership', 'index'],
              };
              const simpleIdMap = {
                riskDetail: 'risk-detail-select',
                editInclusion: 'disposition-inclusion',
                editTolerance: 'tolerance-criterion',
                assumptionEdit: 'assumption-edit-select',
                requirement: 'requirement-edit-select',
              };
              if (Object.hasOwn(colonChoiceIds, targetKey)) {
                const [elId, firstField, secondField] = colonChoiceIds[targetKey];
                const [firstVal, secondVal] = (scope.getElementById(elId)?.value ?? '').split(':');
                mismatchKey(`${targetKey}.${firstField}`, firstVal);
                mismatchKey(`${targetKey}.${secondField}`, secondVal);
                setIfMissing(`${targetKey}.${firstField}`, firstVal);
                setIfMissing(`${targetKey}.${secondField}`, secondVal);
              } else if (targetKey === 'sharing' || targetKey === 'retireScope') {
                const opt = scope.getElementById(targetKey === 'sharing' ? 'sharing-record' : 'retire-scope-select')?.selectedOptions?.[0];
                mismatchKey(`${targetKey}.type`, opt?.dataset?.type);
                mismatchKey(`${targetKey}.id`, opt?.dataset?.id);
                setIfMissing(`${targetKey}.type`, opt?.dataset?.type);
                setIfMissing(`${targetKey}.id`, opt?.dataset?.id);
              } else if (targetKey === 'condition') {
                const opt = scope.getElementById('condition-select')?.selectedOptions?.[0];
                mismatchKey('condition.acceptance', opt?.dataset?.acceptance);
                mismatchKey('condition.id', opt?.dataset?.condition);
                setIfMissing('condition.acceptance', opt?.dataset?.acceptance);
                setIfMissing('condition.id', opt?.dataset?.condition);
              } else if (Object.hasOwn(simpleIdMap, targetKey)) {
                const val = scope.getElementById(simpleIdMap[targetKey])?.value;
                mismatchKey(`${targetKey}.id`, val);
                setIfMissing(`${targetKey}.id`, val);
              }
            }
            for (const element of form.elements) {
              if (element.tagName === 'SELECT' && element.name && Object.hasOwn(curPending, element.name) && curPending[element.name] !== element.value) {
                selectionMismatch = true;
              }
              if (element.name && element.type !== 'file' && !element.name.endsWith('.confirm') && element.name !== 'configEdit.rewrite' && !Object.hasOwn(draftValues, element.name)) {
                if (targetKey === 'editEvidence' && renderedFieldValue.has(element) && element.value === renderedFieldValue.get(element)) continue;
                draftValues[element.name] = inputValue(element);
              }
            }
          }
          if (selectionMismatch) {
            previewBox.replaceChildren();
            const msg = document.createElement('p');
            msg.textContent = 'The selected entry is no longer available. Your input was kept.';
            previewBox.append(msg);
            previewBox.hidden = false;
            return;
          }
          const reqDocKey = stateDocKey(snapBefore);
          const reqPendingVersion = snapBefore.pendingVersion;
          const reqEvidenceDigest = snapBefore.evidenceDigest ?? null;
          const reqDryRunEpoch = snapBefore.dryRunEpoch ?? null;
          const result = await adapter.previewReadinessDryRun(targetKey, draftValues);
          if (!mounted || reqSeq !== drySeq) return;
          const snapAfter = adapter.snapshot();
          const isIgnoredSubmitKey = key => key.endsWith('.confirm') || key === 'configEdit.rewrite';
          const sameSectionDraft = targetKey !== 'context'
            && Object.keys(snapAfter.pending).every(k => !k.startsWith(`${targetKey}.`) || isIgnoredSubmitKey(k) || snapAfter.pending[k] === draftValues?.[k])
            && Object.keys(snapBefore.pending).every(k => !k.startsWith(`${targetKey}.`) || isIgnoredSubmitKey(k) || snapAfter.pending[k] === snapBefore.pending[k]);
          if ((snapAfter.pendingVersion !== reqPendingVersion && !(result?.ok && sameSectionDraft))
            || stateDocKey(snapAfter) !== reqDocKey
            || (snapAfter.evidenceDigest ?? null) !== reqEvidenceDigest
            || (snapAfter.dryRunEpoch ?? null) !== reqDryRunEpoch) return;
          previewBox.replaceChildren();
          if (!result?.ok) {
            const msg = document.createElement('p');
            msg.textContent = result?.error === 'incomplete_edit'
              ? 'Enter or modify fields above before previewing readiness impact.'
              : aiRemediation?.(result?.error) ?? 'Readiness dry-run preview is unavailable.';
            previewBox.append(msg);
            previewBox.hidden = false;
            return;
          }
          const deltaSummary = describeReadinessDelta(result.beforeReadiness, result.afterReadiness, snapBefore.document, result.afterDocument ?? snapBefore.document, stageLabels);
          const summaryEl = document.createElement('p');
          summaryEl.textContent = deltaSummary || 'No readiness stage findings change with this edit.';
          previewBox.append(summaryEl);
          if (Array.isArray(result.cleared) && result.cleared.length) {
            const clearedHead = document.createElement('p');
            clearedHead.textContent = `Cleared (${result.cleared.length}): ${result.cleared.map(f => `${Object.hasOwn(stageLabels, f.stage) ? stageLabels[f.stage] : f.stage}: ${f.message}`).join('; ')}`;
            previewBox.append(clearedHead);
          }
          if (Array.isArray(result.added) && result.added.length) {
            const addedHead = document.createElement('p');
            addedHead.textContent = `Added (${result.added.length}): ${result.added.map(f => `${Object.hasOwn(stageLabels, f.stage) ? stageLabels[f.stage] : f.stage}: ${f.message}`).join('; ')}`;
            previewBox.append(addedHead);
          }
          if (Array.isArray(result.blockers) && result.blockers.length) {
            const blockerEl = document.createElement('p');
            blockerEl.textContent = `Commit blockers: ${result.blockers.join(', ')}`;
            previewBox.append(blockerEl);
          }
          if (result.pendingSave) {
            const saveNote = document.createElement('p');
            saveNote.textContent = 'Pending save is preserved across dry-run.';
            previewBox.append(saveNote);
          }
          previewBox.hidden = false;
        });
      };
      attachDryRun(contextForm, 'context');
      for (const form of sectionForms) {
        if (form.dataset?.section) attachDryRun(form, form.dataset.section);
      }
    }
    if (hasSummary) listen(summaryLink, 'click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const heading = scope.getElementById('readiness-heading');
      if (!heading) return;
      event.preventDefault();
      heading.tabIndex = -1;
      sectionPages?.reveal?.(heading);
      sectionPages?.scrollClear?.(heading, { focus: true, includeHeading: false });
    });
    if (document.addEventListener) listen(document, 'keydown', event => {
      if (event.defaultPrevented || event.key !== 'Escape' || event.isComposing) return;
      const help = event.target.closest?.('details[open]');
      if (!help || !help.matches('.bp-local-why, .bp-tech-details, .bp-notice-more, .bp-map-id, #course-paths details, .bp-guide')) return;
      event.preventDefault();
      help.open = false;
      help.querySelector('summary')?.focus();
    });
    function listenDynamic(element, type, handler) { element.addEventListener(type, handler); dynamicListeners.push([element, type, handler]); }
    function clearDynamic() { for (const [element, type, handler] of dynamicListeners) element.removeEventListener(type, handler); dynamicListeners = []; }
    let linkRankerPanel = { render() {}, clear() {}, unmount() {} };
    function clearAuthoring() {
      if (!mounted || !contextForm) return;
      linkRankerPanel.clear();
      for (const id of ['field-catalog', 'field-edit-catalog']) {
        const picker = scope.getElementById(id);
        if (picker) { picker.replaceChildren(); picker.open = false; picker.hidden = true; }
      }
      clearDynamic();
      activeRowEdit = null;
      notifyPendingRow();
      clearReturnBar();
      clearAllDryRunBoxes();
      lastDryRunDocKey = null;
      lastDryRunPendingVersion = null;
      lastDryRunEvidenceDigest = null;
      lastDryRunEpoch = null;
      clearDocCache();
      applicabilityPreset = null;
      lastChangeText = '';
      syncChangeNotice();
      scope.getElementById('question-bank').value = '';
      scope.getElementById('intention-list').replaceChildren();
      for (const id of ['discovery-count','discovery-message','answer-pair','comparison-note','promotion-note']) scope.getElementById(id)?.replaceChildren();
      contextForm.reset(); acceptanceForm.reset(); sectionForms.forEach(form => form.reset());
      const packageInput = scope.getElementById('acceptance-package-file'); if (packageInput) packageInput.value = '';
      for (const [id] of Object.values(detailEditors)) scope.getElementById(id)?.replaceChildren();
      scope.getElementById('acceptance-supersedes')?.replaceChildren();
      for (const id of ['remove-link-select', 'transport-evidence-transport', 'transport-evidence-record']) scope.getElementById(id)?.replaceChildren();
      for (const id of ['ownership-consumer-list','ownership-override-list','consumer-add-ownership','consumer-add-system','consumer-remove-choice','override-add-ownership','override-add-owner','override-remove-choice','risk-detail-select','edit-option-select','edit-constraint-select','edit-dependency-select','edit-risk-select','disposition-inclusion','tolerance-criterion','edit-outcome-select','edit-inclusion-select','edit-exclusion-select','edit-criterion-select','complete-followup','retire-scope-select','scope-risk-list','applicability-question','followup-list','scope-detail-list','criterion-list','criterion-deliverable','include-link-inclusion','include-link-deliverable','promote-response','evidence-list','evidence-requirement','evidence-link','change-list','change-disposition','import-findings-list','import-disposition','golden-rename-choice','golden-value-choice','config-edit-choice','object-list','transport-list','ownership-list','object-system','transport-from','transport-to','ownership-object','ownership-owner','ownership-consumer','mapping-create-source','mapping-create-target','mapping-design-list','field-mapping','field-edit-choice','golden-mapping','supersede-decision','edit-response-select','edit-system-select','edit-deliverable-select','edit-milestone-select','contradiction-list','contradiction-question','contradiction-first','contradiction-second','resolve-contradiction','assumption-unknown','resolving-assumption','resolve-unknown','resolve-decision','unknown-list','assumption-edit-select','retire-requirement-select','decision-list','decided-requirement','decided-decision','assumption-list','milestone-list','requirements-list','question-list','response-list','system-list','deliverables-list','trace-list','mapping-evidence','acceptance-list','requirement-edit-select','response-question','trace-requirement','trace-deliverable','testtrace-requirement','testtrace-mapping','derived-requirement','derived-response','sharing-record','condition-select','revoke-select','mapping-select','acceptance-baseline']) scope.getElementById(id).replaceChildren();
      scope.getElementById('mapping-result').textContent = '';
    }
    function viewNode(tag, text, className) {
      const node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      if (className) node.className = className;
      return node;
    }
    function discoveryMessage(text) {
      const box = scope.getElementById('discovery-message');
      box.textContent = text;
      if (text) { box.scrollIntoView({ block: 'center' }); box.focus({ preventScroll: true }); }
      return false;
    }
    function focusInput(field) {
      sectionPages?.reveal?.(field);
      sectionPages?.scrollClear?.(field, { focus: true, includeHeading: true });
    }
    function enterField(field, value) {
      if (field.value === value && adapter.snapshot().pending[field.name] === value) return;
      field.value = value;
      field.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    }
    // Card actions only fill the editable form. The normal submit path owns the edit.
    function draftResponse(id, fact) {
      const state = adapter.snapshot();
      const question = state.document?.discovery?.questions?.find(row => row.id === id && row.status === 'active');
      if (!mounted || !question || state.busy || state.blocked) return false;
      const select = scope.getElementById('response-question');
      const field = scope.querySelector('[name="response.text"]');
      const pending = state.pending;
      if (Object.keys(pending).some(key => key.startsWith('response.') && pending[key] &&
        (key !== 'response.question' || pending[key] !== id))) {
        return discoveryMessage('Keep or discard the pending response before choosing another draft.');
      }
      if (fact && field.value) return discoveryMessage('The pending response was kept. Finish it before drafting another answer.');
      enterField(select, id);
      if (fact) {
        enterField(field, fact);
        enterField(scope.querySelector('[name="response.sourceRef"]'), 'Meeting intake · unconfirmed');
      }
      discoveryMessage('');
      focusInput(field);
      return true;
    }
    function draftPromotion(id) {
      const state = adapter.snapshot();
      const record = state.document?.discovery?.responses?.find(row => row.id === id && row.status === 'active');
      if (!mounted || !record || state.busy || state.blocked) return;
      const pending = state.pending;
      if (Object.keys(pending).some(key => key.startsWith('promote.') && pending[key] &&
        (key !== 'promote.response' || pending[key] !== id))) {
        discoveryMessage('Your pending promotion was kept. Finish or discard it before choosing another answer.'); return;
      }
      const field = scope.querySelector('[name="promote.statement"]');
      if (field.value) { discoveryMessage('Your pending statement was kept. Clear it before choosing another answer.'); return; }
      if (record.text.length > field.maxLength) { discoveryMessage('This answer is too long to copy. Write a shorter statement in the promotion form.'); return; }
      enterField(scope.getElementById('promote-response'), id);
      enterField(field, record.text);
      discoveryMessage('');
      focusInput(field);
    }
    const displayDate = value => value?.replace(/T(\d\d:\d\d)(?::00)?(?:\.000)?Z$/, ' · $1 UTC').replace(/T(\d\d:\d\d:\d\d(?:\.\d+)?)Z$/, ' · $1 UTC');
    function transformationFields(section, kind) {
      for (const [field, type] of [['lookup', 'lookup'], ['expression', 'calculation'], ['parts', 'concatenation'], ['separator', 'concatenation']]) {
        const input = scope.querySelector('[name="' + section + '.' + field + '"]');
        const label = input?.closest?.('label');
        if (label) label.hidden = kind !== type;
      }
    }
    function promotionFields() {
      const details = scope.getElementById('promotion-decision');
      const kind = scope.querySelector('[name="promote.kind"]');
      if (!details || !kind) return;
      details.hidden = kind.value !== 'decision';
      for (const field of details.querySelectorAll('input,textarea')) field.required = !details.hidden;
    }
    let activeRowEdit = null;
    const riskPromptDecisions = ['Accept', 'Mitigate', 'Transfer', 'Defer'];
    const riskPromptOwners = ['Integration architect', 'Engagement lead', 'Finance lead', 'Project manager', 'Business analyst', 'Security lead'];
    function findRowRecord(doc, kind, id) {
      if (!doc || !id) return null;
      if (kind === 'requirement') return (doc.scope?.requirements ?? []).find(r => r.id === id) ?? null;
      if (kind === 'risk') return (doc.scope?.risks ?? []).find(r => r.id === id) ?? null;
      if (kind === 'follow_up') return (doc.discovery?.followUps ?? []).find(r => r.id === id) ?? null;
      if (kind === 'deliverable') return (doc.delivery?.deliverables ?? []).find(r => r.id === id) ?? null;
      return null;
    }
    function initialRowDraft(kind, record) {
      if (kind === 'requirement') return { statement: record.statement ?? '' };
      if (kind === 'risk') return { statement: record.statement ?? '', disposition: record.disposition ?? '' };
      if (kind === 'follow_up') return { ownerRole: record.ownerRole ?? '', condition: record.condition ?? '' };
      if (kind === 'deliverable') return { title: record.title ?? '', responsibleRole: formatRole(record.responsibleRole ?? '') };
      return {};
    }
    function normalizeRowDraft(kind, record, draft) {
      if (kind !== 'deliverable') return draft;
      const rawRole = record.responsibleRole ?? '';
      return { ...draft, responsibleRole: draft.responsibleRole === formatRole(rawRole) ? rawRole : draft.responsibleRole };
    }
    function rowEditPromptSignature() {
      if (!activeRowEdit || activeRowEdit.kind !== 'risk' || !activeRowEdit.prompts) return '';
      return JSON.stringify([
        String(activeRowEdit.prompts.decision ?? '').trim(),
        String(activeRowEdit.prompts.owner ?? '').trim(),
        String(activeRowEdit.prompts.rationale ?? '').trim(),
      ]);
    }
    function rowEditHasPromptInput() {
      if (!activeRowEdit || activeRowEdit.kind !== 'risk' || !activeRowEdit.prompts) return false;
      return ['decision', 'owner', 'rationale'].some(key => String(activeRowEdit.prompts[key] ?? '').trim() !== '');
    }
    function rowEditHasUninsertedPrompts() {
      if (!rowEditHasPromptInput()) return false;
      return activeRowEdit.insertedPromptsSignature !== rowEditPromptSignature();
    }
    function rowEditDirty(doc) {
      if (!activeRowEdit) return false;
      const rec = findRowRecord(doc, activeRowEdit.kind, activeRowEdit.id);
      if (!rec) return false;
      return buildRowEditPlan(activeRowEdit.kind, rec, normalizeRowDraft(activeRowEdit.kind, rec, activeRowEdit.draft)).changes.length > 0;
    }
    function rowEditPending(doc) {
      if (!activeRowEdit) return false;
      const rec = findRowRecord(doc, activeRowEdit.kind, activeRowEdit.id);
      if (!rec) return false;
      return rowEditDirty(doc) || rowEditHasPromptInput();
    }
    function pendingRowEdit() {
      const state = adapter.snapshot();
      if (!rowEditPending(state.document)) return null;
      const { kind, id } = activeRowEdit;
      const kindLabel = { requirement: 'requirement', risk: 'risk', follow_up: 'follow-up', deliverable: 'deliverable' }[kind] ?? 'record';
      const rec = findRowRecord(state.document, kind, id);
      const plan = rec ? buildRowEditPlan(kind, rec, normalizeRowDraft(kind, rec, activeRowEdit.draft)) : { changes: [] };
      const fields = plan.changes.map(c => c.label);
      if (rowEditHasPromptInput()) fields.push('risk handling prompts');
      const focusTarget = () => {
        const editor = root.querySelector?.(`.bp-row-editor[data-edit-kind="${kind}"][data-edit-id="${id}"]`)
          || (activeRowEdit?.editorEl?.isConnected !== false ? activeRowEdit?.editorEl : null);
        if (!editor) return null;
        const preferred = activeRowEdit?.lastFocusSelector && editor.querySelector?.(activeRowEdit.lastFocusSelector);
        return preferred || editor.querySelector?.('[data-row-field], [data-row-prompt]') || activeRowEdit?.firstFieldEl || editor;
      };
      return {
        kind,
        id,
        label: `Inline ${kindLabel} edit`,
        fields,
        focusTarget,
        focus() {
          const target = focusTarget();
          if (!target) return false;
          sectionPages?.reveal?.(target);
          if (sectionPages?.scrollClear) sectionPages.scrollClear(target, { focus: true, includeHeading: true });
          else target.focus?.({ preventScroll: true });
          return true;
        },
      };
    }
    let lastPendingRowKey = '';
    let lastPendingRowDraftKey = '';
    function notifyPendingRow() {
      const state = adapter.snapshot();
      const info = pendingRowEdit();
      const key = info ? JSON.stringify([info.kind, info.id, info.fields]) : '';
      const draftKey = activeRowEdit
        ? JSON.stringify([activeRowEdit.kind, activeRowEdit.id, activeRowEdit.draft, activeRowEdit.prompts ?? null])
        : '';
      if (key !== lastPendingRowKey) {
        lastPendingRowKey = key;
        const stages = Object.entries(state.readiness?.stages ?? {});
        if (stages.length) updateSectionCounts(stages, state);
      }
      if (draftKey !== lastPendingRowDraftKey) {
        lastPendingRowDraftKey = draftKey;
        onPendingRowChange?.(info);
      }
    }
    function cancelRowEdit() {
      if (!activeRowEdit || activeRowEdit.submitting) return false;
      activeRowEdit = null;
      notifyPendingRow();
      renderAuthoring();
      return true;
    }
    function renderRowComparison(box, kind, record, draft) {
      const plan = buildRowEditPlan(kind, record, normalizeRowDraft(kind, record, draft));
      const items = plan.changes.length ? plan.changes : (
        kind === 'requirement' ? [{ label: 'Statement', current: record.statement ?? '', proposed: draft.statement ?? '' }]
          : kind === 'risk' ? [
            { label: 'Risk statement', current: record.statement ?? '', proposed: draft.statement ?? '' },
            { label: 'Handling decision', current: record.disposition || '(none recorded)', proposed: draft.disposition || '(none recorded)' },
          ]
          : kind === 'follow_up' ? [
            { label: 'Owner role', current: record.ownerRole ?? '', proposed: draft.ownerRole ?? '' },
            { label: 'Condition', current: record.condition ?? '', proposed: draft.condition ?? '' },
          ]
          : [
            { label: 'Deliverable title', current: record.title ?? '', proposed: draft.title ?? '' },
            { label: 'Responsible role', current: formatRole(record.responsibleRole ?? ''), proposed: draft.responsibleRole ?? '' },
          ]
      );
      box.replaceChildren(...items.map(entry => {
        const row = viewNode('div', undefined, 'bp-row-diff');
        const label = String(entry.label ?? '').toLowerCase();
        const cur = viewNode('p', undefined, 'bp-row-current');
        cur.append(viewNode('strong', `Current ${label}: `), document.createTextNode(entry.current));
        const prop = viewNode('p', undefined, 'bp-row-proposed');
        prop.append(viewNode('strong', `Proposed ${label}: `), document.createTextNode(entry.proposed));
        row.append(cur, prop);
        return row;
      }));
    }
    function buildRowEditor(kind, record) {
      const editor = viewNode('div', undefined, 'bp-row-editor');
      editor.dataset.editKind = kind;
      editor.dataset.editId = record.id;
      const kindTitle = { requirement: 'Edit requirement', risk: 'Edit risk', follow_up: 'Edit follow-up', deliverable: 'Edit deliverable' }[kind] ?? 'Edit record';
      editor.append(viewNode('h4', kindTitle));
      const compareBox = viewNode('div', undefined, 'bp-row-compare');
      const refreshCompare = () => renderRowComparison(compareBox, kind, record, activeRowEdit.draft);
      refreshCompare();
      editor.append(compareBox);
      const editorControls = [];
      let syncPromptButtons = null;
      const addControl = (labelText, fieldKey, tag = 'input') => {
        const label = document.createElement('label');
        label.textContent = labelText;
        const control = document.createElement(tag);
        control.dataset.rowField = fieldKey;
        control.maxLength = 20000;
        control.value = activeRowEdit.draft[fieldKey] ?? '';
        control.disabled = Boolean(activeRowEdit?.submitting);
        editorControls.push(control);
        listenDynamic(control, 'input', () => {
          if (!activeRowEdit || activeRowEdit.submitting) return;
          activeRowEdit.draft[fieldKey] = control.value;
          activeRowEdit.lastFocusSelector = `[data-row-field="${fieldKey}"]`;
          activeRowEdit.errorMessage = '';
          refreshCompare();
          notifyPendingRow();
        });
        listenDynamic(control, 'focus', () => {
          if (activeRowEdit) activeRowEdit.lastFocusSelector = `[data-row-field="${fieldKey}"]`;
        });
        label.append(control);
        editor.append(label);
        return control;
      };
      let firstField = null;
      if (kind === 'requirement') {
        firstField = addControl('Proposed statement', 'statement', 'textarea');
      } else if (kind === 'risk') {
        firstField = addControl('Proposed risk statement', 'statement', 'textarea');
        const helper = document.createElement('fieldset');
        helper.className = 'bp-row-risk-prompts';
        helper.append(viewNode('legend', 'Risk handling prompts (optional)'));
        const decLabel = document.createElement('label');
        decLabel.textContent = 'Decision';
        const decSel = document.createElement('select');
        decSel.dataset.rowPrompt = 'decision';
        decSel.append(new window.Option('Choose a decision', ''));
        for (const opt of riskPromptDecisions) decSel.append(new window.Option(opt, opt));
        decSel.value = activeRowEdit.prompts?.decision ?? '';
        decLabel.append(decSel);
        const ownerLabel = document.createElement('label');
        ownerLabel.textContent = 'Owner role';
        const ownerSel = document.createElement('select');
        ownerSel.dataset.rowPrompt = 'owner';
        ownerSel.append(new window.Option('Choose a role', ''));
        for (const opt of riskPromptOwners) ownerSel.append(new window.Option(opt, opt));
        ownerSel.value = activeRowEdit.prompts?.owner ?? '';
        ownerLabel.append(ownerSel);
        const ratLabel = document.createElement('label');
        ratLabel.textContent = 'Rationale';
        const ratInput = document.createElement('input');
        ratInput.dataset.rowPrompt = 'rationale';
        ratInput.maxLength = 19900;
        ratInput.value = activeRowEdit.prompts?.rationale ?? '';
        ratLabel.append(ratInput);
        const insertBtn = viewNode('button', 'Use standard wording', 'bp-row-insert-risk');
        insertBtn.type = 'button';
        const clearPromptsBtn = viewNode('button', 'Clear prompts', 'bp-row-clear-prompts');
        clearPromptsBtn.type = 'button';
        const syncPromptBtn = (changedKey) => {
          if (!activeRowEdit) return;
          if (changedKey && activeRowEdit.submitting) return;
          activeRowEdit.prompts = { decision: decSel.value, owner: ownerSel.value, rationale: ratInput.value };
          if (changedKey) {
            activeRowEdit.lastFocusSelector = `[data-row-prompt="${changedKey}"]`;
            activeRowEdit.errorMessage = '';
          }
          const locked = Boolean(activeRowEdit.submitting);
          insertBtn.disabled = locked || !formatRiskDispositionDraft(decSel.value, ownerSel.value, ratInput.value);
          clearPromptsBtn.disabled = locked || !rowEditHasPromptInput();
          if (changedKey) notifyPendingRow();
        };
        editorControls.push(decSel, ownerSel, ratInput);
        syncPromptButtons = () => syncPromptBtn();
        syncPromptBtn();
        for (const [key, el] of [['decision', decSel], ['owner', ownerSel], ['rationale', ratInput]]) {
          listenDynamic(el, 'input', () => syncPromptBtn(key));
          listenDynamic(el, 'focus', () => { if (activeRowEdit) activeRowEdit.lastFocusSelector = `[data-row-prompt="${key}"]`; });
        }
        for (const [key, el] of [['decision', decSel], ['owner', ownerSel]]) listenDynamic(el, 'change', () => syncPromptBtn(key));
        const promptActions = viewNode('div', undefined, 'bp-finish-actions');
        promptActions.append(insertBtn, clearPromptsBtn);
        helper.append(decLabel, ownerLabel, ratLabel, promptActions);
        editor.append(helper);
        const dispControl = addControl('Proposed handling decision (custom wording allowed)', 'disposition', 'textarea');
        listenDynamic(insertBtn, 'click', () => {
          if (!activeRowEdit || activeRowEdit.submitting) return;
          const text = formatRiskDispositionDraft(decSel.value, ownerSel.value, ratInput.value);
          if (!text) return;
          dispControl.value = text;
          activeRowEdit.draft.disposition = text;
          activeRowEdit.insertedPromptsSignature = rowEditPromptSignature();
          activeRowEdit.lastFocusSelector = '[data-row-field="disposition"]';
          activeRowEdit.errorMessage = '';
          refreshCompare();
          notifyPendingRow();
          dispControl.focus?.({ preventScroll: true });
        });
        listenDynamic(clearPromptsBtn, 'click', () => {
          if (!activeRowEdit || activeRowEdit.submitting) return;
          decSel.value = '';
          ownerSel.value = '';
          ratInput.value = '';
          activeRowEdit.prompts = { decision: '', owner: '', rationale: '' };
          activeRowEdit.insertedPromptsSignature = '';
          activeRowEdit.errorMessage = '';
          syncPromptBtn();
          notifyPendingRow();
          dispControl.focus?.({ preventScroll: true });
        });
      } else if (kind === 'follow_up') {
        firstField = addControl('Proposed owner role', 'ownerRole', 'input');
        addControl('Proposed condition', 'condition', 'input');
      } else if (kind === 'deliverable') {
        firstField = addControl('Proposed deliverable title', 'title', 'input');
        addControl('Proposed responsible role', 'responsibleRole', 'input');
      }
      const msg = viewNode('p', activeRowEdit.errorMessage || '', 'bp-row-message');
      msg.setAttribute('role', 'status');
      const actions = viewNode('div', undefined, 'bp-finish-actions bp-row-actions');
      const applyBtn = viewNode('button', 'Apply', 'bp-primary bp-row-apply');
      applyBtn.type = 'button';
      const cancelBtn = viewNode('button', 'Cancel', 'bp-row-cancel');
      cancelBtn.type = 'button';
      const syncEditorDisabled = () => {
        const locked = Boolean(activeRowEdit?.submitting);
        for (const control of editorControls) control.disabled = locked;
        applyBtn.disabled = locked;
        cancelBtn.disabled = locked;
        syncPromptButtons?.();
      };
      syncEditorDisabled();
      listenDynamic(cancelBtn, 'click', () => {
        if (activeRowEdit?.submitting) return;
        const reopenId = record.id;
        activeRowEdit = null;
        notifyPendingRow();
        renderAuthoring();
        const row = root.querySelector?.(`[data-record-id="${reopenId}"] .bp-row-edit-btn`);
        row?.focus?.({ preventScroll: true });
      });
      listenDynamic(applyBtn, 'click', async () => {
        if (!activeRowEdit || activeRowEdit.submitting) return;
        const latest = adapter.snapshot();
        if (latest.busy || latest.blocked) return;
        const currentRec = findRowRecord(latest.document, kind, record.id);
        if (!currentRec) { msg.textContent = 'This record is no longer available.'; return; }
        if (rowEditHasUninsertedPrompts()) {
          const promptMsg = 'Click Use standard wording to include your risk handling prompts, or Clear prompts before applying.';
          activeRowEdit.errorMessage = promptMsg;
          msg.textContent = promptMsg;
          status.textContent = promptMsg;
          const unresolved = editor.querySelector?.('.bp-row-insert-risk:not(:disabled)') || editor.querySelector?.('[data-row-prompt="decision"]');
          unresolved?.focus?.({ preventScroll: true });
          return;
        }
        const normalized = normalizeRowDraft(kind, currentRec, activeRowEdit.draft);
        const plan = buildRowEditPlan(kind, currentRec, normalized);
        if (!plan.changes.length) {
          msg.textContent = rowEditHasPromptInput()
            ? 'Click Use standard wording or edit a field before applying, or choose Cancel.'
            : 'No changes to apply.';
          return;
        }
        if (plan.invalidFields.length || !plan.commands.length) {
          msg.textContent = 'Fill in the required fields before applying.';
          return;
        }
        const appliedLabels = [];
        const editSession = activeRowEdit;
        editSession.errorMessage = '';
        editSession.submitting = true;
        syncEditorDisabled();
        try {
          for (const cmd of plan.commands) {
            const result = await runTrackedMutation(() => adapter.applySection(cmd.section, cmd.fields));
            if (!mounted) return;
            if (!result.ok) {
              const errText = appliedLabels.length
                ? `Partial update: ${appliedLabels.join(', ')} applied, but ${cmd.label} was not applied. ${result.evidencePresent ? 'Review and clear existing evidence before retrying.' : 'Your remaining edit was kept.'}`
                : (result.evidencePresent
                  ? 'Review and clear existing evidence before applying. Your edit was kept.'
                  : 'The edit was not applied. Your input was kept.');
              if (activeRowEdit === editSession) {
                activeRowEdit.submitting = false;
                activeRowEdit.errorMessage = errText;
              }
              status.textContent = errText;
              renderAuthoring();
              notifyPendingRow();
              return;
            }
            appliedLabels.push(cmd.label);
          }
          if (activeRowEdit === editSession) activeRowEdit = null;
          status.textContent = formatSuccessMessage('Edit applied. The engagement is unsaved.');
          notifyPendingRow();
          renderAuthoring();
        } finally {
          editSession.submitting = false;
          if (activeRowEdit === editSession) syncEditorDisabled();
        }
      });
      actions.append(applyBtn, cancelBtn);
      editor.append(actions, msg);
      editor._firstField = firstField;
      if (activeRowEdit && activeRowEdit.kind === kind && activeRowEdit.id === record.id) {
        activeRowEdit.editorEl = editor;
        activeRowEdit.firstFieldEl = firstField;
        activeRowEdit.syncDisabled = syncEditorDisabled;
      }
      return editor;
    }
    function attachRowEdit(container, kind, record) {
      if (!record?.id || !container?.append) return;
      if (record.status === 'retired' || record.state === 'done') return;
      const isOpen = Boolean(activeRowEdit && activeRowEdit.kind === kind && activeRowEdit.id === record.id);
      const editBtn = viewNode('button', 'Edit', 'bp-row-edit-btn');
      editBtn.type = 'button';
      editBtn.setAttribute('aria-expanded', String(isOpen));
      listenDynamic(editBtn, 'click', () => {
        if (activeRowEdit?.submitting) return;
        const snap = adapter.snapshot();
        if (snap.busy || snap.blocked) return;
        if (activeRowEdit && (activeRowEdit.kind !== kind || activeRowEdit.id !== record.id)) {
          if (rowEditPending(snap.document)) {
            status.textContent = 'Apply or cancel the unfinished row edit before editing another record.';
            pendingRowEdit()?.focus?.();
            return;
          }
        }
        if (isOpen) {
          if (rowEditPending(snap.document)) {
            status.textContent = 'Apply or cancel the unfinished row edit to close it.';
            return;
          }
          activeRowEdit = null;
          notifyPendingRow();
          renderAuthoring();
          return;
        }
        activeRowEdit = {
          kind,
          id: record.id,
          engagementId: snap.document?.engagementId ?? null,
          draft: initialRowDraft(kind, record),
          prompts: { decision: '', owner: '', rationale: '' },
          lastFocusSelector: null,
          errorMessage: '',
        };
        notifyPendingRow();
        renderAuthoring();
        const first = root.querySelector?.('.bp-row-editor [data-row-field]');
        if (first) sectionPages?.scrollClear?.(first, { focus: true, includeHeading: false });
      });
      container.append(' ', editBtn);
      if (isOpen) container.append(buildRowEditor(kind, record));
    }
    function renderDiscovery(state) {
      const records = state.document.discovery ?? {};
      const questions = scope.getElementById('question-list');
      const answers = scope.getElementById('response-list');
      questions.replaceChildren(); answers.replaceChildren();
      const byQuestion = new Map();
      for (const answer of records.responses ?? []) {
        if (!byQuestion.has(answer.questionId)) byQuestion.set(answer.questionId, []);
        byQuestion.get(answer.questionId).push(answer);
        const item = recordRow(answer);
        item.textContent = answer.text + ' (' + [answer.respondentRole, answer.evidenceLabel, answer.status].map(displayIdentifier).join(', ') + ')';
        answers.append(item);
      }
      const addAction = (container, key, caption, context, handler) => {
        const button = viewNode('button', caption);
        button.type = 'button'; button.dataset[key] = '';
        button.setAttribute('aria-label', caption + ' · ' + context);
        listenDynamic(button, 'click', handler); container.append(button);
      };
      let answered = 0;
      for (const [index, question] of (records.questions ?? []).entries()) {
        const item = recordRow(question, 'question');
        const rows = byQuestion.get(question.id) ?? [];
        const active = rows.filter(row => row.status === 'active');
        const number = 'Question ' + (index + 1);
        const label = number + ' · ' + active.length + (active.length === 1 ? ' current answer' : ' current answers');
        if (active.length) answered++;
        const info = viewNode('details');
        info.append(viewNode('summary', 'Question reference and applicability'),
          viewNode('p', question.questionId + ': ' + (question.applicability ?? 'undecided').replace(/_/g, ' ') + (question.notApplicableReason ? ' · ' + question.notApplicableReason : '')));
        item.append(viewNode('p', label + (question.status === 'active' ? '' : ' · ' + displayIdentifier(question.status)), 'bp-pane-label'),
          viewNode('h4', question.text), info);
        const grid = viewNode('div', undefined, 'bp-answer-grid');
        for (const [n, answer] of rows.entries()) {
          const card = viewNode('article'); card.dataset.answer = answer.id;
          card.append(viewNode('strong', displayIdentifier(answer.respondentRole) + ' · ' + (answer.evidenceLabel ?? '').replace(/_/g, ' ')),
            viewNode('p', answer.text), viewNode('small', displayDate(answer.recordedAt) + ' · ' + displayIdentifier(answer.status)));
          const origin = viewNode('details');
          origin.append(viewNode('summary', 'Attribution'), viewNode('p', [
            'Respondent ' + formatReference(answer.respondentRef), 'Role ' + formatRole(answer.respondentRole), 'Recorded by ' + formatRole(answer.recordedByRole), answer.sourceRef && 'Source ' + formatReference(answer.sourceRef),
          ].filter(Boolean).join(' · ')));
          card.append(origin);
          if (question.status === 'active' && answer.status === 'active') {
            addAction(card, 'draftPromotion', 'Draft a statement', number + ', answer ' + (n + 1), () => draftPromotion(answer.id));
          }
          grid.append(card);
        }
        item.append(grid);
        if (question.status === 'active') {
          const actions = viewNode('div', undefined, 'bp-finish-actions');
          addAction(actions, 'recordAnswer', 'Write an answer', number, () => draftResponse(question.id));
          if (active.length > 1) addAction(actions, 'compareAnswers', 'Compare answers', number, () => {
            const current = adapter.snapshot();
            if (!mounted || current.busy || current.blocked) return;
            if (current.pending['contradiction.question'] !== question.id && (current.pending['contradiction.first'] || current.pending['contradiction.second'])) {
              discoveryMessage('Your pending comparison was kept. Finish it or clear its choices before changing questions.'); return;
            }
            enterField(scope.getElementById('contradiction-question'), question.id);
            focusInput(scope.getElementById('contradiction-first'));
          });
          item.append(actions);
        }
        questions.append(item);
      }
      const summary = scope.getElementById('discovery-count');
      if (summary) summary.textContent = records.questions?.length
        ? answered + ' of ' + records.questions.length + ' with a current answer. Review disagreements before promotion.'
        : 'Start with a bank question or add your own below. Each answer stays with its question.';
      const box = scope.getElementById('discovery-message'); if (box) box.textContent = '';
      updateComparison(state);
      promotionFields();
      const note = scope.getElementById('promotion-note'); if (note) note.textContent = '';
    }
    function updateComparison(state) {
      const pair = scope.getElementById('answer-pair');
      if (!pair) return;
      const first = scope.getElementById('contradiction-first');
      const second = scope.getElementById('contradiction-second');
      const question = scope.getElementById('contradiction-question');
      const id = state.pending[question.name] ?? question.value;
      if (question.value !== id) question.value = '';
      const active = state.document.discovery?.questions?.some(row => row.id === id && row.status === 'active');
      const records = active ? (state.document.discovery?.responses ?? []).filter(row => row.questionId === id && row.status === 'active') : [];
      const choices = [first, second].map(select => records.find(row => row.id === state.pending[select.name]));
      pair.replaceChildren();
      for (const [index, select] of [first, second].entries()) {
        const other = choices[1-index];
        const placeholder = viewNode('option', 'Choose an answer'); placeholder.value = '';
        select.replaceChildren(placeholder);
        for (const [n, row] of records.entries()) if (row.id !== other?.id) {
          const option = viewNode('option', (n+1) + '. ' + displayIdentifier(row.respondentRole) + ' · ' + row.text);
          option.value = row.id; select.append(option);
        }
        const answer = choices[index];
        select.value = answer && answer.id !== other?.id ? answer.id : '';
        if (select.value) {
          const card = viewNode('div');
          card.append(viewNode('strong', (index ? 'Second' : 'First') + ' · ' + displayIdentifier(answer.respondentRole)),
            viewNode('p', answer.text), viewNode('small', displayDate(answer.recordedAt) + ' · ' + answer.evidenceLabel.replace(/_/g, ' ')));
          pair.append(card);
        }
      }
      const ready = Boolean(first.value && second.value && first.value !== second.value);
      scope.getElementById('contradiction-record').disabled = !ready || Boolean(state.blocked || state.busy);
      const previous = ready && (state.document.discovery?.contradictions ?? []).filter(row => row.status === 'active' && row.questionId === id &&
        row.responseIds.includes(first.value) && row.responseIds.includes(second.value));
      const duplicate = previous && previous.some(row => row.state === 'open');
      if (duplicate) scope.getElementById('contradiction-record').disabled = true;
      scope.getElementById('comparison-note').textContent = !active ? 'Choose a current question.'
        : records.length < 2 ? 'This question needs two current answers to compare.'
          : !ready ? 'Choose two different answers to the same question.'
            : duplicate ? 'This pair already has an open contradiction. Review it below.'
            : previous.length ? 'An earlier contradiction for this pair was already resolved. Only record a new conflict if the earlier decision no longer covers it.'
            : 'Only record a contradiction if the answers conflict. A separate decision is needed to resolve it.';
    }
    function recordCurrentTime() {
      const state = adapter.snapshot();
      if (!mounted || state.blocked || state.busy) return;
      const date = scope.querySelector('[name="response.recordedAt"]');
      const time = scope.getElementById('response-time');
      if ((date.value || time.value) && !window.confirm('Replace the entered response date and time with the current UTC time?')) return;
      const now = new Date().toISOString();
      date.value = now.slice(0, 10); time.disabled = false; time.value = now.slice(11,19);
      date.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
      focusInput(date);
    }
    function catalogBasis(design) {
      return JSON.stringify([design?.activation, design?.snapshot, design?.catalogGeneration, design?.bindingsGeneration]);
    }
    function renderFieldCatalog(state, section, picker, selection) {
      if (!picker) return;
      const id = selection.split(':')[0];
      const mapping = state.document?.technical?.mappings?.find(row => row.id === id && row.status === 'active');
      const design = state.design;
      const source = catalogObject(root, design, mapping?.sourceObjectId);
      const target = catalogObject(root, design, mapping?.targetObjectId);
      picker.replaceChildren();
      picker.hidden = !allowLocalDrafts || !mapping || !(source || target);
      if (picker.hidden) { picker.open = false; return; }
      const basis = catalogBasis(design);
      const heading = viewNode('summary', section === 'field' ? 'Pick paths from the catalog' : 'Change paths from the catalog');
      const searchLabel = viewNode('label', 'Search paths or types');
      const search = viewNode('input');
      search.type = 'search';
      search.placeholder = 'Example: email';
      search.autocomplete = 'off';
      searchLabel.append(search);
      const note = viewNode('p', design.catalog.label + ' · Choose a field to fill one path. Review both before saving.');
      const results = viewNode('div', '', 'bp-catalog-columns');
      const counts = viewNode('small');
      counts.setAttribute('role', 'status');
      picker.append(heading, note, searchLabel, counts, results);
      const sides = [
        ['source', source, source?.fields ?? []],
        ['target', target, target?.fields.filter(field => !field.readOnly) ?? []],
      ];
      const choices = new Map();
      function filter() {
        const query = search.value.toLowerCase().trim();
        choices.clear();
        results.replaceChildren();
        const labels = [];
        for (const [side, object, fields] of sides) {
          const label = side === 'source' ? 'Source' : 'Writable target';
          const column = viewNode('div');
          column.append(viewNode('strong', label + (object ? ' · ' + object.apiObject : '')));
          results.append(column);
          if (!object) {
            column.append(viewNode('p', 'No confirmed binding. Enter this path by hand.'));
            continue;
          }
          const hits = fields.filter(field => (field.path + ' ' + field.type).toLowerCase().includes(query));
          labels.push(label + ' (' + hits.length + ')');
          if (!hits.length) column.append(viewNode('p', 'No matching fields.'));
          for (const field of hits.slice(0, 20)) {
            const choice = viewNode('button');
            choice.type = 'button';
            const info = field.type + (field.required ? ' · required' : '') + (field.readOnly ? ' · read only' : '');
            choice.append(viewNode('span', field.path), viewNode('small', info));
            choice.setAttribute('aria-label', 'Use ' + side + ' ' + field.path + ', ' + info);
            choices.set(choice, [side, field.path]);
            column.append(choice);
          }
          if (hits.length > 20) column.append(viewNode('p', 'Showing 20. Refine your search for more.'));
        }
        counts.textContent = labels.join('  ·  ');
      }
      // A search is temporary. Only choosing a path goes through the ordinary pending edit flow.
      listenDynamic(search, 'input', event => { event.stopPropagation(); filter(); });
      listenDynamic(search, 'keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
      listenDynamic(results, 'click', event => {
        const choice = choices.get(event.target.closest('button'));
        if (!choice) return;
        const [side, path] = choice;
        const current = adapter.snapshot();
        const value = scope.getElementById(section === 'field' ? 'field-mapping' : 'field-edit-choice').value;
        if (current.busy || current.blocked || value !== selection ||
            !current.design?.bindingsConfirmed || catalogBasis(current.design) !== basis) return;
        const field = scope.querySelector('[name="' + section + '.' + side + '"]');
        if (field.value && field.value !== path && Object.hasOwn(current.pending, field.name) &&
            !window.confirm('Replace the pending ' + side + ' path with “' + path + '”?')) return;
        enterField(field, path);
        focusInput(field);
      });
      filter();
    }
    const riskHelper = scope.getElementById('risk-helper');
    const disposition = scope.querySelector('[name="riskDisposition.disposition"]');
    const choice = scope.getElementById('risk-choice');
    const owner = scope.getElementById('risk-owner');
    const reason = scope.getElementById('risk-reason');
    const insert = scope.getElementById('risk-insert');
    let previousRisk;
    let previousText;
    function syncRiskHelper() {
      if (!riskHelper?.querySelector) return;
      const id = scope.getElementById('risk-disposition-select').value;
      const text = disposition.value;
      const match = /^(Accept|Mitigate|Transfer|Defer)\. Owner: ([^.]+)\. (\S(?:.*\S)?[.!?])$/u.exec(text);
      const standard = match && [...owner.options].some(option => option.value === match[2]) &&
        match[3].length <= reason.maxLength && match[3] === match[3].trim();
      if (previousRisk !== id || standard && previousText !== text) {
        choice.value = standard ? match[1] : '';
        owner.value = standard ? match[2] : '';
        reason.value = standard ? match[3] : '';
      }
      previousRisk = id;
      previousText = text;
      const custom = text && !standard;
      insert.disabled = Boolean(custom || !id || !choice.value || !owner.value || !reason.value.trim());
      scope.getElementById('risk-guidance').textContent = custom
        ? 'Your own wording is protected. Clear the decision below to use this helper.'
        : 'Insert a draft below, then apply it when ready.';
    }
    if (riskHelper?.querySelector) {
      listen(riskHelper, 'input', syncRiskHelper);
      listen(riskHelper, 'keydown', event => { if (event.key === 'Enter') event.preventDefault(); });
      listen(disposition, 'input', syncRiskHelper);
      listen(insert, 'click', () => {
        syncRiskHelper();
        if (insert.disabled) return;
        const why = reason.value.trim();
        disposition.value = choice.value + '. Owner: ' + owner.value + '. ' + why + (/[.!?]$/.test(why) ? '' : '.');
        disposition.dispatchEvent(new window.Event('input', { bubbles: true }));
        disposition.focus();
      });
    }
    function renderAuthoring() {
      if (!mounted || !contextForm) return;
      clearDynamic();
      const state = adapter.snapshot();
      if (!state.document) { clearAuthoring(); return; }
      if (activeRowEdit) {
        const activeRec = findRowRecord(state.document, activeRowEdit.kind, activeRowEdit.id);
        if (activeRowEdit.engagementId !== (state.document.engagementId ?? null) || !activeRec || activeRec.status === 'retired' || activeRec.state === 'done') {
          activeRowEdit = null;
          notifyPendingRow();
        }
      }
    for (const element of contextForm.elements) {
      if (!element.name) continue;
      const recorded = state.document.context[element.name] || '';
      element.value = Object.prototype.hasOwnProperty.call(state.pending, element.name) ? state.pending[element.name]
        : element.name === 'customerRef' ? formatReference(recorded) : element.name === 'responsibleStaffRole' ? formatRole(recorded) : recorded;
    }
    const requirementSelect = scope.getElementById('requirement-edit-select'); const previousRequirement = requirementSelect.value; requirementSelect.replaceChildren();
    for (const requirement of state.document.scope?.requirements ?? []) { const option = document.createElement('option'); option.value = requirement.id; option.textContent = `${requirement.statement} (${displayIdentifier(requirement.status)})`; requirementSelect.append(option); }
    const chosenRequirement = state.pending['requirement.id'] ?? previousRequirement; if ([...requirementSelect.options].some(option => option.value === chosenRequirement)) requirementSelect.value = chosenRequirement;
    const currentRequirement = (state.document.scope?.requirements ?? []).find(record => record.id === requirementSelect.value);
    const assumptionSelect = scope.getElementById('assumption-edit-select'); const previousAssumption = assumptionSelect.value; assumptionSelect.replaceChildren();
    for (const record of state.document.scope?.assumptions ?? []) { const option=document.createElement('option'); option.value=record.id; option.textContent=`${record.statement} (${displayIdentifier(record.status)})`; assumptionSelect.append(option); }
    const chosenAssumption = state.pending['assumptionEdit.id'] ?? previousAssumption; if ([...assumptionSelect.options].some(option => option.value === chosenAssumption)) assumptionSelect.value = chosenAssumption;
    const currentAssumption = (state.document.scope?.assumptions ?? []).find(record => record.id === assumptionSelect.value);
    const editors = [['option',state.document.scope?.options ?? [],'statement'],['constraint',state.document.scope?.constraints ?? [],'statement'],['dependency',state.document.scope?.dependencies ?? [],'statement'],['risk',state.document.scope?.risks ?? [],'statement'],['outcome',state.document.scope?.outcomes ?? [],'statement'],['inclusion',state.document.scope?.inclusions ?? [],'statement'],['exclusion',state.document.scope?.exclusions ?? [],'statement'],['criterion',state.document.delivery?.acceptanceCriteria ?? [],'statement'],['response',state.document.discovery?.responses ?? [],'text'],['system',state.document.technical?.systems ?? [],'vendor'],['deliverable',state.document.delivery?.deliverables ?? [],'title'],['milestone',state.document.delivery?.milestones ?? [],'title']];
    const editorValues = {};
    const mappingName = mappingNames(state.document.technical);
    const describe = (type, id) => resolveRecordLabel(state.document, {type, id}) || displayIdentifier(type);
    const systemName = id => state.document.technical?.systems?.find(s => s.id === id)?.vendor || 'Unknown system';
    const acceptanceName = row => 'Response ' + (state.document.history.acceptances.indexOf(row) + 1);
    for (const [type,records,field] of editors) { const select=scope.getElementById(`edit-${type}-select`); const previous=select.value; select.replaceChildren(); for (const record of records) { const option=document.createElement('option'); option.value=record.id; option.textContent=`${record[field] ?? '(not set)'} (${displayIdentifier(record.status)})`; select.append(option); } const chosen=state.pending[`edit.${type}.id`] ?? previous; if ([...select.options].some(option => option.value === chosen)) select.value=chosen; const record=records.find(item => item.id === select.value); editorValues[`edit.${type}.id`]=select.value; editorValues[`edit.${type}.value`]=record?.[field] ?? ''; }
    const values = {...editorValues,'consumerAdd.confirm':'','consumerRemove.ownership':'','consumerRemove.index':'','consumerRemove.confirm':'','overrideAdd.field':'','overrideRemove.ownership':'','overrideRemove.index':'','riskDetail.id':'','riskDetail.severity':'low','riskDetail.mitigation':'','editInclusion.id':'','editInclusion.kind':'linked','editInclusion.owner':'','editInclusion.condition':'','editTolerance.id':'','editTolerance.required':'no','editTolerance.value':'','retireScope.type':'','retireScope.id':'','retireScope.reason':'','changeRequest.statement':'','option.statement':'','constraint.statement':'','dependency.statement':'','risk.statement':'','risk.severity':'low','risk.mitigation':'','profile.value':state.document.context.profile,'outcome.statement':'','inclusion.statement':'','inclusion.kind':'linked','inclusion.owner':'','inclusion.condition':'','exclusion.statement':'','criterion.statement':'','criterion.required':'no','criterion.tolerance':'','commercial.disposition':state.document.delivery?.commercialInputs?.disposition ?? 'unknown','applicability.value':'undecided','applicability.reason':'','followup.text':'','followup.owner':'','followup.condition':'','promote.kind':'requirement','promote.statement':'','promote.rationale':'','promote.role':'','evidence.statement':'','evidence.label':'reported','evidence.source':'','importDisposition.statement':'','changeDisposition.statement':'','system.role':'','system.auth':'','object.name':'','object.keys':'','transport.owner':'existing_vendor_connector','transport.product':'','transport.role':'observe_and_propose','ownership.policy':'source_wins','mappingCreate.selected':'yes','field.source':'','field.target':'','field.type':'direct','field.required':'yes','field.lookup':'','field.expression':'','field.parts':'','field.separator':'','fieldEdit.mapping':'','fieldEdit.index':'','fieldEdit.source':'','fieldEdit.target':'','goldenRename.mapping':'','goldenRename.index':'','goldenRename.name':'','goldenValue.mapping':'','goldenValue.index':'','goldenValue.side':'input','goldenValue.action':'set','goldenValue.key':'','goldenValue.type':'text','goldenValue.value':'','goldenValue.confirm':'','configEdit.mapping':'','configEdit.index':'','configEdit.mode':'direct','configEdit.expression':'','configEdit.parts':'','configEdit.separator':'','configEdit.lookup':'','configEdit.confirm':'','configEdit.rewrite':'','golden.inputKey2':'','golden.inputValue2':'','golden.inputType2':'text','golden.expectedKey2':'','golden.expectedValue2':'','golden.expectedType2':'text','golden.expectedKind':'fields','golden.error':'','golden.name':'','golden.inputKey':'','golden.inputValue':'','golden.inputType':'text','golden.expectedKey':'','golden.expectedValue':'','golden.expectedType':'text','supersede.statement':'','supersede.rationale':'','supersede.role':'','supersede.value':'','resolveContradiction.statement':'','resolveContradiction.rationale':'','resolveContradiction.role':'','resolveContradiction.value':'','unknown.statement':'','unknown.owner':'','unknown.condition':'','unknown.critical':'no','unknown.blocks':'none','assumptionEdit.id':assumptionSelect.value,'assumptionEdit.statement':currentAssumption?.statement ?? '','retireRequirement.reason':'','decision.statement':'','decision.rationale':'','decision.role':'','decision.at':'','decision.value':'','assumption.statement':'','assumption.owner':'','assumption.condition':'','assumption.reviewable':'yes','milestone.title':'','milestone.target':'','discovery.notes':formatInterviewNotes(state.document.discovery?.interviewNotes ?? ''), 'question.ref':'','question.text':'','response.text':'','response.role':'','response.ref':'','response.recordedRole':'','response.recordedAt':'','response.label':'reported','response.sourceRef':'','system.vendor':'','requirement.id':requirementSelect.value,'requirement.statement':currentRequirement?.statement ?? '', 'sharing.type':'','sharing.id':'','sharing.value':'private','technical.operatingNotes':state.document.technical?.operatingNotes ?? '', 'delivery.supportRole':state.document.delivery?.supportRole ?? '', 'scope.requirement':'', 'scope.kind':'business', 'deliverable.title':'', 'deliverable.role':'', 'condition.acceptance':'','condition.id':'','condition.statement':'','revoke.reason':''};
    for (const [id,records,label] of [['consumer-add-ownership',state.document.technical?.ownership ?? [],'id'],['consumer-add-system',(state.document.technical?.systems ?? []).filter(record=>record.status === 'active'),'vendor'],['override-add-ownership',state.document.technical?.ownership ?? [],'id'],['complete-followup',(state.document.discovery?.followUps ?? []).filter(record=>record.status === 'active' && record.state === 'open'),'text'],['applicability-question',state.document.discovery?.questions ?? [],'text'],['criterion-deliverable',state.document.delivery?.deliverables ?? [],'title'],['include-link-inclusion',state.document.scope?.inclusions ?? [],'statement'],['include-link-deliverable',state.document.delivery?.deliverables ?? [],'title'],['promote-response',state.document.discovery?.responses ?? [],'text'],['evidence-requirement',state.document.scope?.requirements ?? [],'statement'],['evidence-link',state.document.evidence ?? [],'statement'],['change-disposition',(state.document.delivery?.changeRequests ?? []).filter(record=>record.status === 'active' && record.state === 'open'),'statement'],['import-disposition',(state.document.attachments ?? []).filter(record=>record.findings?.length && !(state.document.technical?.importDispositions ?? []).some(item=>item.attachmentId === record.id && item.statement?.trim())),'id'],['object-system',state.document.technical?.systems ?? [],'vendor'],['transport-from',state.document.technical?.systems ?? [],'vendor'],['transport-to',state.document.technical?.systems ?? [],'vendor'],['ownership-object',state.document.technical?.objects ?? [],'apiObject'],['ownership-owner',state.document.technical?.systems ?? [],'vendor'],['ownership-consumer',state.document.technical?.systems ?? [],'vendor'],['mapping-create-source',state.document.technical?.objects ?? [],'apiObject'],['mapping-create-target',state.document.technical?.objects ?? [],'apiObject'],['field-mapping',state.document.technical?.mappings ?? [],'id'],['golden-mapping',state.document.technical?.mappings ?? [],'id'],['supersede-decision',(state.document.decisions ?? []).filter(record => record.status === 'active' && !record.supersededById),'statement'],['contradiction-question',(state.document.discovery?.questions ?? []).filter(record => record.status === 'active'),'text'],['resolve-contradiction',(state.document.discovery?.contradictions ?? []).filter(record => record.state === 'open' && record.status === 'active'),'id'],['assumption-unknown',(state.document.scope?.unknowns ?? []).filter(record => record.status === 'active'),'statement'],['resolving-assumption',(state.document.scope?.assumptions ?? []).filter(record => record.status === 'active'),'statement'],['resolve-unknown',(state.document.scope?.unknowns ?? []).filter(record => record.status === 'active'),'statement'],['resolve-decision',(state.document.decisions ?? []).filter(record => record.status === 'active'),'statement'],['retire-requirement-select',(state.document.scope?.requirements ?? []).filter(record => record.status === 'active'),'statement'],['decided-requirement',state.document.scope?.requirements ?? [],'statement'],['decided-decision',state.document.decisions ?? [],'statement'],['response-question',state.document.discovery?.questions ?? [],'text'],['trace-requirement',state.document.scope?.requirements ?? [],'statement'],['trace-deliverable',state.document.delivery?.deliverables ?? [],'title'],['testtrace-requirement',state.document.scope?.requirements ?? [],'statement'],['testtrace-mapping',state.document.technical?.mappings ?? [],'id'],['derived-requirement',state.document.scope?.requirements ?? [],'statement'],['derived-response',state.document.discovery?.responses ?? [],'text']]) {
      const select = scope.getElementById(id); const previous = select.value; select.replaceChildren();
      if (id === 'ownership-consumer' || id === 'criterion-deliverable') { const option=document.createElement('option'); option.value=''; option.textContent='None'; select.append(option); }
      for (const record of records) { const option = document.createElement('option'); option.value = record.id; option.textContent = (label !== 'id' ? record[label] : id.endsWith('-mapping') ? mappingName(record)
        : describe(id === 'import-disposition' ? 'attachment' : id === 'resolve-contradiction' ? 'contradiction' : 'ownership', record.id)) + ' (' + displayIdentifier(record.status) + ')'; select.append(option); }
      const chosen = state.pending[select.name] ?? previous; if ([...select.options].some(option => option.value === chosen)) select.value = chosen;
      if (id === 'mapping-create-target' && !Object.hasOwn(state.pending, 'mappingCreate.target')) {
        const source = scope.getElementById('mapping-create-source').value;
        const other = [...select.options].find(option => option.value !== source);
        if (other && select.value === source) select.value = other.value;
      }
    }
    const evidenceSelect=scope.getElementById('edit-evidence-select');const previousEvidence=state.pending['editEvidence.id'] ?? evidenceSelect.value;evidenceSelect.replaceChildren();for(const record of state.document.evidence ?? []) evidenceSelect.append(new window.Option(record.statement,record.id));if ([...evidenceSelect.options].some(option=>option.value===previousEvidence)) evidenceSelect.value=previousEvidence;
    const editableEvidence=(state.document.evidence ?? []).find(record=>record.id===evidenceSelect.value);
    Object.assign(values,{'evidence.observedAt':'','evidence.environment':'','evidence.limitations':'','intention.capability':'customer_collaboration','intention.rationale':'','editEvidence.id':evidenceSelect.value,'editEvidence.statement':editableEvidence?.statement ?? '','editEvidence.label':editableEvidence?.label ?? 'reported','editEvidence.source':editableEvidence?.sourceRef ?? '','editEvidence.observedAt':editableEvidence?.observedAt ?? '','editEvidence.environment':editableEvidence?.environment ?? '','editEvidence.limitations':editableEvidence?.limitations ?? ''});
    for (const form of sectionForms) for (const element of form.elements) if (element.name && !['editEvidence.id','consumerAdd.ownership','consumerAdd.system','overrideAdd.ownership','overrideAdd.owner','completeFollowup.id','applicability.id','criterion.deliverable','includeLink.inclusion','includeLink.deliverable','promote.response','evidenceLink.requirement','evidenceLink.evidence','changeDisposition.id','importDisposition.id','object.system','transport.from','transport.to','ownership.object','ownership.owner','ownership.consumer','mappingCreate.source','mappingCreate.target','field.mapping','golden.mapping','supersede.id','contradiction.question','contradiction.first','contradiction.second','resolveContradiction.id','resolveAssumption.id','resolveAssumption.assumption','resolveUnknown.id','resolveUnknown.decision','retireRequirement.id','decided.requirement','decided.decision','response.question','trace.requirement','trace.deliverable','testtrace.requirement','testtrace.mapping','derived.requirement','derived.response','revoke.acceptance'].includes(element.name)) {
      const current = Object.hasOwn(state.pending, element.name) ? state.pending[element.name] : values[element.name];
      if (element.dataset?.timeControl) {
        const [day, clock = ''] = (current ?? '').split('T');
        const time = scope.getElementById(element.dataset.timeControl);
        if (element.value !== day) element.value = day;
        const value = clock.replace(/Z$/, '');
        if (time.value !== value) time.value = value;
        time.disabled = !day;
      } else element.value = current;
      if (form.dataset.section === 'editEvidence' && !Object.hasOwn(state.pending, element.name)) renderedFieldValue.set(element, element.value);
    }
    for (const [section, [id, group, collection, fields, label]] of Object.entries(detailEditors)) {
      const select = scope.getElementById(id); if (!select) continue;
      const previous = state.pending[`${section}.id`] ?? select.value;
      const records = (state.document[group]?.[collection] ?? []).filter(record => record.status === 'active');
      select.replaceChildren();
      for (const record of records) { const option = document.createElement('option'); option.value = record.id; option.textContent = collection === 'mappings' ? mappingName(record) : label === 'id' ? describe('ownership', record.id) : record[label] || displayIdentifier(collection) + ' ' + (select.options.length + 1); select.append(option); }
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
      const record = records.find(item => item.id === select.value);
      for (const field of ['id', ...fields]) {
        const name = `${section}.${field}`; const element = scope.querySelector(`[name="${name}"]`); if (!element) continue;
        if (field === 'deliverableId') {
          element.replaceChildren();
          for (const item of state.document.delivery?.deliverables ?? []) element.append(new window.Option(item.title, item.id));
        }
        const value = field === 'id' ? select.value : detailFieldDefault(record, field);
        const draft = state.pending[name] ?? value;
        element.value = field === 'responsibleRole' && draft === value ? formatRole(value) : draft;
      }
    }
    syncRiskHelper();
    for (const field of ['ownerRole', 'condition', 'reviewable']) {
      const name = `assumptionEdit.${field}`; const element = scope.querySelector(`[name="${name}"]`);
      if (element) element.value = state.pending[name] ?? (field === 'reviewable' ? (currentAssumption?.reviewable ? 'yes' : 'no') : currentAssumption?.[field] ?? '');
    }
    const applicabilitySection = scope.querySelector('[name="technicalApplicability.section"]');
    const extraValues = {
      'deliveryDetails.estimateBasis': state.document.delivery?.estimateBasis ?? '',
      'deliveryDetails.handoffRole': state.document.delivery?.handoffRole ?? '',
      'commercialBasis.basis': state.document.delivery?.commercialInputs?.basis ?? '',
      'technicalDetails.summary': state.document.technical?.architecture?.summary ?? '',
      'technicalDetails.diagramText': state.document.technical?.architecture?.diagramText ?? '',
      'technicalDetails.implementationNotes': state.document.technical?.implementationNotes ?? '',
      ...Object.fromEntries(['id','type','description','disposition'].map(field => [`exception.${field}`, ''])),
      'exception.severity': 'low',
    };
    for (const [name, value] of Object.entries(extraValues)) {
      const element = scope.querySelector(`[name="${name}"]`);
      if (element) {
        element.value = state.pending[name] ?? value;
        if (!Object.hasOwn(state.pending, name) && (name.startsWith('deliveryDetails.') || name.startsWith('technicalDetails.'))) {
          renderedFieldValue.set(element, element.value);
        }
      }
    }
    for (const [id, records, label] of [
      ['remove-link-select', state.document.links ?? [], item => displayIdentifier(item.kind) + ': ' + describe(item.from.type, item.from.id) + ' → ' + describe(item.to.type, item.to.id)],
      ['transport-evidence-transport', state.document.technical?.transports ?? [], item => describe('transport', item.id)],
      ['transport-evidence-record', state.document.evidence ?? [], item => item.statement],
    ]) {
      const select = scope.getElementById(id); if (!select) continue;
      const previous = state.pending[select.name] ?? select.value; select.replaceChildren();
      for (const record of records) select.append(new window.Option(label(record), record.id));
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
    }
    if (applicabilitySection) {
      const presetActive = applicabilityPreset && applicabilityPreset.docKey === stateDocKey(state);
      if (applicabilityPreset && !presetActive) applicabilityPreset = null;
      applicabilitySection.value = state.pending['technicalApplicability.section'] ?? (presetActive ? applicabilityPreset.section : 'integration_design');
      const marker = (state.document.technical?.notApplicable ?? []).find(item => item.section === applicabilitySection.value);
      const defaultValue = presetActive && applicabilitySection.value === applicabilityPreset.section ? applicabilityPreset.value : (marker ? 'not_applicable' : 'applicable');
      for (const [field, value] of [['value', defaultValue], ['reason', marker?.reason ?? '']]) scope.querySelector(`[name="technicalApplicability.${field}"]`).value = state.pending[`technicalApplicability.${field}`] ?? value;
    }
    const fieldChoice=scope.getElementById('field-edit-choice'); const previousField=fieldChoice.value; fieldChoice.replaceChildren();
    const mappingList=scope.getElementById('mapping-design-list'); mappingList.replaceChildren();
    for (const mapping of state.document.technical?.mappings ?? []) {
      const item = recordRow(mapping);
      const head = document.createElement('span');
      head.className = 'bp-map-head';
      const fields = mapping.fieldMappings.length;
      const examples = mapping.goldenCases.length;
      head.textContent = mappingName(mapping) + ': ' + fields + (fields === 1 ? ' field, ' : ' fields, ') + examples + (examples === 1 ? ' example' : ' examples');
      item.append(head);
      if (mappingName(mapping) !== mapping.id) {
        const detail = document.createElement('details');
        detail.className = 'bp-map-id';
        const title = document.createElement('summary');
        title.textContent = 'Mapping ID';
        const identifier = document.createElement('code');
        identifier.textContent = mapping.id;
        detail.append(title, identifier);
        item.append(detail);
      }
      if (mapping.fieldMappings.length) {
        const rows = document.createElement('div');
        rows.className = 'bp-map-rows';
        for (const row of mapping.fieldMappings) {
          const mapRow = document.createElement('div');
          mapRow.className = 'bp-map-row';
          const sourceEnd = document.createElement('span');
          sourceEnd.className = 'bp-map-end';
          const sourceLabel = document.createElement('span');
          sourceLabel.className = 'bp-map-label';
          sourceLabel.textContent = 'Source';
          const sourceCode = document.createElement('code');
          sourceCode.textContent = row.sourceField;
          sourceEnd.append(sourceLabel, ' ', sourceCode);
          const xf = document.createElement('span');
          xf.className = 'bp-xf';
          xf.textContent = row.transformationType;
          const targetEnd = document.createElement('span');
          targetEnd.className = 'bp-map-end';
          const targetLabel = document.createElement('span');
          targetLabel.className = 'bp-map-label';
          targetLabel.textContent = 'Target';
          const targetCode = document.createElement('code');
          targetCode.textContent = row.targetField;
          targetEnd.append(targetLabel, ' ', targetCode);
          mapRow.append(sourceEnd, xf, targetEnd);
          rows.append(mapRow);
        }
        item.append(rows);
      }
      if (mapping.status === 'active' && (typeof onSuggestMapping === 'function' || state.design?.catalog)) {
        const design = state.design;
        const bindings = design?.bindings ?? {};
        const bindingSelects = [...(scope.getElementById?.('design-bindings')?.querySelectorAll?.('select') ?? [])]
          .filter(el => el.tagName?.toUpperCase() === 'SELECT');
        const bindingSelect = objectId => bindingSelects.find(el => el.dataset?.objectId === objectId);
        const hasConfirmedBinding = objectId => Boolean(objectId && design?.bindingsConfirmed && bindings[objectId]);
        const selectMatchesConfirmed = objectId => {
          const select = bindingSelect(objectId);
          if (!select) return bindingSelects.length === 0;
          const expected = bindings[objectId] ? JSON.stringify(bindings[objectId]) : '';
          return select.value === expected;
        };
        const hasEffectiveBinding = objectId => {
          if (!objectId) return false;
          const select = bindingSelect(objectId);
          if (select) return Boolean(select.value);
          return Boolean(bindings[objectId]);
        };
        const srcOk = hasConfirmedBinding(mapping.sourceObjectId) && selectMatchesConfirmed(mapping.sourceObjectId);
        const dstOk = hasConfirmedBinding(mapping.targetObjectId) && selectMatchesConfirmed(mapping.targetObjectId);
        const missing = [];
        if (!design?.catalog) {
          missing.push('Missing catalog in Design aids');
        } else {
          if (!hasEffectiveBinding(mapping.sourceObjectId)) missing.push('Missing source catalog binding');
          if (!hasEffectiveBinding(mapping.targetObjectId)) missing.push('Missing target catalog binding');
          if (missing.length === 0 && (!srcOk || !dstOk)) missing.push('Confirm reviewed catalog bindings in Design aids');
        }
        const aidStatus = typeof getMappingAidStatus === 'function' ? getMappingAidStatus() : null;
        if (aidStatus && aidStatus.eligible === false) missing.push('Identifiers outside supported AI format');
        const prereqNote = document.createElement('p');
        prereqNote.className = 'bp-hint bp-map-prereq';
        if (missing.length) {
          prereqNote.textContent = `Prerequisites: ${missing.join('; ')}.`;
        } else if (aidStatus && aidStatus.generatorReady === false && aidStatus.reason) {
          prereqNote.textContent = `Prerequisites: Catalog bindings confirmed; ${aidStatus.reason}.`;
        } else if (aidStatus && aidStatus.consentReady === false) {
          prereqNote.textContent = 'Prerequisites: Catalog bindings confirmed; grant Mapping consent in AI consent.';
        } else {
          prereqNote.textContent = 'Catalog bindings confirmed for source and target.';
        }
        item.append(prereqNote);
        if (missing.length === 0 && srcOk && dstOk && typeof onSuggestMapping === 'function') {
          const suggestBtn = document.createElement('button');
          suggestBtn.type = 'button';
          suggestBtn.textContent = 'Suggest field pairs';
          const catalogGeneration = design?.catalogGeneration;
          const bindingsGeneration = design?.bindingsGeneration;
          const onSuggest = () => onSuggestMapping({ mappingId: mapping.id, catalogGeneration, bindingsGeneration });
          listenDynamic(suggestBtn, 'click', onSuggest);
          item.append(suggestBtn);
        }
      }
      if (onRunChecks && mapping.status === 'active') {
        const check = viewNode('button', 'Check this mapping');
        check.type = 'button';
        listenDynamic(check, 'click', () => {
          const select = scope.getElementById('mapping-select');
          select.value = mapping.id;
          if (select.value !== mapping.id) return;
          focusInput(scope.getElementById('test-mapping'));
          onRunChecks([mapping.id]);
        });
        item.append(check);
      }
      mappingList.append(item);
      mapping.fieldMappings.forEach((row, index) => { const option = document.createElement('option'); option.value = `${mapping.id}:${index}`; option.textContent = `${mappingName(mapping)}: ${row.sourceField} to ${row.targetField} (${row.transformationType})`; fieldChoice.append(option); });
    }
    const chosenField=state.pending['fieldEdit.mapping'] && state.pending['fieldEdit.index'] !== undefined ? `${state.pending['fieldEdit.mapping']}:${state.pending['fieldEdit.index']}` : previousField; if ([...fieldChoice.options].some(option => option.value === chosenField)) fieldChoice.value=chosenField;
    const [fieldId,fieldIndex]=fieldChoice.value.split(':'); const selectedRow=(state.document.technical?.mappings ?? []).find(item => item.id === fieldId)?.fieldMappings[Number(fieldIndex)];
    for (const [name,value] of [['fieldEdit.mapping',fieldId ?? ''],['fieldEdit.index',fieldIndex ?? ''],['fieldEdit.source',selectedRow?.sourceField ?? ''],['fieldEdit.target',selectedRow?.targetField ?? '']]) { const element=scope.querySelector(`[name="${name}"]`); element.value=Object.hasOwn(state.pending,name) ? state.pending[name] : value; }
    if (allowLocalDrafts) {
      renderFieldCatalog(state, 'field', scope.getElementById('field-catalog'), scope.getElementById('field-mapping').value);
      renderFieldCatalog(state, 'fieldEdit', scope.getElementById('field-edit-catalog'), fieldChoice.value);
    }
    const configChoice=scope.getElementById('config-edit-choice');const previousConfig=configChoice.value;configChoice.replaceChildren();for (const option of fieldChoice.options) configChoice.append(option.cloneNode(true));
    const desiredConfig=state.pending['configEdit.mapping'] && state.pending['configEdit.index'] !== undefined ? `${state.pending['configEdit.mapping']}:${state.pending['configEdit.index']}` : previousConfig; if ([...configChoice.options].some(option=>option.value===desiredConfig)) configChoice.value=desiredConfig;
    const [configId,configIndex]=configChoice.value.split(':');const configRow=(state.document.technical?.mappings ?? []).find(item=>item.id===configId)?.fieldMappings[Number(configIndex)];
    for (const [name,value] of [['configEdit.mapping',configId ?? ''],['configEdit.index',configIndex ?? ''],['configEdit.mode',configRow?.transformationType ?? 'direct'],['configEdit.expression',configRow?.transformationConfig?.expression ?? ''],['configEdit.parts',(configRow?.transformationConfig?.fields ?? []).join('\n')],['configEdit.separator',configRow?.transformationConfig?.separator ?? ''],['configEdit.lookup','']]) {const element=scope.querySelector(`[name="${name}"]`); element.value=Object.hasOwn(state.pending,name) ? state.pending[name] : value;}
    transformationFields('field', scope.querySelector('[name="field.type"]')?.value);
    transformationFields('configEdit', scope.querySelector('[name="configEdit.mode"]')?.value);
    const goldenChoice=scope.getElementById('golden-rename-choice');const previousGolden=goldenChoice.value;goldenChoice.replaceChildren();for (const mapping of state.document.technical?.mappings ?? []) mapping.goldenCases.forEach((item,index)=>{const option=document.createElement('option');option.value=`${mapping.id}:${index}`;option.textContent=`${mappingName(mapping)}: ${item.name}`;goldenChoice.append(option);});
    const desiredGolden=state.pending['goldenRename.mapping'] && state.pending['goldenRename.index'] !== undefined ? `${state.pending['goldenRename.mapping']}:${state.pending['goldenRename.index']}` : previousGolden;if([...goldenChoice.options].some(option=>option.value===desiredGolden)) goldenChoice.value=desiredGolden;
    const [goldenId,goldenIndex]=goldenChoice.value.split(':');const selectedGolden=(state.document.technical?.mappings ?? []).find(item=>item.id===goldenId)?.goldenCases[Number(goldenIndex)];for(const [name,value] of [['goldenRename.mapping',goldenId ?? ''],['goldenRename.index',goldenIndex ?? ''],['goldenRename.name',selectedGolden?.name ?? '']]) {const element=scope.querySelector(`[name="${name}"]`);element.value=Object.hasOwn(state.pending,name)?state.pending[name]:value;}
    const valueChoice=scope.getElementById('golden-value-choice');const previousValue=valueChoice.value;valueChoice.replaceChildren();for (const option of goldenChoice.options) valueChoice.append(option.cloneNode(true));const desiredValue=state.pending['goldenValue.mapping'] && state.pending['goldenValue.index'] !== undefined ? `${state.pending['goldenValue.mapping']}:${state.pending['goldenValue.index']}` : previousValue;if([...valueChoice.options].some(option=>option.value===desiredValue)) valueChoice.value=desiredValue;
    for (const [section,selectId,records] of [['editInclusion','disposition-inclusion',state.document.scope?.inclusions ?? []],['editTolerance','tolerance-criterion',state.document.delivery?.acceptanceCriteria ?? []]]) {const select=scope.getElementById(selectId);const previous=select.value;select.replaceChildren();for(const record of records) {const option=document.createElement('option');option.value=record.id;option.textContent=`${record.statement} (${displayIdentifier(record.status)})`;select.append(option);}const chosen=state.pending[`${section}.id`] ?? previous;if ([...select.options].some(option=>option.value===chosen)) select.value=chosen;const record=records.find(item=>item.id===select.value);const fields=section === 'editInclusion' ? {'id':select.value,'kind':record?.disposition?.kind ?? 'linked','owner':record?.disposition?.ownerRole ?? '','condition':record?.disposition?.condition ?? ''} : {'id':select.value,'required':record?.tolerance?.required ? 'yes' : 'no','value':record?.tolerance?.value ?? ''};for(const [key,value] of Object.entries(fields)) {const name=`${section}.${key}`;scope.querySelector(`[name="${name}"]`).value=Object.hasOwn(state.pending,name) ? state.pending[name] : value;}}
    const riskDetail=scope.getElementById('risk-detail-select');const oldRisk=riskDetail.value;riskDetail.replaceChildren();for(const record of state.document.scope?.risks ?? []) {const option=document.createElement('option');option.value=record.id;option.textContent=`${record.statement} (${displayIdentifier(record.status)})`;riskDetail.append(option);}const chosenRisk=state.pending['riskDetail.id'] ?? oldRisk;if([...riskDetail.options].some(option=>option.value===chosenRisk))riskDetail.value=chosenRisk;const selectedRisk=(state.document.scope?.risks ?? []).find(record=>record.id===riskDetail.value);for(const [name,value] of [['riskDetail.id',riskDetail.value],['riskDetail.severity',selectedRisk?.severity ?? 'low'],['riskDetail.mitigation',selectedRisk?.mitigation ?? '']])scope.querySelector(`[name="${name}"]`).value=Object.hasOwn(state.pending,name)?state.pending[name]:value;
    const ownerSelect=scope.getElementById('override-add-owner');const oldOwner=ownerSelect.value;ownerSelect.replaceChildren();const activeSystems=(state.document.technical?.systems ?? []).filter(system=>system.status === 'active');const activeIds=new Set(activeSystems.map(system=>system.id));const aliasCounts=new Map();for(const system of activeSystems) {const alias=system.legacy?.alias ?? system.id;aliasCounts.set(alias,(aliasCounts.get(alias) ?? 0)+1);}for(const system of activeSystems) {const option=document.createElement('option');option.value=system.legacy?.alias ?? system.id;option.disabled=aliasCounts.get(option.value) !== 1;option.textContent=system.vendor + (option.disabled ? ' (ambiguous)' : '');ownerSelect.append(option);}const chosenOwner=state.pending['overrideAdd.owner'] ?? oldOwner;if([...ownerSelect.options].some(option=>option.value===chosenOwner))ownerSelect.value=chosenOwner;
    const consumerList=scope.getElementById('ownership-consumer-list');const overrideList=scope.getElementById('ownership-override-list');const consumerRemove=scope.getElementById('consumer-remove-choice');const overrideRemove=scope.getElementById('override-remove-choice');const oldConsumer=consumerRemove.value;const oldOverride=overrideRemove.value;consumerList.replaceChildren();overrideList.replaceChildren();consumerRemove.replaceChildren();overrideRemove.replaceChildren();
    for(const record of state.document.technical?.ownership ?? []) {const item=document.createElement('li');const original=record.legacy?.refs?.consumers;const described=Array.isArray(original) ? original.map((alias,index)=>{const bound=record.legacy?.originalConsumerIds?.[index];const state=aliasCounts.get(alias) > 1 ? 'ambiguous' : bound === null ? 'unresolved' : bound && !activeIds.has(bound) ? 'bound system not active' : bound ? `bound to ${bound}` : 'resolution unavailable';return `${JSON.stringify(alias)} (${state})`;}).join(', ') : original === undefined ? '(none)' : `${JSON.stringify(original)} (invalid alias list)`;item.textContent=`${record.id}: selected system IDs ${record.consumerSystemIds.join(', ') || '(none)'}; original consumer aliases ${described}${record.legacy?.consumerSelectionEdited ? ' (projection uses selected systems)' : ''}`;consumerList.append(item);record.consumerSystemIds.forEach((id,index)=>{const option=document.createElement('option');option.value=`${record.id}:${index}`;option.textContent=`${describe('ownership',record.id)}: consumer ${systemName(id)} (entry ${index+1})`;consumerRemove.append(option);});record.fieldOverrides.forEach((entry,index)=>{const item=document.createElement('li');item.textContent=`${record.id}: ${entry.field} owned by ${entry.owner}`;overrideList.append(item);const option=document.createElement('option');option.value=`${record.id}:${index}`;option.textContent=`${describe('ownership',record.id)}: ${entry.field} owned by ${activeIds.has(entry.owner) ? systemName(entry.owner) : entry.owner} (entry ${index+1})`;overrideRemove.append(option);});}
    for(const [select,section,previous] of [[consumerRemove,'consumerRemove',oldConsumer],[overrideRemove,'overrideRemove',oldOverride]]) {const chosen=state.pending[`${section}.ownership`] && state.pending[`${section}.index`] !== undefined ? `${state.pending[`${section}.ownership`]}:${state.pending[`${section}.index`]}` : previous;if([...select.options].some(option=>option.value===chosen))select.value=chosen;}
    const sharing = scope.getElementById('sharing-record'); const oldSharing = sharing.value; sharing.replaceChildren();
    for (const [type,records,label] of [['requirement',state.document.scope?.requirements ?? [],'statement'],['deliverable',state.document.delivery?.deliverables ?? [],'title'],['outcome',state.document.scope?.outcomes ?? [],'statement'],['inclusion',state.document.scope?.inclusions ?? [],'statement'],['exclusion',state.document.scope?.exclusions ?? [],'statement'],['acceptance_criterion',state.document.delivery?.acceptanceCriteria ?? [],'statement'],['milestone',state.document.delivery?.milestones ?? [],'title']]) for (const record of records) { const option=document.createElement('option'); option.value=`${type}:${record.id}`; option.dataset.type=type; option.dataset.id=record.id; option.textContent=`${displayIdentifier(type)}: ${record[label]} (${sharingLabel(record)})`; sharing.append(option); }
    const chosenSharing = state.pending['sharing.type'] && state.pending['sharing.id'] ? `${state.pending['sharing.type']}:${state.pending['sharing.id']}` : oldSharing; if ([...sharing.options].some(option => option.value === chosenSharing)) sharing.value = chosenSharing;
    const retireSelect=scope.getElementById('retire-scope-select');const oldRetire=retireSelect.value;retireSelect.replaceChildren();for (const [type,records] of [['option',state.document.scope?.options ?? []],['constraint',state.document.scope?.constraints ?? []],['dependency',state.document.scope?.dependencies ?? []],['risk',state.document.scope?.risks ?? []],['outcome',state.document.scope?.outcomes ?? []],['inclusion',state.document.scope?.inclusions ?? []],['exclusion',state.document.scope?.exclusions ?? []],['acceptance_criterion',state.document.delivery?.acceptanceCriteria ?? []]]) for (const record of records.filter(item=>item.status === 'active')) {const option=document.createElement('option');option.value=`${type}:${record.id}`;option.dataset.type=type;option.dataset.id=record.id;option.textContent=`${displayIdentifier(type)}: ${record.statement}`;retireSelect.append(option);}const chosenRetire=state.pending['retireScope.type'] && state.pending['retireScope.id'] ? `${state.pending['retireScope.type']}:${state.pending['retireScope.id']}` : oldRetire;if ([...retireSelect.options].some(option=>option.value===chosenRetire)) retireSelect.value=chosenRetire;
    const conditionSelect = scope.getElementById('condition-select'); const revokeSelect = scope.getElementById('revoke-select');
    const oldCondition = conditionSelect.value; const oldRevoke = revokeSelect.value; conditionSelect.replaceChildren(); revokeSelect.replaceChildren();
    const acceptanceList = scope.getElementById('acceptance-list'); acceptanceList.replaceChildren();
    for (const acceptance of state.document.history?.acceptances ?? []) {
      const item = document.createElement('li'); item.textContent = `${acceptance.id}: ${displayIdentifier(acceptance.disposition)}${acceptance.revokedAt ? ` (revoked)${acceptance.revokedReason ? `: ${acceptance.revokedReason}` : ''}` : ''}${acceptanceLabel ? ` - ${acceptanceLabel}` : ''}`; acceptanceList.append(item);
      if (!acceptance.revokedAt) {const option = document.createElement('option'); option.value = acceptance.id; option.textContent = `${acceptanceName(acceptance)}: ${displayIdentifier(acceptance.disposition)}`; revokeSelect.append(option);}
      for (const condition of acceptance.conditions) { const entry = document.createElement('option'); entry.value = `${acceptance.id}:${condition.id}`; entry.dataset.acceptance = acceptance.id; entry.dataset.condition = condition.id; entry.textContent = `${acceptanceName(acceptance)}: ${condition.statement}${condition.disposition ? ' (dispositioned)' : ''}`; conditionSelect.append(entry); }
    }
    const pendingCondition = state.pending['condition.acceptance'] && state.pending['condition.id'] ? `${state.pending['condition.acceptance']}:${state.pending['condition.id']}` : oldCondition;
    for (const [select,chosen] of [[conditionSelect,pendingCondition],[revokeSelect,state.pending['revoke.acceptance'] ?? oldRevoke]]) if ([...select.options].some(option => option.value === chosen)) select.value = chosen;
    const mappingSelect = scope.getElementById('mapping-select'); const oldMapping = mappingSelect.value; mappingSelect.replaceChildren();
    for (const mapping of state.document.technical?.mappings ?? []) { const option = document.createElement('option'); option.value = mapping.id; option.textContent = `${mappingName(mapping)} (${displayIdentifier(mapping.testsApplicability)})`; mappingSelect.append(option); }
    if ([...mappingSelect.options].some(option => option.value === oldMapping)) mappingSelect.value = oldMapping;
    scope.getElementById('test-mapping').disabled = !mappingSelect.value;
    if (onRunChecks) {
      const ids = (state.document.technical?.mappings ?? []).filter(mapping => mapping.status === 'active').map(mapping => mapping.id);
      const all = scope.getElementById('test-all-mappings');
      scope.getElementById('checks-batch').hidden = false;
      scope.getElementById('check-scope').textContent = ids.length > 2000 ? 'More than 2,000 active mappings. Run each separately.' :
        ids.length ? ids.length + (ids.length === 1 ? ' active mapping' : ' active mappings') + ' and the contract · synthetic examples only' : 'Add an active mapping to run checks.';
      all.disabled = !ids.length || ids.length > 2000;
      listenDynamic(all, 'click', () => onRunChecks(ids));
    }
    const evidence = scope.getElementById('mapping-evidence'); evidence.replaceChildren();
    function addResult(label, result, extra = '') {
      const item = viewNode('li');
      item.dataset.passed = String(result.ok);
      item.append(viewNode('span', label + ': '), viewNode('strong', (result.ok ? 'passed' : 'failed') + extra));
      evidence.append(item);
      return item;
    }
    const explainedChecks = explainMappingChecks(state.document, state.technicalChecks, state.contractValidation);
    for (const [id, result] of Object.entries(state.technicalChecks ?? {})) {
      const item = addResult(mappingName({ id }), result, ' (' + result.goldenPassed + '/' + result.goldenTotal + ' examples)');
      const entry = explainedChecks.mappings.find(m => m.mappingId === id);
      if (entry && entry.failures.length) {
        const host = document.createElement('div');
        host.className = 'bp-mapping-diagnostics';
        renderMappingFailureCards(host, entry, {
          onInspectField: (mappingId, fieldIndex, fieldName) => inspectMappingField(mappingId, fieldIndex, fieldName),
          onInspectExample: (mappingId, exampleIndex) => inspectMappingExample(mappingId, exampleIndex),
        });
        item.append(host);
      }
    }
    if (state.contractValidation) addResult('Contract', state.contractValidation);
    if (explainedChecks.missingEvidence.length) {
      const missingItem = viewNode('li');
      missingItem.className = 'bp-mapping-missing';
      missingItem.dataset.passed = 'missing';
      for (const note of explainedChecks.missingEvidence) {
        const p = document.createElement('p');
        p.textContent = note.whatWasChecked;
        missingItem.append(p);
      }
      evidence.append(missingItem);
    }
    for (const select of [scope.getElementById('acceptance-baseline')]) {
      const previous = select.value; select.replaceChildren();
      for (const [index, baseline] of (state.document.history?.baselines ?? []).entries()) {
        const option = document.createElement('option');
        option.value = baseline.id;
        option.textContent = formatBaselineLabel(baseline, index, state.document.history.baselines.length, state.document);
        select.append(option);
      }
      const chosen = select.id === 'acceptance-baseline' ? state.pending['acceptance.baselineId'] ?? previous : previous; if ([...select.options].some(option => option.value === chosen)) select.value = chosen;
    }
    const supersedes = scope.getElementById('acceptance-supersedes');
    if (supersedes) {
      const previous = state.pending['acceptance.supersedes'] ?? supersedes.value;
      supersedes.replaceChildren(new window.Option('New acceptance', ''));
      const baselineId = scope.getElementById('acceptance-baseline').value;
      for (const acceptance of state.document.history?.acceptances ?? []) if (!acceptance.supersededById && acceptance.baselineId === baselineId) supersedes.append(new window.Option(`${acceptanceName(acceptance)}: ${displayIdentifier(acceptance.disposition)}`, acceptance.id));
      if ([...supersedes.options].some(option => option.value === previous)) supersedes.value = previous;
    }
    for (const element of acceptanceForm.elements) if (element.name && !['acceptance.baselineId', 'acceptance.supersedes'].includes(element.name) && element.type !== 'file') element.value = state.pending[element.name] ?? '';
    rememberAcceptanceTarget();
    if (activeRowEdit) {
      const activeRec = findRowRecord(state.document, activeRowEdit.kind, activeRowEdit.id);
      if (activeRowEdit.engagementId !== (state.document.engagementId ?? null) || !activeRec || activeRec.status === 'retired' || activeRec.state === 'done') {
        activeRowEdit = null;
      }
    }
    for (const [id,records,describe] of [['scope-risk-list',[...(state.document.scope?.options ?? []).map(record=>({...record,displayKind:'option'})),...(state.document.scope?.constraints ?? []).map(record=>({...record,displayKind:'constraint'})),...(state.document.scope?.dependencies ?? []).map(record=>({...record,displayKind:'dependency'})),...(state.document.scope?.risks ?? []).map(record=>({...record,displayKind:'risk'}))],record => `${record.displayKind}: ${record.statement} (${displayIdentifier(record.status)}${record.displayKind === 'risk' ? `; ${record.severity}${record.mitigation ? `; mitigation: ${record.mitigation}` : ''}${record.disposition ? `; decision: ${record.disposition}` : ''}` : ''})`],['followup-list',state.document.discovery?.followUps ?? [],record => `${record.text} (${displayIdentifier(record.ownerRole)}; ${displayIdentifier(record.state)}${record.condition ? `; ${record.condition}` : ''})`],['scope-detail-list',[...(state.document.scope?.outcomes ?? []).map(record=>({...record,displayKind:'outcome'})),...(state.document.scope?.inclusions ?? []).map(record=>({...record,displayKind:'inclusion'})),...(state.document.scope?.exclusions ?? []).map(record=>({...record,displayKind:'exclusion'}))],record => `${record.displayKind}: ${record.statement} (${displayIdentifier(record.status)}${record.displayKind === 'inclusion' ? `; ${displayIdentifier(record.disposition.kind)}${record.disposition.kind === 'unresolved' ? `; ${displayIdentifier(record.disposition.ownerRole)}; ${record.disposition.condition}` : ''}` : ''})`],['criterion-list',state.document.delivery?.acceptanceCriteria ?? [],record => `${record.statement} (tolerance ${record.tolerance.required ? record.tolerance.value ?? 'required, not supplied' : 'not required'})`],['evidence-list',state.document.evidence ?? [],record => `${record.statement} (${record.label}${record.sourceRef ? `; ${record.sourceRef}` : ''})`],['change-list',state.document.delivery?.changeRequests ?? [],record => `${record.statement} (${displayIdentifier(record.state)}${record.disposition ? `; ${record.disposition}` : ''})`],['import-findings-list',(state.document.attachments ?? []).filter(record=>record.findings?.length),record => `${record.id}: ${record.findings.length} findings${(state.document.technical?.importDispositions ?? []).some(item=>item.attachmentId === record.id && item.statement?.trim()) ? ' (disposition recorded)' : ' (not dispositioned)'}: ${record.findings.join('; ')}`],['object-list',state.document.technical?.objects ?? [],record => `${record.apiObject ?? '(unnamed)'} (${displayIdentifier(record.status)})`],['transport-list',state.document.technical?.transports ?? [],record => `${record.fromSystemId ?? '?'} to ${record.toSystemId ?? '?'} (${displayIdentifier(record.owner ?? 'unknown')})`],['ownership-list',state.document.technical?.ownership ?? [],record => `${record.objectId ?? '?'} owned by ${record.ownerSystemId ?? '?'} (${displayIdentifier(record.conflictPolicy ?? 'unknown')})`],['contradiction-list',state.document.discovery?.contradictions ?? [],record => { const label = resolveRecordLabel(state.document, { type: 'contradiction', id: record.id }); return `${label || record.id}: ${displayIdentifier(record.state)} (${record.responseIds.length} responses)`; }],['unknown-list',state.document.scope?.unknowns ?? [],record => `${record.statement} (${record.critical ? 'critical' : 'not critical'}, ${record.resolution ? 'resolution recorded; check readiness' : 'unresolved'})`],['decision-list',state.document.decisions ?? [],record => `${record.statement} (${displayIdentifier(record.responsibleRole)})`],['assumption-list',state.document.scope?.assumptions ?? [],record => `${record.statement} (${displayIdentifier(record.ownerRole)}, ${record.reviewable ? 'reviewable' : 'not reviewable'})`],['milestone-list',state.document.delivery?.milestones ?? [],record => `${record.title}${record.target ? ` (${record.target})` : ''}`]]) { const list = scope.getElementById(id); list.replaceChildren(); for (const record of records) { const item = recordRow(record, record.displayKind); item.textContent = describe(record); if (id === 'scope-risk-list' && record.displayKind === 'risk') attachRowEdit(item, 'risk', record); else if (id === 'followup-list') attachRowEdit(item, 'follow_up', record); list.append(item); } }
    const requirements = scope.getElementById('requirements-list'); requirements.replaceChildren();
    const evidenceList=scope.getElementById('evidence-list');
    for (const [index,record] of (state.document.evidence ?? []).entries()) {
      const item=evidenceList.children[index];
      item.append(document.createTextNode([record.observedAt,record.environment,record.limitations].filter(Boolean).map(value=>`; ${value}`).join('')));
      const remove=document.createElement('button'); remove.type='button'; remove.textContent='Remove';
      listenDynamic(remove,'click',async()=>{if(!window.confirm('Remove this evidence record?'))return;const result=await runTrackedMutation(()=>adapter.removeEvidence(record.id)); if (!mounted) return;status.textContent=result.ok?formatSuccessMessage('Evidence removed. The engagement is unsaved.'):result.error==='evidence_referenced'?'Evidence cannot be removed because it has live references.':'Evidence was not removed.';renderAuthoring();});item.append(' ',remove);
    }
    const intentions=scope.getElementById('intention-list');intentions.replaceChildren();
    for(const record of state.document.capabilities ?? []) {const item=recordRow(record);item.textContent=`${record.capability}: ${record.rationale} (${displayIdentifier(record.status)}) `;const remove=document.createElement('button');remove.type='button';remove.textContent='Remove';listenDynamic(remove,'click',async()=>{if(!window.confirm('Remove this capability intention?'))return;const result=await runTrackedMutation(()=>adapter.removeIntention(record.id)); if (!mounted) return;status.textContent=result.ok?formatSuccessMessage('Intention removed. The engagement is unsaved.'):'Intention was not removed.';renderAuthoring();});item.append(remove);intentions.append(item);}
    for(const disposition of state.document.technical?.importDispositions ?? []) {const item=document.createElement('li');item.textContent=`Disposition for ${disposition.attachmentId}: ${disposition.statement}`;scope.getElementById('import-findings-list').append(item);}
    for(const [index,record] of (state.document.decisions ?? []).entries()) if(record.supersededById) scope.getElementById('decision-list').children[index].append(document.createTextNode(`; superseded by ${record.supersededById}. Existing links remain on this decision and must be relinked explicitly.`));
    const requirementRows = state.document.scope?.requirements ?? [];
    if (!requirementRows.length) {
      const emptyRow = document.createElement('tr');
      const emptyCell = document.createElement('td');
      emptyCell.setAttribute('colspan', '4');
      emptyCell.textContent = 'No requirements yet';
      emptyRow.append(emptyCell);
      requirements.append(emptyRow);
    } else {
      for (const requirement of requirementRows) {
        const row = recordRow(requirement, undefined, 'tr');
        for (const [idx, value] of [requirement.statement, requirement.kind, displayIdentifier(requirement.status), sharingLabel(requirement)].entries()) {
          const cell = document.createElement('td');
          cell.textContent = value;
          if (idx === 0) attachRowEdit(cell, 'requirement', requirement);
          row.append(cell);
        }
        requirements.append(row);
      }
    }
    renderDiscovery(state);
    const systems = scope.getElementById('system-list'); systems.replaceChildren();
    for (const system of state.document.technical?.systems ?? []) { const item = recordRow(system); item.textContent = `${system.vendor ?? '(vendor not set)'} (${displayIdentifier(system.status)})`; systems.append(item); }
    const deliverables = scope.getElementById('deliverables-list'); deliverables.replaceChildren();
    for (const deliverable of state.document.delivery?.deliverables ?? []) {
      const item = recordRow(deliverable);
      const labels = [displayIdentifier(deliverable.responsibleRole), displayIdentifier(deliverable.status), sharingLabel(deliverable)];
      item.textContent = `${deliverable.title} (${labels.join(', ')})`;
      attachRowEdit(item, 'deliverable', deliverable);
      deliverables.append(item);
    }
    const links = scope.getElementById('trace-list'); links.replaceChildren();
    for (const link of state.document.links ?? []) { const item = document.createElement('li'); item.textContent = `${link.kind}: ${link.from.type} ${link.from.id} \u2192 ${link.to.type} ${link.to.id}`; links.append(item); }
    const traceBody = scope.getElementById('requirement-trace-body');
    if (traceBody) {
      traceBody.replaceChildren();
      const traceRows = buildRequirementTraceRows(state.document, state.readiness, state.technicalChecks);
      if (!traceRows.length) {
        const empty = document.createElement('tr');
        const td = document.createElement('td');
        td.setAttribute('colspan', '4');
        td.textContent = 'No requirements to trace yet. Add a requirement in Scope first.';
        empty.append(td);
        traceBody.append(empty);
      } else {
        const jumpToRepair = (reqSelectId, targetSelectId, reqId) => {
          const reqSel = scope.getElementById(reqSelectId);
          const targetSel = scope.getElementById(targetSelectId);
          if (reqSel && [...(reqSel.options ?? [])].some(o => o.value === reqId)) {
            reqSel.value = reqId;
            if (reqSel.name) adapter.setPending(reqSel.name, reqId);
          }
          const dest = targetSel && !targetSel.disabled ? targetSel : reqSel;
          if (dest) {
            sectionPages?.reveal?.(dest);
            sectionPages?.scrollClear?.(dest, { focus: true, includeHeading: true });
          }
        };
        const renderedTrs = [];
        for (const trace of traceRows) {
          const tr = document.createElement('tr');
          tr.tabIndex = 0;
          tr.dataset.traceReq = trace.id;
          // 1. Source answer
          const tdSource = document.createElement('td');
          tdSource.dataset.label = 'Source answer';
          if (trace.sources.length) {
            for (const src of trace.sources) {
              const p = viewNode('p', src.label, 'bp-trace-item');
              tdSource.append(p);
            }
          } else {
            tdSource.append(viewNode('span', 'No source answer linked', 'bp-trace-missing'));
            if (!trace.retired) {
              const btn = viewNode('button', 'Link source answer', 'bp-trace-repair');
              btn.type = 'button';
              listenDynamic(btn, 'click', () => jumpToRepair('derived-requirement', 'derived-response', trace.id));
              tdSource.append(' ', btn);
            }
          }
          // 2. Requirement
          const tdReq = document.createElement('td');
          tdReq.dataset.label = 'Requirement';
          tdReq.append(viewNode('strong', trace.statement, 'bp-trace-req-text'));
          tdReq.append(viewNode('span', `${trace.kind} · ${trace.status} · ${trace.sharing}`, 'bp-trace-meta'));
          for (const note of trace.findings) tdReq.append(viewNode('span', note, 'bp-trace-finding'));
          // 3. Deliverable
          const tdDel = document.createElement('td');
          tdDel.dataset.label = 'Deliverable';
          if (trace.deliverables.length) {
            for (const del of trace.deliverables) tdDel.append(viewNode('p', del.label, 'bp-trace-item'));
          } else {
            tdDel.append(viewNode('span', 'No deliverable linked', 'bp-trace-missing'));
            if (!trace.retired) {
              const btn = viewNode('button', 'Link deliverable', 'bp-trace-repair');
              btn.type = 'button';
              listenDynamic(btn, 'click', () => jumpToRepair('trace-requirement', 'trace-deliverable', trace.id));
              tdDel.append(' ', btn);
            }
          }
          // 4. Test / mapping (+ evidence)
          const tdTest = document.createElement('td');
          tdTest.dataset.label = 'Test / mapping';
          if (trace.tests.length || trace.evidences.length) {
            for (const t of trace.tests) tdTest.append(viewNode('p', t.label, 'bp-trace-item'));
            for (const ev of trace.evidences) tdTest.append(viewNode('p', `Evidence: ${ev.label}`, 'bp-trace-item'));
          }
          if (!trace.tests.length) {
            tdTest.append(viewNode('span', 'No test mapping linked', 'bp-trace-missing'));
            if (!trace.retired) {
              const btn = viewNode('button', 'Link test mapping', 'bp-trace-repair');
              btn.type = 'button';
              listenDynamic(btn, 'click', () => jumpToRepair('testtrace-requirement', 'testtrace-mapping', trace.id));
              tdTest.append(' ', btn);
            }
          }
          tr.append(tdSource, tdReq, tdDel, tdTest);
          renderedTrs.push(tr);
          traceBody.append(tr);
        }
        renderedTrs.forEach((tr, idx) => {
          listenDynamic(tr, 'keydown', event => {
            if (event.target !== tr) return;
            if (event.key === 'ArrowDown' && renderedTrs[idx + 1]) {
              event.preventDefault();
              renderedTrs[idx + 1].focus();
            } else if (event.key === 'ArrowUp' && renderedTrs[idx - 1]) {
              event.preventDefault();
              renderedTrs[idx - 1].focus();
            }
          });
        });
      }
    }
    linkRankerPanel.render();
    }
    if (contextForm) {
    if (scope.getElementById('response-now')) listen(scope.getElementById('response-now'), 'click', recordCurrentTime);
  listen(scope.getElementById('add-bank-question'),'click',async()=>{const entry=questionBank.find(question=>question.path===scope.getElementById('question-bank').value);const result=await runTrackedMutation(()=>adapter.addBankQuestion(entry)); if (!mounted) return;status.textContent=result.ok?formatSuccessMessage('Question added; responses remain unchanged. The engagement is unsaved.'):result.duplicate?'That question already exists, including retained history.':'Question was not added.';renderAuthoring();});
  listen(scope.getElementById('edit-evidence-select'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['editEvidence.id'];if(previous && previous!==event.target.value && Object.keys(state.pending).some(key=>key.startsWith('editEvidence.') && key!=='editEvidence.id')) {event.target.value=previous;status.textContent='Apply or discard the pending evidence edit before choosing another record.';return;}renderAuthoring();});
  listen(contextForm,'input', event => runPendingInput(() => { if (event.target.name) adapter.setPending(event.target.name,event.target.value); }));
  listen(scope.getElementById('condition-select'),'change', event => {
    const selected = event.target.selectedOptions[0];
    if (selected) { adapter.setPending('condition.acceptance',selected.dataset.acceptance); adapter.setPending('condition.id',selected.dataset.condition); }
  });
  listen(scope.getElementById('sharing-record'),'change', event => { const state=adapter.snapshot();const previous=state.pending['sharing.type'] && state.pending['sharing.id'] ? `${state.pending['sharing.type']}:${state.pending['sharing.id']}` : '';if(previous && previous !== event.target.value && Object.hasOwn(state.pending,'sharing.value') && !window.confirm('Apply the pending sharing choice to a different record?')) {event.target.value=previous;return;}const selected=event.target.selectedOptions[0]; if (selected) { adapter.setPending('sharing.type',selected.dataset.type); adapter.setPending('sharing.id',selected.dataset.id); } });
  listen(scope.getElementById('requirement-edit-select'),'change', event => {
    const state = adapter.snapshot(); const previous = state.pending['requirement.id']; const selected = event.target.value;
    const prevRecord = (state.document.scope?.requirements ?? []).find(item => item.id === previous);
    const hasModifiedStatement = Object.hasOwn(state.pending,'requirement.statement') && state.pending['requirement.statement'] !== (prevRecord?.statement ?? '');
    if (hasModifiedStatement && previous && previous !== selected && !window.confirm('Discard the pending requirement statement and select another requirement?')) { event.target.value = previous; return; }
    const record = (state.document.scope?.requirements ?? []).find(item => item.id === selected); if (!record) return;
    adapter.setPending('requirement.id',selected); adapter.setPending('requirement.statement',record.statement);
    scope.querySelector('[name="requirement.statement"]').value = record.statement;
  });
  listen(scope.getElementById('assumption-edit-select'),'change', event => {
    const state=adapter.snapshot(); const previous=state.pending['assumptionEdit.id']; const selected=event.target.value;
    if (Object.keys(state.pending).some(key => key.startsWith('assumptionEdit.') && key !== 'assumptionEdit.id') && previous && previous !== selected && !window.confirm('Discard the pending assumption edits and select another assumption?')) { event.target.value=previous; return; }
    const record=(state.document.scope?.assumptions ?? []).find(item => item.id === selected); if (!record) return;
    adapter.setPending('assumptionEdit.id',selected); adapter.setPending('assumptionEdit.statement',record.statement); scope.querySelector('[name="assumptionEdit.statement"]').value=record.statement;
    for (const field of ['ownerRole','condition','reviewable']) { const name = `assumptionEdit.${field}`; const value = field === 'reviewable' ? (record.reviewable ? 'yes' : 'no') : record[field]; adapter.setPending(name, value ?? ''); const element = scope.querySelector(`[name="${name}"]`); if (element) element.value = value ?? ''; }
  });
  for (const [section, [id, group, collection, fields]] of Object.entries(detailEditors)) {
    const select = scope.getElementById(id); if (!select) continue;
    listen(select, 'change', event => {
      const snapshot = adapter.snapshot();
      const pending = snapshot.pending; const previous = pending[`${section}.id`];
      if (previous && previous !== event.target.value && hasModifiedDetailEditor(section, pending, snapshot.document, previous)) { event.target.value = previous; status.textContent = 'Apply or explicitly discard the pending edit before selecting another record.'; return; }
      if (previous) {
        adapter.setPending(`${section}.id`, event.target.value);
        const nextRecord = (snapshot.document?.[group]?.[collection] ?? []).find(item => item.id === event.target.value);
        for (const field of fields) {
          if (Object.hasOwn(pending, `${section}.${field}`)) {
            adapter.setPending(`${section}.${field}`, detailFieldDefault(nextRecord, field));
          }
        }
      }
      renderAuthoring();
    });
  }
  const technicalSection = scope.querySelector('[name="technicalApplicability.section"]');
  if (technicalSection) listen(technicalSection, 'change', () => { applicabilityPreset = null; renderAuthoring(); });
  listen(scope.getElementById('acceptance-baseline'), 'change', renderAuthoring);
  listen(scope.getElementById('retire-requirement-select'),'change', event => {
    const state=adapter.snapshot(); const previous=state.pending['retireRequirement.id'];
    if (state.pending['retireRequirement.reason'] && previous && previous !== event.target.value && !window.confirm('Apply this pending retirement reason to a different requirement?')) { event.target.value=previous; return; }
    adapter.setPending('retireRequirement.id',event.target.value);
  });
  for (const [type,collection,field] of [['option','scope.options','statement'],['constraint','scope.constraints','statement'],['dependency','scope.dependencies','statement'],['risk','scope.risks','statement'],['outcome','scope.outcomes','statement'],['inclusion','scope.inclusions','statement'],['exclusion','scope.exclusions','statement'],['criterion','delivery.acceptanceCriteria','statement'],['response','discovery.responses','text'],['system','technical.systems','vendor'],['deliverable','delivery.deliverables','title'],['milestone','delivery.milestones','title']]) {
    listen(scope.getElementById(`edit-${type}-select`),'change', event => {
      const state=adapter.snapshot(); const section=`edit.${type}`; const previous=state.pending[`${section}.id`]; const selected=event.target.value;
      const [group,key]=collection.split('.'); const prevRecord=(state.document[group]?.[key] ?? []).find(item => item.id === previous);
      const hasModifiedValue = Object.hasOwn(state.pending,`${section}.value`) && state.pending[`${section}.value`] !== (prevRecord?.[field] ?? '');
      if (hasModifiedValue && previous && previous !== selected && !window.confirm('Discard the pending edit and select another record?')) { event.target.value=previous; return; }
      const record=(state.document[group]?.[key] ?? []).find(item => item.id === selected); if (!record) return;
      adapter.setPending(`${section}.id`,selected); adapter.setPending(`${section}.value`,record[field] ?? ''); scope.querySelector(`[name="${section}.value"]`).value=record[field] ?? '';
    });
  }
  listen(scope.getElementById('supersede-decision'),'change', event => { const state=adapter.snapshot(); const previous=state.pending['supersede.id']; if (previous && previous !== event.target.value && ['supersede.statement','supersede.rationale','supersede.role','supersede.value'].some(key => state.pending[key]) && !window.confirm('Apply the pending replacement decision to a different decision?')) { event.target.value=previous; return; } adapter.setPending('supersede.id',event.target.value); });
  if (allowLocalDrafts) listen(scope.getElementById('field-mapping'), 'change', () => renderAuthoring());
  listen(scope.getElementById('field-edit-choice'),'change', event => { const state=adapter.snapshot(); const previous=state.pending['fieldEdit.mapping'] && state.pending['fieldEdit.index'] !== undefined ? `${state.pending['fieldEdit.mapping']}:${state.pending['fieldEdit.index']}` : ''; if (previous && previous !== event.target.value && (Object.hasOwn(state.pending,'fieldEdit.source') || Object.hasOwn(state.pending,'fieldEdit.target'))) { event.target.value=previous; status.textContent='Apply or explicitly discard the pending field edit before choosing another row.'; return; } renderAuthoring(); });
  listen(scope.getElementById('config-edit-choice'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['configEdit.mapping'] && state.pending['configEdit.index'] !== undefined ? `${state.pending['configEdit.mapping']}:${state.pending['configEdit.index']}` : '';if(previous && previous !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith('configEdit.') && !['configEdit.mapping','configEdit.index'].includes(key))) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending configuration edit before choosing another row.';return;}renderAuthoring();});
  listen(scope.getElementById('golden-value-choice'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['goldenValue.mapping'] && state.pending['goldenValue.index'] !== undefined ? `${state.pending['goldenValue.mapping']}:${state.pending['goldenValue.index']}` : '';if(previous && previous !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith('goldenValue.') && !['goldenValue.mapping','goldenValue.index'].includes(key))) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending example field edit before choosing another.';return;}renderAuthoring();});
  listen(scope.getElementById('golden-rename-choice'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['goldenRename.mapping'] && state.pending['goldenRename.index'] !== undefined ? `${state.pending['goldenRename.mapping']}:${state.pending['goldenRename.index']}` : '';if(previous && previous !== event.target.value && Object.hasOwn(state.pending,'goldenRename.name')) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending example edit before choosing another.';return;}renderAuthoring();});
  listen(scope.getElementById('retire-scope-select'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['retireScope.type'] && state.pending['retireScope.id'] ? `${state.pending['retireScope.type']}:${state.pending['retireScope.id']}` : '';if(previous && previous !== event.target.value && state.pending['retireScope.reason']) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending retirement before selecting another record.';return;}});
  for (const [section,selectId] of [['editInclusion','disposition-inclusion'],['editTolerance','tolerance-criterion']]) listen(scope.getElementById(selectId),'change',event=>{const state=adapter.snapshot();const previous=state.pending[`${section}.id`];if(previous && previous !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith(`${section}.`) && key !== `${section}.id`)) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending edit before choosing another record.';return;}renderAuthoring();});
  listen(scope.getElementById('risk-detail-select'),'change',event=>{const state=adapter.snapshot();const previous=state.pending['riskDetail.id'];if(previous && previous !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith('riskDetail.') && key !== 'riskDetail.id')) {event.target.value=previous;status.textContent='Apply or explicitly discard the pending risk edit before selecting another record.';return;}renderAuthoring();});
  listen(contextForm,'submit', async event => {
    event.preventDefault(); const result = await runTrackedMutation(() => adapter.editContext()); if (!mounted) return;
    if (result.repairRequired) {readinessRoot.dispatchEvent(new document.defaultView.Event('workbench-repair'));status.textContent='Review the repair panel. Your input was kept.';renderAuthoring();return;}
    if (!result.ok) { status.textContent = result.dryRunInFlight ? 'Wait for the readiness preview to finish before applying. Your input was kept.' : result.evidencePresent ? 'Review and explicitly clear the existing evidence before applying the edit. If it is not shown, check the server session. Your input was kept.' : adapter.snapshot().editUncertain ? 'Edit outcome is uncertain; your input was kept.' : adapter.snapshot().editConflict ? 'The server changed; your input was kept. Check the session before deciding what to discard.' : result.documentTooLarge ? 'This edit would make the formatted save exceed 5 MiB. The draft was kept. If you have a source file, retain it; use a smaller file prepared outside this workbench.' : 'The edit was not applied. Your input was kept; check the session and retry.'; renderAuthoring(); return; }
    status.textContent = formatSuccessMessage('Context applied. The engagement is unsaved.'); renderAuthoring();
    sectionPages?.ensureHeadingVisible?.(contextForm);
  });
  for (const form of sectionForms) {
    listen(form,'input', event => runPendingInput(() => {
      const section = form.dataset.section;
      if (section === 'riskDisposition' && event.target !== disposition) return;
      if (Object.hasOwn(detailEditors, section) && event.target.name && !adapter.snapshot().pending[`${section}.id`]) adapter.setPending(`${section}.id`, scope.getElementById(detailEditors[section][0]).value);
      if (section === 'assumptionEdit' && event.target.name && !adapter.snapshot().pending['assumptionEdit.id']) adapter.setPending('assumptionEdit.id', scope.getElementById('assumption-edit-select').value);
      if (section === 'technicalApplicability' && event.target.name) {
        const pending = adapter.snapshot().pending; const name = 'technicalApplicability.section'; const selected = form.elements.namedItem(name);
        if (event.target.name === name && pending[name] && pending[name] !== selected.value && Object.keys(pending).some(key => key.startsWith('technicalApplicability.') && key !== name)) { selected.value = pending[name]; status.textContent = 'Apply or discard the pending applicability before selecting another section.'; return; }
        applicabilityPreset = null;
        if (!pending[name]) adapter.setPending(name, selected.value);
        const valueEl = form.elements.namedItem('technicalApplicability.value');
        if (event.target.name === 'technicalApplicability.reason' && valueEl && !Object.hasOwn(pending, 'technicalApplicability.value')) adapter.setPending('technicalApplicability.value', valueEl.value);
      }
      if(form.dataset.section==='editEvidence' && event.target.name==='editEvidence.id') {const state=adapter.snapshot();const old=state.pending['editEvidence.id'];if(old && old!==event.target.value && Object.keys(state.pending).some(key=>key.startsWith('editEvidence.') && key!=='editEvidence.id')) {event.target.value=old;status.textContent='Apply or discard the pending evidence edit before choosing another record.';return;}}
      if(form.dataset.section==='editEvidence' && event.target.name!=='editEvidence.id' && !adapter.snapshot().pending['editEvidence.id']) adapter.setPending('editEvidence.id',scope.getElementById('edit-evidence-select').value);
      if(form.dataset.section==='intention' && event.target.name==='intention.capability') {const state=adapter.snapshot();const old=state.pending['intention.capability'];if(old && old!==event.target.value && state.pending['intention.rationale']) {event.target.value=old;status.textContent='Apply or discard the pending rationale before changing capability.';return;}}
      if(form.dataset.section==='intention' && event.target.name==='intention.rationale' && !adapter.snapshot().pending['intention.capability']) adapter.setPending('intention.capability',form.elements.namedItem('intention.capability').value);
      if(form.dataset.section==='revoke' && event.target.name==='revoke.reason' && !adapter.snapshot().pending['revoke.acceptance']) adapter.setPending('revoke.acceptance',form.elements.namedItem('revoke.acceptance').value);
      if(form.dataset.section==='revoke' && event.target.name==='revoke.acceptance') {const state=adapter.snapshot();const old=state.pending['revoke.acceptance'];if(old && old!==event.target.value && state.pending['revoke.reason']) {event.target.value=old;status.textContent='Apply or discard the pending revocation reason before choosing another acceptance.';return;}}
      if (['consumerAdd','overrideAdd'].includes(form.dataset.section) && event.target.name && event.target.name !== `${form.dataset.section}.ownership` && !adapter.snapshot().pending[`${form.dataset.section}.ownership`]) adapter.setPending(`${form.dataset.section}.ownership`,form.elements.namedItem(`${form.dataset.section}.ownership`).value);
      if (['consumerAdd.ownership','overrideAdd.ownership'].includes(event.target.name)) {const state=adapter.snapshot();const old=state.pending[event.target.name];if(old && old !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith(`${form.dataset.section}.`) && key !== event.target.name && state.pending[key])) {event.target.value=old;status.textContent='Apply or explicitly discard the pending edit before selecting another ownership record.';return;}}
      if (['applicability','criterion'].includes(form.dataset.section) && event.target.name && event.target.tagName !== 'SELECT') for (const element of form.elements) if (element.tagName === 'SELECT' && element.name && !Object.hasOwn(adapter.snapshot().pending,element.name)) adapter.setPending(element.name,element.value);
      if (['promote','importDisposition','changeDisposition'].includes(form.dataset.section) && event.target.name && event.target.tagName !== 'SELECT') for (const element of form.elements) if (element.tagName === 'SELECT' && element.name && !Object.hasOwn(adapter.snapshot().pending,element.name)) adapter.setPending(element.name,element.value);
      if (['object','transport','ownership'].includes(form.dataset.section) && event.target.name && event.target.tagName !== 'SELECT') for (const element of form.elements) if (element.tagName === 'SELECT' && element.name && !Object.hasOwn(adapter.snapshot().pending,element.name)) adapter.setPending(element.name,element.value);
      if (['field','golden'].includes(form.dataset.section) && event.target.name !== `${form.dataset.section}.mapping` && !adapter.snapshot().pending[`${form.dataset.section}.mapping`]) adapter.setPending(`${form.dataset.section}.mapping`,form.elements.namedItem(`${form.dataset.section}.mapping`).value);
      if (form.dataset.section === 'goldenValue' && event.target.name && !adapter.snapshot().pending['goldenValue.mapping']) {const [id,index]=scope.getElementById('golden-value-choice').value.split(':');adapter.setPending('goldenValue.mapping',id ?? '');adapter.setPending('goldenValue.index',index ?? '');}
      if (form.dataset.section === 'goldenRename' && event.target.name && !adapter.snapshot().pending['goldenRename.mapping']) {const [id,index]=scope.getElementById('golden-rename-choice').value.split(':');adapter.setPending('goldenRename.mapping',id ?? '');adapter.setPending('goldenRename.index',index ?? '');}
      if (form.dataset.section === 'configEdit' && event.target.name && !adapter.snapshot().pending['configEdit.mapping']) {const [id,index]=scope.getElementById('config-edit-choice').value.split(':');adapter.setPending('configEdit.mapping',id ?? '');adapter.setPending('configEdit.index',index ?? '');}
      if (form.dataset.section === 'fieldEdit' && event.target.name && !adapter.snapshot().pending['fieldEdit.mapping']) { const [id,index]=scope.getElementById('field-edit-choice').value.split(':'); adapter.setPending('fieldEdit.mapping',id ?? ''); adapter.setPending('fieldEdit.index',index ?? ''); }
      if (form.dataset.section === 'riskDetail' && event.target.name && !adapter.snapshot().pending['riskDetail.id']) adapter.setPending('riskDetail.id',scope.getElementById('risk-detail-select').value);
      if (['editInclusion','editTolerance'].includes(form.dataset.section) && event.target.name && !adapter.snapshot().pending[`${form.dataset.section}.id`]) adapter.setPending(`${form.dataset.section}.id`,scope.getElementById(form.dataset.section === 'editInclusion' ? 'disposition-inclusion' : 'tolerance-criterion').value);
      if (form.dataset.section === 'sharing' && event.target.name === 'sharing.value' && !adapter.snapshot().pending['sharing.id']) {const selected=scope.getElementById('sharing-record').selectedOptions[0];adapter.setPending('sharing.type',selected?.dataset.type ?? '');adapter.setPending('sharing.id',selected?.dataset.id ?? '');}
      if (form.dataset.section === 'retireScope' && event.target.name === 'retireScope.reason' && !adapter.snapshot().pending['retireScope.id']) {const selected=scope.getElementById('retire-scope-select').selectedOptions[0];adapter.setPending('retireScope.type',selected?.dataset.type ?? '');adapter.setPending('retireScope.id',selected?.dataset.id ?? '');}
      if (form.dataset.section === 'supersede' && event.target.name !== 'supersede.id' && !adapter.snapshot().pending['supersede.id']) adapter.setPending('supersede.id',scope.getElementById('supersede-decision').value);
      if (form.dataset.section.startsWith('edit.') && event.target.name === `${form.dataset.section}.value` && !adapter.snapshot().pending[`${form.dataset.section}.id`]) adapter.setPending(`${form.dataset.section}.id`,scope.getElementById(`edit-${form.dataset.section.slice(5)}-select`).value);
      if (form.dataset.section === 'assumptionEdit' && event.target.name === 'assumptionEdit.statement' && !adapter.snapshot().pending['assumptionEdit.id']) adapter.setPending('assumptionEdit.id',scope.getElementById('assumption-edit-select').value);
      if (form.dataset.section === 'retireRequirement' && event.target.name === 'retireRequirement.reason' && !adapter.snapshot().pending['retireRequirement.id']) adapter.setPending('retireRequirement.id',scope.getElementById('retire-requirement-select').value);
      if (form.dataset.section === 'requirement' && event.target.name === 'requirement.statement' && !adapter.snapshot().pending['requirement.id']) adapter.setPending('requirement.id',scope.getElementById('requirement-edit-select').value);
      if (['applicability.id','criterion.deliverable','promote.response','importDisposition.id','changeDisposition.id'].includes(event.target.name)) { const state=adapter.snapshot(); const old=state.pending[event.target.name]; if (old !== undefined && old !== event.target.value && Object.keys(state.pending).some(key=>key.startsWith(`${form.dataset.section}.`) && key !== event.target.name && state.pending[key])) { event.target.value=old; status.textContent='Apply or explicitly discard the pending form before choosing another record.'; return; } }
      if (['object.system','transport.from','transport.to','ownership.object','ownership.owner','ownership.consumer'].includes(event.target.name)) { const state=adapter.snapshot(); const old=state.pending[event.target.name]; if (old !== undefined && old !== event.target.value && Object.keys(state.pending).some(key => key.startsWith(`${form.dataset.section}.`) && key !== event.target.name && !['transport.owner','transport.role','ownership.policy'].includes(key))) { event.target.value=old; status.textContent='Apply or explicitly discard the pending form before choosing another record.'; return; } }
      if (['field.mapping','golden.mapping'].includes(event.target.name)) { const state=adapter.snapshot(); const section=form.dataset.section; const old=state.pending[event.target.name]; if (old && old !== event.target.value && Object.keys(state.pending).some(key => key.startsWith(`${section}.`) && key !== event.target.name)) { event.target.value=old; status.textContent='Apply or explicitly discard the pending form before choosing another mapping.'; return; } }
      const field = event.target.dataset?.dateField ? form.elements.namedItem(event.target.dataset.dateField) : event.target;
      if (field.dataset?.timeControl) {
        const time = scope.getElementById(field.dataset.timeControl);
        time.disabled = !field.value;
        if (!field.value) time.value = '';
      }
      if (field.name === 'field.type' || field.name === 'configEdit.mode') transformationFields(form.dataset.section, field.value);
      if (field.name === 'promote.kind') {
        if (field.value === 'requirement' && (form.elements.namedItem('promote.rationale').value || form.elements.namedItem('promote.role').value)) {
          field.value = 'decision';
          scope.getElementById('promotion-note').textContent = 'Clear the pending rationale and responsible role before switching to a requirement.';
          return;
        }
        scope.getElementById('promotion-note').textContent = '';
        promotionFields();
      }
      if (form.dataset.section === 'contradiction') {
        if (field.name === 'contradiction.question') {
          for (const name of ['contradiction.first', 'contradiction.second']) if (adapter.snapshot().pending[name]) adapter.setPending(name, '');
        } else if (!adapter.snapshot().pending['contradiction.question']) adapter.setPending('contradiction.question', scope.getElementById('contradiction-question').value);
        adapter.setPending(field.name, field.value);
        updateComparison(adapter.snapshot());
        return;
      }
      if (field.name && field.name !== 'retireRequirement.id' && field.name !== 'supersede.id') adapter.setPending(field.name, inputValue(field));
    }));
    listen(form,'submit', async event => {
      event.preventDefault();
      if (['deliveryDetails','commercialBasis','technicalDetails','exception','transportEvidence','removeLink'].includes(form.dataset.section)) {
        if (form.dataset.section === 'removeLink' && !window.confirm('Remove this typed link? The linked records will remain.')) return;
        runPendingInput(() => {
          const curPending = adapter.snapshot().pending;
          for (const element of form.elements) {
            if (!element.name || curPending[element.name] === element.value) continue;
            if (['deliveryDetails','technicalDetails'].includes(form.dataset.section)
              && !Object.hasOwn(curPending, element.name)
              && renderedFieldValue.has(element)
              && element.value === renderedFieldValue.get(element)) continue;
            adapter.setPending(element.name, element.value);
          }
        });
      }
      if (Object.hasOwn(detailEditors, form.dataset.section)) {
        const section = form.dataset.section; const selected = scope.getElementById(detailEditors[section][0]).value; const previous = adapter.snapshot().pending[`${section}.id`];
        if (!selected || (previous && previous !== selected)) { status.textContent = 'The selected record is no longer available. Your input was kept.'; return; }
        if (section === 'retireOwnership' && !window.confirm('Retire this ownership record? Its references and history will remain.')) return;
        form.elements.namedItem(`${section}.id`).value = selected;
      }
      if (Object.hasOwn(detailEditors, form.dataset.section) || form.dataset.section === 'technicalApplicability') { if (form.dataset.section === 'technicalApplicability') applicabilityPreset = null;
        runPendingInput(() => {
          const curPending = adapter.snapshot().pending;
          for (const element of form.elements) if (element.name && curPending[element.name] !== inputValue(element)) adapter.setPending(element.name, inputValue(element));
        }); }
      if (form.dataset.section === 'intention') { runPendingInput(() => { const curPending = adapter.snapshot().pending; for (const element of form.elements) if (element.name && curPending[element.name] !== element.value) adapter.setPending(element.name, element.value); }); }
      if (form.dataset.section === 'editEvidence') {
        const selected=scope.getElementById('edit-evidence-select').value;
        const curPending=adapter.snapshot().pending;
        if(curPending['editEvidence.id'] && curPending['editEvidence.id']!==selected){status.textContent='The selected evidence is no longer available. Your input was kept.';return;}
        runPendingInput(() => {
          for(const element of form.elements) {
            if(!element.name || curPending[element.name] === element.value) continue;
            if(!Object.hasOwn(curPending, element.name) && renderedFieldValue.has(element) && element.value === renderedFieldValue.get(element)) continue;
            adapter.setPending(element.name,element.value);
          }
        });
      }
      if (form.dataset.section === 'revoke') {const selected=form.elements.namedItem('revoke.acceptance').value;const prior=adapter.snapshot().pending['revoke.acceptance'];if(prior && prior!==selected){status.textContent='The selected acceptance is no longer available. Your reason was kept.';return;}}
      if (form.dataset.section === 'riskDetail') {const selected=scope.getElementById('risk-detail-select').value;const previous=adapter.snapshot().pending['riskDetail.id'];if(previous && previous !== selected) {status.textContent='The selected risk is no longer available. Your input was kept.';return;}form.elements.namedItem('riskDetail.id').value=selected;}
      if (['editInclusion','editTolerance'].includes(form.dataset.section)) {const name=form.dataset.section;const selected=scope.getElementById(name === 'editInclusion' ? 'disposition-inclusion' : 'tolerance-criterion').value;const state=adapter.snapshot();if (state.pending[`${name}.id`] && state.pending[`${name}.id`] !== selected) {status.textContent='The selected record is no longer available. Your input was kept.';return;}if (name === 'editInclusion') {const row=(state.document.scope?.inclusions ?? []).find(item=>item.id===selected);if (row?.disposition.kind === 'unresolved' && form.elements.namedItem('editInclusion.kind').value === 'linked' && !window.confirm('Replace the unresolved owner and condition with a linked disposition?')) return;}form.elements.namedItem(`${name}.id`).value=selected;}
      let retireOrCompleteTarget = null;
      const blockRetireOrCompleteIfRowPending = (targetType, targetId) => {
        if (!targetType || !targetId || !activeRowEdit) return false;
        if (activeRowEdit.kind !== targetType || activeRowEdit.id !== targetId) return false;
        if (activeRowEdit.submitting) {
          status.textContent = 'Wait for the current inline edit or retirement request to finish.';
          return true;
        }
        const curState = adapter.snapshot();
        if (!rowEditPending(curState.document)) {
          retireOrCompleteTarget = { type: targetType, id: targetId };
          return false;
        }
        status.textContent = 'Apply or cancel the pending inline edit for this record before retiring or completing it.';
        pendingRowEdit()?.focus?.();
        return true;
      };
      if (form.dataset.section === 'completeFollowup') {
        const fuId = form.elements.namedItem('completeFollowup.id').value;
        if (adapter.snapshot().pending['completeFollowup.id'] && adapter.snapshot().pending['completeFollowup.id'] !== fuId) {status.textContent='The selected follow-up is no longer available.';return;}
        if (blockRetireOrCompleteIfRowPending('follow_up', fuId)) return;
      }
      if (form.dataset.section === 'retireScope') {const selected=scope.getElementById('retire-scope-select').selectedOptions[0];const state=adapter.snapshot();if (!selected || (state.pending['retireScope.id'] && (state.pending['retireScope.id'] !== selected.dataset.id || state.pending['retireScope.type'] !== selected.dataset.type))) {status.textContent='The selected record is no longer available. Your reason was kept.';return;}if (blockRetireOrCompleteIfRowPending(selected.dataset.type, selected.dataset.id)) return;if (!window.confirm('Retire the selected record? Its references and history will remain.')) return;form.elements.namedItem('retireScope.id').value=selected.dataset.id;form.elements.namedItem('retireScope.type').value=selected.dataset.type;}
      if (['consumerAdd','overrideAdd'].includes(form.dataset.section) && [...form.elements].some(element=>element.tagName === 'SELECT' && Object.hasOwn(adapter.snapshot().pending,element.name) && adapter.snapshot().pending[element.name] !== element.value)) {status.textContent='A selected ownership or system is no longer available. Your input was kept.';return;}
      if (['consumerRemove','overrideRemove'].includes(form.dataset.section)) {const selected=scope.getElementById(form.dataset.section === 'consumerRemove' ? 'consumer-remove-choice' : 'override-remove-choice').value;const [id,index]=selected.split(':');if(!id || index === undefined) return;const state=adapter.snapshot();if ((state.pending[`${form.dataset.section}.ownership`] && state.pending[`${form.dataset.section}.ownership`] !== id) || (state.pending[`${form.dataset.section}.index`] !== undefined && state.pending[`${form.dataset.section}.index`] !== index)) {status.textContent='The selected entry is no longer available. Your input was kept.';return;}if (!window.confirm('Remove this selected entry?')) return;form.elements.namedItem(`${form.dataset.section}.ownership`).value=id;form.elements.namedItem(`${form.dataset.section}.index`).value=index;}
      if (['consumerAdd','consumerRemove'].includes(form.dataset.section)) {const id=form.elements.namedItem(`${form.dataset.section}.ownership`).value;const record=(adapter.snapshot().document.technical?.ownership ?? []).find(item=>item.id===id);if(!record)return;let confirmed='';if(record.legacy?.refs?.consumers !== undefined && !record.legacy?.consumerSelectionEdited) {if(!window.confirm('The original consumer aliases shown above, including unresolved or repeated entries, will be replaced by selected systems in the projected contract. The original import stays unchanged. Continue?')) return;confirmed='yes';}form.elements.namedItem(`${form.dataset.section}.confirm`).value=confirmed;}
      if (['applicability','criterion','includeLink','promote','evidenceLink','importDisposition','changeDisposition'].includes(form.dataset.section) && [...form.elements].some(element=>element.tagName === 'SELECT' && Object.hasOwn(adapter.snapshot().pending,element.name) && adapter.snapshot().pending[element.name] !== element.value)) {status.textContent='A selected record is no longer available. Your input was kept.';return;}
      if (form.dataset.section === 'profile' && !window.confirm('Change the profile? Readiness checks will change, while existing records remain.')) return;
      if (['importDisposition','changeDisposition'].includes(form.dataset.section) && !window.confirm('Record this disposition? Review the referenced finding or change first.')) return;
      if (['object','transport','ownership'].includes(form.dataset.section) && [...form.elements].some(element => element.tagName === 'SELECT' && Object.hasOwn(adapter.snapshot().pending,element.name) && adapter.snapshot().pending[element.name] !== element.value)) { status.textContent='A selected technical record is no longer available. Your input was kept.'; return; }
      if (['field','golden'].includes(form.dataset.section) && adapter.snapshot().pending[`${form.dataset.section}.mapping`] && adapter.snapshot().pending[`${form.dataset.section}.mapping`] !== form.elements.namedItem(`${form.dataset.section}.mapping`).value) { status.textContent='The selected mapping is no longer available. Your input was kept.'; return; }
      if (form.dataset.section === 'goldenValue') {const [id,index]=scope.getElementById('golden-value-choice').value.split(':');const state=adapter.snapshot();if ((state.pending['goldenValue.mapping'] && state.pending['goldenValue.mapping'] !== id) || (state.pending['goldenValue.index'] !== undefined && state.pending['goldenValue.index'] !== index)) {status.textContent='The selected example is no longer available. Your input was kept.';return;}const action=form.elements.namedItem('goldenValue.action').value;const message=action === 'remove' ? 'Remove this example value and all its descendants? Removing an array item shifts later indexes.' : action === 'replace' ? 'Replace this example value and all its descendants with the selected type? This discards the existing value.' : 'Apply this example value change? Existing sibling values are preserved.';if (!window.confirm(message)) return;form.elements.namedItem('goldenValue.confirm').value='yes';form.elements.namedItem('goldenValue.mapping').value=id ?? '';form.elements.namedItem('goldenValue.index').value=index ?? '';}
      if (form.dataset.section === 'goldenRename') {const [id,index]=scope.getElementById('golden-rename-choice').value.split(':');const state=adapter.snapshot();if ((state.pending['goldenRename.mapping'] && state.pending['goldenRename.mapping'] !== id) || (state.pending['goldenRename.index'] !== undefined && state.pending['goldenRename.index'] !== index)) {status.textContent='The selected example is no longer available. Your input was kept.';return;}form.elements.namedItem('goldenRename.mapping').value=id ?? '';form.elements.namedItem('goldenRename.index').value=index ?? '';}
      if (form.dataset.section === 'configEdit') {const [id,index]=scope.getElementById('config-edit-choice').value.split(':');const state=adapter.snapshot();if ((state.pending['configEdit.mapping'] && state.pending['configEdit.mapping'] !== id) || (state.pending['configEdit.index'] !== undefined && state.pending['configEdit.index'] !== index)) {status.textContent='The selected transformation row is no longer available. Your input was kept.';return;}const row=(state.document.technical?.mappings ?? []).find(item=>item.id===id)?.fieldMappings[Number(index)];if (!row) return;let confirmed='';if(row.transformationType !== form.elements.namedItem('configEdit.mode').value) {if (!window.confirm('Replace the old transformation configuration? Hidden settings for that configuration will be discarded.')) return;confirmed='yes';}let rewrite='';if(row.transformationType === 'lookup' && form.elements.namedItem('configEdit.mode').value === 'lookup' && (row.transformationConfig?.lookupTable ?? '').trimStart().startsWith('{') && form.elements.namedItem('configEdit.lookup').value.split(/\r?\n/).some(Boolean)) {if(!window.confirm('Rewrite the inline lookup table with these entries? Unchanged nested values are preserved.')) return;rewrite='yes';}form.elements.namedItem('configEdit.rewrite').value=rewrite;form.elements.namedItem('configEdit.mapping').value=id;form.elements.namedItem('configEdit.index').value=index;form.elements.namedItem('configEdit.confirm').value=confirmed;}
      if (form.dataset.section === 'fieldEdit') { const [id,index]=scope.getElementById('field-edit-choice').value.split(':'); const state=adapter.snapshot(); if ((state.pending['fieldEdit.mapping'] && state.pending['fieldEdit.mapping'] !== id) || (state.pending['fieldEdit.index'] !== undefined && state.pending['fieldEdit.index'] !== index)) { status.textContent='The selected field row is no longer available. Your input was kept.'; return; } form.elements.namedItem('fieldEdit.mapping').value=id ?? ''; form.elements.namedItem('fieldEdit.index').value=index ?? ''; }
      if (form.dataset.section === 'supersede' && adapter.snapshot().pending['supersede.id'] && adapter.snapshot().pending['supersede.id'] !== scope.getElementById('supersede-decision').value) { status.textContent='The selected decision is no longer available. Your input was kept.'; return; }
      if (form.dataset.section === 'supersede' && !window.confirm('Supersede this decision with the replacement and preserve its history?')) return;
      if (form.dataset.section.startsWith('edit.')) { const name=form.dataset.section; const selected=scope.getElementById(`edit-${name.slice(5)}-select`).value; const curPending=adapter.snapshot().pending; const old=curPending[`${name}.id`]; if (old && old !== selected) { status.textContent='The selected record is no longer available. Your text was kept.'; return; } form.elements.namedItem(`${name}.id`).value=selected; runPendingInput(() => { for (const element of form.elements) if (element.name && curPending[element.name] !== inputValue(element)) adapter.setPending(element.name,inputValue(element)); }); }
      if (form.dataset.section === 'condition') { const selected = scope.getElementById('condition-select').selectedOptions[0]; form.elements.namedItem('condition.acceptance').value = selected?.dataset.acceptance ?? ''; form.elements.namedItem('condition.id').value = selected?.dataset.condition ?? ''; }
      if (form.dataset.section === 'sharing') { const selected = scope.getElementById('sharing-record').selectedOptions[0];const state=adapter.snapshot();if (!selected || (state.pending['sharing.id'] && (state.pending['sharing.id'] !== selected.dataset.id || state.pending['sharing.type'] !== selected.dataset.type))) {status.textContent='The selected sharing record is no longer available. Your choice was kept.';return;} if (form.elements.namedItem('sharing.value').value === 'share' && !window.confirm('Allow this record to appear in external packages?')) return; form.elements.namedItem('sharing.type').value = selected?.dataset.type ?? ''; form.elements.namedItem('sharing.id').value = selected?.dataset.id ?? ''; }
      if (form.dataset.section === 'contradiction' && scope.getElementById('contradiction-record')?.disabled) return;
      if (['contradiction','resolveContradiction','resolveAssumption'].includes(form.dataset.section) && [...form.elements].some(element => element.tagName === 'SELECT' && adapter.snapshot().pending[element.name] && adapter.snapshot().pending[element.name] !== element.value)) { status.textContent = 'A previously selected record is no longer available. Your input was kept.'; return; }
      if (form.dataset.section === 'resolveAssumption' && !window.confirm('Record this assumption as the unknown resolution? This replaces any existing resolution; check readiness afterward.')) return;
      if (form.dataset.section === 'resolveContradiction' && !window.confirm('Resolve this contradiction by recording a new decision?')) return;
      if (form.dataset.section === 'resolveUnknown' && ['resolveUnknown.id','resolveUnknown.decision'].some(name => adapter.snapshot().pending[name] && adapter.snapshot().pending[name] !== form.elements.namedItem(name).value)) { status.textContent = 'The selected unknown or decision is no longer available. Your choices were kept.'; return; }
      if (form.dataset.section === 'retireRequirement' && adapter.snapshot().pending['retireRequirement.id'] && adapter.snapshot().pending['retireRequirement.id'] !== scope.getElementById('retire-requirement-select').value) { status.textContent = 'The selected requirement is no longer available. Your retirement reason was kept.'; return; }
      if (form.dataset.section === 'retireRequirement' && blockRetireOrCompleteIfRowPending('requirement', scope.getElementById('retire-requirement-select').value)) return;
      if (form.dataset.section === 'assumptionEdit' && adapter.snapshot().pending['assumptionEdit.id'] && adapter.snapshot().pending['assumptionEdit.id'] !== scope.getElementById('assumption-edit-select').value) { status.textContent = 'The selected assumption is no longer available. Your text was kept.'; return; }
      if (form.dataset.section === 'assumptionEdit') form.elements.namedItem('assumptionEdit.id').value = scope.getElementById('assumption-edit-select').value;
      if (form.dataset.section === 'retireRequirement' && !window.confirm('Retire this requirement? Its references remain, and a change request will be created.')) return;
      if (form.dataset.section === 'requirement') form.elements.namedItem('requirement.id').value = scope.getElementById('requirement-edit-select').value;
      if (['response','trace','testtrace','derived','condition','revoke','requirement','sharing','assumption','milestone','decision','decided','assumptionEdit','retireRequirement','unknown','resolveUnknown','supersede','contradiction','resolveContradiction','resolveAssumption','mappingCreate','field','fieldEdit','configEdit','goldenRename','goldenValue','golden','system','object','transport','ownership','promote','evidence','evidenceLink','importDisposition','changeDisposition','profile','outcome','inclusion','exclusion','criterion','commercial','applicability','followup','includeLink','option','constraint','dependency','risk','changeRequest','completeFollowup','retireScope','editInclusion','editTolerance','riskDetail','consumerAdd','consumerRemove','overrideAdd','overrideRemove'].includes(form.dataset.section)) { runPendingInput(() => { const curPending = adapter.snapshot().pending; for (const element of form.elements) if (element.name && curPending[element.name] !== inputValue(element)) adapter.setPending(element.name,inputValue(element)); }); }
      const lockedRowEdit = retireOrCompleteTarget && activeRowEdit && activeRowEdit.kind === retireOrCompleteTarget.type && activeRowEdit.id === retireOrCompleteTarget.id
        ? activeRowEdit
        : null;
      const unlockRowEdit = () => {
        if (!lockedRowEdit) return;
        lockedRowEdit.submitting = false;
        if (activeRowEdit === lockedRowEdit) lockedRowEdit.syncDisabled?.();
      };
      if (lockedRowEdit) {
        lockedRowEdit.submitting = true;
        lockedRowEdit.syncDisabled?.();
      }
      let result;
      try {
        result = await runTrackedMutation(() => adapter.applySection(form.dataset.section));
      } catch (err) {
        unlockRowEdit();
        throw err;
      }
      if (!mounted) { unlockRowEdit(); return; }
      if (result.repairRequired) { unlockRowEdit(); readinessRoot.dispatchEvent(new document.defaultView.Event('workbench-repair'));status.textContent='Review the repair panel. Your input was kept.';renderAuthoring();return;}
      if (!result.ok) { unlockRowEdit(); status.textContent = result.dryRunInFlight ? 'Wait for the readiness preview to finish before applying. Your input was kept.' : result.evidencePresent ? 'Review and explicitly clear the existing evidence before applying the edit. If it is not shown, check the server session. Your input was kept.' : adapter.snapshot().editUncertain ? 'Edit outcome is uncertain; the displayed draft and input were kept.' : adapter.snapshot().editConflict ? 'The server changed; your input was kept. Check the session before deciding what to discard.' : result.documentTooLarge ? 'This edit would make the formatted save exceed 5 MiB. The draft and input were kept. If you have a source file, retain it; use a smaller file prepared outside this workbench.' : form.dataset.section === 'goldenValue' ? 'The field was not changed. Check the action, type, path, and value; nested additions require an existing parent and the next array index. Your input was kept.' : form.dataset.section === 'configEdit' ? 'The transformation was not changed. Check lookup keys and value types; ambiguous inline tables cannot be rewritten. Your input was kept.' : 'The edit was not applied. Your input was kept.'; renderAuthoring(); return; }
      if (lockedRowEdit) lockedRowEdit.submitting = false;
      if (retireOrCompleteTarget && activeRowEdit && activeRowEdit.kind === retireOrCompleteTarget.type && activeRowEdit.id === retireOrCompleteTarget.id) {
        activeRowEdit = null;
        notifyPendingRow();
      }
      status.textContent = formatSuccessMessage('Edit applied. The engagement is unsaved.'); renderAuthoring();
      sectionPages?.ensureHeadingVisible?.(form);
    });
  }
  listen(acceptanceForm,'input', event => runPendingInput(() => {
    const { name, value } = event.target;
    if (!name) return;
    const prior = acceptanceTarget[name];
    adapter.setPending(name, value);
    // A response belongs to the baseline and audience it was given for, so it never follows the form to another target.
    if (prior && prior !== value) {
      for (const field of ['acceptance.disposition', 'acceptance.conditions', 'acceptance.sourceRef', 'acceptance.supersedes']) {
        const element = acceptanceForm.elements.namedItem(field);
        if (element) element.value = '';
        adapter.setPending(field, '');
      }
      const packageInput = scope.getElementById('acceptance-package-file'); if (packageInput) packageInput.value = '';
      clearDeliveryFields();
      status.textContent = 'The baseline or audience changed. Choose the response again for this package.';
    }
    rememberAcceptanceTarget();
  }));
  listen(acceptanceForm,'submit', async event => {
    event.preventDefault();
    if (rowEditPending(adapter.snapshot().document)) {
      status.textContent = 'Apply or cancel the pending inline row edit before recording acceptance.';
      return;
    }
    if (acceptanceSubmitting) {
      status.textContent = 'Acceptance submission is already in progress.';
      return;
    }
    for (const name of ['acceptance.baselineId', 'acceptance.supersedes']) { const pending = adapter.snapshot().pending[name]; const element = acceptanceForm.elements.namedItem(name); if (pending && element && pending !== element.value) { status.textContent = 'The selected baseline or acceptance is no longer available. Your input was kept.'; return; } }
    const capturedDocKey = stateDocKey(adapter.snapshot());
    const capturedFields = new Map();
    for (const element of acceptanceForm.elements) if (element.name) capturedFields.set(element.name, element.value);
    const audienceValue = capturedFields.get('acceptance.audience') ?? '';
    if (!['internal_full', 'external_review'].includes(audienceValue)) {
      status.textContent = 'Acceptance was not recorded. Choose the intended recipient (audience) first.';
      acceptanceForm.elements.namedItem('acceptance.audience')?.focus?.();
      return;
    }
    const baselineValue = capturedFields.get('acceptance.baselineId') ?? '';
    const dispositionEl = acceptanceForm.elements.namedItem('acceptance.disposition');
    const disposition = capturedFields.get('acceptance.disposition') ?? '';
    const conditionCount = (capturedFields.get('acceptance.conditions') ?? '').split(/\r?\n/).filter(line => line.trim()).length;
    const refusal = !['accepted', 'accepted_with_conditions', 'rejected'].includes(disposition)
      ? 'Acceptance was not recorded. Choose the response you were given first.'
      : disposition === 'accepted_with_conditions' && !conditionCount
        ? 'Acceptance was not recorded. Enter at least one condition, or choose another response.'
        : disposition !== 'accepted_with_conditions' && conditionCount
          ? 'Acceptance was not recorded. Conditions apply only to "Accepted with conditions". Choose that response or remove them.'
          : '';
    if (refusal) {
      status.textContent = refusal;
      dispositionEl?.focus?.();
      return;
    }
    const dispositionText = dispositionEl?.selectedOptions?.[0]?.textContent || disposition;
    const audienceText = audienceValue === 'external_review' ? 'External review' : 'Internal';
    const superseded = capturedFields.get('acceptance.supersedes');
    const confirmation = [
      `Record ${dispositionText} for ${audienceText} on baseline ${baselineValue}?`,
      `Answered by: ${capturedFields.get('acceptance.actorRole')} (${capturedFields.get('acceptance.actorRef')})`,
      `Source: ${capturedFields.get('acceptance.sourceRef')}`,
      ...(conditionCount ? [conditionCount === 1 ? '1 condition' : `${conditionCount} conditions`] : []),
      ...(superseded ? [`Replaces: ${superseded}`] : []),
      ...(issueReceiptFile() ? [`Issue receipt: ${issueReceiptFile().name}`, `Dated: ${responseDate()}`] : []),
      'This updates the engagement acceptance history.',
    ].join('\n');
    let verification;
    const packageInput = scope.getElementById('acceptance-package-file');
    const packageFile = packageInput?.files?.[0] ?? null;
    if (packageFile && packageFile.size > maxVerificationBytes) {
      status.textContent = `Acceptance was not recorded. The selected verification file exceeds ${verificationLimitLabel}.`;
      return;
    }
    const receiptFile = issueReceiptFile(); const dated = responseDate();
    if (receiptFile || dated) {
      const isZip = packageFile && !packageFile.name.toLowerCase().endsWith('.json') && packageFile.type !== 'application/json';
      if (audienceValue !== 'external_review' || !receiptFile || !dated || !isZip) {
        status.textContent = 'Acceptance was not recorded. A formal External response needs all three: Choose the ZIP that was sent, its issue receipt and the date of the response. To record it without them, clear those fields.';
        return;
      }
      if (receiptFile.size > 64 * 1024) { status.textContent = `Acceptance was not recorded. ${delivery.explain('issue_receipt_invalid')}`; return; }
    }
    let deliveryEvidence;
    const fieldsUnchanged = () => [...capturedFields.entries()].every(([name, value]) => (acceptanceForm.elements.namedItem(name)?.value ?? '') === value);
    const fileUnchanged = () => (scope.getElementById('acceptance-package-file')?.files?.[0] ?? null) === packageFile && issueReceiptFile() === receiptFile && responseDate() === dated;
    acceptanceSubmitting = true;
    const attemptToken = onSubmitStart?.(acceptanceForm);
    try {
      if (packageFile) {
        const isJson = packageFile.name.toLowerCase().endsWith('.json') || packageFile.type === 'application/json';
        try {
          if (isJson) {
            verification = { kind: 'manifest', manifestJson: await packageFile.text() };
          } else {
            const bytes = new Uint8Array(await packageFile.arrayBuffer());
            let binary = '';
            for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
            verification = { kind: 'zip', zipBase64: window.btoa(binary) };
            if (receiptFile) deliveryEvidence = { issueReceipt: await receiptFile.text(), responseDate: dated };
          }
        } catch {
          status.textContent = 'Acceptance was not recorded. The selected verification file could not be read.';
          return;
        }
        if (!mounted) return;
        if (stateDocKey(adapter.snapshot()) !== capturedDocKey) {
          status.textContent = 'Acceptance was not recorded because the engagement state changed.';
          return;
        }
        if (!fileUnchanged()) {
          status.textContent = 'Acceptance was not recorded because the selected verification file changed. Submit again to confirm.';
          return;
        }
        if (!fieldsUnchanged()) {
          status.textContent = 'Acceptance was not recorded because the form changed while reading the verification file. Submit again to confirm.';
          return;
        }
      }
      if (!window.confirm(confirmation)) return;
      if (!mounted) return;
      if (!fileUnchanged()) {
        status.textContent = 'Acceptance was not recorded because the selected verification file changed. Submit again to confirm.';
        return;
      }
      if (stateDocKey(adapter.snapshot()) !== capturedDocKey || !fieldsUnchanged()) {
        status.textContent = 'Acceptance was not recorded because the engagement state or form changed.';
        return;
      }
      for (const [name, value] of capturedFields) adapter.setPending(name, value);
      const result = await runTrackedMutation(() => {
        onSubmitDispatch?.(acceptanceForm, attemptToken, true);
        try {
          return deliveryEvidence ? adapter.recordAcceptance(verification, deliveryEvidence) : verification ? adapter.recordAcceptance(verification) : adapter.recordAcceptance();
        } finally {
          onSubmitDispatch?.(acceptanceForm, attemptToken, false);
        }
      }); if (!mounted) return;
      if (!result.ok) {
        const actualAudienceLabel = result.actualAudience === 'internal_full'
          ? 'Internal'
          : result.actualAudience === 'external_review'
            ? 'External review'
            : '';
        status.textContent = deliveryEvidence && result.error && !['package_audience_mismatch', 'acceptance_failed'].includes(result.error) && !adapter.snapshot().editUncertain && !adapter.snapshot().editConflict
          ? `Acceptance was not recorded. ${delivery.explain(result.error)}`
          : result.error === 'package_audience_mismatch'
          ? (actualAudienceLabel
            ? `Package audience mismatch: this package was generated for ${actualAudienceLabel}, not ${audienceText}. Regenerate the package for the intended audience before recording acceptance.`
            : 'Package audience mismatch: regenerate the package for the intended audience before recording acceptance.')
          : result.error === 'package_integrity_mismatch'
            ? 'Package integrity check failed: the package or manifest does not match this baseline and intended audience. Regenerate and inspect the package before recording acceptance.'
            : result.error === 'verification_file_too_large'
              ? `Acceptance was not recorded. The selected verification file exceeds ${verificationLimitLabel}.`
              : result.error === 'package_too_large'
                ? 'Acceptance was not recorded. This engagement exceeds the 1 MiB package verification input limit.'
                : result.error === 'compute_busy'
                  ? 'Another check is running in this practice launch. Nothing was recorded; try again when it finishes.'
                  : adapter.snapshot().editUncertain ? 'Acceptance outcome is uncertain; input was kept.' : adapter.snapshot().editConflict ? 'The server changed; acceptance input was kept.' : 'Acceptance was not recorded. Apply other pending edits and retry.';
        renderAuthoring();
        return;
      }
      if (result.responseReceipt) delivery.saveReceipt(result.responseReceipt);
      status.textContent = formatSuccessMessage(!deliveryEvidence ? 'Acceptance recorded. The engagement is unsaved.' : result.responseReceipt
        ? 'Acceptance recorded and its response receipt downloaded. Keep the receipt with the private master. The engagement is unsaved.'
        : 'Acceptance recorded, but its response receipt did not arrive. Rebuild it under Formal issue and delivery check. The engagement is unsaved.');
      acceptanceForm.reset(); if (packageInput) packageInput.value = ''; clearDeliveryFields(); renderAuthoring();
    } finally {
      acceptanceSubmitting = false;
      onSubmitEnd?.(acceptanceForm, attemptToken);
    }
  });
  listen(scope.getElementById('create-baseline'),'click', async () => {
    const local = scope.getElementById('baseline-status');
    if (local) local.textContent = '';
    if (rowEditPending(adapter.snapshot().document)) {
      status.textContent = 'Apply or cancel the pending inline row edit before freezing a baseline.';
      if (local) local.textContent = status.textContent;
      return;
    }
    const result = await runTrackedMutation(() => adapter.createBaseline()); if (!mounted) return;
    if (!result.ok) { status.textContent = aiRemediation?.(result.error) ?? (adapter.snapshot().editUncertain ? 'Baseline outcome is uncertain.' : adapter.snapshot().editConflict ? 'The server changed; check the session before deciding what to discard.' : 'Baseline was not created. Apply pending edits and retry.'); if (local) local.textContent = status.textContent; renderAuthoring(); return; }
    status.textContent = formatSuccessMessage('Baseline frozen. The engagement is unsaved.');
    if (local) local.textContent = status.textContent;
    renderAuthoring();
  });
    }
    function updateSectionCounts(stages, state) {
      const nav = scope.querySelector('.bp-sections');
      if (!nav?.querySelectorAll) return;
      const counts = new Map();
      const findings = stages.flatMap(([, stage]) => stage.findings ?? []);
      for (const finding of findings) {
        const route = Object.hasOwn(findingTargets, finding.code) ? findingTargets[finding.code] : null;
        if (!Array.isArray(route)) continue;
        const target = scope.querySelector(route[0]);
        const sectionId = target?.closest?.('section[aria-labelledby]')?.getAttribute?.('aria-labelledby');
        const id = ['#mapping-select', '#test-mapping'].includes(route[0]) ? 'tests-heading'
          : target?.closest?.('#context-form') || route[0].includes('profile.value') ? 'engagement-heading' : sectionId;
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      counts.set('readiness-heading', findings.length);
      counts.set('save-private-heading', pendingFields(state.pending).length + (rowEditPending(state.document) ? 1 : 0));
      for (const link of nav.querySelectorAll('a[href^="#"]')) {
        const id = link.getAttribute('href').slice(1);
        const count = counts.get(id);
        const marker = link.querySelector?.('.bp-count-dot');
        if (count) {
          link.setAttribute('data-count', String(count));
          const unit = id === 'save-private-heading' ? 'unapplied field' : 'finding';
          const description = count + ' ' + unit + (count === 1 ? '' : 's');
          link.setAttribute('aria-description', description);
          marker?.setAttribute('aria-label', description);
        } else {
          link.removeAttribute('data-count');
          link.removeAttribute('aria-description');
          marker?.removeAttribute('aria-label');
        }
      }
    }
    function mountSectionPages() {
      const view = document.defaultView;
      const nav = scope.querySelector('.bp-sections');
      const toggle = scope.querySelector('.bp-show-all');
      if (!view?.history || !toggle) return {
        schedule() {},
        unmount() {},
        scrollClear(target, { focus = true } = {}) {
          if (!target) return;
          target.scrollIntoView?.({ block: 'center' });
          if (focus) target.focus?.({ preventScroll: true });
        },
        ensureHeadingVisible() {},
      };
      const bar = nav.closest('.bp-workbar') || nav;
      function measure() {
        const height = view.getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
        root.style.setProperty('--sticky-nav-h', height + 'px');
        document.documentElement?.style?.setProperty('--sticky-nav-h', height + 'px');
      }
      function stickyBarsBefore(el) {
        const bars = [];
        for (const sel of ['#workbar', '#practice-header', '#workbench .bp-sections']) {
          const b = document.querySelector(sel);
          if (!b || b === el || b.contains(el)) continue;
          if (!b.offsetHeight || view.getComputedStyle(b).position !== 'sticky') continue;
          if (b.compareDocumentPosition(el) & 4) bars.push(b);
        }
        return bars;
      }
      function stickySumHeight(el) {
        return stickyBarsBefore(el).reduce((sum, b) => sum + b.offsetHeight, 0);
      }
      function actualStickyBottom(el) {
        return stickyBarsBefore(el).reduce((max, b) => Math.max(max, b.getBoundingClientRect().bottom), 0);
      }
      function precedingHeading(el) {
        if (!el || /^H[1-4]$/.test(el.tagName)) return el;
        const container = el.closest?.('[data-page], section') || root;
        const headings = [...container.querySelectorAll('h2, h3, h4')].filter(h => {
          const r = h.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && (h.compareDocumentPosition(el) & 4);
        });
        return headings.at(-1) || null;
      }
      function scrollClear(target, { focus = true, includeHeading = true } = {}) {
        if (!target) return;
        const canMeasure = typeof view?.scrollBy === 'function' && target.getBoundingClientRect?.().height > 0;
        if (canMeasure) {
          measure();
          const gap = 24;
          const heading = includeHeading ? precedingHeading(target) : null;
          const tRect = target.getBoundingClientRect();
          const hRect = heading?.getBoundingClientRect();
          const minTop = heading ? stickySumHeight(heading) + gap : 0;
          const fitsWithHeading = Boolean(
            heading && (
              tRect.bottom - hRect.top <= view.innerHeight - minTop - 12 ||
              tRect.top - hRect.top <= view.innerHeight - minTop - 48
            )
          );
          const scrollAnchor = fitsWithHeading ? heading : target;
          const desiredTop = stickySumHeight(scrollAnchor) + gap;
          const currentTop = scrollAnchor.getBoundingClientRect().top;
          view.scrollBy({ top: currentTop - desiredTop, behavior: 'instant' });
          measure();
          const actualSticky = actualStickyBottom(scrollAnchor);
          const afterTop = scrollAnchor.getBoundingClientRect().top;
          if (afterTop < actualSticky + 16) {
            view.scrollBy({ top: afterTop - (actualSticky + gap), behavior: 'instant' });
          }
        } else {
          target.scrollIntoView?.({ block: 'start', behavior: 'instant' });
        }
        if (focus) {
          if (!target.matches?.('button,input,select,textarea,summary,a[href]') && !target.hasAttribute?.('tabindex')) target.tabIndex = -1;
          target.focus?.({ preventScroll: true });
        }
      }
      function ensureHeadingVisible(el) {
        if (!el || typeof view?.scrollBy !== 'function') return;
        const align = () => {
          if (!mounted || !el.isConnected) return;
          const heading = precedingHeading(el);
          if (!heading) return;
          measure();
          const rect = heading.getBoundingClientRect();
          const sticky = actualStickyBottom(heading);
          if (rect.top < sticky + 8 || rect.top < 0 || rect.bottom > view.innerHeight) {
            scrollClear(heading, { focus: false, includeHeading: false });
          }
        };
        align();
        view.requestAnimationFrame?.(align);
      }
      // Both shells rebuild choices asynchronously, including outside the authoring root.
      const phone = view.matchMedia('(max-width: 540px)');
      function fitBaseline(select) {
        if (!select.matches('#baseline,#package-baseline,#acceptance-baseline,#materials-before')) return;
        for (const option of select.options) {
          if (!option.value) continue;
          option.label = phone.matches ? option.text.replace(/, [0-9]{2}:[0-9]{2}/, '').replace('latest, draft changed', 'draft changed') : option.text;
        }
      }
      listen(phone, 'change', () => document.querySelectorAll('select').forEach(fitBaseline));
      const choices = new view.MutationObserver(changes => {
        for (const {target, addedNodes} of changes) {
          if (target.tagName === 'SELECT') { explainEmpty(target); fitBaseline(target); }
          for (const node of addedNodes) {
            if (node.tagName === 'SELECT') explainEmpty(node);
            for (const select of node.querySelectorAll?.('select:empty') ?? []) explainEmpty(select);
          }
        }
      });
      choices.observe(document.body, { childList: true, subtree: true });
      document.querySelectorAll('select').forEach(explainEmpty);
      const size = new view.ResizeObserver(measure);
      size.observe(bar);
      const activeSection = document.createElement('span');
      activeSection.className = 'bp-active-section';
      (bar.querySelector('#record-status') || nav).prepend(activeSection);
      const entries = [...nav.querySelectorAll('a[href^="#"]')].map(link => {
        const id = link.getAttribute('href').slice(1);
        const heading = scope.getElementById(id) ?? document.getElementById(id);
        link.title = link.textContent;
        link.setAttribute('aria-label', link.title);
        const marker = document.createElement('span');
        marker.className = 'bp-count-dot';
        marker.setAttribute('role', 'img');
        link.append(marker);
        const pane = heading.closest('[data-page],section');
        pane.dataset.page = id;
        return { id, link, heading, pane };
      });
      const extra = {
        'engagement-heading': '.bp-next,#resume-panel,#intake-panel,#agenda-panel',
        'save-private-heading': '#session-actions,[aria-labelledby="import-heading"]',
        'readiness-heading': '#readiness-summary',
      };
      for (const [id, selector] of Object.entries(extra)) {
        for (const pane of root.querySelectorAll(selector)) pane.dataset.page = id;
      }
      const panes = new Set([...root.querySelectorAll('[data-page]'), ...entries.map(entry => entry.pane)]);
      const byId = id => entries.find(entry => entry.id === id && !entry.link.hidden && !entry.pane.hidden);
      let selected = byId(view.location.hash.slice(1)) || entries[0];
      let all = false;
      function draw() {
        if (!mounted || !nav.isConnected) return;
        for (const pane of panes) pane.classList.toggle('bp-off-page', !all && pane.dataset.page !== selected.id);
        for (const { link, id } of entries) {
          if (!all && id === selected.id) link.setAttribute('aria-current', 'location');
          else link.removeAttribute('aria-current');
        }
        activeSection.textContent = all ? 'All sections' : selected.link.dataset.step + ' · ' + selected.link.title;
        const bounds = nav.getBoundingClientRect();
        const rect = selected.link.getBoundingClientRect();
        if (rect.left < bounds.left || rect.right > bounds.right) nav.scrollLeft += rect.left - bounds.left - (bounds.width - rect.width) / 2;
      }
      function choose(entry, focus, push = true) {
        if (!entry || !nav.isConnected) return;
        selected = entry;
        draw();
        if (push && view.location.hash !== '#' + entry.id) view.history.pushState(null, '', '#' + entry.id);
        if (!focus) return;
        const heading = entry.heading;
        heading.tabIndex = -1;
        scrollClear(heading, { focus: true, includeHeading: false });
      }
      function reveal(target) {
        const id = target?.closest?.('[data-page]')?.dataset.page;
        if (id) choose(byId(id), false);
      }
      listen(toggle, 'click', () => {
        all = !all;
        toggle.textContent = all ? 'Show one section' : 'Show all private sections';
        toggle.setAttribute('aria-pressed', String(all));
        draw();
        if (!all) choose(selected, true);
      });
      listen(document, 'click', event => {
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !nav.isConnected) return;
        const link = event.target.closest?.('a[href^="#"]');
        if (!link || link.closest('#package-reader')) return;
        if (link.getAttribute('href') === '#next-step') {
          const step = document.getElementById('next-step');
          if (!step) return;
          event.preventDefault();
          reveal(step);
          scrollClear(step, { focus: true, includeHeading: true });
          return;
        }
        const entry = byId(link.getAttribute('href').slice(1));
        if (entry) { event.preventDefault(); choose(entry, true); }
      });
      listen(view, 'hashchange', event => {
        // A newer section jump may already have focused an exact field.
        if (event.newURL && event.newURL !== view.location.href) return;
        const entry = byId(view.location.hash.slice(1));
        if (entry || !view.location.hash) choose(entry || entries[0], true, false);
      });
      listen(view, 'resize', () => { measure(); draw(); });
      return { reveal, scrollClear, ensureHeadingVisible, schedule: draw, open(options = {}) {
        const entry = options?.reset ? entries[0] : byId(view.location.hash.slice(1));
        selected = entry || entries[0];
        draw();
        if (options?.reset) view.history.replaceState(null, '', '#' + selected.id);
        else if (entry) choose(entry, true, false);
        else view.history.replaceState(null, '', '#' + selected.id);
      }, unmount() { size.disconnect(); choices.disconnect(); } };
    }
    const designPanel=mountDesignAids(root,adapter,() => renderAuthoring(),allowLocalDrafts);
    linkRankerPanel = mountLinkRanker(root, adapter, linkRanker, status, formatSuccessMessage, () => renderAuthoring());
    sectionPages = mountSectionPages();
    let last = adapter.snapshot();
    const unsubscribe = adapter.subscribe(next => {
      if (!mounted) return;
      const designChanged = next.design?.catalogGeneration !== last.design?.catalogGeneration
        || next.design?.bindingsGeneration !== last.design?.bindingsGeneration
        || next.design?.bindingsConfirmed !== last.design?.bindingsConfirmed
        || Boolean(next.design?.catalog) !== Boolean(last.design?.catalog)
        || JSON.stringify(next.design?.bindings ?? null) !== JSON.stringify(last.design?.bindings ?? null);
      const changed = next.revision !== last.revision || next.dirty !== last.dirty || next.blocked !== last.blocked || designChanged;
      const pendingCleared = Object.keys(last.pending).length > 0 && Object.keys(next.pending).length === 0;
      last = next;
      render();
      if (changed || pendingCleared) renderAuthoring();
    });
    render();
    renderAuthoring();
    function inspectMappingField(mappingId, fieldIndex, fieldName) {
      if (!mounted) return false;
      const key = `${mappingId}:${fieldIndex}`;
      const fieldChoice = scope.getElementById('field-edit-choice');
      if (fieldIndex >= 0 && fieldChoice && [...fieldChoice.options].some(o => o.value === key)) {
        fieldChoice.value = key;
        fieldChoice.dispatchEvent(new window.Event('change', { bubbles: true }));
        const targetInput = scope.querySelector('[name="fieldEdit.target"]') || fieldChoice;
        focusInput(targetInput);
        return true;
      }
      const addMapping = scope.getElementById('field-mapping');
      if (addMapping && [...addMapping.options].some(o => o.value === mappingId)) {
        addMapping.value = mappingId;
        addMapping.dispatchEvent(new window.Event('change', { bubbles: true }));
      }
      const addTarget = scope.querySelector('[name="field.target"]') || scope.getElementById('mapping-design-list');
      if (addTarget && fieldName && 'value' in addTarget && !addTarget.value) {
        addTarget.placeholder = fieldName;
      }
      if (addTarget) { focusInput(addTarget); return true; }
      return false;
    }
    function inspectMappingExample(mappingId, exampleIndex) {
      if (!mounted) return false;
      const key = `${mappingId}:${exampleIndex}`;
      const choice = scope.getElementById('golden-value-choice');
      if (exampleIndex >= 0 && choice && [...choice.options].some(o => o.value === key)) {
        choice.value = key;
        choice.dispatchEvent(new window.Event('change', { bubbles: true }));
        focusInput(choice);
        return true;
      }
      const designList = scope.getElementById('mapping-design-list');
      if (designList) { focusInput(designList); return true; }
      return false;
    }
    return { revealSection: sectionPages.reveal, scrollClear: sectionPages.scrollClear, openSection: sectionPages.open, inspectMappingField, inspectMappingExample, syncEmptySelects() { document.querySelectorAll?.('select').forEach(explainEmpty); }, pendingRowEdit, hasPendingRowEdit: () => Boolean(pendingRowEdit()), cancelRowEdit, render() { renderAuthoring(); sectionPages.schedule(); }, draftResponse, openBusinessFinding, openRecord: navigateFinding, clear: clearAuthoring, clearBankSelection() { if (mounted) scope.getElementById('question-bank').value = ''; }, setQuestionBank(entries) { if (!mounted) return; questionBank = entries; const select = scope.getElementById('question-bank'); select.replaceChildren(new window.Option('Choose a bank question','')); for (const question of entries) select.append(new window.Option(`${question.path}: ${question.question}`,question.path)); }, unmount() { if (!mounted) return; mounted = false; sectionPages.unmount(); designPanel.unmount(); linkRankerPanel.unmount(); unsubscribe(); clearDynamic(); clearDocCache(); lastChangeText = ''; clearReturnBar(); clearAllDryRunBoxes(); syncChangeNotice(); for (const [element, type, handler] of listeners) element.removeEventListener(type, handler); for (const [button, handler] of buttonListeners) button.removeEventListener('click', handler); buttonListeners = []; } };
  }
  function mountLinkRanker(root, adapter, config, statusEl, formatSuccessMessage, onApplied) {
    if (!config || (!config.lexical && !config.ai)) return { render() {}, clear() {}, unmount() {} };
    const document = root.ownerDocument;
    const anchor = root.querySelector('#trace-list')?.closest?.('section') ?? root.querySelector('#trace-list')?.parentElement ?? root.querySelector('#context-section');
    if (!anchor) return { render() {}, clear() {}, unmount() {} };
    let mounted = true;
    let busy = false;
    let serial = 0;
    let lastSessionEpoch = null;
    let lastEngagementId = null;
    let lastSnapshotGeneration = null;
    let lastSnapshotDigest = null;
    let lastRevision = null;
    let stagedAiPreview = null;
    let stagedAiCaptured = null;
    const listeners = [];
    const dynamicListeners = [];
    const listen = (el, type, fn, bucket = listeners) => {
      el.addEventListener(type, fn);
      bucket.push([el, type, fn]);
    };
    const clearDynamic = () => {
      for (const [el, type, fn] of dynamicListeners.splice(0)) el.removeEventListener(type, fn);
    };
    const captureDraftState = state => ({
      sessionEpoch: state.sessionEpoch ?? null,
      engagementId: state.document?.engagementId ?? null,
      snapshot: state.snapshot ? { digest: state.snapshot.digest, generation: state.snapshot.generation } : null,
      revision: state.revision ?? state.document?.revision?.number ?? null,
    });
    const sameCapturedDraft = (captured, state) => {
      if (!captured || !state?.document) return false;
      const next = captureDraftState(state);
      return captured.sessionEpoch === next.sessionEpoch
        && captured.engagementId === next.engagementId
        && captured.revision === next.revision
        && captured.snapshot?.generation === next.snapshot?.generation
        && captured.snapshot?.digest === next.snapshot?.digest;
    };
    const makeEl = (tag, text, className) => {
      const node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      if (className) node.className = className;
      return node;
    };

    const section = makeEl('section', undefined, 'bp-link-ranker');
    section.id = 'link-ranker-section';
    section.setAttribute('aria-labelledby', 'link-ranker-heading');
    const heading = makeEl('h3', 'Link suggestions (pilot)');
    heading.id = 'link-ranker-heading';
    const hint = makeEl('p', 'Starts blank and never auto-fills. Choose a relationship and source record, review both candidate records side by side, then click Use suggestion to apply the legal edit.', 'bp-hint');
    const controls = makeEl('div', undefined, 'bp-link-rank-controls');

    const relationLabel = makeEl('label', 'Relationship ');
    const relationSelect = makeEl('select');
    relationSelect.id = 'link-ranker-relation';
    relationSelect.name = 'linkRanker.relation';
    for (const [value, text] of [
      ['', 'Choose a relationship'],
      ['response_question', 'Response \u2192 Question (questionId)'],
      ['satisfied_by', 'Requirement \u2192 Deliverable (satisfied_by)'],
      ['tested_by', 'Requirement \u2192 Mapping (tested_by)'],
    ]) {
      const opt = makeEl('option', text);
      opt.value = value;
      relationSelect.append(opt);
    }
    relationLabel.append(relationSelect);

    const sourceLabel = makeEl('label', 'Source record ');
    const sourceSelect = makeEl('select');
    sourceSelect.id = 'link-ranker-source';
    sourceSelect.name = 'linkRanker.source';
    const blankSourceOpt = makeEl('option', 'Choose a source record');
    blankSourceOpt.value = '';
    sourceSelect.append(blankSourceOpt);
    sourceLabel.append(sourceSelect);
    controls.append(relationLabel, sourceLabel);

    let lexicalBtn = null;
    if (config.lexical) {
      lexicalBtn = makeEl('button', 'Rank candidates (lexical)');
      lexicalBtn.type = 'button';
      lexicalBtn.id = 'link-ranker-lexical-btn';
      controls.append(lexicalBtn);
    }
    let aiPreviewBtn = null;
    if (config.ai) {
      aiPreviewBtn = makeEl('button', 'Preview AI link ranking');
      aiPreviewBtn.type = 'button';
      aiPreviewBtn.id = 'link-ranker-ai-preview-btn';
      controls.append(aiPreviewBtn);
    }

    const panelStatus = makeEl('p', '', 'bp-hint');
    panelStatus.id = 'link-ranker-status';
    panelStatus.setAttribute('role', 'status');

    const previewBox = makeEl('div', undefined, 'bp-link-rank-preview');
    previewBox.id = 'link-ranker-ai-preview';
    previewBox.hidden = true;

    const resultsBox = makeEl('div', undefined, 'bp-link-rank-results');
    resultsBox.id = 'link-ranker-results';

    section.append(heading, hint, controls, panelStatus, previewBox, resultsBox);
    anchor.append(section);

    function sourceOptionsFor(doc, relation) {
      if (!doc || !relation) return [];
      if (relation === 'response_question') {
        return (doc.discovery?.responses ?? [])
          .filter(r => r.status === 'active')
          .map(r => [r.id, truncateSummaryText(`${r.text} (${displayIdentifier(r.respondentRole)})`, 100)]);
      }
      if (relation === 'satisfied_by' || relation === 'tested_by') {
        return (doc.scope?.requirements ?? [])
          .filter(r => r.status === 'active')
          .map(r => [r.id, truncateSummaryText(r.statement, 100)]);
      }
      return [];
    }

    function clearOutputs() {
      serial++;
      busy = false;
      stagedAiPreview = null;
      stagedAiCaptured = null;
      clearDynamic();
      previewBox.replaceChildren();
      previewBox.hidden = true;
      resultsBox.replaceChildren();
    }

    function resetBlank() {
      clearOutputs();
      relationSelect.value = '';
      sourceSelect.replaceChildren();
      const blank = makeEl('option', 'Choose a source record');
      blank.value = '';
      sourceSelect.append(blank);
      sourceSelect.value = '';
      panelStatus.textContent = '';
    }

    function populateSources(preserveSelection = false) {
      const state = adapter.snapshot();
      const prev = preserveSelection ? sourceSelect.value : '';
      sourceSelect.replaceChildren();
      const blank = makeEl('option', 'Choose a source record');
      blank.value = '';
      sourceSelect.append(blank);
      const opts = sourceOptionsFor(state.document, relationSelect.value);
      for (const [id, text] of opts) {
        const opt = makeEl('option', text);
        opt.value = id;
        sourceSelect.append(opt);
      }
      sourceSelect.value = preserveSelection && opts.some(([id]) => id === prev) ? prev : '';
    }

    function syncDisabled() {
      const state = adapter.snapshot();
      const locked = busy || !state.document || Boolean(state.blocked) || state.busy;
      relationSelect.disabled = locked;
      sourceSelect.disabled = locked || !relationSelect.value;
      const readyPair = !locked && Boolean(relationSelect.value) && Boolean(sourceSelect.value);
      if (lexicalBtn) lexicalBtn.disabled = !readyPair;
      if (aiPreviewBtn) aiPreviewBtn.disabled = !readyPair;
    }

    function renderAiPreview(result) {
      clearDynamic();
      previewBox.replaceChildren();
      if (!result) {
        previewBox.hidden = true;
        return;
      }
      previewBox.hidden = false;
      const dest = result.recipient
        ? `${result.recipient.kind} \u00b7 ${result.recipient.canonicalBaseUrl} \u00b7 ${result.recipient.requestedModel}`
        : 'configured destination';
      previewBox.append(
        makeEl('p', `Gate 1 preview (${result.role ?? 'ai'} \u00b7 D2 only \u00b7 request-local handles only): ${dest}`),
        makeEl('p', `Allowed handles: ${(result.handles ?? []).join(', ')}`, 'bp-hint'),
        makeEl('pre', result.preview?.body ?? ''),
      );
      const actions = makeEl('div', undefined, 'bp-link-rank-actions');
      const approveBtn = makeEl('button', 'Approve and run AI link ranking', 'bp-primary');
      approveBtn.type = 'button';
      approveBtn.id = 'link-ranker-ai-dispatch-btn';
      const cancelBtn = makeEl('button', 'Cancel preview');
      cancelBtn.type = 'button';
      listen(cancelBtn, 'click', () => {
        serial++;
        busy = false;
        stagedAiPreview = null;
        stagedAiCaptured = null;
        clearDynamic();
        previewBox.replaceChildren();
        previewBox.hidden = true;
        panelStatus.textContent = 'AI link ranking preview cancelled.';
        syncDisabled();
      }, dynamicListeners);
      listen(approveBtn, 'click', async () => {
        if (busy || !stagedAiPreview || !stagedAiCaptured) return;
        const snapNow = adapter.snapshot();
        if (!sameCapturedDraft(stagedAiCaptured, snapNow)) {
          clearOutputs();
          panelStatus.textContent = 'The engagement draft changed since preview. Request a fresh preview.';
          return;
        }
        const staged = stagedAiPreview;
        const captured = stagedAiCaptured;
        const reqSerial = ++serial;
        busy = true;
        syncDisabled();
        approveBtn.disabled = true;
        panelStatus.textContent = 'Running approved AI link ranking\u2026';
        try {
          const reply = await config.dispatchAi(staged.preview.handle, staged.preview.sha256);
          if (!mounted || reqSerial !== serial) return;
          if (!sameCapturedDraft(captured, adapter.snapshot())) {
            clearOutputs();
            panelStatus.textContent = 'The engagement draft changed during AI ranking. Request a fresh preview.';
            return;
          }
          stagedAiPreview = null;
          stagedAiCaptured = null;
          previewBox.replaceChildren();
          previewBox.hidden = true;
          if (!reply?.ok) {
            panelStatus.textContent = 'AI link ranking request was refused or returned an invalid reply.';
            return;
          }
          renderRanking(reply, captured);
          panelStatus.textContent = 'AI link suggestions ready. Review both candidate records before clicking Use suggestion.';
        } finally {
          if (mounted && reqSerial === serial) {
            busy = false;
            syncDisabled();
          }
        }
      }, dynamicListeners);
      actions.append(approveBtn, cancelBtn);
      previewBox.append(actions);
    }

    function renderRanking(result, captured) {
      clearDynamic();
      resultsBox.replaceChildren();
      if (!result) return;
      const source = result.source;
      const list = result.candidates ?? [];
      for (const item of list) {
        const card = makeEl('article', undefined, 'bp-link-rank-card');
        card.dataset.handle = item.handle;
        card.dataset.targetId = item.target.ref.id;
        const pair = makeEl('div', undefined, 'bp-link-rank-pair');

        const left = makeEl('div', undefined, 'bp-link-rank-side bp-link-rank-source');
        left.append(
          makeEl('h4', `Source (${source.ref.type})`),
          makeEl('p', source.title),
          makeEl('p', source.summary, 'bp-hint'),
        );

        const right = makeEl('div', undefined, 'bp-link-rank-side bp-link-rank-target');
        const badge = result.recommendedHandle === item.handle ? ' \u00b7 top suggestion' : '';
        right.append(
          makeEl('h4', `Candidate (${item.target.ref.type} \u00b7 ${item.handle} \u00b7 score ${item.score}${badge})`),
          makeEl('p', item.target.title),
          makeEl('p', item.target.summary, 'bp-hint'),
        );
        if (item.matchedTerms?.length) {
          right.append(makeEl('p', `Matched terms: ${item.matchedTerms.join(', ')}`, 'bp-hint'));
        }
        if (item.alreadyLinked) {
          right.append(makeEl('p', 'Already linked to this source record.', 'bp-hint'));
        }
        pair.append(left, right);

        const actions = makeEl('div', undefined, 'bp-link-rank-actions');
        const useBtn = makeEl('button', item.alreadyLinked ? 'Already linked' : 'Use suggestion', item.alreadyLinked ? '' : 'bp-primary');
        useBtn.type = 'button';
        useBtn.dataset.linkUse = item.target.ref.id;
        useBtn.dataset.linkHandle = item.handle;
        useBtn.disabled = item.alreadyLinked;
        listen(useBtn, 'click', async () => {
          if (busy || item.alreadyLinked) return;
          if (!sameCapturedDraft(captured, adapter.snapshot())) {
            clearOutputs();
            panelStatus.textContent = 'The engagement draft changed since ranking. Rank again before applying.';
            return;
          }
          busy = true;
          syncDisabled();
          useBtn.disabled = true;
          try {
            const applied = result.mode === 'ai' && result.reviewId
              ? await adapter.commitAiLinkRank(result.reviewId, item.handle, captured.snapshot, captured.sessionEpoch, captured.revision)
              : await adapter.applyLinkSuggestion({
                relation: result.relation,
                sourceId: source.ref.id,
                targetId: item.target.ref.id,
                expectedSourceDigest: source.digest,
                expectedTargetDigest: item.target.digest,
                expectedSessionEpoch: captured.sessionEpoch,
                expectedSnapshot: captured.snapshot,
                expectedRevision: captured.revision,
              });
            if (!mounted) return;
            if (!applied?.ok) {
              panelStatus.textContent = applied?.stale || applied?.error === 'session_changed'
                ? 'The engagement draft changed since ranking. Rank again before applying.'
                : applied?.error === 'stale_source' || applied?.error === 'stale_target'
                  ? 'A candidate record changed since ranking. Rank again before applying.'
                  : applied?.error === 'already_linked'
                    ? 'These records are already linked.'
                    : applied?.evidencePresent
                      ? 'Clear existing technical evidence before applying a link edit.'
                      : 'Link suggestion was not applied. Review pending edits and retry.';
              return;
            }
            resetBlank();
            const appliedMsg = result.mode === 'ai'
              ? `AI-attributed link applied via ${result.writePath}. The engagement is unsaved.`
              : `Link applied via ${applied.appliedLink?.writePath ?? result.writePath}. The engagement is unsaved.`;
            panelStatus.textContent = appliedMsg;
            if (statusEl) statusEl.textContent = formatSuccessMessage(appliedMsg);
            onApplied();
          } finally {
            if (mounted) {
              busy = false;
              syncDisabled();
            }
          }
        }, dynamicListeners);
        actions.append(useBtn);
        card.append(pair, actions);
        resultsBox.append(card);
      }

      if (result.noneOption) {
        const noneCard = makeEl('article', undefined, 'bp-link-rank-card bp-link-rank-none');
        noneCard.dataset.handle = 'none';
        const topNote = result.recommendedHandle === 'none' ? ' (recommended — no strong match)' : '';
        noneCard.append(makeEl('p', `${result.noneOption.label} \u00b7 score ${result.noneOption.score}${topNote}`));
        const keepUnlinkedBtn = makeEl('button', 'Keep unlinked (none)');
        keepUnlinkedBtn.type = 'button';
        keepUnlinkedBtn.dataset.linkNone = 'true';
        listen(keepUnlinkedBtn, 'click', () => {
          clearOutputs();
          panelStatus.textContent = 'Left unlinked (no edit applied).';
        }, dynamicListeners);
        noneCard.append(keepUnlinkedBtn);
        resultsBox.append(noneCard);
      }
    }

    listen(relationSelect, 'change', () => {
      clearOutputs();
      populateSources(false);
      panelStatus.textContent = '';
      syncDisabled();
    });
    listen(sourceSelect, 'change', () => {
      clearOutputs();
      panelStatus.textContent = '';
      syncDisabled();
    });

    if (lexicalBtn) {
      listen(lexicalBtn, 'click', async () => {
        if (busy || !relationSelect.value || !sourceSelect.value) return;
        const captured = captureDraftState(adapter.snapshot());
        const reqSerial = ++serial;
        busy = true;
        syncDisabled();
        panelStatus.textContent = 'Ranking candidates locally (lexical)\u2026';
        try {
          const reply = await adapter.rankLinksLexical(relationSelect.value, sourceSelect.value);
          if (!mounted || reqSerial !== serial) return;
          if (!sameCapturedDraft(captured, adapter.snapshot())) {
            clearOutputs();
            panelStatus.textContent = 'The engagement draft changed during ranking. Rank again.';
            return;
          }
          if (!reply?.ok) {
            panelStatus.textContent = 'Could not rank link candidates for the selected record.';
            return;
          }
          stagedAiPreview = null;
          stagedAiCaptured = null;
          previewBox.replaceChildren();
          previewBox.hidden = true;
          renderRanking(reply.result, captured);
          panelStatus.textContent = reply.result.candidates.length
            ? 'Lexical link suggestions ready (network-free). Review both records before clicking Use suggestion.'
            : 'No eligible target records found for this relationship.';
        } finally {
          if (mounted && reqSerial === serial) {
            busy = false;
            syncDisabled();
          }
        }
      });
    }

    if (aiPreviewBtn) {
      async function requestAiPreview(confirmationHandle) {
        if (busy || !relationSelect.value || !sourceSelect.value) return;
        const captured = captureDraftState(adapter.snapshot());
        const reqSerial = ++serial;
        busy = true;
        syncDisabled();
        panelStatus.textContent = 'Preparing Gate 1 AI link ranking preview\u2026';
        try {
          const reply = await config.previewAi(relationSelect.value, sourceSelect.value, confirmationHandle);
          if (!mounted || reqSerial !== serial) return;
          if (!sameCapturedDraft(captured, adapter.snapshot())) {
            clearOutputs();
            panelStatus.textContent = 'The engagement draft changed while preparing preview. Retry.';
            return;
          }
          if (reply?.code === 'confirm_false_positive' && reply.confirmationHandle) {
            clearDynamic();
            previewBox.replaceChildren();
            previewBox.hidden = false;
            previewBox.append(makeEl('p', 'Possible credential pattern flagged in D2 text. Confirm only reviewed false positives.'));
            if (Array.isArray(reply.matches) && reply.matches.length) {
              const list = makeEl('ul');
              for (const match of reply.matches) {
                list.append(makeEl('li', `${String(match.category ?? 'pattern').replaceAll('_', ' ')} in ${String(match.origin ?? 'field')}`));
              }
              previewBox.append(list);
            }
            const confirmBtn = makeEl('button', 'Confirm false positives and retry preview');
            confirmBtn.type = 'button';
            listen(confirmBtn, 'click', () => void requestAiPreview(reply.confirmationHandle), dynamicListeners);
            previewBox.append(confirmBtn);
            panelStatus.textContent = 'Review flagged patterns before previewing AI link ranking.';
            return;
          }
          if (!reply?.ok) {
            panelStatus.textContent = reply?.error === 'consent_required'
              ? 'Enable AI and grant Link ranking (D2) consent in AI consent before previewing.'
              : 'AI link ranking preview was refused. Check AI settings, D2 consent, and verified model authorization.';
            return;
          }
          resultsBox.replaceChildren();
          stagedAiPreview = reply;
          stagedAiCaptured = captured;
          renderAiPreview(reply);
          panelStatus.textContent = 'Review the Gate 1 wire preview (request-local handles only) before approving.';
        } finally {
          if (mounted && reqSerial === serial) {
            busy = false;
            syncDisabled();
          }
        }
      }
      listen(aiPreviewBtn, 'click', () => void requestAiPreview());
    }

    function render() {
      if (!mounted) return;
      const state = adapter.snapshot();
      const doc = state.document;
      section.hidden = !doc;
      if (!doc) {
        lastSessionEpoch = null;
        lastEngagementId = null;
        lastSnapshotGeneration = null;
        lastSnapshotDigest = null;
        lastRevision = null;
        resetBlank();
        return;
      }
      const nextEpoch = state.sessionEpoch ?? null;
      const nextEng = doc.engagementId ?? null;
      const nextGen = state.snapshot?.generation ?? null;
      const nextDigest = state.snapshot?.digest ?? null;
      const nextRev = state.revision ?? doc.revision?.number ?? null;
      if (nextEpoch !== lastSessionEpoch || nextEng !== lastEngagementId) {
        lastSessionEpoch = nextEpoch;
        lastEngagementId = nextEng;
        lastSnapshotGeneration = nextGen;
        lastSnapshotDigest = nextDigest;
        lastRevision = nextRev;
        resetBlank();
      } else if (nextGen !== lastSnapshotGeneration || nextDigest !== lastSnapshotDigest || nextRev !== lastRevision) {
        lastSnapshotGeneration = nextGen;
        lastSnapshotDigest = nextDigest;
        lastRevision = nextRev;
        clearOutputs();
        populateSources(true);
      } else {
        populateSources(true);
      }
      syncDisabled();
    }

    return {
      render,
      clear() {
        lastSessionEpoch = null;
        lastEngagementId = null;
        lastSnapshotGeneration = null;
        lastSnapshotDigest = null;
        lastRevision = null;
        resetBlank();
        syncDisabled();
      },
      unmount() {
        mounted = false;
        clearOutputs();
        for (const [el, type, fn] of listeners.splice(0)) el.removeEventListener(type, fn);
        section.remove();
      },
    };
  }
  function mountDesignSuggestions(root,adapter){
    const document=root.ownerDocument,node=id=>root.querySelector('#design-suggest-'+id),mapping=()=>root.querySelector('#design-mapping')?.value ?? '';
    if(!node('panel')||!adapter.previewDesignSuggestions)return {unmount(){}};
    let mounted=true,serial=0,localBusy=false,lastContext='',fieldKey='',proposalKey='';const optIns=new Set(),selected=new Set(),listeners=[],fieldListeners=[],proposalListeners=[];
    const listen=(element,event,handler,collection=listeners)=>{element.addEventListener(event,handler);collection.push([element,event,handler]);};
    const remove=collection=>{for(const [element,event,handler] of collection.splice(0))element.removeEventListener(event,handler);};
    const text=(tag,value)=>{const element=document.createElement(tag);element.textContent=value;return element;};
    const message=value=>{if(mounted)node('message').textContent=value;};
    const context=()=>{const state=adapter.snapshot();return JSON.stringify([state.design?.activation,state.design?.snapshot,state.design?.catalogGeneration,state.design?.bindingsGeneration,mapping()]);};
    function reset(cancel=true){if(cancel)serial++;fieldKey='';proposalKey='';optIns.clear();selected.clear();remove(fieldListeners);remove(proposalListeners);node('fields').replaceChildren();node('proposals').replaceChildren();node('canonical').textContent='';node('digest').textContent='';node('diff').textContent='';node('diagnostics').replaceChildren();}
    function render(){
      if(!mounted)return;const state=adapter.snapshot(),review=state.suggestions ?? {},configured=review.configured===true,basis=context();
      if(lastContext&&lastContext!==basis){reset(false);message('The design context changed. Request a fresh preview; manual input was kept.');}lastContext=basis;
      node('controls').hidden=!configured;node('availability').textContent=configured?'Scripted mock (replay) is configured. Suggestions are advisory; review and accept explicitly.':'Suggestions are not configured. Manual editing remains available.';
      const disabled=!state.document||!!state.blocked||state.busy||localBusy||review.working;
      for(const id of ['preview','request','selection-preview','accept'])node(id).disabled=!configured||disabled;
      node('preview').disabled=!configured||disabled||!mapping();node('request').disabled=!configured||disabled||!review.dispatchReady;
      node('poll').disabled=!configured||!state.document||localBusy||review.working;
      node('cancel').disabled=node('poll').disabled||!review.attemptId;
      const preview=review.mappingId===mapping()?review.requestPreview:null;
      node('canonical').textContent=preview?.canonicalRequest ?? '';node('digest').textContent=preview?.requestDigest ?? '';
      if(preview){const next=JSON.stringify(preview.fields);if(fieldKey!==next){fieldKey=next;remove(fieldListeners);node('fields').replaceChildren();
        for(const field of preview.fields.filter(row=>row.enumAvailable)){
          const input=document.createElement('input');input.type='checkbox';input.id='design-suggest-optin-'+field.key;input.checked=optIns.has(field.key);
          const label=document.createElement('label');label.htmlFor=input.id;label.append(input,text('span',`Include ${field.key[0]==='s'?'source':'target'} enum values for ${field.path} (${field.key})`));
          listen(input,'change',()=>{if(input.checked)optIns.add(field.key);else optIns.delete(field.key);adapter.discardDesignSuggestions?.();message('Enum opt-in changed. Preview the exact request again before requesting suggestions.');render();},fieldListeners);node('fields').append(label);
        }
      }}
      const canReview=!!preview&&review.attemptRequestDigest===preview.requestDigest&&review.mappingId===mapping();
      const ready=review.result?.state==='ready'&&canReview,nextProposal=ready?JSON.stringify([review.attemptId,review.result.batchDigest]):'';
      if(proposalKey!==nextProposal){proposalKey=nextProposal;selected.clear();remove(proposalListeners);node('proposals').replaceChildren();
        if(ready){const paths=new Map(preview.fields.map(field=>[field.key,field.path]));for(const proposal of review.result.suggestions){
          const item=document.createElement('li'),input=document.createElement('input');input.type='checkbox';input.id='design-suggest-choice-'+proposal.suggestionId;input.checked=false;
          const label=document.createElement('label');label.htmlFor=input.id;label.append(input,text('span',`${proposal.suggestionId}: ${paths.get(proposal.sourceFieldKey) ?? proposal.sourceFieldKey} → ${paths.get(proposal.targetFieldKey) ?? proposal.targetFieldKey} (${proposal.transformationType})`));
          item.append(label,text('p',proposal.rationale));if(proposal.lookup)item.append(text('pre',JSON.stringify(proposal.lookup,null,2)));listen(input,'change',()=>{if(input.checked)selected.add(proposal.suggestionId);else selected.delete(proposal.suggestionId);adapter.invalidateDesignSuggestionSelection?.();render();},proposalListeners);node('proposals').append(item);
        }}
      }
      const selection=review.selectionPreview;
      node('selection-preview').disabled=!configured||disabled||!ready||!selected.size;
      node('diff').textContent=selection?JSON.stringify(selection.fieldMappings,null,2):'';node('diagnostics').replaceChildren();
      if(selection){for(const [side,label] of [['before','Before'],['after','After']]){const result=selection.diagnostics;node('diagnostics').append(text('h6',`${label} — omitted: ${result[side+'Omitted']}`));const list=document.createElement('ul');for(const row of result[side])list.append(text('li',`${row.severity}: ${row.message} Next: ${row.nextAction}`));if(!result[side].length)list.append(text('li','No advisory findings.'));node('diagnostics').append(list);}}
      node('accept').disabled=!configured||disabled||review.acceptBlocked||!selection||!node('reviewer').value.trim()||JSON.stringify([...(selection.suggestionIds ?? [])].sort())!==JSON.stringify([...selected].sort());
    }
    async function command(action,success){
      if(localBusy)return;const request=++serial,basis=context();localBusy=true;render();
      try{const result=await action();if(!mounted||request!==serial)return;
        if(!result?.ok){message(result?.needsEdits?'Apply or discard pending manual edits before acceptance.':result?.needsConfirmation?'Finish or cancel the pending save/import confirmation first.':result?.uncertain||result?.needsRecovery?'Acceptance is unresolved. Check status or use the ordinary session review; do not resubmit.':designNotice(result));return;}
        const review=adapter.snapshot().suggestions;
        if(review?.result?.state==='accepted'){message(result.needsCurrentReview?'Accepted history was found, but the server document changed. Check the server session and complete the ordinary review before continuing.':`Accepted at revision ${review.result.revision}. The displayed document is current.`);return;}
        if(basis!==context()){message('The design context changed. Request a fresh preview.');return;}
        if(result.recovered&&!review?.attemptRequestDigest){message('A previous attempt was recovered for polling or cancellation. Cancel it and request a fresh reviewed preview before acceptance.');return;}
        const outcome=review?.result;
        if(outcome?.state==='unavailable'){const reasons={deadline:'deadline reached',not_configured:'not configured',adapter_failure:'adapter failure',replay_entry_missing:'scripted entry missing',replay_entry_reused:'scripted entry already used'};message(`Suggestions unavailable: ${reasons[outcome.reason] ?? 'attempt unavailable'}. Manual editing remains available.`);return;}
        if(outcome?.state==='rejected'){const reasons={invalid_response:'invalid response',invalid_candidate:'invalid candidate',response_too_large:'response too large'};message(`Suggestions rejected: ${reasons[outcome.reason] ?? 'response refused'}. No edit was accepted.`);return;}
        if(outcome?.state==='cancelled'){message('Suggestions cancelled. No mapping edit was requested.');return;}
        if(outcome?.state==='stale'){message('Suggestions are stale because the design binding changed. Request a fresh preview.');return;}
        if(outcome?.state==='ready'&&!outcome.suggestions.length){message('The scripted mock returned no suggestions. Continue with manual editing.');return;}
        message(success);
      }catch{message('Suggestions are unavailable. Manual editing remains available.');}finally{if(mounted){localBusy=false;render();}}
    }
    listen(root.querySelector('#design-mapping'),'change',()=>{reset();adapter.discardDesignSuggestions?.();message('Mapping changed. Preview a fresh suggestion request.');render();});
    listen(node('preview'),'click',()=>command(()=>adapter.previewDesignSuggestions(mapping(),[...optIns]),'Review the exact request. Enum opt-ins apply only to the selected side.'));
    listen(node('request'),'click',()=>command(()=>adapter.requestDesignSuggestions(),'Scripted mock request started. Check suggestion status; no edit has been accepted.'));
    listen(node('poll'),'click',()=>command(()=>adapter.pollDesignSuggestions(), 'Suggestion status refreshed. Select proposals explicitly before previewing acceptance.'));
    listen(node('cancel'),'click',()=>command(()=>adapter.cancelDesignSuggestions(),'Suggestions cancelled or rejected; no mapping edit was requested.'));
    listen(node('selection-preview'),'click',()=>command(()=>adapter.previewDesignSuggestionSelection([...selected]),'Review the complete proposed mapping and advisory diagnostics before accepting.'));
    listen(node('accept'),'click',()=>command(()=>adapter.acceptDesignSuggestions(node('reviewer').value),'Acceptance recorded.'));
    listen(node('reviewer'),'input',render);
    const unsubscribe=adapter.subscribe(render);render();
    return {unmount(){if(!mounted)return;mounted=false;serial++;unsubscribe();remove(listeners);remove(fieldListeners);remove(proposalListeners);adapter.discardDesignSuggestions?.();}};
  }
  // Compare paths only within the two explicitly bound objects. Never infer a
  // transformation, pick between ambiguous spellings or overwrite a used path.
  function localFieldPairs(mapping, sources, targets) {
    const unique = fields => {
      const names = new Map();
      for (const field of fields) {
        const key = field.path.toLowerCase().replace(/[_ -]/g, '');
        if (key) names.set(key, names.has(key) ? null : field);
      }
      return names;
    };
    const targetNames = unique(targets);
    const usedSource = new Set(mapping.fieldMappings.map(row => row.sourceField));
    const usedTarget = new Set(mapping.fieldMappings.map(row => row.targetField));
    const pairs = [];
    for (const [key, from] of unique(sources)) {
      const to = targetNames.get(key);
      if (from && to && !to.readOnly && from.type === to.type && !usedSource.has(from.path) && !usedTarget.has(to.path)) pairs.push([from, to]);
    }
    return pairs;
  }
  function missingInputDraft(mapping) {
    if (mapping.goldenCases.length >= 10) return null;
    for (const example of mapping.goldenCases) {
      const fields = example.input?.fields;
      if (!fields || Array.isArray(fields)) continue;
      const row = mapping.fieldMappings.find(item => item.isRequired && /^[a-zA-Z_]\w*$/.test(item.sourceField) && Object.hasOwn(fields, item.sourceField));
      if (!row) continue;
      const input = structuredClone(example.input);
      delete input.fields[row.sourceField];
      return { input, field: row.sourceField, name: example.name };
    }
    return null;
  }
  function mountDesignAids(root,adapter,onDraftBindingChange,allowLocalDrafts = false) {
    const document=root.ownerDocument;const node=id=>root.querySelector(`#design-${id}`);
    if(!node('aids') || !adapter.designDiagnostics)return {unmount(){}};
    let mounted=true,serial=0,draftBasis=null,lastContext='',bindingContext='',localBusy=false;
    const listeners=[],bindingListeners=[],draftListeners=[];let lastDraftPending=false,lastActivation=null;
    const context=()=>{const state=adapter.snapshot();return JSON.stringify([state.design?.activation,state.design?.snapshot,state.design?.catalogGeneration,state.design?.bindingsGeneration,!!state.design?.catalog]);};
    const selectedContext=()=>JSON.stringify([context(),node('mapping').value]);
    const listen=(element,type,handler,collection=listeners)=>{element.addEventListener(type,handler);collection.push([element,type,handler]);};
    const remove=collection=>{for(const [element,type,handler] of collection.splice(0))element.removeEventListener(type,handler);};
    const message=text=>{if(mounted)node('message').textContent=text;};
    function text(tag,value){const element=document.createElement(tag);element.textContent=value;return element;}
    function option(value,label){const element=text('option',label);element.value=value;return element;}
    // Keep one draft and one submission path. Only plain, flat cases can switch to the field form.
    function mountExampleEditor() {
      const editor = node('example-editor'), start = node('example-start');
      if (!editor || !allowLocalDrafts) return null;
      const form = node('example-form'), advanced = node('example-json'), note = node('example-note');
      const name = node('draft-name'), input = node('draft-input'), expected = node('draft-expected');
      const kind = node('example-kind'), error = node('example-error');
      const rows = side => node('example-' + side);
      const sides = ['input', 'output'];
      let lastKind = '';
      function focus(field) {
        field.scrollIntoView({ block: 'center' });
        field.focus({ preventScroll: true });
      }
      function problem(field, reason) {
        const anchor = field.closest('label') ?? field;
        const row = field.closest('.bp-example-row');
        if (row) row.append(note);
        else if (editor.contains(anchor)) anchor.after(note);
        else editor.after(note);
        note.textContent = reason;
        focus(field);
        return false;
      }
      function setMode(mode) {
        delete note.dataset.saved;
        editor.after(note);
        editor.hidden = mode === 'closed';
        start.hidden = mode === 'form';
        form.hidden = mode !== 'form';
        advanced.hidden = mode !== 'json';
        start.textContent = mode === 'closed' ? 'Write a test example' : 'Use the field form';
        note.textContent = '';
      }
      function reset() {
        setMode('closed');
        for (const side of sides) {
          rows(side).replaceChildren();
          node(side + '-options').replaceChildren();
        }
        error.value = kind.value = lastKind = '';
      }
      function addRow(side, key = '', value = '') {
        const row = text('div', '');
        row.className = 'bp-example-row';
        const field = document.createElement('input');
        field.type = 'text';
        field.maxLength = 20000;
        field.setAttribute('list', 'design-' + side + '-options');
        field.placeholder = 'Pick or type a field';
        field.value = key;
        const type = document.createElement('select');
        for (const [id, label] of [['text','Text'],['number','Number'],['boolean','Boolean'],['null','Null']]) type.append(option(id, label));
        type.value = value === null ? 'null' : typeof value === 'string' ? 'text' : typeof value;
        const cell = document.createElement('input');
        cell.maxLength = 20000;
        cell.value = value === null ? '' : String(value);
        const removeRow = text('button', 'Remove');
        removeRow.type = 'button';
        removeRow.dataset.remove = side;
        for (const [control, column, title] of [[field, 'key', 'Field name'], [type, 'type', 'Type'], [cell, 'value', 'Value']]) {
          const label = text('label', title);
          control.dataset.column = column;
          label.append(control);
          row.append(label);
        }
        row.append(removeRow);
        rows(side).append(row);
        hint(row);
        return field;
      }
      const column = (row, id) => row.querySelector('[data-column="' + id + '"]');
      function hint(row) {
        const type = column(row, 'type').value;
        column(row, 'value').placeholder = { text: 'Text', number: 'e.g. 12.50', boolean: 'true or false', null: 'Leave empty' }[type];
      }
      function fillOptions() {
        const state = adapter.snapshot();
        const mapping = state.document?.technical?.mappings.find(item => item.id === draftBasis?.mappingId);
        for (const side of sides) {
          const list = node(side + '-options');
          list.replaceChildren();
          if (!mapping || draftBasis.context !== selectedContext()) continue;
          const from = side === 'input';
          const object = catalogObject(root, state.design, from ? mapping.sourceObjectId : mapping.targetObjectId);
          const fields = object?.fields ?? [];
          const keys = new Set(mapping.fieldMappings.map(row => from ? row.sourceField : row.targetField));
          for (const field of fields) {
            if (!from && field.readOnly) keys.delete(field.path);
            else keys.add(field.path);
          }
          for (const key of keys) {
            if (list.children.length === 500) break;
            if (typeof key === 'string' && !/[.[\]\r\n]/.test(key)) list.append(option(key, key));
          }
        }
      }
      function readRows(side) {
        return [...rows(side).children].map(row => ({
          key: column(row, 'key'), type: column(row, 'type').value, value: column(row, 'value'),
        }));
      }
      function fields(side, validate) {
        const result = Object.create(null);
        for (const { key, type, value } of readRows(side)) {
          if (!key.value && !value.value && type === 'text') continue;
          if (!key.value.trim()) return validate && problem(key, 'Name the field or remove this row.');
          if (['constructor', 'prototype', '__proto__'].includes(key.value)) return validate && problem(key, 'This name is reserved. Use another field name.');
          if (Object.hasOwn(result, key.value)) return validate && problem(key, 'This field already appears on this side. Give each field a unique name.');
          const raw = value.value;
          if (type === 'text') result[key.value] = raw;
          else if (type === 'null' && !raw) result[key.value] = null;
          else if (type === 'boolean' && ['true', 'false'].includes(raw)) result[key.value] = raw === 'true';
          else if (type === 'number') {
            try {
              const parsed = adapter.readExampleObject('{"n":' + raw + '}');
              if (Object.keys(parsed).length !== 1 || typeof parsed.n !== 'number') throw new Error();
              result[key.value] = parsed.n;
            } catch { return validate && problem(value, 'Enter a number the file can store exactly, or choose Text to preserve the digits.'); }
          } else return validate && problem(value, type === 'boolean' ? 'Enter true or false.' : 'Leave the value empty for Null.');
        }
        return result;
      }
      function encode(side, validate, complete) {
        if (side === 'input') {
          const values = fields(side, validate);
          return values && JSON.stringify({ fields: values, metadata: {} }, null, 2);
        }
        if (!kind.value) return complete ? problem(kind, 'Choose the expected outcome before adding this example.') : '';
        if (kind.value === 'error') {
          if (complete && !error.value.trim()) return problem(error, 'Enter the expected error message.');
          return JSON.stringify({ error: error.value }, null, 2);
        }
        const values = fields(side, validate);
        if (complete && values && !Object.keys(values).length) return problem(rows(side).querySelector('input') ?? node('add-output'), 'Add an expected output field.');
        return values && JSON.stringify({ fields: values }, null, 2);
      }
      function update(side) {
        note.textContent = '';
        const raw = encode(side, false, false);
        const area = side === 'input' ? input : expected;
        area.value = raw || '';
        // Even an incomplete or duplicate row must count as pending and survive a refused submission.
        const pending = raw === false ? JSON.stringify(readRows(side).map(({key, type, value}) => [key.value, type, value.value])) : raw;
        adapter.setPending('designDraft.' + (side === 'input' ? 'input' : 'expected'), pending);
      }
      function prepare(complete) {
        if (form.hidden) return true;
        if (complete && !name.value.trim()) return problem(name, 'Name this example so reviewers can identify it.');
        const left = encode('input', true, complete);
        if (left === false) return false;
        const right = encode('output', true, complete);
        if (right === false) return false;
        input.value = left;
        expected.value = right;
        return true;
      }
      function outcome() {
        lastKind = kind.value;
        node('output-group').hidden = lastKind !== 'fields';
        node('error-group').hidden = lastKind !== 'error';
        if (lastKind === 'fields' && !rows('output').children.length) addRow('output');
      }
      function open() {
        const flat = values => values && typeof values === 'object' && !Array.isArray(values) &&
          Object.keys(values).length <= 100 && Object.entries(values).every(([key, value]) =>
            key.trim() && !/[\r\n]/.test(key) && (value === null || (typeof value !== 'object' && !/[\r\n]/.test(String(value)))));
        let left, right;
        try {
          left = adapter.readExampleObject(input.value);
          right = expected.value.trim() ? adapter.readExampleObject(expected.value) : null;
          if (!flat(left.fields) || !flat(left.metadata) || Object.keys(left.metadata).length || Object.keys(left).length !== 2 ||
              (right && (Object.keys(right).length !== 1 || !(flat(right.fields) || (typeof right.error === 'string' && !/[\r\n]/.test(right.error) && right.error.length <= 200))))) throw new Error();
        } catch {
          setMode('json');
          return problem(input, 'Keep this example in JSON to preserve the full input and expected outcome. The field form handles simple values only.');
        }
        setMode('form');
        fillOptions();
        for (const side of sides) rows(side).replaceChildren();
        for (const [key, value] of Object.entries(left.fields)) addRow('input', key, value);
        if (!rows('input').children.length) addRow('input');
        for (const [key, value] of Object.entries(right?.fields ?? {})) addRow('output', key, value);
        kind.value = !right ? '' : right.fields ? 'fields' : 'error';
        error.value = right?.error ?? '';
        outcome();
        focus(name.value && !kind.value ? kind : name);
        return true;
      }
      listen(start, 'click', () => {
        const mappingId = node('mapping').value;
        const state = adapter.snapshot();
        if (!mappingId) return problem(node('mapping'), 'Choose a mapping before writing a test example.');
        if (!editor.hidden && draftBasis?.context !== selectedContext()) return problem(node('draft-discard'), 'This draft belongs to an earlier selection. Copy it before discarding it.');
        if (editor.hidden) {
          draftBasis = { context: selectedContext(), snapshot: structuredClone(state.design.snapshot), mappingId };
          input.value = JSON.stringify({ fields: {}, metadata: {} }, null, 2);
          for (const id of ['draft-name', 'draft-input', 'draft-expected']) adapter.setPending('designDraft.' + id.slice(6), node(id).value);
        }
        open();
      });
      for (const side of sides) {
        listen(node('add-' + side), 'click', () => {
          if (rows(side).children.length >= 100) return problem(node('example-advanced'), 'Use JSON to enter more than 100 fields.');
          focus(addRow(side));
          update(side);
        });
        listen(rows(side), 'input', event => {
          if (event.target.dataset.column === 'type') hint(event.target.closest('.bp-example-row'));
          update(side);
        });
        listen(rows(side), 'click', event => {
          if (event.target.dataset.remove !== side) return;
          const row = event.target.closest('.bp-example-row');
          if ((column(row, 'key').value || column(row, 'value').value || column(row, 'type').value !== 'text') &&
              !document.defaultView.confirm('Remove this ' + side + ' field from the draft?')) return;
          const next = row.nextElementSibling?.querySelector('input') ?? node('add-' + side);
          row.remove();
          focus(next);
          update(side);
        });
      }
      listen(error, 'input', () => update('output'));
      listen(kind, 'change', () => {
        const hasValues = lastKind === 'error' ? Boolean(error.value) :
          readRows('output').some(row => row.key.value || row.value.value || row.type !== 'text');
        if (hasValues && !document.defaultView.confirm('Clear the previous expected outcome from this draft?')) { kind.value = lastKind; return; }
        error.value = '';
        rows('output').replaceChildren();
        outcome();
        update('output');
      });
      listen(node('example-advanced'), 'click', () => {
        if (!prepare(false)) return;
        setMode('json');
        focus(input);
      });
      reset();
      return { open, reset, fillOptions, prepare, active: () => !editor.hidden,
        saved() {
          reset();
          note.dataset.saved = 'true';
          note.textContent = 'Example added to the working draft. Run checks to compare the actual result with your expected outcome.';
          start.focus();
        },
        sync(disabled) {
          start.disabled = disabled;
          for (const control of form.querySelectorAll('input, select, button')) control.disabled = disabled;
          for (const control of [name, input, expected, node('draft-discard')]) control.disabled = disabled;
        } };
    }
    const exampleEditor = mountExampleEditor();
    const localPreview = node('local-preview');
    const localRun = node('local-run');
    const localListeners = [];
    function clearLocalPreview() {
      remove(localListeners);
      localPreview?.replaceChildren();
    }
    function localDrafts() {
      clearLocalPreview();
      const state = adapter.snapshot();
      const { design } = state;
      const mappingId = node('mapping').value;
      const mapping = state.document?.technical?.mappings?.find(row => row.id === mappingId && row.status === 'active');
      if (!mapping || localBusy || state.busy || state.blocked) {
        message('Choose an active mapping before drafting.');
        return;
      }
      const basis = selectedContext();
      const changed = () => {
        const latest = adapter.snapshot();
        return !mounted || localBusy || latest.blocked || latest.busy || basis !== selectedContext();
      };
      const note = text('p', 'Local suggestions only. Apply fills the existing form for you to review. Nothing has been added.');
      note.setAttribute('role', 'status');
      localPreview.append(note);
      function control(label, action) {
        const button = text('button', label);
        button.type = 'button';
        listen(button, 'click', () => {
          if (changed()) { note.textContent = 'The mapping changed. Preview again.'; return; }
          action();
        }, localListeners);
        return button;
      }
      const source = catalogObject(root, design, mapping.sourceObjectId);
      const target = catalogObject(root, design, mapping.targetObjectId);
      if (!source || !target) {
        localPreview.append(text('p', 'For field suggestions, import and review the catalog bindings for both objects.'));
      } else {
        localPreview.append(text('p', 'Source · ' + design.catalog.label + ' · ' + mappingObjectLabel(source.apiObject) + ' → ' + mappingObjectLabel(target.apiObject)));
        const pairs = localFieldPairs(mapping, source.fields, target.fields);
        if (!pairs.length) localPreview.append(text('p', 'No unique, same-type name matches remain. You can still enter paths manually.'));
        for (const [from, to] of pairs.slice(0, 20)) {
          const row = text('div', '');
          row.className = 'bp-pair';
          const label = from.path + ' → ' + to.path;
          const apply = control('Apply field pair', () => {
            const pending = adapter.snapshot().pending;
            if (Object.keys(pending).some(key => key.startsWith('field.') && (key !== 'field.mapping' || pending[key] !== mappingId))) {
              note.textContent = 'Keep or clear the current field draft before applying a pair.';
              return;
            }
            const fromInput = root.querySelector('[name="field.source"]');
            const toInput = root.querySelector('[name="field.target"]');
            if (fromInput.value || toInput.value) {
              note.textContent = 'Keep or clear both field paths first.';
              return;
            }
            const select = root.querySelector('#field-mapping');
            if (![...select.options].some(option => option.value === mappingId)) {
              note.textContent = 'The mapping is no longer available. Choose a current mapping.';
              return;
            }
            for (const [field, value] of [[select, mappingId], [fromInput, from.path], [toInput, to.path]]) {
              field.value = value;
              field.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
            }
            note.textContent = 'Review both paths and transformation before adding a field.';
            fromInput.scrollIntoView({ block: 'center' });
            fromInput.focus({ preventScroll: true });
          });
          apply.setAttribute('aria-label', 'Apply field pair · ' + label);
          row.append(text('strong', label), text('p', 'Unique name match · ' + from.type + '. Check meaning and transformation.'), apply);
          localPreview.append(row);
        }
        if (pairs.length > 20) localPreview.append(text('p', 'Showing the first 20 of ' + pairs.length + ' matches.'));
      }
      const draft = missingInputDraft(mapping);
      if (!draft) {
        localPreview.append(text('p', 'A missing-field test needs an example with a required top-level input and room for another example.'));
        return;
      }
      const example = text('div', '');
      example.className = 'bp-test-example';
      example.append(text('strong', 'Try a missing field · ' + draft.field), text('p', 'Source · ' + draft.name +
        '. Omit this input to check missing data. You decide the expected result.'), text('pre', JSON.stringify(draft.input, null, 2)));
      example.append(control('Apply test draft', () => {
        if (draftBasis || exampleEditor?.active() || ['draft-input', 'draft-expected', 'draft-name'].some(id => node(id).value)) {
          note.textContent = 'Keep or clear the current example draft before applying another.';
          return;
        }
        draftBasis = { context: basis, snapshot: structuredClone(design.snapshot), mappingId };
        node('draft-name').value = 'Missing ' + draft.field;
        node('draft-input').value = JSON.stringify(draft.input, null, 2);
        for (const id of ['draft-name', 'draft-input', 'draft-expected']) adapter.setPending('designDraft.' + id.slice(6), node(id).value);
        exampleEditor?.open();
        message('Review the draft input. Supply the expected fields or error yourself before adding the example.');
      }));
      localPreview.append(example);
    }
    if (localRun && allowLocalDrafts) {
      localRun.hidden = false;
      listen(localRun, 'click', localDrafts);
    }
    function invalidate(cancel=true){clearLocalPreview();if(cancel)serial++;draftBasis=null;exampleEditor?.fillOptions();remove(draftListeners);node('drafts').replaceChildren();node('diagnostics').replaceChildren();}
    function render(){
      if(!mounted)return;const state=adapter.snapshot(),design=state.design;
      const activation=JSON.stringify(design?.activation ?? null),draftPending=Object.keys(state.pending ?? {}).some(key=>key.startsWith('designDraft.'));
      if(lastActivation!==null && lastActivation!==activation){exampleEditor?.reset();draftBasis=null;remove(draftListeners);for(const id of ['draft-name','draft-input','draft-expected','review-role','review-statement','catalog-file'])node(id).value='';}
      else if((draftBasis || exampleEditor?.active()) && lastDraftPending && !draftPending && !localBusy){exampleEditor?.reset();draftBasis=null;for(const id of ['draft-name','draft-input','draft-expected'])node(id).value='';}
      const prevActivation = lastActivation;
      lastActivation=activation;lastDraftPending=draftPending;
      const nextContext = context();
      if(lastContext!==nextContext){
        if(lastContext && prevActivation !== null && prevActivation === activation && state.document){
          invalidate(false);
          message('The design context changed. Existing typed input was kept; request a fresh preview.');
        } else {
          invalidate(false);
        }
        lastContext=nextContext;
      }
      const selected=node('mapping').value;const ids=(state.document?.technical?.mappings ?? []).filter(row=>row.status==='active').map(row=>row.id);
      const mappingName = mappingNames(state.document?.technical);
      node('mapping').replaceChildren(option('','Choose a mapping'),...ids.map(id=>option(id,mappingName({id}))));node('mapping').value=ids.includes(selected)?selected:'';
      const disabled=!state.document || !!state.blocked || state.busy || localBusy;
      if (localRun) localRun.disabled = disabled;
      exampleEditor?.sync(disabled);
      for(const id of ['catalog-import','catalog-clear','catalog-bind','diagnostics-run','drafts-run','draft-add','review-record'])node(id).disabled=disabled;
      node('catalog-bind').disabled=disabled || !design?.catalog;
      node('catalog-state').textContent=design?.catalog?`Confirmed session catalog: ${design.catalog.label}. Origin: ${design.catalog.origin}. ${design.catalog.origin==='operator_supplied'?'Operator-supplied catalog may contain customer-specific fields. ':''}Choices are ephemeral.`:'Catalog choices are unknown. Import catalog to use catalog-dependent aids. Catalog-independent diagnostics and manual editing remain available.';
      const key=JSON.stringify([design?.activation,design?.catalogGeneration,design?.bindingsGeneration,!!design?.catalog,design?.bindings,state.document?.technical?.objects]);
      if(bindingContext!==key){bindingContext=key;remove(bindingListeners);node('bindings').replaceChildren();
        if(design?.catalog){
          const proposals=proposeDesignBindings(state.document,design.catalog);
          const catalog=design.catalog;
          for(const [index,proposal] of proposals.entries()){
            const label=text('label',`Catalog object for ${proposal.objectId}${proposal.candidates.length>1?' — ambiguous; choose explicitly':''}`);
            const select=document.createElement('select');select.id=`design-binding-${index}`;label.htmlFor=select.id;
            select.append(option('','Unbound'));
            const choices=catalog.systems.flatMap(system=>system.objects.map(object=>({system,object})));
            for(const {system,object} of choices)select.append(option(JSON.stringify({systemKey:system.systemKey,objectKey:object.objectKey}),`${system.label} / ${object.objectKey} (${object.apiObject})`));
            const bound=design.bindings?.[proposal.objectId];select.value=bound?JSON.stringify(bound):design.bindingsConfirmed?'':proposal.candidates.length===1?JSON.stringify(proposal.candidates[0]):'';
            select.dataset.objectId=proposal.objectId;
            node('bindings').append(label,select);
            const preview=text('pre','');const refresh=()=>{const value=choices.find(({system,object})=>JSON.stringify({systemKey:system.systemKey,objectKey:object.objectKey})===select.value);preview.textContent=value?value.object.fields.map(field=>`${field.path}: ${field.type}`).join('\n'):'';};
            const onDraftChange=()=>{clearLocalPreview();refresh();exampleEditor?.fillOptions();onDraftBindingChange?.();};
            listen(select,'change',onDraftChange,bindingListeners);refresh();node('bindings').append(preview);
          }
        }
      }
    }
    async function command(action,success,{selection=false}={}){
      if(localBusy)return;const request=++serial,basis=selection?selectedContext():context();localBusy=true;render();
      try{const result=await action();if(!mounted || request!==serial)return;
        if(!result.ok){message(designNotice(result));return;}
        // Tracked catalog/review commands deliberately change context themselves.
        if(selection && basis!==selectedContext()){message(designNotice({stale:true}));return;}
        success(result);
      }catch{message(designNotice({code:'design_result_unavailable'}));}
      finally{if(mounted){localBusy=false;render();}}
    }
    listen(node('catalog-import'),'click',async()=>{
      const file=node('catalog-file').files?.[0];if(!file){message('Choose a catalog file first.');return;}
      if(file.size>2*1024*1024){message(designNotice({error:'catalog_too_large'}));return;}
      const basis=context();const request=++serial;let bytes;try{bytes=new Uint8Array(await file.arrayBuffer());}catch{message(designNotice({error:'invalid_catalog'}));return;}
      if(!mounted || request!==serial || basis!==context()){message(designNotice({stale:true}));return;}
      await command(()=>adapter.importDesignCatalog(bytes),()=>message('Catalog imported into this session only. Review bindings before applying them.'));
    });
    listen(node('catalog-clear'),'click',()=>command(()=>adapter.clearDesignCatalog(),()=>message('Session catalog cleared. Manual editing remains available.')));
    listen(node('catalog-bind'),'click',()=>{
      const bindings=Object.create(null);
      for(const select of node('bindings').children)if(select.tagName==='SELECT' && select.value)bindings[select.dataset.objectId]=JSON.parse(select.value);
      return command(()=>adapter.bindDesignCatalog(bindings),()=>message('Reviewed bindings applied to this session only.'));
    });
    listen(node('diagnostics-run'),'click',()=>command(()=>adapter.designDiagnostics(),result=>{
      node('diagnostics').replaceChildren(...result.diagnostics.map(row=>text('li',`${row.severity}: ${row.code} — ${row.message} Next: ${row.nextAction}`)));
      message(`Advisory diagnostics refreshed. Omitted: ${result.omitted}.`);
    }));
    listen(node('mapping'),'change',()=>{invalidate();message('Mapping selection changed. Request a fresh draft preview.');});
    listen(node('drafts-run'),'click',()=>{
      const mappingId=node('mapping').value;if(!mappingId){message('Choose a mapping first.');return;}
      return command(()=>adapter.designDrafts(mappingId),result=>{
        node('drafts').replaceChildren();remove(draftListeners);
        if(!result.drafts.length){message('No draft inputs are available. The existing worker limit is ten golden cases. Manual editing remains available.');return;}
        const basis=selectedContext();
        for(const draft of result.drafts){const item=text('li',`${draft.draftId}: ${draft.reason}`);const preview=text('pre',JSON.stringify(draft.input,null,2));const button=text('button','Edit this draft');button.type='button';
          listen(button,'click',()=>{
            if(!mounted || basis!==selectedContext()){message(designNotice({stale:true}));return;}
            if(exampleEditor?.active() || node('draft-input').value || node('draft-expected').value){message('Discard the existing draft editor explicitly before choosing another draft.');return;}
            node('draft-input').value=JSON.stringify(draft.input,null,2);node('draft-name').value=draft.draftId;node('draft-expected').value='';draftBasis={context:basis,snapshot:structuredClone(adapter.snapshot().design.snapshot),mappingId};
            for(const id of ['draft-name','draft-input','draft-expected'])adapter.setPending?.(`designDraft.${id.slice(6)}`,node(id).value); exampleEditor?.open();
            message('Review the input and enter the expected result yourself before adding.');
          },draftListeners);item.append(preview,button);node('drafts').append(item);}
      },{selection:true});
    });
    for(const id of ['draft-name','draft-input','draft-expected'])listen(node(id),'input',()=>{if(draftBasis)adapter.setPending?.(`designDraft.${id.slice(6)}`,node(id).value);});
    listen(node('draft-discard'),'click',()=>{
      exampleEditor?.reset();
      draftBasis=null;
      for(const id of ['draft-name','draft-input','draft-expected'])node(id).value='';
      adapter.discardDesignDraft?.();
      message('Draft preview discarded.');
      if (exampleEditor) node('example-start').focus();
    });
    listen(node('draft-add'),'click',()=>{
      if(!draftBasis || draftBasis.context!==selectedContext()){message(designNotice({stale:true}));return;}
      if (exampleEditor && !exampleEditor.prepare(true)) return;
      const basis=draftBasis;
      const submitted=['draft-name','draft-input','draft-expected'].map(id=>node(id).value);
      let added = false;
      return command(() => adapter.addDesignDraft(basis.mappingId, ...submitted, basis.snapshot), () => {
        draftBasis = null;
        if (['draft-name','draft-input','draft-expected'].some((id,index) => node(id).value !== submitted[index])) {
          message('Example added. Newer typed input was kept. Request a fresh preview before another insertion.');
          return;
        }
        for (const id of ['draft-name','draft-input','draft-expected']) node(id).value = '';
        added = true;
        message('Reviewed example added through the manual edit route. The engagement is unsaved.');
      }).then(() => { if (mounted && added) exampleEditor?.saved(); });
    });
    listen(node('review-record'),'click',()=>command(()=>adapter.reviewDesignTests(node('mapping').value,node('review-role').value,node('review-statement').value),()=>message('Operator-recorded synthetic test review added. Session checks are preserved; this does not authenticate the reviewer.')));
    const suggestionPanel=mountDesignSuggestions(root,adapter);
    const unsubscribe=adapter.subscribe(render);render();
    return {unmount(){if(!mounted)return;mounted=false;serial++;clearLocalPreview();suggestionPanel.unmount();unsubscribe();remove(listeners);remove(bindingListeners);remove(draftListeners);adapter.endDesignActivation?.();}};
  }
  // Each launcher picks its own port. Do not discover services, transmit state,
  // store the address, or navigate the current tab. Only the user follows a link.
  function mountCompanion(document, currentOrigin, id, name, command) {
    const panel = document.getElementById(id);
    if (!panel) return;
    if (command && document.querySelector?.('meta[name="blueprint-managed"]')) {
      const tools = document.createElement('div');
      tools.className = 'bp-finish-actions';
      const status = document.createElement('span');
      status.setAttribute('role', 'status');
      for (const action of ['other', 'stop']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = action === 'other' ? 'Open ' + name : 'Stop Blueprint';
        button.addEventListener('click', async () => {
          if (action === 'stop' && !document.defaultView.confirm('Stop both Blueprint apps? Unsaved work in all tabs will be lost. Save first.')) return;
          button.disabled = true;
          try {
            if (!(await command(action)).ok) throw Error();
            status.textContent = action === 'stop' ? 'Stopping Blueprint. Close these tabs.' : 'See Start Blueprint for the address if a tab does not open.';
          } catch { status.textContent = 'Check the Start Blueprint window.'; }
          finally { button.disabled = false; }
        });
        tools.append(button);
      }
      tools.append(status);
      const help = panel.querySelector('p');
      help.textContent = 'Use Open ' + name + ' at the top of this page. Keep this tab open. No work or permissions move between apps.';
      document.querySelector('h1').parentElement.after(tools);
      return;
    }
    const field = document.createElement('input');
    field.type = 'url';
    field.autocomplete = 'off';
    field.spellcheck = false;
    field.maxLength = 40;
    const label = document.createElement('label');
    label.append('Address printed by the other launcher', field);
    const hint = document.createElement('p');
    hint.id = id + '-hint';
    hint.className = 'bp-hint';
    hint.setAttribute('role', 'status');
    field.setAttribute('aria-describedby', hint.id);
    const link = document.createElement('a');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Open ' + name + ' in a new tab ↗';
    function update() {
      link.hidden = true;
      link.removeAttribute('href');
      const address = field.value.trim();
      const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/.exec(address);
      const port = Number(match?.[1]);
      const origin = 'http://127.0.0.1:' + port;
      if (!match || port < 1024 || port > 65535 || origin === currentOrigin) {
        hint.textContent = !address ? 'Paste only the local address from your own launch window.'
          : 'Use the other app’s full http://127.0.0.1 address and port, without extra paths or parameters.';
        return;
      }
      hint.textContent = 'Check that this is the address printed for ' + name + '. Your current tab stays open.';
      link.href = origin + '/';
      link.hidden = false;
    }
    field.addEventListener('input', update);
    update();
    panel.append(label, hint, link);
  }
  function formatDiagnosticValue(value) {
    if (value === undefined) return '(missing)';
    if (value === null) return 'null';
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  function stripQuotes(text) {
    const trimmed = String(text ?? '').trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try { return String(JSON.parse(trimmed)); } catch { return trimmed.slice(1, -1); }
    }
    if (trimmed.startsWith('"') && trimmed.endsWith('...') && !trimmed.slice(1).includes('"')) {
      return trimmed.slice(1);
    }
    return trimmed;
  }
  function explainMappingChecks(doc, technicalChecks, contractValidation) {
    const allMappings = doc?.technical?.mappings ?? [];
    const activeMappings = allMappings.filter(m => m.status !== 'retired');
    const checks = technicalChecks && typeof technicalChecks === 'object' ? technicalChecks : {};
    const objectsById = new Map((doc?.technical?.objects ?? []).map(o => [o.id, o]));
    const labelForMapping = m => {
      if (!m) return 'Mapping';
      const src = objectsById.get(m.sourceObjectId)?.apiObject;
      const dst = objectsById.get(m.targetObjectId)?.apiObject;
      if (src && dst) return `${src} to ${dst}`;
      return m.id;
    };

    const previewObservedField = (fm, input) => {
      const fields = input?.fields && typeof input.fields === 'object' ? input.fields : {};
      if (!fm) return null;
      const type = fm.transformationType || 'direct';
      const srcVal = Object.hasOwn(fields, fm.sourceField) ? fields[fm.sourceField] : undefined;
      if (type === 'direct') return srcVal === undefined ? '(missing)' : formatDiagnosticValue(srcVal);
      if (type === 'lookup') {
        const raw = fm.transformationConfig?.lookupTable;
        if (typeof raw === 'string' && raw.trim()) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && Object.hasOwn(parsed, String(srcVal))) return formatDiagnosticValue(parsed[String(srcVal)]);
          } catch {
            for (const line of raw.split(/\r?\n/)) {
              const idx = line.indexOf('=');
              if (idx > 0 && line.slice(0, idx).trim() === String(srcVal)) return formatDiagnosticValue(line.slice(idx + 1).trim());
            }
          }
        }
        return srcVal === undefined ? '(missing)' : `${formatDiagnosticValue(srcVal)} (no lookup match)`;
      }
      if (type === 'concatenation') {
        const parts = Array.isArray(fm.transformationConfig?.parts) ? fm.transformationConfig.parts : [];
        const sep = String(fm.transformationConfig?.separator ?? '');
        if (parts.length) return formatDiagnosticValue(parts.map(k => fields[k] ?? '').join(sep));
      }
      if (type === 'calculation') {
        const expr = fm.transformationConfig?.expression;
        const exprParts = typeof expr === 'string' ? expr.match(/[A-Za-z_][A-Za-z0-9_.]*|\d+(?:\.\d+)?|[()+\-*/]/g) : null;
        if (exprParts && exprParts.length) {
          let pos = 0;
          const peek = () => exprParts[pos];
          const parseExpr = () => {
            let left = parseTerm();
            while (peek() === '+' || peek() === '-') {
              const op = exprParts[pos++];
              const right = parseTerm();
              if (!Number.isFinite(left) || !Number.isFinite(right)) return NaN;
              left = op === '+' ? left + right : left - right;
            }
            return left;
          };
          const parseTerm = () => {
            let left = parseFactor();
            while (peek() === '*' || peek() === '/') {
              const op = exprParts[pos++];
              const right = parseFactor();
              if (!Number.isFinite(left) || !Number.isFinite(right)) return NaN;
              left = op === '*' ? left * right : (right === 0 ? NaN : left / right);
            }
            return left;
          };
          const parseFactor = () => {
            const t = exprParts[pos++];
            if (t === '(') {
              const v = parseExpr();
              if (exprParts[pos++] !== ')') return NaN;
              return v;
            }
            if (t === '-') return -parseFactor();
            if (t && /^\d/.test(t)) return Number(t);
            if (t && Object.hasOwn(fields, t)) return Number(fields[t]);
            return NaN;
          };
          const val = parseExpr();
          if (pos === exprParts.length && Number.isFinite(val)) return formatDiagnosticValue(val);
        }
      }
      return srcVal === undefined ? null : `from input ${fm.sourceField}: ${formatDiagnosticValue(srcVal)}`;
    };

    const mappings = [];
    for (const [mappingId, result] of Object.entries(checks)) {
      const mapping = allMappings.find(m => m.id === mappingId) ?? null;
      const fieldMappings = mapping?.fieldMappings ?? [];
      const goldenCases = mapping?.goldenCases ?? [];
      const mappingLabel = mapping ? labelForMapping(mapping) : mappingId;
      const checkedSummary = `Checked ${result.goldenTotal} synthetic ${result.goldenTotal === 1 ? 'example' : 'examples'} (${result.goldenPassed} passed, ${Math.max(0, result.goldenTotal - result.goldenPassed)} failed) against ${fieldMappings.length} mapped ${fieldMappings.length === 1 ? 'field' : 'fields'}.`;
      const failures = [];
      for (const rawIssue of (result.issues ?? [])) {
        const issue = String(rawIssue ?? '').trim();
        let exampleName = '';
        let exampleIndex = -1;
        let fieldName = '';
        let fieldIndex = -1;
        let expectedText;
        let observedText;
        let kind;

        const fieldMismatch = /^golden case (.+?): output mismatch on ([^\s—]+)\s*—\s*expected (.+?), observed (.+)$/.exec(issue);
        const objMismatch = !fieldMismatch ? /^golden case (.+?): output mismatch\s*—\s*expected (.+?), observed (.+)$/.exec(issue) : null;
        const fieldOnlyMismatch = !fieldMismatch && !objMismatch ? /^golden case (.+?): output mismatch on ([^\s—]+)$/.exec(issue) : null;
        const caseOnlyMismatch = !fieldMismatch && !objMismatch && !fieldOnlyMismatch ? /^golden case (.+?): output mismatch$/.exec(issue) : null;
        const legacyPracticeMismatch = !fieldMismatch && !objMismatch && !fieldOnlyMismatch && !caseOnlyMismatch ? /^golden case (.+?): output mismatch (.+?) != (.+)$/.exec(issue) : null;
        const expectedErrSucceeded = !fieldMismatch && !objMismatch && !fieldOnlyMismatch && !caseOnlyMismatch && !legacyPracticeMismatch ? /^golden case (.+?): expected error(?: (.+?))? but transformation succeeded(?:\s*—\s*observed (.+))?$/.exec(issue) : null;
        const unexpectedFail = !fieldMismatch && !objMismatch && !fieldOnlyMismatch && !caseOnlyMismatch && !legacyPracticeMismatch && !expectedErrSucceeded ? /^golden case (.+?): unexpected failure(?:\s*—\s*(?:expected error (.+?),\s*)?observed error (.+)|\s+(.+))?$/.exec(issue) : null;

        if (fieldMismatch) {
          kind = 'output_mismatch';
          exampleName = fieldMismatch[1].trim();
          fieldName = fieldMismatch[2].trim();
          expectedText = stripQuotes(fieldMismatch[3]);
          observedText = stripQuotes(fieldMismatch[4]);
        } else if (objMismatch) {
          kind = 'output_mismatch';
          exampleName = objMismatch[1].trim();
          expectedText = stripQuotes(objMismatch[2]);
          observedText = stripQuotes(objMismatch[3]);
        } else if (fieldOnlyMismatch || caseOnlyMismatch) {
          kind = 'output_mismatch';
          exampleName = (fieldOnlyMismatch || caseOnlyMismatch)[1].trim();
          fieldName = fieldOnlyMismatch ? fieldOnlyMismatch[2].trim() : '';
          const gc = goldenCases.find(g => g.name.replace(/\s+/g, ' ').trim().slice(0, 60) === exampleName || g.name === exampleName);
          if (gc) exampleName = gc.name;
          const fm = fieldName ? fieldMappings.find(f => f.targetField === fieldName || f.sourceField === fieldName) : null;
          if (gc && 'fields' in (gc.expected ?? {})) {
            expectedText = fieldName && Object.hasOwn(gc.expected.fields, fieldName)
              ? formatDiagnosticValue(gc.expected.fields[fieldName])
              : formatDiagnosticValue(gc.expected.fields);
            const localObs = previewObservedField(fm, gc.input);
            observedText = localObs ?? 'Transformed output did not match the expected value for this example.';
          } else {
            expectedText = 'Expected output from the example definition';
            observedText = 'Transformed output did not match the expected value for this example.';
          }
        } else if (legacyPracticeMismatch) {
          kind = 'output_mismatch';
          exampleName = legacyPracticeMismatch[1].trim();
          observedText = stripQuotes(legacyPracticeMismatch[2]);
          expectedText = stripQuotes(legacyPracticeMismatch[3]);
        } else if (expectedErrSucceeded) {
          kind = 'expected_error_succeeded';
          exampleName = expectedErrSucceeded[1].trim();
          const gc = goldenCases.find(g => g.name.replace(/\s+/g, ' ').trim().slice(0, 60) === exampleName || g.name === exampleName);
          if (gc) exampleName = gc.name;
          const expErr = expectedErrSucceeded[2] ? stripQuotes(expectedErrSucceeded[2]) : gc?.expected?.error;
          expectedText = expErr ? `Error containing "${expErr}"` : 'Expected transformation error';
          observedText = expectedErrSucceeded[3] ? `Succeeded with ${stripQuotes(expectedErrSucceeded[3])}` : 'Transformation succeeded without an error';
        } else if (unexpectedFail) {
          kind = 'unexpected_failure';
          exampleName = unexpectedFail[1].trim();
          const gc = goldenCases.find(g => g.name.replace(/\s+/g, ' ').trim().slice(0, 60) === exampleName || g.name === exampleName);
          if (gc) exampleName = gc.name;
          const expErr = unexpectedFail[2] ? stripQuotes(unexpectedFail[2]) : gc?.expected?.error;
          expectedText = expErr ? `Error containing "${expErr}"` : 'Expected output fields (no error)';
          const obsErr = unexpectedFail[3] || unexpectedFail[4];
          observedText = obsErr ? `Error: ${stripQuotes(obsErr)}` : 'Transformation threw an unexpected error during this example.';
        } else if (/golden case/i.test(issue)) {
          kind = 'output_mismatch';
          exampleName = goldenCases.length === 1 ? goldenCases[0].name : 'Failing synthetic example';
          expectedText = goldenCases.length === 1
            ? ('error' in goldenCases[0].expected ? `Error: ${goldenCases[0].expected.error}` : formatDiagnosticValue(goldenCases[0].expected.fields))
            : 'Expected output from the example definition';
          observedText = 'Not captured in this saved check result — rerun checks to see field-level observed output.';
        } else {
          kind = 'rule_issue';
          exampleName = 'Mapping rule validation';
          expectedText = 'Valid field mapping rule';
          observedText = issue;
        }

        if (exampleName) {
          exampleIndex = goldenCases.findIndex(g => g.name === exampleName);
          if (exampleIndex >= 0 && !fieldName && 'fields' in (goldenCases[exampleIndex].expected ?? {})) {
            const keys = Object.keys(goldenCases[exampleIndex].expected.fields || {});
            if (keys.length === 1) fieldName = keys[0];
          }
        }
        if (!fieldName) {
          const matchField = fieldMappings.find(f => issue.includes(f.targetField) || issue.includes(f.sourceField));
          if (matchField) fieldName = matchField.targetField;
        }
        if (fieldName) {
          fieldIndex = fieldMappings.findIndex(f => f.targetField === fieldName);
          if (fieldIndex < 0) fieldIndex = fieldMappings.findIndex(f => f.sourceField === fieldName);
        } else if (fieldMappings.length === 1) {
          fieldName = fieldMappings[0].targetField;
          fieldIndex = 0;
        }

        failures.push({
          mappingId,
          mappingLabel,
          kind,
          exampleName,
          exampleIndex,
          fieldName,
          fieldIndex,
          expectedText,
          observedText,
          whatWasChecked: checkedSummary,
          rawIssue: issue,
        });
      }
      if (!result.ok && failures.length === 0) {
        failures.push({
          mappingId,
          mappingLabel,
          kind: 'missing_detail',
          exampleName: 'Check failed without itemized details',
          exampleIndex: -1,
          fieldName: fieldMappings[0]?.targetField ?? '',
          fieldIndex: fieldMappings.length ? 0 : -1,
          expectedText: 'All synthetic examples and rules pass',
          observedText: 'Not captured in this result — rerun checks to inspect expected vs observed output.',
          whatWasChecked: checkedSummary,
          rawIssue: '',
        });
      }
      mappings.push({
        mappingId,
        mappingLabel,
        ok: Boolean(result.ok),
        goldenPassed: result.goldenPassed ?? 0,
        goldenTotal: result.goldenTotal ?? 0,
        whatWasChecked: checkedSummary,
        failures,
      });
    }

    const missingEvidence = [];
    const checkedIds = new Set(Object.keys(checks));
    const unchecked = activeMappings.filter(m => !checkedIds.has(m.id));
    if (activeMappings.length > 0 && checkedIds.size === 0) {
      const totalExamples = activeMappings.reduce((sum, m) => sum + (m.goldenCases?.length ?? 0), 0);
      const totalFields = activeMappings.reduce((sum, m) => sum + (m.fieldMappings?.length ?? 0), 0);
      missingEvidence.push({
        kind: 'not_checked',
        whatWasChecked: `0 of ${activeMappings.length} active ${activeMappings.length === 1 ? 'mapping' : 'mappings'} checked in this session (${totalExamples} synthetic ${totalExamples === 1 ? 'example' : 'examples'}, ${totalFields} mapped ${totalFields === 1 ? 'field' : 'fields'}; contract not checked). Run checks to verify.`,
      });
    } else if (unchecked.length > 0) {
      for (const m of unchecked) {
        const ex = m.goldenCases?.length ?? 0;
        const fm = m.fieldMappings?.length ?? 0;
        missingEvidence.push({
          kind: 'mapping_unchecked',
          mappingId: m.id,
          whatWasChecked: ex === 0
            ? `${labelForMapping(m)}: not checked (0 synthetic examples defined; ${fm} mapped ${fm === 1 ? 'field' : 'fields'}). Add at least one synthetic example before checking.`
            : `${labelForMapping(m)}: not checked in this run (${ex} synthetic ${ex === 1 ? 'example' : 'examples'}, ${fm} mapped ${fm === 1 ? 'field' : 'fields'}).`,
        });
      }
    }
    if (checkedIds.size > 0 && !contractValidation) {
      missingEvidence.push({
        kind: 'contract_unchecked',
        whatWasChecked: 'Checked selected mapping examples only; whole-contract validation was not recorded in this check.',
      });
    }
    return { mappings, missingEvidence, contractValidation: contractValidation ?? null };
  }

  function renderMappingFailureCards(container, entry, { onInspectField, onInspectExample } = {}) {
    const docObj = container.ownerDocument;
    for (const f of entry.failures) {
      const card = docObj.createElement('div');
      card.className = 'bp-mapping-failure';
      const title = docObj.createElement('p');
      title.className = 'bp-mapping-failure-title';
      title.textContent = `Failing example: ${f.exampleName}`;
      card.append(title);

      const kv = docObj.createElement('dl');
      kv.className = 'bp-mapping-kv';
      for (const [k, v] of [
        ...(f.fieldName ? [['Field', f.fieldName]] : []),
        ['Expected', f.expectedText],
        ['Observed', f.observedText],
        ['What was checked', f.whatWasChecked],
      ]) {
        const dt = docObj.createElement('dt');
        dt.textContent = k;
        const dd = docObj.createElement('dd');
        dd.textContent = v;
        kv.append(dt, dd);
      }
      card.append(kv);

      if ((f.fieldName && typeof onInspectField === 'function') || (f.exampleIndex >= 0 && typeof onInspectExample === 'function')) {
        const actions = docObj.createElement('div');
        actions.className = 'bp-mapping-actions';
        if (f.fieldName && typeof onInspectField === 'function') {
          const btn = docObj.createElement('button');
          btn.type = 'button';
          btn.dataset.inspectField = f.fieldName;
          btn.textContent = f.fieldIndex >= 0 ? `Inspect field "${f.fieldName}"` : `Inspect unmapped field "${f.fieldName}" in Design`;
          btn.onclick = () => onInspectField(f.mappingId, f.fieldIndex, f.fieldName);
          actions.append(btn);
        }
        if (f.exampleIndex >= 0 && typeof onInspectExample === 'function') {
          const exBtn = docObj.createElement('button');
          exBtn.type = 'button';
          exBtn.dataset.inspectExample = f.exampleName;
          exBtn.textContent = `Inspect example "${f.exampleName}"`;
          exBtn.onclick = () => onInspectExample(f.mappingId, f.exampleIndex);
          actions.append(exBtn);
        }
        card.append(actions);
      }
      container.append(card);
    }
  }

  function renderMappingDiagnostics(container, { document: engDoc, technicalChecks, contractValidation, onInspectField, onInspectExample } = {}) {
    if (!container) return;
    const docObj = container.ownerDocument;
    container.replaceChildren();
    const explained = explainMappingChecks(engDoc, technicalChecks, contractValidation);
    for (const entry of explained.mappings) {
      const wrap = docObj.createElement('div');
      wrap.className = 'bp-mapping-diag-item';
      wrap.dataset.passed = String(entry.ok);
      const summary = docObj.createElement('p');
      summary.className = 'bp-mapping-diag-summary';
      const strong = docObj.createElement('strong');
      strong.textContent = `${entry.mappingLabel}: ${entry.ok ? 'passed' : 'failed'} (${entry.goldenPassed}/${entry.goldenTotal} examples)`;
      summary.append(strong);
      wrap.append(summary);
      if (entry.failures.length) {
        renderMappingFailureCards(wrap, entry, { onInspectField, onInspectExample });
      } else {
        const note = docObj.createElement('p');
        note.className = 'bp-hint';
        note.textContent = entry.whatWasChecked;
        wrap.append(note);
      }
      container.append(wrap);
    }
    if (contractValidation) {
      const cWrap = docObj.createElement('p');
      cWrap.className = 'bp-mapping-diag-summary';
      cWrap.textContent = `Contract validation: ${contractValidation.ok ? 'passed' : `failed (${(contractValidation.issues || []).length} issue(s))`}`;
      container.append(cWrap);
    }
    for (const note of explained.missingEvidence) {
      const p = docObj.createElement('p');
      p.className = 'bp-mapping-missing';
      p.textContent = note.whatWasChecked;
      container.append(p);
    }
  }

  return { pendingFields, changedSections, mount, mountCompanion, mountDesignAids, mountDesignSuggestions, proposeDesignBindings, designNotice, describeReadinessDelta, describeRecordRef, buildStoredZip, packageZipName, formatBaselineLabel, displayIdentifier, formatRiskDispositionDraft, buildRowEditPlan, buildRequirementTraceRows, explainMappingChecks, renderMappingDiagnostics };
}));
