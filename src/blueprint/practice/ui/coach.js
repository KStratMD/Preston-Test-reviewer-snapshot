/* global document, window */
(() => {
  'use strict';

  const failures = Object.freeze({
    acknowledgement_required: 'Acknowledge the current destination to continue.',
    stale_preview: 'The practice input changed. Preview the request again.',
    unsafe_launch: 'The coach is unavailable while Node diagnostics are active.',
    practice_ai_disabled: 'The coach is off for this launch.',
    solution_disclosure: 'The projection was refused because it could expose a solution.',
    secret_detected: 'The request was refused because it contains credential material.',
    probe_refused: 'The connection check was refused.',
    coach_reply_unavailable: 'The coach did not return an available reply.',
    mistake_classifier_disabled: 'Mistake classification is off for this launch.',
    classifier_budget_exceeded: 'The mistake classification budget for this launch has been reached.',
    classifier_unsupported_task: 'Mistake classification is not configured for this task. Review the lesson objective and local hints.',
    no_failed_criteria: 'All artifact checks for this task already passed. Review any remaining questions and local hints.',
    classifier_reply_unavailable: 'The mistake classifier did not return a valid result. Review the lesson objective and local hints.',
    invalid_body: 'Check the Practice AI settings or selected action.',
  });
  const endpoints = Object.freeze({
    anthropic: 'https://api.anthropic.com',
    openai: 'https://api.openai.com',
    gemini: 'https://generativelanguage.googleapis.com',
    openai_compatible: '',
  });
  const probeLabels = Object.freeze({ tool_call: 'Tool call', structured_output: 'Structured output' });

  function mount(request) {
    const $ = id => document.getElementById(id);
    const root = $('practice-coach');
    const availability = root.dataset.availability;
    const classifierAvailability = root.dataset.classifierAvailability || 'off';
    let context = null;
    let version = 0;
    let busy = false;
    let settings = null;
    let hadConfiguredLaunch = root.dataset.enabled === 'true';
    let preview = null;
    let proposal = null;
    let classifierPreview = null;
    let classifierManifest = null;
    let classification = null;
    let focusClassifierResult = false;
    let probes = [];

    function setText(id, value) {
      const node = $(id);
      if (node.textContent !== value) node.textContent = value;
    }

    function render() {
      root.hidden = !context;
      $('coach-settings').hidden = availability !== 'available';
      if (!context) return;
      const enabled = !!settings?.enabled;
      const generator = settings?.generator;
      const active = availability === 'available' && enabled && !!generator;
      const ready = active && settings.acknowledged && (settings.keyPresent || generator.destination.destinationClass === 'local');
      let notice = 'Coach is off. Lessons and checks run locally.';
      if (availability === 'unsafe') notice = 'Coach is unavailable while Node diagnostics are active. Lessons and checks run locally.';
      else if (enabled && !settings.acknowledged) notice = 'Review and acknowledge the destination. Network requests require separate approval.';
      else if (ready) notice = 'Review the exact request and approve each send. No provider is contacted without your approval.';
      else if (active) notice = 'Enter a provider key before sending an approved request.';
      setText('coach-network', notice);
      $('coach-disclosure').hidden = !active;
      $('coach-controls').hidden = !active;
      $('coach-key-form').hidden = !active;
      $('coach-acknowledge').disabled = busy || !active || settings.acknowledged;
      setText('coach-recipient', active ? generator.destination.kind + ' / ' + generator.destination.requestedModel + '\n' + settings.destination : '');
      const destinationNote = active && generator.destination.destinationClass === 'local'
        ? 'The destination runs on this computer. Blueprint cannot see where that server sends the request.'
        : 'After approval, Blueprint resolves the configured hostname through the system resolver. The provider’s terms govern the approved request.';
      setText('coach-recipient-note', active ? destinationNote : '');
      setText('coach-key-status', active && settings.keyPresent ? 'A key is held in this launch only.' : '');
      $('coach-probe').disabled = busy || !ready;
      $('coach-preview').disabled = busy || !ready;
      $('coach-settings-form').querySelector('button').disabled = busy;
      $('coach-key-form').querySelector('button').disabled = busy;
      $('coach-clear-key').disabled = busy;
      $('coach-send-panel').hidden = !preview || !ready;
      $('coach-send').disabled = busy || !ready;
      setText('coach-preview-body', preview?.body ?? '');
      setText('coach-preview-digest', preview?.sha256 ?? '');
      $('coach-answer').hidden = !proposal || !ready;
      $('coach-keep').disabled = busy || !!proposal?.kept;
      $('coach-dismiss').disabled = busy;
      setText('coach-attribution', proposal ? 'AI proposal — ' + proposal.provider + ' / ' + proposal.model + ' — not verified' : '');
      setText('coach-reply', proposal?.text ?? '');

      const classifierSection = $('classifier-controls');
      if (classifierSection) {
        const classifierActive = classifierAvailability === 'available' && active;
        const classifierHasAuth = classifierActive && (settings.keyPresent || generator.destination.destinationClass === 'local');
        const classifierAcked = !!settings?.classifierAcknowledged;
        const classifierReady = classifierHasAuth && classifierAcked;
        const canPreviewClassifier = classifierReady && context.classifierSupported !== false && context.hasFailedCriteria !== false && context.attempts > 0;
        classifierSection.hidden = !classifierActive;
        $('classifier-acknowledge').disabled = busy || !classifierActive || classifierAcked;
        $('classifier-preview').disabled = busy || !canPreviewClassifier;
        const recheck = $('classifier-recheck');
        if (recheck) recheck.hidden = !(classifierReady && context.classifierSupported !== false && context.needsRecheck === true);
        $('classifier-send-panel').hidden = !classifierPreview || !classifierReady;
        $('classifier-send').disabled = busy || !classifierReady;
        setText('classifier-manifest-summary', classifierManifest
          ? 'Destination: ' + classifierManifest.destination + ' (' + classifierManifest.provider + ' / ' + classifierManifest.model + ') · Task: '
            + classifierManifest.taskId + ' · Failed criteria: ' + classifierManifest.failedCriterionIds.length
            + ' · Data classes: ' + classifierManifest.dataClasses.join(', ') + ' · Rubric v' + classifierManifest.rubricVersion
          : '');
        setText('classifier-preview-body', classifierPreview?.body ?? '');
        setText('classifier-preview-digest', classifierPreview?.sha256 ?? '');
        const resultEl = $('classifier-result');
        resultEl.hidden = !classification || !classifierActive;
        $('classifier-dismiss').disabled = busy;
        setText('classifier-attribution', classification
          ? (classification.abstained
            ? 'Mistake classification fallback (unclassified) — deterministic grader remains sole credit authority'
            : 'AI mistake classification — ' + classification.provider + ' / ' + classification.model + ' — does not change grading credit')
          : '');
        setText('classifier-bucket', classification ? classification.label + ' (' + classification.bucketId + ')' : '');
        setText('classifier-hint', classification?.hint ?? '');
        if (focusClassifierResult && !resultEl.hidden) {
          focusClassifierResult = false;
          resultEl.focus?.();
        }
      }

      $('coach-probe-previews').replaceChildren(...probes.map(probe => {
        const section = document.createElement('section');
        const heading = document.createElement('h4');
        const description = document.createElement('p');
        const requestBody = document.createElement('pre');
        const approval = document.createElement('button');
        heading.textContent = probeLabels[probe.probeKind] ?? 'Synthetic connection check';
        description.textContent = 'Destination ' + probe.destination + ', SHA-256 ' + probe.sha256;
        requestBody.textContent = probe.body;
        approval.type = 'button';
        approval.textContent = 'Send this connection probe';
        approval.disabled = busy || !ready;
        approval.onclick = () => {
          void run('probes/dispatch', { handle: probe.handle, sha256: probe.sha256 }, result => {
            probes = probes.filter(entry => entry.handle !== probe.handle);
            if (result.alternate) probes.push(result.alternate);
            setText('coach-status', result.outcome?.status === 'ok' ? 'The synthetic connection check returned the expected result.'
              : result.alternate ? 'Review the alternate request body before approving a second connection check.'
              : 'The synthetic connection check did not return the expected result.');
          }, () => { probes = probes.filter(entry => entry.handle !== probe.handle); });
        };
        section.append(heading, description, requestBody, approval);
        return section;
      }));
    }

    function syncSettings(next) {
      settings = next;
      hadConfiguredLaunch = Boolean(next?.enabled && next?.generator);
      const destination = next.generator?.destination;
      $('coach-enabled').checked = !!next.enabled;
      $('coach-provider').value = destination?.kind || 'openai_compatible';
      $('coach-endpoint').value = destination?.canonicalBaseUrl ?? '';
      $('coach-endpoint').readOnly = !!destination && destination.kind !== 'openai_compatible';
      $('coach-model').value = destination?.requestedModel ?? '';
      $('coach-version').value = destination?.versionLabel ?? '';
    }

    function clearView() {
      preview = null;
      proposal = null;
      classifierPreview = null;
      classifierManifest = null;
      classification = null;
      focusClassifierResult = false;
      probes = [];
      $('coach-key').value = '';
      setText('coach-status', '');
    }

    async function run(action, body, apply, onRefusal) {
      if (!context || busy || availability !== 'available') return;
      const requestVersion = version;
      busy = true;
      setText('coach-status', action.endsWith('/dispatch') ? 'Sending the approved request…' : '');
      render();
      try {
        const result = await request(action, body, context.id);
        if (requestVersion !== version) return;
        if (!result.ok || !result.body?.ok) {
          const error = result.body?.error;
          setText('coach-status', Object.hasOwn(failures, error) ? failures[error] : 'The Practice coach request was refused.');
          onRefusal?.(result.body);
          return;
        }
        setText('coach-status', '');
        apply(result.body);
      } catch {
        if (requestVersion === version) setText('coach-status', 'The Practice coach could not complete the request.');
      } finally {
        if (requestVersion === version) { busy = false; render(); }
      }
    }

    let suppressSettingsToggleFetch = false;
    $('coach-settings').ontoggle = () => {
      if (suppressSettingsToggleFetch) {
        suppressSettingsToggleFetch = false;
        return;
      }
      if ($('coach-settings').open && !settings) void run('settings', {}, syncSettings);
    };
    $('coach-provider').onchange = () => {
      const kind = $('coach-provider').value;
      $('coach-endpoint').value = endpoints[kind] ?? '';
      $('coach-endpoint').readOnly = kind !== 'openai_compatible';
    };
    $('coach-settings-form').onsubmit = event => {
      event.preventDefault();
      const enabled = $('coach-enabled').checked;
      const remember = $('coach-remember').checked;
      const requestedModel = $('coach-model').value.trim();
      const versionLabel = $('coach-version').value.trim();
      const canonicalBaseUrl = $('coach-endpoint').value.trim();
      const generator = enabled || requestedModel ? {
        kind: $('coach-provider').value, canonicalBaseUrl, requestedModel, ...(versionLabel ? { versionLabel } : {}),
      } : undefined;
      void run('settings', { enabled, generator, remember }, next => {
        clearView();
        syncSettings(next);
        $('coach-remember').checked = false;
        setText('coach-status', remember && next.generator ? 'Practice AI preferences were saved privately on this computer.' : 'Practice AI settings applied.');
      });
    };
    $('coach-key-form').onsubmit = event => {
      event.preventDefault();
      const key = $('coach-key').value;
      $('coach-key').value = '';
      void run('key', { generation: settings?.generator?.generation, key }, next => { clearView(); syncSettings(next); });
    };
    $('coach-clear-key').onclick = () => {
      void run('settings', { enabled: false }, next => { clearView(); syncSettings(next); });
    };
    $('coach-acknowledge').onclick = () => {
      void run('acknowledge', { generation: settings?.generator?.generation, accepted: true }, syncSettings);
    };
    $('coach-question').onchange = () => { preview = null; render(); };
    $('coach-preview').onclick = () => {
      void run('coach/preview', { question: $('coach-question').value }, result => {
        preview = result.preview;
        if (!proposal?.kept) proposal = null;
      });
    };
    $('coach-send').onclick = () => {
      if (!preview) return;
      const { handle, sha256 } = preview;
      void run('coach/dispatch', { handle, sha256 }, next => {
        preview = null;
        proposal = next.proposal;
      }, () => { preview = null; });
    };
    $('coach-probe').onclick = () => {
      void run('probes/preview', {}, result => { probes = result.probes; });
    };
    $('coach-keep').onclick = () => {
      if (proposal) void run('keep', { handle: proposal.handle }, () => {
        proposal.kept = true;
        setText('coach-status', 'Reply kept in this Practice session.');
      });
    };
    $('coach-dismiss').onclick = () => {
      if (proposal) void run('dismiss', { handle: proposal.handle }, () => { proposal = null; });
    };
    if (classifierAvailability === 'available') {
      const ackBtn = $('classifier-acknowledge');
      const previewBtn = $('classifier-preview');
      const sendBtn = $('classifier-send');
      const dismissBtn = $('classifier-dismiss');
      if (ackBtn) {
        ackBtn.onclick = () => {
          void run('classifier/acknowledge', {
            generation: settings?.generator?.generation,
            accepted: true,
            feature: 'practice_mistake_classifier',
          }, syncSettings);
        };
      }
      if (previewBtn) {
        previewBtn.onclick = () => {
          void run('classifier/preview', {}, result => {
            classifierPreview = result.preview;
            classifierManifest = result.manifest ?? null;
            classification = null;
          }, body => {
            classifierPreview = null;
            classifierManifest = null;
            if ((body?.error === 'no_failed_criteria' || body?.error === 'classifier_unsupported_task')
              && typeof body.fallbackHint === 'string') {
              classification = {
                bucketId: 'unclassified',
                abstained: true,
                label: 'Unclassified — review lesson objective',
                hint: body.fallbackHint,
              };
              focusClassifierResult = true;
            }
          });
        };
      }
      if (sendBtn) {
        sendBtn.onclick = () => {
          if (!classifierPreview) return;
          const { handle, sha256 } = classifierPreview;
          void run('classifier/dispatch', { handle, sha256 }, next => {
            classifierPreview = null;
            classifierManifest = null;
            classification = next.classification;
            focusClassifierResult = true;
          }, body => {
            classifierPreview = null;
            classifierManifest = null;
            if (body?.error === 'classifier_reply_unavailable' && typeof body.fallbackHint === 'string') {
              classification = {
                bucketId: 'unclassified',
                abstained: true,
                label: 'Unclassified — review lesson objective',
                hint: body.fallbackHint,
              };
              focusClassifierResult = true;
            } else {
              classification = null;
            }
          });
        };
      }
      if (dismissBtn) {
        dismissBtn.onclick = () => {
          classification = null;
          focusClassifierResult = false;
          render();
        };
      }
    }

    function explainCriterion(binding) {
      if (!context || busy || availability !== 'available' || !binding) return;
      if (!settings && hadConfiguredLaunch) {
        const panel = $('coach-settings');
        if (panel) {
          panel.hidden = false;
          if (!panel.open) panel.open = true;
          else void run('settings', {}, syncSettings);
          panel.scrollIntoView?.({ block: 'center' });
          panel.querySelector?.('summary')?.focus?.();
        }
        setText('coach-status', 'Loading Practice coach settings for this session; acknowledge the destination below before previewing.');
        return;
      }
      const enabled = !!settings?.enabled;
      const generator = settings?.generator;
      const active = enabled && !!generator;
      const ready = active && settings.acknowledged && (settings.keyPresent || generator.destination.destinationClass === 'local');
      if (!ready) {
        const panel = $('coach-settings');
        if (panel) {
          panel.hidden = false;
          if (!panel.open) {
            suppressSettingsToggleFetch = true;
            panel.open = true;
            setTimeout(() => { suppressSettingsToggleFetch = false; }, 100);
          }
          panel.scrollIntoView?.({ block: 'center' });
          panel.querySelector?.('summary')?.focus?.();
        }
        setText('coach-status', !active
          ? 'Enable and configure Practice coach below before explaining a failed check.'
          : !settings.acknowledged
            ? 'Acknowledge the configured coach destination below before previewing.'
            : 'Enter a provider key below before previewing.');
        return;
      }
      $('coach-question').value = 'Why did this check fail?';
      root.scrollIntoView?.({ block: 'center' });
      void run('coach/preview', { question: $('coach-question').value, criterion: binding }, result => {
        preview = result.preview;
        if (!proposal?.kept) proposal = null;
      });
    }

    return {
      available: availability === 'available',
      explainCriterion,
      update(next) {
        const previous = context;
        if (next?.id === previous?.id && next?.task === previous?.task && next?.epoch === previous?.epoch
          && next?.evidence === previous?.evidence && next?.attempts === previous?.attempts
          && next?.classifierSupported === previous?.classifierSupported
          && next?.hasFailedCriteria === previous?.hasFailedCriteria && next?.needsRecheck === previous?.needsRecheck) return;
        context = next;
        version++;
        busy = false;
        clearView();
        if (next?.id !== previous?.id) settings = null;
        render();
        if (next && next.id !== previous?.id && $('coach-settings').open) void run('settings', {}, syncSettings);
      },
    };
  }

  window.PracticeCoach = Object.freeze({ mount });
})();
