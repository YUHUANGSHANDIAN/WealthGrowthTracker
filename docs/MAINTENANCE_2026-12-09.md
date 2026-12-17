# Maintenance Summary — 2026-12-09

This note records the repository-visible maintenance outcome after the workspace
health work merged in PRs #39 and #41. It intentionally excludes personal data,
local data paths, monetary values, report identifiers, and private evidence.

## Unified maintenance entry

Settings now has one user-facing data maintenance entry. Both the overview and
the settings page consume the same authoritative health snapshot and review
state:

```text
Overview work queue ─┐
                     ├─> shared health snapshot
Settings > 数据维护 ─┘      ├─> one deterministic health scan
                           ├─> per-ledger review state
                           └─> maintenance actions and work items
```

The page title is **数据健康与维护中心**. Existing data-maintenance deep links
continue to resolve to the same page, including issue-specific links and the
legacy settings hash routes covered by the component tests.

The health center and overview no longer run independent copies of the health
rules. After a review is resolved, both projections hide the same current issue
by ledger, issue ID, and fingerprint. Stale fingerprints remain visible and
require revalidation.

## Health and repair behavior

- Report integrity findings are part of the shared health scan.
- Newly generated reports issue exact snapshot-reconciliation evidence.
- Legacy reports receive evidence only when the channel snapshot, totals, time
  cutoff, and unique date can all be verified.
- Invalid historical evidence is retained and remains `needs-review`; it is not
  silently re-signed or replaced with a guessed date.
- Classification migration can incrementally repair remaining unclassified
  holdings even when an older migration marker says the migration was applied.
- Duplicate fund-code findings can be resolved as distinct product or account
  identities without merging holdings or changing financial amounts.
- Classification history rolls back accumulated events in reverse application
  order.

## Data maintenance outcome

The December 9 metadata repair completed against a full backup and
an exact state backup. The operation appended classification events and
distinct-identity review records, advanced revision metadata, and left channel
bytes, financial reports, history data, and amounts unchanged.

After repair, an isolated post-repair scan confirmed:

- classification findings caused by the migration gap: 0;
- visible health-center findings: 13;
- visible overview work items: 13;
- shared issue-ID overlap: 13;
- duplicate projected issues: 0;
- attachment references present with matching hashes: all.

The 13 remaining findings are historical report-integrity reviews. They remain
pending because no verifiable `dataAsOf` or source evidence is available. They
must not be cleared by inference, hidden counters, or synthetic evidence.

## Dependency security

PR #39 removed the current critical and high npm advisories, including the
separate AI Runtime WebSocket advisory. The remaining advisories are moderate
and tracked separately:

- legacy ESLint 8 / glob chain in the development dependency tree;
- Rust `cookie` and `glib` Dependabot notices;
- npm `glob` Dependabot notice as recorded on December 9.

These require focused compatibility upgrades and should not be bundled into the
health repair.

## December 9 verification

- frontend tests: 718 passed;
- AI Runtime tests: 56 passed;
- Rust tests: 27 passed;
- merging PR #41: the post-merge CI visual job's 6 Windows E2E checks passed;
- TypeScript, ESLint, build, privacy, brand, and license checks: passed;
- PR #39 and PR #41 required checks: passed;
- post-merge `main` CI run `48262210801`: frontend, visual, and Rust jobs passed.

The recorded public preview was `v1.11.0-preview.2`.

## December 17 follow-up

- Report evidence requires agreement with a source observation on the stated date.
  Conflicting observations stay visible for review in both views.
- Report chronology separates the period, an optional inferred anchor,
  the observed data date, and the generation and update times.
- Report and history selections apply to records visible in the current filter.
- Asset trends exclude conflicting dates from the observation line and its
  statistics. Inferred report anchors use a separate point series.
- The older analysis component has no active production route. Its trend utility
  still has direct regression tests, so both are retained pending a separate
  maintenance decision.
