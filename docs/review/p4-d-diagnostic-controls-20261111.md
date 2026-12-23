# P4-D diagnostic controls — November 11 engineering amendment

## November 14 traversal-work control

The response controls below are unchanged. Golden-input traversal now has its own
per-request 2 MiB cumulative escaped ancestor-path budget and 100000-value budget,
charged before path serialization even after a diagnostic bucket fills. It
refuses with `design_diagnostic_work_limit`, independently of response size. See
the [specification](../superpowers/specs/2026-11-01-blueprint-p4-design-assistance-design.md).
The remediation regression covers ASCII, escaped control and multibyte parent
keys, records serialized slot bytes to detect charging after allocation, and
checks acceptance just below the work budget versus refusal at the next leaf.
The original full-count and escape-response controls remain required; this is
not a replacement for them or release/designation authority.

Codex accepts the exact diagnostic-control amendment from direct Claude Opus5.5's first Task7 implementation review at fc9992e92c78f567648be4538e72b8b9c4f62a57. Result `p4-d-task7-opus.json` outsideGit, SHA256f3183ca5899301363c85274e5d778175c95f7e843daa7f5f842456941846fcc1, actualclaude-opus-5-5/requestedhigh/toolsMCPdisabled/is_errorfalse/533994ms. This is design consensus on the control only: the same implementation review is NOTCLEAR for important test gaps I1/I2. Task8 remains gated on scoped fixes/review; no implementation/fullLinuxCI/publication/merge clearance is asserted.

The2MiB/depth32/100000-value response bounds and2000diagnostic cap are unchanged. Keep actual C-maximal drafts positive control unchanged. Both diagnostics controls use real `diagnoseMappings(doc, view, mappingTestReviewStatus)`:

1. **Full-count ASCII positive control.**20active mappings ×20direct required field mappings,32-hex mapping IDs, source/target paths of256ASCII`s`, synthetic catalog bound to both objects, exactly2000diagnostics with omitted440 in the exact passive success envelope. Measured bytes equal `Buffer.byteLength(JSON.stringify(body))` and the body fits allthree deterministic bounds. This is a named representative full-count control, not maximality or universal schema-valid admission proof. Recorded fixture measured1,617,310bytes.
2. **Escape-expansion refusal control.** Same fixture with each path character U+0001, valid schema/references/document bounds, returns exact422`{ok:false,code:'design_response_limit'}` through the workbenchAPI route. Activity, admitted/active counts, cleanup token, release versions, guard/fingerprint, generations and document remain byte-identical; next queued request proceeds. Recorded fixture measured4,115,870bytes. Required cleanup-token test remains a fix obligation at this amendment.

This supersedes Opus D-narrow Binding2e bullet2 and its Seam2e residual. Existing deterministic constants are named maxResponseBytes/maxDepth/maxValues in source; their numerical contract is unchanged. No truncation, byte-aware omission, schema, manual path, host response shape, provider or P2 change. Other hostbindings and original Task8/fullP4scope remain. Parent verified actual committed tests lacked local networkguard installation and required specific negative controls; SAME implementer fixes I1/I2 and cleanup-token assertion, with R1 real test-mappings→review composition test included as a concrete integration gap. m1–m7 remain deferred for finalreview; R2 client-held-state decision is preserved in outside `p4-d-task8-parent-integration-ruling.md`, not a hostpayload expansion. R3 projecttypes/binding-definition confirmation remain whole-slice gates.
