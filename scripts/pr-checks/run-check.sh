#!/usr/bin/env bash
# Usage: run-check.sh <key> <tool> <mandatory:true|false> <command...>
#
# Runs one PR check, records its outcome in results/<key>/status.json for the
# consolidated report, and exits non-zero when a *mandatory* check fails so the
# job shows red as its own GitHub check.
set -uo pipefail

key="$1"; tool="$2"; mandatory="$3"; shift 3
out_dir="results/${key}"
mkdir -p "$out_dir"
log="${out_dir}/output.log"

start=$(date +%s%3N)
"$@" >"$log" 2>&1
code=$?
end=$(date +%s%3N)

if [ "$code" -eq 0 ]; then status="PASSED"; summary="No issues"; else status="FAILED"; summary="${tool} exited with code ${code}"; fi
# Exit code 127 = tool missing; 78 = check not applicable to this repo;
# 70 = the tool did not complete. That must be ERROR, never FAILED: the platform
# treats findings missing from a completed scan as fixed.
if [ "$code" -eq 70 ]; then status="ERROR"; summary="${tool} did not complete"; fi
if [ "$code" -eq 78 ]; then status="SKIPPED"; summary="Not applicable to this repository"; fi
if [ "$code" -eq 127 ]; then status="ERROR"; summary="${tool} is not installed"; fi

# Keep the last 200 lines of output for failed checks.
tail_log=""
if [ "$status" != "PASSED" ]; then tail_log=$(tail -n 200 "$log"); fi

OUT="${out_dir}/status.json" node -e '
  const [key, tool, mandatory, status, ms, summary, log] = process.argv.slice(1);
  require("fs").writeFileSync(process.env.OUT, JSON.stringify({
    key, tool, mandatory: mandatory === "true", status, durationMs: Number(ms), summary, log: log || undefined,
  }, null, 2));
' "$key" "$tool" "$mandatory" "$status" "$((end - start))" "$summary" "$tail_log"

echo "::group::${key} (${tool}) output"
cat "$log"
echo "::endgroup::"
echo "${key}: ${status}"

if [ "$status" = "FAILED" ] || [ "$status" = "ERROR" ]; then
  if [ "$mandatory" = "true" ]; then exit 1; fi
  echo "::warning::Optional check ${key} did not pass"
fi
exit 0
