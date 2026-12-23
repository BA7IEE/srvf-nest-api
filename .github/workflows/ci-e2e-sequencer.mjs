import { basename } from 'node:path';

// Median seconds from the 10 successful CI runs ending at 51229689897 (2026-12-23).
// Refresh from Jest PASS lines. Treat unreported (<5s) times as 4s. Keep individual
// weights for >=30s and shared-lease specs, and use the short-suite mean for the rest.
// These are scheduling hints only. Jest discovers the complete inventory on every run.
const DEFAULT_SECONDS = 9;
const CONTRACT_SECONDS = 35;

// These specs take the same instance-wide lock in test/helpers/scratch-database-lease.ts.
// Give each its own runner so the two Jest workers don't compete for that lock.
const LEASE_SECONDS = {
  'activity-os-r5-e4-contribution-settlement-migration': 244,
  'activity-os-r5-e3-contribution-shadow-mapping-proof': 120,
  'activity-os-r5-e3-contribution-shadow-source-proof': 31,
  'activity-os-r5-e3-d3-signature': 28,
  'activity-os-r5-e3-d3-reconciliation': 19,
  'activity-os-r5-e2-contribution-rule-conversion': 11,
  'activity-os-r5-e3-d3-signature-migration': 9,
  'scratch-database-isolation': 8,
};
const SECONDS = {
  ...LEASE_SECONDS,
  'activity-settlement-draft-batch': 310,
  'activity-os-r4-d6-time-ledger': 257,
  'activity-os-r4-d7-pairing-index-probe': 182,
  'activity-os-r5-e4-contribution-settlement': 181,
  'activity-settlement-review-budget': 175,
  'activity-v11-slice4-schema-constraints': 155,
  'activity-os-r5-e4-contribution-settlement-concurrency': 148,
  'notification-outbox': 144,
  'activity-v11-batch4-allocation-command-replay-migration': 134,
  'activity-v11-slice2-schema-constraints': 115,
  'activity-os-r4-d4-time-bucket-settlement': 114,
  'activity-v11-slice1-schema-constraints': 107,
  'activity-v11-slice5-schema-constraints': 95,
  'activity-v11-batch4-allocation-candidate-position-anchor-migration': 95,
  'member-official-portrait': 95,
  'activity-os-r3-c1-metric-definition-set': 91,
  'activity-os-r4-d5-time-shadow': 88,
  'activity-ledger-posting-budget': 85,
  'activity-v11-batch4-allocation-determinism-migration': 78,
  'team-join': 75,
  'ops-admin-term-invariant': 71,
  'activity-v11-batch4-allocation-mode-migration': 65,
  'seed-rbac': 65,
  'activity-v11-batch4-qualification-contract-migration': 64,
  'notifications-wecom': 63,
  'activity-os-r5-e5-active-entry': 63,
  'activity-batch3-1p5-schema-constraints': 61,
  'activity-os-r5-e4-evaluation-join-key-migration': 59,
  'activity-os-r5-e4-source-bucket-lateral-migration': 58,
  'activity-os-r5-e4-policy-band-plan-migration': 56,
  'activity-os-r5-e5-active-matrix': 55,
  'seed-position-role-policies': 52,
  'activity-ledger-posting': 52,
  'throttler-shared-storage': 51,
  'activity-v11-slice3-schema-constraints': 50,
  'activity-os-r1-a7-series-generation': 50,
  'activity-os-v1-simple-draft': 49,
  'activity-os-r5-e4-contribution-settlement-http': 48,
  'activity-os-r4-d7-2-fact-correction-migration': 47,
  'activity-os-r5-e4-assert-source-reuse-migration': 46,
  'activity-os-r5-e4-unit-canonical-migration': 45,
  'activity-registrations-state-transition': 45,
  'activity-os-r3-c5-outcome-report': 44,
  'activity-os-r5-e4-reference-canonical-migration': 43,
  'activity-os-r5-e4-evaluation-canonical-migration': 43,
  'activity-service-segment-correction-pending-migration': 42,
  'activity-os-r3-c3-2-outcome-migration': 42,
  'notifications-wecom-replay-admin': 41,
  'activity-os-r5-source-proof-projection-migration': 41,
  'activity-os-r5-e4-bucket-canonical-migration': 40,
  'activity-os-r3-c1-d2b-selection-template-migration': 39,
  'seed-biz-admin': 38,
  'visual-identity-generic-api-fail-closed': 38,
  recruitment: 38,
  'activity-reviewed-contribution': 37,
  'activity-os-r5-source-proof-count-migration': 36,
  'activity-os-r5-e4-canonical-scalar-migration': 36,
  'seed-attachment-permissions': 34,
  'team-join-app': 34,
  'activity-os-r3-c1-d2a-metric-command-receipt-migration': 34,
  'wecom-schema': 33,
  'sms-code-concurrency': 33,
  'member-official-portrait-schema': 33,
  'activity-os-r2-b3-form-blueprint-governance': 32,
  'seed-positions': 32,
  'activity-os-r5-e4-source-parameterized-reads-migration': 32,
  'audit-logs-migrations': 32,
  'app-me-avatar': 32,
  'activity-os-r5-source-hash-envelope-migration': 32,
  'activity-os-r5-bucket-grouped-migration': 31,
  'activity-os-r5-canonical-singletons-migration': 31,
  'activity-os-r2-b2-coordinate-projection-schema-constraints': 30,
  'auth-session-linearization': 30,
  'activity-batch6-staff-import-offline': 30,
};

export default class CiE2eSequencer {
  shard(tests, { shardIndex, shardCount }) {
    const shards = Array.from({ length: shardCount }, () => ({
      tests: [],
      load: 0,
      hasLease: false,
    }));
    // The contract step runs only on shard 1, before both E2E workers start.
    shards[0].load = CONTRACT_SECONDS * 2;

    const ranked = tests.map((test) => {
      const name = basename(test.path, '.e2e-spec.ts');
      const seconds = Object.hasOwn(SECONDS, name) ? SECONDS[name] : DEFAULT_SECONDS;
      return { test, seconds, lease: Object.hasOwn(LEASE_SECONDS, name) };
    });
    // Break ties by path, independent of filesystem discovery order and runner locale.
    ranked.sort((a, b) => {
      if (a.seconds !== b.seconds) return b.seconds - a.seconds;
      if (a.test.path === b.test.path) return 0;
      return a.test.path < b.test.path ? -1 : 1;
    });

    for (const { test, seconds, lease } of ranked) {
      const available = lease ? shards.filter((s) => !s.hasLease) : shards;
      const target = (available.length ? available : shards).reduce((a, b) =>
        a.load <= b.load ? a : b,
      );
      target.tests.push(test);
      target.load += seconds;
      target.hasLease ||= lease;
    }
    return shards[shardIndex - 1].tests;
  }

  // Seeded templates survive resetDb. Run the exact-list assertion on a fresh
  // worker before any other suite can populate wechat_subscribe_templates.
  sort(tests) {
    const fresh = tests.findIndex(
      ({ path }) => basename(path) === 'notifications-wechat.e2e-spec.ts',
    );
    if (fresh > 0) tests.unshift(...tests.splice(fresh, 1));
    return tests;
  }

  // Disposable runners must compute the same plan without local timing caches.
  cacheResults() {}
}
