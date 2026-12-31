// What save and load do with each top-level section a profile manifest may carry, or why they do nothing. uncovered() reports
// a section COVERAGE does not name, so a new one cannot go unnoticed.
import { LISTS } from './lists.mjs';

const handled = (how) => ({ how });
const excluded = (reason) => ({ excluded: reason });

export const COVERAGE = Object.freeze({
  $comment: { save: excluded('a JSON comment, not machine state'), load: excluded('a JSON comment, not machine state') },
  files: { save: handled('src/profiles/save.mjs capture'), load: handled('src/profiles/load.mjs file actions') },
  dirs: { save: handled('src/profiles/save.mjs capture'), load: handled('src/profiles/load.mjs file actions') },
  tools: { save: handled('agenv save --select pins (withTools in src/profiles/manifest.mjs)'), load: handled('planTools in src/tool-plan.mjs') },
  held: { save: handled('withHeldAndKeys in src/commands/save.mjs'), load: excluded('a held record lives only in the data root; no program on the machine reads it from a live path') },
  signingKeys: { save: handled('exportSigning in src/signing.mjs'), load: handled('the signing-keys action in src/profiles/load.mjs') },
  env: { save: excluded('the manifest owns these values and their home tokens; snapshot.ps1 never read them back from a machine'), load: handled('lists: user environment variables') },
  npmGlobals: { save: handled('lists: npm ls -g'), load: handled('lists: npm install -g at the pinned version') },
  pathEntries: { save: excluded('a PATH holds entries from every installer, so an entry joins the profile on purpose; snapshot.ps1 never read PATH back'), load: handled('lists: user PATH') },
  git: { save: excluded('the identity a person declares; snapshot.ps1 never read git config back, and a machine may carry values another profile should not get'), load: handled('lists: git config --global and gpg.program') },
  claudePlugins: { save: handled('lists: enabledPlugins of configs/claude/settings.json'), load: handled('lists: claude plugin marketplace add, claude plugin install') },
  codexPlugins: { save: handled('lists: [plugins] tables of configs/codex/config.toml and codex plugin list'), load: handled('lists: codex plugin add for remote plugins, and for marketplace ones after codex plugin marketplace add from the address codexPlugins.marketplaces gives; enabled ones return with config.toml') },
  mcpServers: { save: handled('lists: one line per server of each source config'), load: excluded('the servers return with the source config files, which load writes as files') },
  chatgptConnectors: { save: handled('lists: the tool list Codex caches for the signed-in account'), load: handled('lists: each missing connector is planned for a person to reconnect') },
  chromeExtensions: { save: handled('lists: the named Chrome profile'), load: handled('lists: each missing extension is planned for a person to install from its store page') },
  skillPackages: { save: excluded('a source joins on purpose; the skills lock also lists sources added by hand, which skillInstall.note says are not restored'), load: handled('lists: the skills CLI with skillInstall.args') },
  skillInstall: { save: excluded('settings of skillPackages, written by a person'), load: handled('lists: read by the skillPackages handler') },
  skillLinks: { save: handled('lists: skillLinks.repositories, the repositories discovery links here (src/list-skill-repositories.mjs); its roots, owners, exclusions and legacy sources are a person\'s'), load: handled('lists: a clone of each recorded repository with no checkout here, junctions and Windows skill task reconciliation') },
  ghExtensions: { save: handled('lists: gh extension list'), load: handled('lists: gh extension install') },
  packageLists: { save: handled('lists: one reader per package manager'), load: handled('lists: one installer per package manager') },
  vscodeExtensions: { save: handled('lists: code --list-extensions'), load: handled('lists: code --install-extension') },
  windowsSettings: { save: handled('lists: the Windows features, boot, long path and winget settings that are on (src/list-windows-settings.mjs)'), load: handled('lists: one elevated process for every approved one that needs administrator rights') },
  desktopApps: { save: excluded('a detection list: each app installs through its tool adapter and its settings return as files'), load: excluded('bootstrap.ps1 only printed whether each was found; the tools section installs them') },
  cliProxyApi: { save: excluded('settings the cli-proxy-api adapter and its service task read; the release is pinned under tools'), load: excluded('settings the cli-proxy-api adapter and its service task read; the release is pinned under tools') },
  opencodex: { save: excluded('settings the opencodex adapter reads; the package is pinned under tools'), load: excluded('settings the opencodex adapter reads; the package is pinned under tools') },
  keepRunning: { save: handled('lists: each task this list registered that the profile lacks joins it (src/platform/keep-running.mjs)'), load: handled('lists: the hidden agenv-<id> logon task, a start until its health answers, and removal of a task whose entry left') },
  keepSuperseded: { save: excluded('a person\'s choice, made with agenv lists; save reads it before it warns of an item its maker replaced'), load: handled('lists: an item named here is installed although its maker replaced it (src/superseded.mjs)') },
  snapshotTags: { save: excluded('settings a person writes; agenv tags reads them to name and keep the profile tags (src/profile-tags.mjs), and no program on the machine holds them'), load: excluded('settings of the profile repository tags, which agenv tags reads; nothing on the machine is restored from them') },
  ignoredSync: { save: excluded('settings a person writes; the hidden task that reads them is the machine state'), load: excluded("scripts/repair-ignored-sync-task.ps1 registers its task; load's check names it with that command until it is there (src/list-repair-tasks.mjs)") },
  pingAdmin: { save: excluded('settings a person writes; the hidden task that reads them is the machine state'), load: excluded("scripts/repair-ping-admin-watch-task.ps1 registers its task; load's check names it with that command until it is there (src/list-repair-tasks.mjs)") },
  derived: { save: excluded('a record of what re-installs reproduce, never captured'), load: excluded('a record of what re-installs reproduce; bootstrap.ps1 step 8b (slides-grab install-runtime) has no agenv port yet') },
});

// The sections of profile that neither save nor load handles and no exclusion explains, as
// '<section> (save|load)'; packageLists keys need a list handler each, to pass verification.
export function uncovered(profile) {
  const out = [];
  for (const key of Object.keys(profile ?? {})) {
    const c = COVERAGE[key];
    for (const dir of ['save', 'load']) if (!c?.[dir] || !(c[dir].how || c[dir].excluded)) out.push(key + ' (' + dir + ')');
  }
  for (const sub of Object.keys(profile?.packageLists ?? {})) if (!LISTS.some((l) => l.key === 'packageLists.' + sub)) out.push('packageLists.' + sub + ' (save) (load)');
  return out;
}
