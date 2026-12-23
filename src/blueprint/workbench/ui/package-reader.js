// The public sample builder and the local Workbench both read these same five files.
// The sample flag is set only by the builder, never from package data.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WorkbenchPackageReader = factory();
}(globalThis, function () {
  'use strict';

  const documents = [
    ['index.html', 'review-page', 'Review page', 'Read Discovery, Scope and proposal, and Technical handoff together.'],
    ['discovery.md', 'discovery', 'Discovery', 'Check Northwind’s goals and open questions. External review omits the questionnaire, responses, contradictions and their sources.'],
    ['scope-proposal.md', 'scope-proposal', 'Scope and proposal', 'See what is included, what is excluded and how Northwind would judge the result.'],
    ['technical-handoff.md', 'technical-handoff', 'Technical handoff', 'Read the shared delivery requirement. The Internal version adds system, mapping, test and operating details.'],
    ['package-manifest.json', 'package-manifest', 'Package manifest', 'Check which version this package covers. The fingerprints help detect changes to the four other files.'],
  ];
  // Match the rendered document, before adding any viewer labels. Workbench escapes
  // underscores in older Markdown exports but writes them literally in HTML.
  function readingGuide(html, sample = false, audience = 'external_review') {
    const text = html.replace(/<[^>]+>/g, ' ').replaceAll('&#95;', '_');
    const items = [];
    function item(label, sentences) {
      const copy = sentences.filter(Boolean).join(' ');
      if (copy) items.push(`<li><strong>${label}.</strong> ${copy}</li>`);
    }
    item('References', [
      audience === 'internal_full'
        ? (sample ? 'Quote the full reference and baseline when replying. Times ending in Z use UTC.' : 'Quote the full reference and baseline when replying. Times are shown in UTC.')
        : (sample ? 'Use the same x- reference across files. Quote the baseline when replying. Times ending in Z use UTC.' : 'Use the same x- reference across files. Quote the baseline when replying. Times are shown in UTC.'),
    ]);
    item('Review', [
      sample ? 'This fictional draft gives no client approval or permission to run an integration.' :
        'This draft gives no client approval or permission to run an integration.',
      sample && text.includes('external order ID') && text.includes('0 minor units') &&
        'Check that the external order ID and the order total match exactly.',
    ]);
    const omitted = [
      text.includes('Questionnaire, responses') && 'the questionnaire and responses',
      text.includes('Estimate basis') && 'estimate basis',
      text.includes('commercial inputs') && 'commercial inputs',
      text.includes('Systems, transport') && 'internal technical details',
    ].filter(Boolean);
    if (audience === 'external_review' && omitted.length) {
      const list = new Intl.ListFormat('en-GB').format(omitted);
      item('Omissions', [`External review leaves out ${list}.`]);
    }
    return `<details class="guide">
          <summary>How to read this document</summary>
          <ul>
            ${items.join('\n            ')}
          </ul>
        </details>`;
  }

  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  function formatReadableTimestamp(value) {
    const text = String(value ?? '').trim();
    const match = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(?::\d\d(?:\.\d+)?)?Z$/.exec(text);
    return match ? `${match[1]} ${match[2]} UTC` : text;
  }

  // Keep the original table headers for assistive technology. Repeat them visually on narrow screens.
  function responsiveTables(html) {
    return html.replace(/<table>[\s\S]*?<\/table>/g, table => {
      const labels = [...table.matchAll(/<th>([^<]*)<\/th>/g)].map(m => m[1]);
      return table.replace(/<tr>[\s\S]*?<\/tr>/g, row => {
        let index = 0;
        return row.replaceAll('<td>', () => '<td data-label="' + labels[index++].replaceAll('"', '&quot;') + '">');
      });
    });
  }

  function manifestView(raw, sample) {
    const m = JSON.parse(raw);
    if (sample && (m.audience !== 'external_review' || !Array.isArray(m.gapSummary) || m.gapSummary.length)) throw new Error('Review sample audience and gaps');
    const audience = m.audience === 'internal_full' ? 'Internal · For Squire only · Do not send' : 'External review · Client';
    const gaps = m.gapSummary.length ? '<ul>' + m.gapSummary.map(gap => '<li>' + escape(gap) + '</li>').join('') + '</ul>' : 'This manifest lists no gaps.';
    const rows = m.artifactChecksums.map(file => {
      const [, id] = documents.find(([name]) => name === file.name);
      const name = sample ? `<a href="./${id}.html">${escape(file.name)}</a>` : escape(file.name);
      return `<tr><th scope="row">${name}</th><td>${file.bytes.toLocaleString('en-US')} B</td><td><code>${escape(file.sha256)}</code></td></tr>`;
    });
    return `<h2>Package details</h2>
    <table class="summary"><tbody>
      <tr><th scope="row">Who it’s for</th><td>${audience}</td></tr>
      <tr><th scope="row">Locked version</th><td><span class="ref">${escape(m.baselineRef)}</span></td></tr>
      <tr><th scope="row">Generated</th><td><time datetime="${escape(m.generatedAt).replaceAll('"', '&quot;')}">${escape(sample ? m.generatedAt.replace('T', ' ').replace('.000Z', 'Z').replace(/Z$/, ' UTC') : formatReadableTimestamp(m.generatedAt))}</time></td></tr>
      <tr><th scope="row">Gaps</th><td>${gaps}</td></tr>
    </tbody></table>
    <h2>File fingerprints</h2>
    <table class="fingerprints"><thead><tr><th>File</th><th>Size</th><th>SHA-256 fingerprint</th></tr></thead><tbody>${rows.join('\n')}</tbody></table>
    <p class="caveat">Blueprint compares checksums to detect changes. They cannot prevent edits or prove who replied.</p>` + (sample ? `
    <details><summary>Show the raw file</summary><pre><code>${escape(raw)}</code></pre></details>` : '');
  }

  // Earlier files also include a short h1 before each document title.
  function combinedReview(html) {
    const sections = [...html.matchAll(/<section id="([^"]+)">(?:<h1>([^<]+)<\/h1>)?([\s\S]*?)<\/section>/g)];
    if (sections.length !== 3 || sections.some(([, id, title], i) => documents[i+1][1] !== id || (title && documents[i+1][2] !== title))) {
      throw new Error('Unexpected package sections');
    }
    const links = sections.map(([, id], i) => `<a href="#${id}">${documents[i+1][2]}</a>`);
    const parts = sections.map(([, id, , body], i) =>
      `<section id="${id}"><p class="part">Part ${i+1} of 3 · ${documents[i+1][0]}</p>${body}</section>`);
    return `<nav class="jumps" aria-label="Jump to section"><span>Jump to:</span>${links.join(' ')}</nav>\n${parts.join('\n')}`;
  }

  function documentView(name, source, sample = false) {
    if (name === 'package-manifest.json') return manifestView(source, sample);
    // Generated documents have a fixed vocabulary. Ignore the whole HTML head.
    const review = name === 'index.html';
    // The preview supplies its own responsive table layout.
    const html = review ? source.match(/<body>([\s\S]+)<\/body>/)[1]
      .replace(/<time>(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)<\/time>/g, '$1')
      .replace(/<td data-label="[^"<>]*">/g, '<td>')
      .replace(/<div class="table-wrap(?: references)?" tabindex="0">(<table>[\s\S]*?<\/table>)<\/div>/g, '$1') : markdown(source);
    const allowed = /^(?:<\/?(?:nav|ul|li|section|h[1234]|blockquote|p|table|thead|tbody|tr|th|td|pre|code)>|<br>|<nav aria-label="Documents">|<section id="(?:discovery|scope-proposal|technical-handoff)">)$/;
    for (const tag of html.match(/<[^>]*>?/g) ?? []) if (!allowed.test(tag)) throw new Error('Unexpected package markup');
    const body = review ? combinedReview(html) :
      html.replace(/<(\/?)h([123])>/g, (_, slash, level) => '<' + slash + 'h' + (Number(level) + 1) + '>');
    if (sample) {
      return responsiveTables(body)
        .replace(/\bx-[0-9a-f]{12}\b/g, '<span class="ref">$&</span>')
        .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<span class="stamp">$&</span>');
    }
    return responsiveTables(body)
      .replace(/\bx-[0-9a-f]{12}\b/g, '<span class="ref">$&</span>')
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, match => `<span class="stamp">${formatReadableTimestamp(match)}</span>`);
  }

  // Handle precisely the inert block grammar emitted by markdownWriter.ts.
  // Preserve entities through this step. Only the final text nodes decode them.
  function markdown(source) {
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const inline = text => {
      if (/<(?!br>)/.test(text)) throw new Error('Unsupported Markdown markup');
      return text.replaceAll('&#95;', '_').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
    };
    const cells = line => line.slice(1, -1).split('|').map(cell => inline(cell.slice(1, -1)));
    const row = (values, tag) => '<tr>\n' + values.map(value => '<' + tag + '>' + value + '</' + tag + '>\n').join('') + '</tr>\n';
    let html = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const heading = /^(#{1,3}) (.*)$/.exec(line);
      const fence = /^(`{3,})text$/.exec(line);
      if (heading) {
        const tag = 'h' + heading[1].length;
        html += '<' + tag + '>' + inline(heading[2]) + '</' + tag + '>\n';
      } else if (line.startsWith('> ')) {
        html += '<blockquote>\n<p>' + inline(line.slice(2)) + '</p>\n</blockquote>\n';
      } else if (line.startsWith('- ')) {
        html += '<ul>\n';
        do { html += '<li>' + inline(lines[i].slice(2)) + '</li>\n'; i++; } while (lines[i]?.startsWith('- '));
        i--;
        html += '</ul>\n';
      } else if (line.startsWith('| ') && /^\|(?:---\|)+$/.test(lines[i + 1])) {
        const headers = cells(line);
        html += '<table>\n<thead>\n' + row(headers, 'th') + '</thead>\n';
        i++;
        let body = '';
        while (lines[i + 1]?.startsWith('| ')) {
          const values = cells(lines[++i]);
          if (values.length !== headers.length) throw new Error('Table shape');
          body += row(values, 'td');
        }
        html += (body ? '<tbody>' + body + '</tbody>' : '') + '</table>\n';
      } else if (fence) {
        const start = ++i;
        while (i < lines.length && lines[i] !== fence[1]) i++;
        if (i === lines.length) throw new Error('Code block');
        html += '<pre><code>' + escape(lines.slice(start, i).join('\n')) + '</code></pre>\n';
      } else html += '<p>' + inline(line) + '</p>\n';
    }
    return html;
  }

  // The application never inserts HTML strings or creates a browsing context.
  // Only fixed tags and local targets can become elements. Attributes outside
  // this vocabulary, including resource URLs and event handlers, are rejected.
  const tags = new Set('nav ul li h1 h2 h3 h4 section blockquote p table thead tbody tr th td pre code time details summary span strong a br'.split(' '));
  const slugs = new Set(documents.slice(1, 4).map(entry => entry[1]));
  const classes = new Set('jumps guide part ref stamp caveat summary fingerprints'.split(' '));
  function decode(text) {
    return text.replace(/&(amp|lt|gt|quot|#\d{1,7});/g, (_, name) => {
      if (name[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"' }[name];
      const point = Number(name.slice(1));
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '\ufffd';
    });
  }
  function fragment(document, html) {
    const root = document.createDocumentFragment();
    const stack = [root];
    for (const token of html.match(/[^<]+|<[^>]*>/g) ?? []) {
      const parent = stack.at(-1);
      if (token[0] !== '<') {
        parent.append(document.createTextNode(decode(token)));
        continue;
      }
      const match = /^<(\/?)([a-z0-9]+)((?: [a-z-]+="[^"<>]*")*)>$/.exec(token);
      if (!match || !tags.has(match[2])) throw new Error('Unexpected reader tag');
      const [, close, tag, attributes] = match;
      if (close) {
        if (stack.length < 2 || parent.localName !== tag || attributes) throw new Error('Unexpected closing tag');
        stack.pop();
        continue;
      }
      const node = document.createElement(tag);
      for (const [, key, text] of attributes.matchAll(/ ([a-z-]+)="([^"]*)"/g)) {
        const value = decode(text);
        if (key === 'class' && classes.has(value)) node.className = value;
        else if (tag === 'section' && key === 'id' && slugs.has(value)) {
          node.id = 'reader-' + value;
          node.tabIndex = -1;
        } else if (tag === 'a' && key === 'href' && value.startsWith('#') && slugs.has(value.slice(1))) {
          node.href = '#reader-' + value.slice(1);
          node.addEventListener('click', event => {
            event.preventDefault();
            const destination = document.getElementById('reader-' + value.slice(1));
            destination?.scrollIntoView({ block: 'start' });
            destination?.focus({ preventScroll: true });
          });
        } else if ((tag === 'td' && key === 'data-label') || (tag === 'time' && key === 'datetime')
          || (tag === 'nav' && key === 'aria-label') || (tag === 'th' && key === 'scope' && value === 'row')) node.setAttribute(key, value);
        else throw new Error('Unexpected reader attribute');
      }
      parent.append(node);
      if (tag !== 'br') stack.push(node);
    }
    if (stack.length !== 1) throw new Error('Unclosed reader element');
    return root;
  }

  async function matches(artifacts, manifest, subtle) {
    if (!artifacts || Object.keys(artifacts).length !== documents.length || !Array.isArray(manifest.artifactChecksums)) return false;
    if (!documents.every(([name]) => Object.hasOwn(artifacts, name) && typeof artifacts[name] === 'string')) return false;
    const files = manifest.artifactChecksums;
    if (files.length !== documents.length - 1) return false;
    for (const [name] of documents.slice(0, -1)) {
      const file = files.find(entry => entry?.name === name);
      if (!file) return false;
      const data = new TextEncoder().encode(artifacts[name]);
      if (file.bytes !== data.length) return false;
      const hash = new Uint8Array(await subtle.digest('SHA-256', data));
      if (file.sha256 !== Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')) return false;
    }
    return true;
  }

  function render(document, name, source, audience) {
    const get = id => document.getElementById(id);
    const index = documents.findIndex(entry => entry[0] === name);
    const title = get('reader-title');
    title.textContent = documents[index][2];
    get('reader-progress').textContent = 'File ' + (index + 1) + ' of ' + documents.length + ' · ' + name;
    get('reader-previous').disabled = index === 0;
    get('reader-next').disabled = index === documents.length - 1;
    get('reader-raw').open = false;
    get('reader-status').classList.remove('bp-confirmed');
    get('reader-status').textContent = '';
    get('reader-guide').replaceChildren();
    get('package-document').replaceChildren();
    try {
      const body = documentView(name, source);
      const content = fragment(document, body);
      if (name !== 'package-manifest.json') {
        get('reader-guide').append(fragment(document, readingGuide(body, false, audience)));
      }
      get('package-document').append(content);
    } catch {
      get('reader-status').textContent = 'This file could not be formatted safely. Review the original text below.';
      get('reader-raw').open = true;
    }
    get('package-reader').hidden = false;
  }

  function decodeMarkdownText(text) {
    return decode(String(text ?? '').replace(/<br>/g, ' ')).replace(/\s+/g, ' ').trim();
  }

  function parseMarkdownSections(md) {
    const sections = new Map();
    const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
    let title = '';
    let current = null;
    for (const line of lines) {
      if (!title && line.startsWith('# ')) {
        title = decodeMarkdownText(line.slice(2));
        continue;
      }
      const h2 = /^## (.+)$/.exec(line);
      if (h2) {
        current = decodeMarkdownText(h2[1]);
        if (!sections.has(current)) sections.set(current, []);
        continue;
      }
      if (current) sections.get(current).push(line);
    }
    return { title, sections };
  }

  function summarizeSectionLines(lines) {
    if (!Array.isArray(lines) || !lines.length) return { count: 0, preview: 'Section not present in this file.', items: [] };
    const clean = lines.map(l => l.trim()).filter(Boolean);
    const tableRows = [];
    let inTable = false;
    for (let i = 0; i < clean.length; i++) {
      if (clean[i].startsWith('| ') && clean[i + 1] && /^\|(?:---\|)+$/.test(clean[i + 1])) {
        inTable = true;
        i++;
        continue;
      }
      if (inTable) {
        if (clean[i].startsWith('| ')) {
          const cols = clean[i].slice(1, -1).split('|').map(c => decodeMarkdownText(c));
          if (cols[0]) tableRows.push(cols[0]);
        } else {
          inTable = false;
        }
      }
    }
    if (tableRows.length) {
      const sample = tableRows.slice(0, 2).join(' · ');
      const extra = tableRows.length > 2 ? ` (+${tableRows.length - 2} more)` : '';
      return {
        count: tableRows.length,
        items: tableRows,
        preview: `${tableRows.length} ${tableRows.length === 1 ? 'item' : 'items'}: ${sample}${extra}`,
      };
    }
    const bullets = clean.filter(l => l.startsWith('- ')).map(l => decodeMarkdownText(l.slice(2)));
    if (bullets.length) {
      const sample = bullets.slice(0, 2).join(' · ');
      const extra = bullets.length > 2 ? ` (+${bullets.length - 2} more)` : '';
      return {
        count: bullets.length,
        items: bullets,
        preview: `${bullets.length} ${bullets.length === 1 ? 'item' : 'items'}: ${sample}${extra}`,
      };
    }
    const para = clean.filter(l => !l.startsWith('> ')).map(decodeMarkdownText).join(' ').trim();
    return {
      count: para ? 1 : 0,
      items: para ? [para] : [],
      preview: para || 'No entries recorded in this section.',
    };
  }

  /** Builds a strictly read-only sponsor review tour from verified External artifacts alone. Never reads private draft data. */
  function buildRecipientTour(artifacts, manifest, baselineLabel = '') {
    if (!artifacts || !manifest || manifest.audience !== 'external_review') return null;
    if (!documents.every(([name]) => Object.hasOwn(artifacts, name) && typeof artifacts[name] === 'string')) return null;
    const disc = parseMarkdownSections(artifacts['discovery.md']);
    const scope = parseMarkdownSections(artifacts['scope-proposal.md']);
    const tech = parseMarkdownSections(artifacts['technical-handoff.md']);
    const title = disc.title.replace(/^Discovery:\s*/i, '').trim() || 'External review package';
    const generatedAt = typeof manifest.generatedAt === 'string'
      ? formatReadableTimestamp(manifest.generatedAt)
      : '';
    const gaps = Array.isArray(manifest.gapSummary) ? manifest.gapSummary.map(g => String(g)) : [];

    const passage = (file, map, heading) => {
      const info = summarizeSectionLines(map.get(heading));
      return { file, heading, count: info.count, preview: info.preview, items: info.items };
    };

    const purpose = passage('discovery.md', disc.sections, 'Purpose');
    const outcomes = passage('discovery.md', disc.sections, 'Outcomes');
    const included = passage('scope-proposal.md', scope.sections, 'Included work');
    const reqs = passage('scope-proposal.md', scope.sections, 'Requirements');
    const delivs = passage('scope-proposal.md', scope.sections, 'Deliverables and responsibilities');
    const excluded = passage('scope-proposal.md', scope.sections, 'Excluded work');
    const openItems = passage('scope-proposal.md', scope.sections, 'Open items');
    const omittedScope = passage('scope-proposal.md', scope.sections, 'Estimate basis and commercial inputs');
    const decisions = passage('scope-proposal.md', scope.sections, 'Decisions');
    const criteria = passage('scope-proposal.md', scope.sections, 'Acceptance matrix');
    const milestones = passage('scope-proposal.md', scope.sections, 'Milestones');
    const techReqs = passage('technical-handoff.md', tech.sections, 'Requirements to be delivered');
    const manifestPassage = {
      file: 'package-manifest.json',
      heading: 'Package details',
      count: manifest.artifactChecksums?.length ?? 4,
      preview: `Locked version ${manifest.baselineRef} · ${gaps.length ? `${gaps.length} open gap${gaps.length === 1 ? '' : 's'}` : '0 gaps listed in manifest'}`,
      items: [],
    };

    const stops = [
      {
        id: 'purpose',
        label: '1 · Purpose & outcomes',
        prompt: 'Check why this work is proposed and confirm the expected outcomes shown to the client.',
        passages: [purpose, outcomes],
      },
      {
        id: 'scope',
        label: '2 · Included scope',
        prompt: 'Confirm what work is included, which shared requirements are covered, and who delivers each item.',
        passages: [included, reqs, delivs, techReqs],
      },
      {
        id: 'exclusions',
        label: '3 · Exclusions & omissions',
        prompt: 'Check what is explicitly out of scope, any open items in shared scope, and what External review leaves out.',
        passages: [excluded, openItems, omittedScope],
      },
      {
        id: 'decisions',
        label: '4 · Decisions',
        prompt: 'Verify each shared decision and selected value included in this frozen version.',
        passages: [decisions],
      },
      {
        id: 'acceptance',
        label: '5 · Acceptance & version',
        prompt: 'Confirm how completion will be judged, any required tolerances, milestones, and the exact version fingerprint.',
        passages: [criteria, milestones, manifestPassage],
      },
    ];

    const briefing = [
      `Engagement: ${title}`,
      `Purpose: ${purpose.preview}`,
      `Included scope: ${included.preview}`,
      `Excluded work: ${excluded.preview}`,
      `Acceptance criteria: ${criteria.preview}`,
      gaps.length ? `Open items in shared scope: ${gaps.join('; ')}` : 'Open items in shared scope: None listed in this verified package.',
    ];

    return {
      title,
      audience: 'external_review',
      baselineRef: manifest.baselineRef,
      baselineLabel: baselineLabel || manifest.baselineRef,
      generatedAt,
      gaps,
      briefing,
      stops,
    };
  }

  /** Renders one verified External file into container via the safe allowlisted fragment builder and highlights the exact requested heading. */
  function renderRecipientPassage(document, container, name, source, targetHeading) {
    container.replaceChildren();
    const body = documentView(name, source);
    const content = fragment(document, body);
    container.append(content);
    const wanted = String(targetHeading ?? '').trim().toLowerCase();
    let matched = null;
    for (const heading of container.querySelectorAll('h2, h3, h4')) {
      if (heading.textContent.trim().toLowerCase() === wanted) {
        matched = heading;
        break;
      }
    }
    const target = matched;
    if (target) {
      target.classList.add('bp-passage-target');
      target.tabIndex = -1;
    }
    return target;
  }

  /** Inspects real generated package artifacts to count internal notes and private quotes without assuming zero. */
  function buildExportCheckCard(artifacts, manifest, { baselineLabel = '', isCurrent = true } = {}) {
    if (!artifacts || !manifest || !['external_review', 'internal_full'].includes(manifest.audience)) return null;
    const isExternal = manifest.audience === 'external_review';
    const disc = parseMarkdownSections(artifacts['discovery.md'] ?? '');
    const scope = parseMarkdownSections(artifacts['scope-proposal.md'] ?? '');
    const tech = parseMarkdownSections(artifacts['technical-handoff.md'] ?? '');

    const isPlaceholder = text => {
      const normalized = text.trim().toLowerCase();
      return !normalized || normalized === 'none.' || normalized === 'none' || normalized === 'none recorded.' || normalized.startsWith('omitted in external');
    };
    const countNoteLines = lines => {
      if (!lines || !lines.length) return 0;
      return lines.map(l => l.trim()).filter(l => l && !l.startsWith('> ') && !l.startsWith('|') && !isPlaceholder(l)).length;
    };
    const countTableDataRows = lines => {
      if (!lines || !lines.length) return 0;
      let rows = 0;
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith('|')) continue;
        if (/^\|[\s-:|]+\|$/.test(line)) continue;
        rows++;
      }
      return Math.max(0, rows - 1); // exclude header row
    };
    const countCommercialInternalNotes = lines => {
      if (!lines || !lines.length) return 0;
      const tableLines = lines.map(l => l.trim()).filter(l => l.startsWith('|') && !/^\|[\s-:|]+\|$/.test(l));
      if (tableLines.length < 2) return 0;
      const headers = tableLines[0].split('|').slice(1, -1).map(c => decodeMarkdownText(c).toLowerCase());
      const notesCol = headers.findIndex(h => h.includes('internal notes'));
      if (notesCol < 0) return 0;
      let count = 0;
      for (const row of tableLines.slice(1)) {
        const cells = row.split('|').slice(1, -1).map(decodeMarkdownText);
        if (cells[notesCol] && !isPlaceholder(cells[notesCol])) count++;
      }
      return count;
    };

    const interviewNotesCount = countNoteLines(disc.sections.get('Interview notes'));
    const commercialNotesCount = countCommercialInternalNotes(scope.sections.get('Commercial inputs (internal)'));
    const operatingNotesCount = countNoteLines(tech.sections.get('Operating and support notes'));
    const internalNotesCount = interviewNotesCount + commercialNotesCount + operatingNotesCount;
    const privateQuotesCount = countTableDataRows(disc.sections.get('Responses'));

    const audienceLabel = isExternal ? 'External' : 'Internal';
    const versionPart = `${baselineLabel || manifest.baselineRef} (${isCurrent ? 'current' : 'earlier version'})`;
    const notesPart = `${internalNotesCount} ${internalNotesCount === 1 ? 'internal note' : 'internal notes'}`;
    const quotesPart = `${privateQuotesCount} ${privateQuotesCount === 1 ? 'private quote' : 'private quotes'}`;
    const summary = `${audienceLabel} · ${versionPart} · ${notesPart} · ${quotesPart}`;
    const fileCount = Object.keys(artifacts).length;
    const detail = isExternal
      ? (internalNotesCount > 0 || privateQuotesCount > 0
        ? `Inspected ${fileCount} generated files. Unexpected internal notes or private quotes were found — do not share this package.`
        : `Inspected ${fileCount} generated files from the real package contents. Review all files before sharing.`)
      : `Inspected ${fileCount} generated files. Internal package — for Squire only. Do not send to a client.`;

    return {
      audience: manifest.audience,
      audienceLabel,
      baselineRef: manifest.baselineRef,
      baselineLabel: baselineLabel || manifest.baselineRef,
      isCurrent: Boolean(isCurrent),
      fileCount,
      internalNotesCount,
      privateQuotesCount,
      summary,
      detail,
      unexpectedPrivateContent: isExternal && (internalNotesCount > 0 || privateQuotesCount > 0),
    };
  }

  const PLAIN_ID_RE = /\b(?:req|del|risk|fu|dec|inc|exc|out|ac|ms|map|obj|sys|tr|own|ev|q|resp|contra|bl|acc|pkg|eng|link)_[a-f0-9]{4,}\b|\bx-[a-f0-9]{6,}\b/gi;
  function stripMarkdownStructure(value) {
    return String(value ?? '')
      .replace(/(?:^|\n)[ \t]*#{1,6}[ \t]+/g, ' ')
      .replace(/(?:^|\n)[ \t]*>[ \t]?/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^\s*](?:[^*]*[^\s*])?)\*\*/g, '$1')
      .replace(/(?<![\w*])\*([^\s*](?:[^*]*[^\s*])?)\*(?![\w*])/g, '$1')
      .replace(/~~([^\s~](?:[^~]*[^\s~])?)~~/g, '$1');
  }
  function scrubPackagePlain(value, { decoded = false } = {}) {
    const text = decoded ? String(value ?? '') : decodeMarkdownText(stripMarkdownStructure(value));
    return text
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, match => formatReadableTimestamp(match))
      .replace(PLAIN_ID_RE, '')
      .replace(/\(\s*\)/g, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/\s+([.,;:])/g, '$1')
      .trim();
  }
  function plainEntriesFromSection(lines) {
    if (!lines || !lines.length) return [];
    const clean = lines.map(l => l.trim()).filter(Boolean);
    const tableLines = clean.filter(l => l.startsWith('|') && !/^\|[\s-:|]+\|$/.test(l));
    if (tableLines.length >= 2) {
      const headers = tableLines[0].split('|').slice(1, -1).map(c => scrubPackagePlain(c).toLowerCase());
      const keepCols = headers.map((h, i) => (h === 'reference' || h === 'id' || h === 'question id' ? -1 : i)).filter(i => i >= 0);
      const out = [];
      for (const row of tableLines.slice(1)) {
        const rawCells = row.split('|').slice(1, -1).map(scrubPackagePlain);
        const parts = keepCols.map(i => rawCells[i]).filter(Boolean);
        if (parts.length) out.push(parts.join(' — '));
      }
      return out;
    }
    const bullets = clean.filter(l => l.startsWith('- ')).map(l => scrubPackagePlain(l.slice(2))).filter(Boolean);
    if (bullets.length) return bullets;
    const para = clean.filter(l => !l.startsWith('> ')).map(scrubPackagePlain).filter(Boolean).join(' ');
    return para ? [para] : [];
  }
  /** Builds a clipboard-ready plain-text summary from verified package artifacts with readable names and zero IDs or Markdown symbols. */
  function buildPackagePlainTextSummary(artifacts, manifest, { baselineLabel = '', isCurrent = true } = {}) {
    const check = buildExportCheckCard(artifacts, manifest, { baselineLabel, isCurrent });
    if (!check) return '';
    const isExternal = manifest.audience === 'external_review';
    const disc = parseMarkdownSections(artifacts['discovery.md'] ?? '');
    const scope = parseMarkdownSections(artifacts['scope-proposal.md'] ?? '');
    const title = scrubPackagePlain(disc.title.replace(/^Discovery:\s*/i, ''), { decoded: true }) || 'Engagement review';
    const header = isExternal
      ? 'External review package summary (for business review; acceptance is separate)'
      : 'Internal package summary (for Squire only — do not send to a client)';
    const lines = [
      header,
      `Engagement: ${title}`,
      `Check: ${scrubPackagePlain(check.summary, { decoded: true })}`,
      '',
    ];
    const sections = [
      ['Purpose', disc.sections.get('Purpose')],
      ['Outcomes', disc.sections.get('Outcomes')],
      ['Included work', scope.sections.get('Included work')],
      ['Excluded work', scope.sections.get('Excluded work')],
      ['Requirements', scope.sections.get('Requirements')],
      ['Decisions', scope.sections.get('Decisions') || scope.sections.get('Decisions (including history)')],
      ['Deliverables and responsibilities', scope.sections.get('Deliverables and responsibilities')],
      ['Acceptance criteria', scope.sections.get('Acceptance matrix')],
      ['Open items', scope.sections.get('Open items') || scope.sections.get('Open items (shared-scope view)')],
    ];
    for (const [heading, secLines] of sections) {
      const entries = plainEntriesFromSection(secLines);
      if (!entries.length) continue;
      lines.push(heading);
      if (entries.length === 1 && heading === 'Purpose') {
        lines.push(`  ${entries[0]}`);
      } else {
        entries.forEach((entry, idx) => lines.push(`${idx + 1}. ${entry}`));
      }
      lines.push('');
    }
    return lines.join('\n').trim() + '\n';
  }

  return { documents, readingGuide, documentView, matches, render, buildRecipientTour, renderRecipientPassage, buildExportCheckCard, buildPackagePlainTextSummary };
}));
