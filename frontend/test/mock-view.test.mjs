import test from "node:test";
import assert from "node:assert/strict";
import { clockText, conditions, totalGrade } from "../mock-view.js";

test("clock, conditions and total grade", () => {
    assert.equal(clockText(175 * 60_000), "2:55:00");
    assert.equal(clockText(-5), "0:00:00");
    assert.equal(conditions({ pastes: 0, leaves: 2, awayMs: 59_000 }).ok, true);
    assert.deepEqual(conditions({ pastes: 2, leaves: 1, awayMs: 120_000 }).reasons, ["2 large pastes from outside the page", "away from the page 1 time, 2 min in total"]);
    assert.deepEqual(totalGrade([{ points: 30 }, { points: 70 }], [{ pct: 100 }, null]), { possible: 100, earned: 30, pct: 30 });
});
