import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

const GPG_AGENT_REPO = 'configs/gnupg/gpg-agent.conf';
const GPG_AGENT_REL = '.gnupg/gpg-agent.conf';

function isGpgAgentConfig(live, repo, home) {
  if (repo !== GPG_AGENT_REPO) return false;
  if (!home) return live === '{HOME}/' + GPG_AGENT_REL;
  if (path.relative(path.join(home, GPG_AGENT_REL), live)) return false;
  const stat = lstatSync(live);
  // Allow the named settings file, not a link to a key or a directory outside this key store.
  return stat.isFile() && stat.nlink === 1 &&
    !path.relative(path.join(realpathSync(home), GPG_AGENT_REL), realpathSync(live));
}

// Refuse identity and keys by what they are, whatever a profile calls them. The only ordinary
// GnuPG file that travels is the explicit agent settings file. Key material still requires its
// declared secrets entry, --include-secrets and a private profile (enforced by the save command).
const NEVER = [
  [/(^|[\\/])\.gnupg([\\/]|$)/i, 'the GnuPG key store'],
  [/(^|[\\/])(identity|logins)\.json$/i, 'identity and login records'],
  [/(^|[\\/])(id_(rsa|dsa|ecdsa|ed25519)|[^\\/]+\.(pem|key|p12|pfx|gpg|asc))$/i, 'a private key'],
  [/(^|[\\/])(secring|pubring|trustdb)\.[a-z]+$|(^|[\\/])private-keys-v1\.d([\\/]|$)/i, 'the GnuPG key store'],
];
// The records src/secret/store.mjs writes under the state root. No declaration opens this one, since a copy is of use nowhere.
// --state-root may move the directory. Its record names are SHA-256 digests, including while a replacement is being written.
const LOCKED_HERE = /(^|[\\/])(?:show-me-the-env[\\/]secrets([\\/]|$)|secrets[\\/][a-f0-9]{64}\.json(?:\.new)?$)/i;
const CREDENTIAL = /(^|[\\/])(\.?credentials(\.json)?|auth\.json|\.git-credentials|\.netrc|_netrc)$/i;

export function neverSaved(live, repo = '', { keyMaterial = false, home } = {}) {
  if (LOCKED_HERE.test(live)) return 'a secret locked to this computer and account, which no other computer opens; the profile keeps its name in sealedSecrets';
  const secret = repo.startsWith('secrets/');
  if ((secret && keyMaterial) || isGpgAgentConfig(live, repo, home)) return null;
  return NEVER.find(([re]) => re.test(live) || re.test(repo))?.[1] ??
    (!secret && CREDENTIAL.test(live) ? 'a credential file outside secrets/' : null);
}
