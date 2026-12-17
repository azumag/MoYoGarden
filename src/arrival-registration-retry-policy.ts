// 到着登録リトライのポリシー定数。
// Worker エントリ（arrival-registration-reliability-entry.ts）から直接 export すると、
// workerd がエントリの named export を「function or ExportedHandler」として検証する際に
// 数値定数で起動失敗するため、非エントリのこのモジュールに置く。
export const ARRIVAL_REGISTRATION_RETRY_ALARM_INTERVAL_MS = 60 * 1_000;
export const ARRIVAL_REGISTRATION_RETRY_TIMEOUT_MS = 5_000;
