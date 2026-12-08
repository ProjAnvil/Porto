# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Releases before `0.12.0` predate this file; see the [tag list](https://github.com/ProjAnvil/Porto/tags)
for their commit history.

## [Unreleased]

Nothing yet.

## [0.12.1] — 2026-12-08

All npm and Python dependencies move to their latest published versions, including
major-version jumps. This is a patch release by tag number only. The dependency
changes are not API-compatible with `0.12.0`; the required migration work is in
this release.

### Changed

- **Frontend dependencies.** `@assistant-ui/react` 0.14.26 → 0.15.38,
  `@assistant-ui/react-ai-sdk` 1.3.40 → 1.4.25, `ai` 7.0.22 → 7.1.1,
  `@uiw/react-md-editor` 4.1.1 → 4.2.6, `next` 16.3.0-canary.86 → 16.5.1,
  `react` / `react-dom` 19.2.4 → 19.3.1, `lucide-react` 1.24.0 → 1.89.0,
  `mermaid` 11.16.0 → 12.4.1, `react-day-picker` 10.0.1 → 10.0.2,
  `@playwright/test` 1.64.0 → 1.65.2, `eslint` 9 → 10,
  `eslint-config-next` 16.2.10 → 16.5.1, `@types/node` 20 → 26,
  `typescript` 5 → 7.
- **Backend dependencies.** `pymilvus` 2.6 → 3.0.4 (the `<3.0` cap is removed),
  `openai` 1.90 → 3.66.0, `anthropic` 1.13 → 2.18.0,
  `langchain-core` 1.6.10 → 1.9.2, `langgraph` 1.2.15 → 1.2.25,
  `chromadb` 1.0 → 1.5.9, `fastapi` 0.116 → 0.165.2,
  `pydantic` 2.11 → 2.14.4, `deepeval` 4.0 → 4.3.7,
  `docling` 2.0 → 2.157.0, `pytest` 8.4 → 9.2.0, `ruff` 0.12 → 0.17.6.
  Every version floor in `backend/pyproject.toml` now matches `uv.lock`.
- **`@assistant-ui/react` 0.15 removed `useMessage`.** The assistant message
  running indicator now uses
  `useAuiState((state) => state.message.status?.type === "running")`.
- **TypeScript 7 ships no compiler API yet.** `typescript` resolves to
  `@typescript/typescript6` through an npm alias, so `typescript-eslint` keeps
  working with `eslint-config-next`. A second alias, `@typescript/native`,
  supplies the TS 7 `tsc` binary; `npx tsc` still reports 7.0.2.
- `eslint.config.mjs` now ignores `**/.next/**`, `**/out/**` and
  `**/build/**`. The previous root-only patterns linted a stale nested
  `frontend/frontend/.next` bundle as if it were source.
- Two scoped lint suppressions cover the new React Compiler rules:
  `react-hooks/refs` on the transport `useMemo` (the ref is read only inside a
  deferred `body` callback) and `react-hooks/set-state-in-effect` on the
  settings-panel mount fetch.
- **PyMilvus 3 opens a gRPC channel inside `MilvusClient.__init__`.**
  Constructing a Milvus vector repository now fails fast with
  `VectorStoreConnectionError` when the endpoint is unreachable. Previously the
  connection was opened on the first query.

### Fixed

- Isolate tests from local `~/.porto` state. `tests/conftest.py` points the
  app-wide `main.settings` singleton at a temp `data_dir`, and
  `tests/test_agent_backend_injection.py` builds `Settings` with `tmp_path`.
  Without this, PyMilvus 3's eager connect made 16 tests fail on machines with
  an unreachable active Milvus profile.
- Ignore unrelated daemon-thread title-generation calls in the retry counters
  in `tests/test_llm_governance.py`.

### Notes

- `npm audit` reports 4 advisories (1 moderate, 2 high, 1 critical) in
  transitive dev dependencies: `baseline-browser-mapping`, `browserslist`,
  `cross-spawn` and `source-map-js`. `npm audit fix` does not resolve them.
- The Playwright e2e suite was not run. It needs a running app and browser
  binaries.

## [0.12.0] — 2026-10-19

Porto can now reason over the **code structure graph** that
[SCV](https://github.com/ProjAnvil/SCV) emits as a Vectra snapshot
(`~/.scv/analysis/<repo>/structure.vg`). Until now Porto grounded specs only in
SCV's Markdown documents; it can now also ground them in the actual dependency
graph — which components exist, what a change reaches, and where the coupling
is tight enough to be one subsystem.

The graph is a **second retrieval channel**, not a replacement for the vector
store. Vectra is a graph engine with no embedding or similarity search, so
semantic retrieval stays with the existing embedding + BM25 path.

### Added

- **Structure-graph support behind a new `porto_chatbot.graph` package.** A
  `StructureGraph` protocol with two interchangeable backends, selected at
  runtime by a capability ladder:
  - **Tier 1** — an MCP client over stdio that talks to `scv-graph-mcp` or
    `vectra-mcp` and unlocks the full Cypher subset (aggregation, variable-length
    impact queries, `ORDER BY` on numeric properties).
  - **Tier 0** — a dependency-free pure-Python decoder for Vectra's v3 snapshot
    format, so the feature works on machines with no Go toolchain at all.
  - Both degrade to an empty graph. Nothing in this path raises to a caller:
    a missing binary, an unreadable snapshot, a corrupt file or an oversized
    graph all fail open and leave the existing retrieval behaviour untouched.
- **Snapshot decoder** for Vectra v3 (`"VCTR"` header, CRC-32 IEEE trailer) with
  lazy property decoding — measured at 0.32 s and ~225 MB for a 220k-node graph,
  and 40 % faster with lazy decoding because most node properties are never read.
- **Graph primitives**: `find` (anchor discovery), `neighbors`, `bfs`, `cycles`
  and `lookup`. `bfs` defaults to `INJECTS`-only edges: with both node surfaces
  loaded, an unfiltered walk escapes from a `Bean` through `CONTAINS` into every
  `Method` in the repository.
- **Dependency-cycle grading that matches SCV exactly.** Cycles are computed
  with an iterative Tarjan SCC pass and graded `fatal` or `tolerated` using
  SCV's own rule (only `INJECTS` edges count, `via ∈ {constructor,
  lombok-constructor, beanMethod}` is fatal, and a cycle with no `INJECTS` edge
  is not reported at all). Porto will not report a cycle SCV disagrees with.
- **Graph context injected at three points in the pipeline:**
  - `retrieve` — the impact surface is appended as its own source chunk, on all
    three return paths including the LLM fail-open branch.
  - `identify` — **the largest behavioural gain in this release.** This node
    previously reasoned from language alone: `state["sources"]` never reached it
    and the step passes no tools. It now receives repository size, SCCs and
    cycles, a component stereotype census, and the largest types by `loc`. A
    strongly connected cluster is a natural subsystem boundary.
  - `generate` — each subsystem's spec prompt now carries what that subsystem
    actually touches.
- **`search_code_graph` agent tool**, registered on both the Langchain and
  Agent SDK backends, letting the model confirm which components exist and how
  they are named. The model passes keywords; the Cypher templates stay in
  Porto, so it cannot emit an invalid query and retry it in a loop.
- **Eight new settings** (also documented in `.env.example` and
  `docs/deployment.md`): `graph_enabled`, `graph_mcp_enabled`,
  `graph_mcp_binary`, `graph_mcp_timeout`, `graph_max_nodes`,
  `graph_max_depth`, `graph_edge_labels`, `graph_context_max_nodes`.

### Changed

- **The spec rubric gains a seventh dimension, `module_coverage`** — whether
  the modules and components in the graph's impact surface are actually named
  in the spec. The previous six dimensions were all text-semantic; none of them
  could tell whether a spec covered the code it was supposed to change.
- The rubric maximum moves from 12 to 14 and is now **derived** from the
  dimension count. The old maximum was hardcoded in six places (the rubric
  comment, the critique schema, the prompt text, the score clamp, `settings.py`
  and `models/payload.py`); adding a dimension is now a one-list edit.
- `spec_refine_pass_score` defaults to **12** instead of 10, keeping roughly
  the same pass proportion (10/12 → 12/14). See the upgrade notes.
- Test isolation: an autouse fixture points `kb_dirs` at a temporary directory,
  so tests never load a developer's real `~/.scv/analysis` snapshots.

### Fixed

- `specs/` had no module-level logger. Failures in the new prompt assembly were
  previously invisible; the package now logs through `get_component_logger`.
- `identify` uses `agent.logger` rather than a bare `logger`. The module has no
  module-level logger, and a bare `logger` call raises `NameError` that the
  surrounding `except Exception` would have swallowed into a silent failure.

### Upgrade notes

- **Review `spec_refine_pass_score` if you have overridden it.** The rubric
  maximum is now 14. An override left at 10 will pass specs noticeably more
  easily than before; raise it proportionally.
- **Graph support is on by default but inert without SCV snapshots.** If SCV
  has not run perception for a repository, there is no `structure.vg`, and the
  tier ladder resolves to an empty graph on the first directory scan — no
  latency and no behaviour change. There is nothing to migrate.
- Set `PORTO_CHATBOT_GRAPH_ENABLED=false` to switch the channel off entirely.

### Compatibility

- Vectra snapshots are read-only from Porto's side. Porto never calls
  `inject_batch` or `seal`: SCV owns `structure.vg` and regenerates it on every
  run, so anything Porto wrote would be erased.
- Only v3 snapshots are decoded. Vectra itself still reads v1 and v2, but SCV
  only produces v3 and each extra format would cost another test suite.
- No new runtime dependencies. Tier 0 uses only the standard library; Tier 1
  uses `subprocess` and `json`.
- Nothing in `vector_stores/` was modified. Vectra does not implement the
  `VectorRepository` protocol — it has no embeddings, dimensions or top-k
  similarity — so Chroma and Milvus are unaffected.

### Tests

286 tests cover the decoder, the local graph, the MCP client, the tier ladder,
context rendering and end-to-end injection, including parity cases proving that
behaviour is unchanged when the graph is absent or disabled.

[Unreleased]: https://github.com/ProjAnvil/Porto/compare/v0.12.0...HEAD
[0.12.0]: https://github.com/ProjAnvil/Porto/compare/v0.11.0...v0.12.0
