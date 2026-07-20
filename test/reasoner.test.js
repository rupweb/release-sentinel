import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { assessWithRules } from "../lib/reasoner.js";

const scenarios = [
  ["release-2.13.2", "GO", [0, 29]],
  ["release-2.14.1", "GO_WITH_CAUTION", [30, 59]],
  ["release-2.14.0", "NO_GO", [60, 100]],
];

for (const [fixture, verdict, [minimum, maximum]] of scenarios) {
  test(`${fixture} deterministically returns ${verdict}`, async () => {
    const signals = JSON.parse(
      await readFile(new URL(`../mock/${fixture}.json`, import.meta.url), "utf8")
    );
    const brief = assessWithRules(signals);

    assert.equal(brief.verdict, verdict);
    assert.ok(brief.riskScore >= minimum && brief.riskScore <= maximum);
    assert.ok(Array.isArray(brief.blockers));
    assert.ok(Array.isArray(brief.whoToAsk));
    assert.ok(brief.whatChanged.length > 0);
    assert.ok(brief.rollbackPlan.includes(signals.octopus.runbooks[0]));

    const rank = { critical: 0, high: 1, medium: 2 };
    assert.deepEqual(
      brief.blockers.map((item) => rank[item.severity]),
      brief.blockers.map((item) => rank[item.severity]).toSorted((a, b) => a - b)
    );
  });
}
