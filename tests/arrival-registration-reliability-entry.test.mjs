import test from "node:test";
import assert from "node:assert/strict";

import {
  ARRIVAL_REGISTRATION_RETRY_ALARM_INTERVAL_MS,
  ARRIVAL_REGISTRATION_RETRY_TIMEOUT_MS,
} from "../dist-ts/src/arrival-registration-retry-policy.js";
import {
  arrivalRegistrationRetryAlarmTarget,
  withArrivalRegistrationDeadline,
} from "../dist-ts/src/arrival-registration-reliability-entry.js";

const NOW = 1_000_000;

test("arrival registration failures request a bounded retry alarm without delaying an earlier alarm", () => {
  assert.equal(
    arrivalRegistrationRetryAlarmTarget(null, NOW),
    NOW + ARRIVAL_REGISTRATION_RETRY_ALARM_INTERVAL_MS,
  );
  assert.equal(
    arrivalRegistrationRetryAlarmTarget(NOW + 5_000, NOW),
    undefined,
  );
  assert.equal(
    arrivalRegistrationRetryAlarmTarget(NOW + ARRIVAL_REGISTRATION_RETRY_ALARM_INTERVAL_MS + 1, NOW),
    NOW + ARRIVAL_REGISTRATION_RETRY_ALARM_INTERVAL_MS,
  );
});

test("arrival registration retry deadline aborts a stalled cross-DO fetch", async () => {
  let observedAbort = false;
  await assert.rejects(
    withArrivalRegistrationDeadline((signal) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        observedAbort = true;
        reject(signal.reason ?? new Error("aborted"));
      }, { once: true });
    }), 20),
    /arrival claim registration exceeded 20ms/,
  );
  assert.equal(observedAbort, true);
});

test("arrival registration retry deadline is transparent for a timely response", async () => {
  const result = await withArrivalRegistrationDeadline(async (signal) => {
    assert.equal(signal.aborted, false);
    return "ok";
  }, ARRIVAL_REGISTRATION_RETRY_TIMEOUT_MS);
  assert.equal(result, "ok");
});

test("worker entry module only exports functions or the default handler (workerd startup constraint)", async () => {
  // workerd はエントリモジュールの named export を "function or ExportedHandler" として
  // 検証する。数値などの定数を named export するとローカル dev が起動時に失敗する
  // （#46 の残件調査で確認）。entry の export 面を固定し再発を防ぐ。
  const entryModule = await import("../dist-ts/src/arrival-registration-reliability-entry.js");
  for (const [name, value] of Object.entries(entryModule)) {
    if (name === "default") continue;
    assert.equal(
      typeof value,
      "function",
      `entry export ${name} must be a function or ExportedHandler-compatible class`,
    );
  }
});
