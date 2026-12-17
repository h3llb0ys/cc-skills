import { test } from "node:test";
import assert from "node:assert/strict";
import { cursorWindows } from "../cursor";

test("keeps Cursor plan percentages and separates shared spend", () => {
  const resetsAt = "2027-01-01T00:00:00.000Z";
  assert.deepEqual(cursorWindows({
    billingCycleEnd: String(Date.parse(resetsAt)),
    planUsage: { totalPercentUsed: 0.148 },
    spendLimitUsage: { pooledLimit: "500", pooledUsed: "510" },
  }), [
    { label: "Cursor plan", usedPercent: 0.148, resetsAt },
    { label: "Cursor pooled spend", usedPercent: 102, resetsAt },
  ]);
});

test("missing percentages and incomplete spend do not manufacture remaining quota", () => {
  assert.deepEqual(cursorWindows({
    planUsage: {},
    spendLimitUsage: { individualLimit: "200" },
  }), []);
  assert.deepEqual(cursorWindows({ planUsage: { totalPercentUsed: 0 } }), [
    { label: "Cursor plan", usedPercent: 0, resetsAt: null },
  ]);
});
