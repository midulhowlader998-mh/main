import { AiError } from "./errors.js";
/** Tiny eval/QA harness: run cases against any async fn, score, gate on pass rate. */
export async function runEval(cases, fn) {
  if (!Array.isArray(cases) || cases.length === 0) throw new AiError("INVALID_EVAL", "cases must be non-empty");
  const results = [];
  for (const c of cases) {
    let output = null, error = null;
    try { output = await fn(c.input); } catch (e) { error = String(e?.message ?? e); }
    let passed = false;
    if (!error && typeof output === "string") {
      if (c.expect?.exact !== undefined) passed = output === c.expect.exact;
      else if (c.expect?.contains !== undefined) passed = output.includes(c.expect.contains);
      else if (c.expect?.matches !== undefined) passed = new RegExp(c.expect.matches).test(output);
      else if (c.expect?.notContains !== undefined) passed = !output.includes(c.expect.notContains);
    }
    results.push({ name: c.name, passed, error });
  }
  const passed = results.filter((r) => r.passed).length;
  return { total: results.length, passed, passRate: passed / results.length, results };
}
export function assertEvalGate(report, minPassRate) {
  if (report.passRate < minPassRate)
    throw new AiError("EVAL_GATE_FAILED", `pass rate ${report.passRate.toFixed(2)} < required ${minPassRate}`);
  return report;
}
