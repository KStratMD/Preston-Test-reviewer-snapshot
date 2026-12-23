# Blueprint collaboration rehearsal

The collaboration core models policy-bound participation, audit and retention in memory. All eight real-effect switches are off. The rehearsal runs from a development checkout and its outputs carry the `synthetic_rehearsal_unapproved` policy label. Source and compiled package gates check that the production entry points and standalone package exclude the rehearsal machinery.

Each deployment segment holds at most 500 events. Ordinary traffic advances to a successor when it reaches its capacity partition, preserving five slots for retirement writes in the synthetic policy. A hold release uses ordinary capacity when available. The exact reserve workload exercises six global, five destination and two marker slots.

Terminal retirement removes identity lookups and private aliases for principals linked only to the retiring registration. Principals linked to another retained registration and configured deployment administrators keep their identities. Rejoining after a lookup is removed requires a new principal.

Run `bash scripts/blueprint-p6-containment.sh` in a clean Ubuntu checkout with Node 22, Bubblewrap, and unprivileged user namespaces. The proof runs the scenario with read-only mounts, private network, process and IPC namespaces, a cleared environment, and restricted Node capabilities. It verifies the complete report against a pinned digest. The disposable numeric network control only listens inside its own private network namespace. Windows runs the source-level scenario tests and leaves OS containment open.

[Approved synthetic rehearsal design](../../../docs/superpowers/specs/2026-11-29-blueprint-p6-and-deferred-scope-design.md) · [Collaboration domain design](../../../docs/superpowers/specs/2026-11-01-blueprint-p6-customer-collaboration-design.md)
