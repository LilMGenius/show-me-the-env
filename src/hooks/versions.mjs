// Which of two versions of a plugin a host loads.

// Codex loads the highest version directory of a plugin, comparing names as
// semver when both parse and as plain strings otherwise, and one named `local`
// above all (active_plugin_version in openai/codex
// codex-rs/core-plugin-common/src/installed.rs). A root restored above the
// installed version is therefore the one it loads. That happens when a
// catalogue moves a plugin back - openai-curated-remote served visualize 1.0.89
// after 1.0.109 - so a links-only root there that no record names is taken
// away, and a recorded one is restored as a whole copy (CASE-36).
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Dot-separated identifiers, as semver orders a pre-release: numbers by value,
// numbers below words, and a shorter list below a longer one it begins.
function compareIdentifiers(a, b) {
  const left = a.split('.');
  const right = b.split('.');
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const [x, y] = [left[i], right[i]];
    const numeric = [/^\d+$/.test(x), /^\d+$/.test(y)];
    let order;
    if (numeric[0] && numeric[1]) order = Math.sign(Number(x) - Number(y));
    else if (numeric[0] !== numeric[1]) order = numeric[0] ? -1 : 1;
    else order = compareText(x, y);
    if (order) return order;
  }
  return Math.sign(left.length - right.length);
}

export function compareVersions(a, b) {
  const x = a.match(SEMVER);
  const y = b.match(SEMVER);
  if (!x || !y) return compareText(a, b);
  for (const i of [1, 2, 3]) {
    const order = Math.sign(Number(x[i]) - Number(y[i]));
    if (order) return order;
  }
  // A release ranks above its pre-releases; build metadata breaks the last tie.
  if (x[4] !== y[4]) return !x[4] ? 1 : !y[4] ? -1 : compareIdentifiers(x[4], y[4]);
  if (x[5] !== y[5]) return !x[5] ? -1 : !y[5] ? 1 : compareIdentifiers(x[5], y[5]);
  return 0;
}

// Would a directory named `version` be loaded instead of the installed one?
export const outranks = (host, version, installed) => host.loadsHighestVersion
  && (version === 'local' || (installed !== 'local' && compareVersions(version, installed) > 0));
