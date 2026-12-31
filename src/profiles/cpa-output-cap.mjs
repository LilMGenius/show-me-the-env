// A CLIProxyAPI payload override that sets max_tokens at or below the default it matches lowers
// every client's output cap, and a leftover override of 24 once reached a profile this way as the
// source of truth. agenv save refuses to capture such a config.yaml, so the person fixes the live
// file first; verify.ps1 keeps the same rule for a profile and a machine (Get-CpaOutputCapViolations
// in scripts/cli-proxy-service.ps1), which the PowerShell snapshot script applied before agenv save was the one capture.
export const CPA_CONFIG = /(^|\/)cli-proxy-api\/config\.yaml$/;

// One message per override in the payload block whose max_tokens does not exceed the largest
// "max_tokens" default the block names; none when the block or its defaults are absent.
export function cpaOutputCapViolations(yaml) {
  const section = String(yaml ?? '').match(/^payload:[^\n]*\n([\s\S]*?)(?=^\S|(?![\s\S]))/m);
  if (!section) return [];
  const defaults = [...section[1].matchAll(/"max_tokens"\s*:\s*(\d+)/g)].map((m) => Number(m[1]));
  if (!defaults.length) return [];
  const floor = Math.max(...defaults);
  return [...section[1].matchAll(/^\s+max_tokens:\s*(\d+)\s*$/gm)].map((m) => Number(m[1])).filter((n) => n <= floor).map((n) => 'payload override max_tokens ' + n + ' does not exceed the matched default ' + floor);
}

