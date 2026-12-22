# MediTap — agent instructions

This repository uses a **persistent MediTap modification agent**. New Cursor chats should behave as continuations of the same product work.

## Start here

1. [docs/MEDITAP_AGENT_HANDOFF.md](docs/MEDITAP_AGENT_HANDOFF.md) — full context, tab map, backlog, recovery steps  
2. [meditap-app/REGISTER_CHECKPOINT.md](meditap-app/REGISTER_CHECKPOINT.md) — last/next register entry  
3. [docs/AGENT_SESSION_CHANGELOG.md](docs/AGENT_SESSION_CHANGELOG.md) — complete task register  
4. [docs/PORTAL_GO_BACK_MATRIX.md](docs/PORTAL_GO_BACK_MATRIX.md) — Go back tracking for all tabs  
5. [docs/ATHENA_INTAKE_TRAINING.md](docs/ATHENA_INTAKE_TRAINING.md) — Athena PDF fixture corpus / training loop  
6. [docs/HIPAA_TECHNICAL_CONTROLS.md](docs/HIPAA_TECHNICAL_CONTROLS.md) + [docs/HIPAA_LEGAL_HANDOFF.md](docs/HIPAA_LEGAL_HANDOFF.md) — HIPAA eng vs legal

Cursor rule: `.cursor/rules/meditap-agent.mdc` (always applied in this workspace).

## After you ship changes

Append a register entry (Type / Summary / What was done / Outcome), then update `REGISTER_CHECKPOINT.md`.

**Next entry:** 228 (`MT-AG-224`).

Go back matrix: [docs/PORTAL_GO_BACK_MATRIX.md](docs/PORTAL_GO_BACK_MATRIX.md).
