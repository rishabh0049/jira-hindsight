# ADR-0016: Instance blocks store millisecond offsets

- **Status:** Accepted
- **Date:** 2026-12-17

## Context

Second-resolution timestamps would break the `(issueId, at, from, to)` identity used to carry sticky `bulk`/`exposed` flags across incremental syncs.

## Decision

The columnar codec stores `at` as a millisecond offset from a per-block base. The wire format is `h1.<crc32 of compressed bytes>.<base64(gzip(json))>`; the checksum is verified before decompression.

## Alternatives considered

Second offsets (plan/04 §10 original).

## Consequences

Exact identity round-trip; the size cost is negligible after gzip.
