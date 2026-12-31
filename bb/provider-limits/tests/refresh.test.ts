import { test } from "node:test";
import assert from "node:assert/strict";
import { nextRefresh } from "../refresh";
import { resetText, periodName } from "../components/shared";
import type { Row } from "../model";

test("next refresh respects future resets, retries and short intervals", () => {
  const last = 1_800_000_000_000;
  const rows = (offset: number): Row[] => [
    {
      id: "codex",
      status: "ok",
      plan: null,
      windows: [{ label: "Week", usedPercent: 99, resetsAt: new Date(last + offset).toISOString() }],
    },
  ];
  assert.equal(nextRefresh(last, 900, rows(12345)), last + 12345);
  assert.equal(nextRefresh(last, 900, rows(-1)), last + 60000);
  assert.equal(nextRefresh(last, 30, [], true), last + 30000);
  assert.equal(nextRefresh(last, 900, [], true), last + 60000);
});

test("tooltip and period rows use the same reset and label text", () => {
  assert.equal(resetText(134 * 60000, 0), "Сброс через 2 ч 14 мин");
  assert.equal(resetText(54 * 3600000, 0), "Сброс через 2 д 6 ч");
  assert.equal(resetText(1, 0), "Сброс через 1 мин");
  assert.equal(resetText(0, 0), "Ждём обновления");
  assert.equal(periodName("Weekly limit"), "Неделя");
  assert.equal(periodName("Custom"), "Custom");
});
