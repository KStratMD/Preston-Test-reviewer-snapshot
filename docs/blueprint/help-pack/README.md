# Blueprint RC9 help pack

The help pack lets a consultant ask an AI assistant "how do I ...?" about Blueprint Factory
RC9 and get answers drawn only from checked documentation. It is a folder of Markdown files
plus setup notes for NotebookLM, a Claude Project, a ChatGPT Project, Codex and Claude Code.
It describes the frozen RC9 kits (built 2026-12-19 from app commit
`93e90f298e52cd647412d4bfd0155b687737ae1d`). It does not describe later Working-Branch code.

## What is here

| Path | What it is |
| --- | --- |
| `pack/` | The pack itself, as shipped. `pack/00-READ-ME-FIRST.md` is the reader's entry point. |
| `pack/knowledge/` | Sixteen knowledge files. 00-11 were written for the pack and checked against the RC9 code; 12-15 are converted from the Learning Hub. |
| `pack/supplemental/` | Video transcripts, the learning path and the fictional Acme inputs, converted from the Learning Hub. Lowest authority. |
| `pack/setup/` | The assistant instructions and one setup guide per assistant. |
| `rc9-ui-manifest.json` | Every visible label in the RC9 Workbench and Guided Practice pages, plus script and launcher strings, extracted from the RC9 code. |
| `observed-labels.json` | Labels the apps build at run time, with where each was seen. |
| `label-allowlist.txt` | Operating-system and kit words the pack may show in bold. |

The three label files are pinned by digest in `scripts/blueprint-help-pack/validate.mjs`
(`LABEL_SOURCE_DIGESTS`), so a label cannot be added without changing that file in the same commit.
| `conversion.json` | Which Learning Hub pages become which pack files, and the clean-up rules. |
| `eval/` | The development question set and its grading rules. |
| `verification/` | The writer's evidence ledger for files 03-11, the runtime walk of the real kit, and review records. |

## Rebuild

Run these from the repository root with the repository's normal dependencies installed.

1. Extract the label manifest from the RC9 code (only when the RC9 source changes, which it should not):
   `node scripts/blueprint-help-pack/extract-manifest.mjs --app <rc9-app-folder> --commit <sha> --launcher <windows-kit-launcher> --launcher <mac-kit-launcher> --out docs/blueprint/help-pack/rc9-ui-manifest.json`
   The app folder must be a clean git checkout: the commit is read from it, and a `--commit` that
   disagrees is refused. Run against the RC9 checkout with both kit launchers, the output is
   identical to the committed manifest; any other output fails validation until its digests in
   `validate.mjs` are deliberately updated.
2. Convert the Learning Hub pages into files 12-15 and `supplemental/`:
   `node scripts/blueprint-help-pack/convert-hub.mjs --hub <rc9-hub-site-folder>`
3. Check the pack: `node scripts/blueprint-help-pack/validate.mjs --report <file>`. It fails on:
   - a bold label that is not a real RC9 label, or a missing metadata line;
   - a label source or manifest that does not match its pinned digest, or a manifest whose commit or
     input files are not the frozen RC9 ones;
   - a file in the pack that is not `.md` or `.txt`, or a link (symbolic link or junction);
   - a step that tells the reader to send something to a client without the approval rule
     (an affirmative "after approval from Preston or his delegate" or similar, before the send and not negated);
   - anything that must not ship: local, repository or dot-relative paths (either slash), private
     links, keys and tokens, environment-variable names and command-line flags, developer and
     terminal commands, email addresses other than example domains, HTML comments, and leftover
     regex backreferences from conversion.
   The report also lists RC9 controls that no knowledge file mentions.
4. Build the deliverables: `node scripts/blueprint-help-pack/build.mjs --out <folder>`. It validates
   first, writes `AGENTS.md` and `CLAUDE.md` from `pack/setup/ASSISTANT-INSTRUCTIONS.md`, joins the
   knowledge files into the single-file edition, rescans the generated files, and writes the zip
   and `build-record.json` with SHA-256 values.

Edit files 00-11 and `setup/` by hand. Do not edit 12-15 or `supplemental/` by hand: change the
Hub page or `conversion.json`, then convert again.

## Rules for editing the pack

- Bold is only for exact on-screen labels. Use italics for messages and anything else.
- Use only fictional data (Northwind, Alder Supply, Acme) and label it as fictional.
- No internal paths, repository links, private Drive or notebook links, keys, environment
  variables or terminal commands. The reader is not a developer.
- When a Hub page and the RC9 code disagree, the code wins: fix it through `conversion.json`
  or say so in the operational file, and record it in `verification/`.
