import { basename } from 'node:path';

// Median seconds from the 4 successful CI runs ending at 52924985220 (2026-12-31).
// Refresh from Jest PASS lines. Treat unreported (<5s) times as 4s. Keep individual
// weights for >=15s and shared-lease specs, and use the short-suite mean for the rest.
// These are scheduling hints only. Jest discovers the complete inventory on every run.
const DEFAULT_SECONDS = 7;
const CONTRACT_SECONDS = 35;

// These specs take the same instance-wide lock in test/helpers/scratch-database-lease.ts.
// Give each its own runner so the two Jest workers don't compete for that lock.
const LEASE_SECONDS = {
  'activity-os-r5-e4-contribution-settlement-migration': 286,
  'activity-os-r5-e3-contribution-shadow-mapping-proof': 89,
  'activity-os-r5-e3-contribution-shadow-source-proof': 28,
  'activity-os-r5-e3-d3-signature': 25,
  'activity-os-r5-e3-d3-reconciliation': 20,
  'activity-os-r5-e2-contribution-rule-conversion': 12,
  'activity-os-r5-e3-d3-signature-migration': 9,
  'scratch-database-isolation': 8,
};
const SECONDS = {
  ...LEASE_SECONDS,
  'activity-settlement-draft-batch': 315,
  'activity-os-r4-d6-time-ledger': 247,
  'activity-os-r4-d4-time-bucket-settlement': 235,
  'activity-settlement-review-budget': 184,
  'activity-os-r5-e4-contribution-settlement': 164,
  'activity-v11-slice4-schema-constraints': 152,
  'activity-v11-batch4-allocation-command-replay-migration': 142,
  'activity-os-r5-e4-contribution-settlement-concurrency': 140,
  'activity-v11-slice1-schema-constraints': 130,
  'notification-outbox': 112,
  'activity-v11-slice5-schema-constraints': 108,
  'activity-os-r4-d7-pairing-index-probe': 102,
  'member-official-portrait': 99,
  'activity-v11-slice2-schema-constraints': 95,
  'activity-os-r3-c1-metric-definition-set': 87,
  'activity-v11-batch4-allocation-candidate-position-anchor-migration': 84,
  'activity-ledger-posting-budget': 83,
  'activity-os-r4-d5-time-shadow': 77,
  'activity-v11-batch4-allocation-mode-migration': 71,
  'ops-admin-term-invariant': 71,
  'activity-os-r5-e5-active-entry': 70,
  'team-join': 70,
  'activity-v11-batch4-allocation-determinism-migration': 64,
  'activity-os-r5-e4-source-bucket-lateral-migration': 62,
  'notifications-wecom': 61,
  'activity-v11-batch4-qualification-contract-migration': 60,
  'activity-v11-slice3-schema-constraints': 57,
  'seed-rbac': 57,
  'activity-batch3-1p5-schema-constraints': 56,
  'activity-os-r5-e4-policy-band-plan-migration': 54,
  'activity-os-r4-d7-2-fact-correction-migration': 50,
  'activity-os-r1-a7-series-generation': 47,
  'activity-os-r5-e4-bucket-canonical-migration': 47,
  'activity-os-r5-e4-evaluation-join-key-migration': 46,
  'activity-ledger-posting': 45,
  'activity-service-segment-correction-pending-migration': 45,
  'seed-position-role-policies': 45,
  'throttler-shared-storage': 45,
  'activity-os-r5-e4-contribution-settlement-http': 44,
  'activity-os-r5-e5-active-matrix': 44,
  'activity-os-r3-c3-2-outcome-migration': 43,
  'activity-os-r5-e4-reference-canonical-migration': 42,
  'activity-os-v1-simple-draft': 42,
  'activity-os-r3-c1-d2b-selection-template-migration': 41,
  'activity-batch4-onsite-participation': 40,
  'activity-os-r3-c5-outcome-report': 40,
  'seed-attachment-permissions': 40,
  'activity-reviewed-contribution': 39,
  'activity-os-r5-e4-canonical-scalar-migration': 38,
  'activity-os-r5-e4-evaluation-canonical-migration': 38,
  'activity-os-r5-e4-unit-canonical-migration': 37,
  'activity-registrations-state-transition': 37,
  'audit-logs-migrations': 37,
  'seed-biz-admin': 35,
  'wecom-schema': 34,
  'activity-os-r5-source-proof-count-migration': 33,
  'activity-os-r1-a3-template-definition-lifecycle-guards': 32,
  'activity-os-r2-b6-creation-data-foundation': 32,
  'activity-os-r5-canonical-singletons-migration': 32,
  'activity-batch4-invitation-visitor': 31,
  'activity-os-r3-c3-2-outcome-concurrency': 31,
  'activity-os-r5-e4-assert-source-reuse-migration': 31,
  'activity-os-r5-source-hash-envelope-migration': 31,
  'activity-os-r2-b3-form-blueprint-governance': 30,
  'activity-os-r3-c1-d2a-metric-command-receipt-migration': 30,
  'activity-os-r5-bucket-grouped-migration': 30,
  'activity-os-r5-e4-correction-source-hash': 30,
  'activity-os-r5-source-proof-projection-migration': 30,
  'recruitment': 30,
  'sms-code-concurrency': 30,
  'activity-os-r4-d1-3-selection-migration': 29,
  'activity-os-r5-e4-source-parameterized-reads-migration': 29,
  'team-join-app': 28,
  'visual-identity-generic-api-fail-closed': 28,
  'activity-os-r3-c1-d2b-template-catalogue': 27,
  'activity-os-r4-d6-time-ledger-migration': 27,
  'notifications-participation-producers': 27,
  'notifications-wecom-replay-admin': 27,
  'seed-positions': 27,
  'users-last-super-admin': 27,
  'activity-os-r2-b1-place-schema-constraints': 26,
  'activity-os-r3-c3-1-candidate': 26,
  'activity-os-r4-d3-time-allocation-revision-migration': 26,
  'insurance-evidence-constraints': 26,
  'seed': 26,
  'activity-os-r1-a4-explicit-template-version-pointer': 25,
  'activity-publish-review': 25,
  'activity-settlement-submit': 25,
  'auth-session-linearization': 25,
  'notifications-wecom-directed-replay': 25,
  'activity-os-r1-a6-from-template-transaction': 24,
  'activity-os-r4-d1-1-time-policy-migration': 24,
  'activity-os-r5-e1-3-contribution-policy-selection-migration': 24,
  'activity-os-r5-e3-contribution-shadow-migration': 24,
  'activity-os-r4-d7-time-correction-migration': 23,
  'app-me-avatar': 23,
  'notifications-wecom-lock-order-concurrency': 23,
  'activity-os-r4-d8-proof-cutover-migration': 22,
  'insurance-evidence-registration-revision-migration': 22,
  'notifications-wecom-config-generation': 22,
  'storage-settings-production-invariant': 22,
  'organizations-concurrency': 21,
  'roster-contact': 21,
  'activity-ledger-posting-scale': 20,
  'activity-os-r2-b2-coordinate-projection-schema-constraints': 20,
  'activity-os-r3-c3-1-candidate-migration': 20,
  'app-activities-detail': 20,
  'notifications-wechat': 20,
  'activity-os-r3-c2-outcome-value-revision': 19,
  'trusted-proxy-identity': 19,
  'activity-batch4-allocation-runtime': 18,
  'activity-os-r4-d4-time-bucket-migration': 18,
  'member-official-portrait-schema': 18,
  'activity-os-r4-d4-time-bucket-concurrency': 17,
  'activity-batch6-staff-import-offline': 16,
  'activity-os-r3-c3-2-outcome-finalization': 16,
  'activity-os-r4-d6-time-ledger-concurrency': 16,
  'activity-os-r5-e1-contribution-policy-migration': 16,
  'activity-settlement-correction': 16,
  'app-managed-activities': 16,
  'settings-multi-instance-consistency': 16,
  'activity-os-r4-d8-official-time-cutover': 15,
  'activity-os-r5-e2-contribution-rule-migration': 15,
  'activity-v11-batch6-staff-import-offline-schema-constraints': 15,
  'business-composite-anchor-closure': 15,
  'insurance-expand-migration': 15,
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
