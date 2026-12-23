// Keep npm's per-package script policy and ignore-scripts settings. Older npm
// releases lack the default-deny policy, so their global installs skip lifecycle scripts.
export function npmScriptFlags(version, exactTrust = null) {
  const major = Number(version.trim().match(/^(\d+)\.\d+\.\d+/)?.[1]);
  return major >= 12
    ? ['--dangerously-allow-all-scripts=false', ...(exactTrust ? ['--allow-scripts=' + exactTrust] : [])]
    : ['--ignore-scripts'];
}

// The lifecycle payload this product owns. A profile selection alone grants no
// permission to run unrelated packages' scripts or replace a user's existing npm policy.
export function ownPackageTrust(spec, configuredPolicy) {
  if (/^show-me-the-env@\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(spec) && ['', 'null', 'undefined'].includes(configuredPolicy?.trim())) return spec;
  return null;
}
