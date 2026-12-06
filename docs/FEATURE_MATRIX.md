# TermAgent Capability Matrix

This document tracks the public capability surface and its implementation state. It is intentionally product-focused so contributors can see what exists, what is stable, and what remains planned without depending on private project history.

| Area | Capability | Status | Primary implementation |
|---|---|---|---|
| Terminal | Multiline prompt editor | Stable | the corresponding TermAgent subsystem |
| Terminal | Command/file completion | Stable | the corresponding TermAgent subsystem |
| Terminal | History search | Stable | the corresponding TermAgent subsystem |
| Terminal | Draft undo/redo | Stable | the corresponding TermAgent subsystem |
| Terminal | Vim prompt mode | Stable | the corresponding TermAgent subsystem |
| Terminal | External editor | Stable | the corresponding TermAgent subsystem |
| Terminal | Prompt stash/queue | Stable | the corresponding TermAgent subsystem |
| Terminal | Tool detail visibility | Stable | the corresponding TermAgent subsystem |
| Terminal | Rich Git diff | Stable | the corresponding TermAgent subsystem |
| Sessions | Persistent JSONL history | Stable | the corresponding TermAgent subsystem |
| Sessions | Undo/redo filesystem snapshots | Stable | the corresponding TermAgent subsystem |
| Context | Repository map | Stable | the corresponding TermAgent subsystem |
| Context | Fused retrieval | Stable | the corresponding TermAgent subsystem |
| Context | Token-aware compaction | Stable | the corresponding TermAgent subsystem, the corresponding TermAgent subsystem |
| Execution | Plan/build/verify workflow | Stable | the corresponding TermAgent subsystem |
| Execution | Recovery loop | Stable | the corresponding TermAgent subsystem |
| Execution | Parallel scoped agents | Stable | the corresponding TermAgent subsystem |
| Execution | Background task recovery | Stable | the corresponding TermAgent subsystem |
| Providers | Provider profiles | Stable | the corresponding TermAgent subsystem |
| Providers | Role-aware routing | Stable | the corresponding TermAgent subsystem |
| API | HTTP JSON API | Stable | the corresponding TermAgent subsystem |
| API | Prompt streaming | Stable | the corresponding TermAgent subsystem |
| API | Session event streaming | Stable | the corresponding TermAgent subsystem |
| API | Dependency-free client SDK | Stable | the corresponding TermAgent subsystem |
| Extensibility | Plugins | Stable | the corresponding TermAgent subsystem |
| Extensibility | MCP tools (stdio + Streamable HTTP; managed lifecycle) | Host implementation; external interoperability validation pending | `src/mcp/` + `ToolRegistry` + `PermissionGate` |
| Extensibility | Skills | Stable | the corresponding TermAgent subsystem |
| Portability | ARMv7 / Termux target | Supported | Node standard library runtime |
