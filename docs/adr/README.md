# Architecture decision records

| ADR                                                          | Title                                                                        |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| [0001](0001-typescript-build-strategy.md)                    | Backend TypeScript is bundled by esbuild into a generated entry (strategy B) |
| [0002](0002-deterministic-scoring-no-llm.md)                 | Scoring is deterministic; no LLM in the core                                 |
| [0003](0003-kvs-only-no-query.md)                            | Storage is Forge KVS only; correctness never uses `query`                    |
| [0004](0004-copy-on-write-snapshots.md)                      | Copy-on-write versioned blocks with an atomic manifest pointer               |
| [0005](0005-immutable-chunks-single-writer-finalize.md)      | Immutable per-chunk results with a single-writer finalizer                   |
| [0006](0006-queue-chunks-with-bulkhead.md)                   | Chunked queue pipeline with a per-project concurrency bulkhead               |
| [0007](0007-read-only-asapp-sync-asuser-reads.md)            | Read-only app; sync runs asApp, interactive reads run asUser                 |
| [0008](0008-custom-ui-svg-no-chart-libs.md)                  | Custom UI with hand-built SVG; no chart libraries                            |
| [0009](0009-poll-based-incremental-sync.md)                  | Poll-based incremental sync (daily + manual); no product-event triggers      |
| [0010](0010-settings-optimistic-concurrency.md)              | Per-project settings use optimistic concurrency                              |
| [0011](0011-proof-is-labelled-association.md)                | The "proof" is an observational comparison, labelled as association          |
| [0012](0012-no-per-person-data.md)                           | No per-person data; actors exist only as transient tokens                    |
| [0013](0013-typescript-strategy-per-spike.md)                | Manifest handler prefix follows the TypeScript strategy                      |
| [0014](0014-cas-via-set-if-absent.md)                        | Compare-and-swap built on `setIfAbsent` claim keys                           |
| [0015](0015-examples-as-ids-resolved-at-read.md)             | Example issues are stored as numeric ids and resolved to keys at read time   |
| [0016](0016-codec-millisecond-offsets.md)                    | Instance blocks store millisecond offsets                                    |
| [0017](0017-production-manifest-omits-dynamic-webtrigger.md) | Default manifest omits the development-only dynamic web trigger              |
