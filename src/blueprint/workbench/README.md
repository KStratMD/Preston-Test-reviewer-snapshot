# Workbench session mutation epochs

## Oversized documents and repair

If an edit reports that an already oversized document requires repair, the
repair panel lists the eight eligible fields and their sizes. Choose one field,
enter a shorter value, review the complete before and after values, and confirm.
Cancel sends no repair and keeps the typed text. Each confirmed repair changes
only that field; the workbench may require several reductions or external repair.
Retained baselines and import originals are not changed. Review and clear session
evidence or cancel staged saves and imports before repairing.

The source file remains outside the repository; keep your own original. Source
and formatted save limits are 5 MiB, normalized admission is 10 MiB, and
worker/package input and ordinary request bodies are limited to 1 MiB. File
admission requests have a separate larger transport allowance for encoding the
5 MiB source. Credentials and drafts remain in memory only. Refresh or restart
can lose access to unsaved work, and idle sessions hold a slot until expiry.
This synthetic workbench is not operational authority.

Session creation returns `mutationEpoch` with the session. Direct API callers
must pass that integer as `mutationEpoch` on every session POST. HTTP clients
must send it as `X-Workbench-Epoch`; clients that omit it receive 422, and
clients using an older epoch receive 409. GET inspection does not fence a
request and does not settle a previously unknown outcome.

For an existing session with an unknown mutation outcome, an authenticated
`POST /api/workbench/session/recovery-fence` carries the captured epoch and a
random 64-hex `fenceId`. The fence advances the epoch only when all accepted
session mutations have drained. Repeating the same fence ID and captured epoch
returns its receipt while it is still current. A different fence at an old
epoch is refused. The fence invalidates the untouched-session cleanup token and
the previous release guard. After fencing, inspect and explicitly review the
current session before selecting it; do not retry the uncertain mutation
automatically. The fence does not determine whether that mutation previously
completed.

An unknown standalone creation or unknown `new_session` import can leave a
session whose identity is unavailable. A session fence cannot settle that
outcome. The UI keeps recovery blocked for those cases; launch-scoped creation
receipts are not implemented.
