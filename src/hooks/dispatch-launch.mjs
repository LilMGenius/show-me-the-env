// Turns the shell line a plugin declares for a hook into the program that line starts, so no shell is started for it.
// PowerShell takes 2 to 3 s to start on a loaded machine and node 0.3 to 0.5 s, and omo's lines start two of them.
import { isAbsolute } from 'node:path';

const slashes = (text) => text.replace(/\\/g, '/');
const program = (text) => slashes(text).split('/').pop().toLowerCase().replace(/\.exe$/, '');
// omo's dispatcher: finds node, then runs a target inside the plugin with the remaining arguments.
const DISPATCHER = '/components/bootstrap/scripts/node-dispatch.ps1';

// The words of a plain line, or null when any of it needs a shell to mean what it says. Inside double quotes PowerShell
// changes only `$`, a backtick and an escaped quote; outside them every operator counts.
function plainWords(line) {
  if (/[\r\n$`]|\\"/.test(line)) return null;
  if (/["|&;<>%()]/.test(line.replace(/"[^"]*"/g, ''))) return null;
  return (line.match(/(?:"[^"]*"|[^\s"])+/g) ?? []).map((word) => word.replaceAll('"', ''));
}

const inside = (target) => !isAbsolute(target) && !/^[a-z]:/i.test(target) && !slashes(target).split('/').includes('..');

export function directStart(command, { root, node }) {
  const line = command.replaceAll('${PLUGIN_ROOT}', slashes(root ?? '')).replaceAll('${CLAUDE_PLUGIN_ROOT}', slashes(root ?? ''));
  const shell = { line, direct: false };
  const words = plainWords(line);
  if (!words?.length) return shell;
  if (program(words[0]) === 'node' && words.length > 1) return { file: node, args: words.slice(1), direct: true };
  if (['powershell', 'pwsh'].includes(program(words[0]))) {
    const at = words.findIndex((word) => word.toLowerCase() === '-file');
    const [script, target, ...rest] = at > 0 ? words.slice(at + 1) : [];
    if (root && script && target && slashes(script) === slashes(root) + DISPATCHER && inside(target)) {
      return { file: node, args: [slashes(root) + '/' + slashes(target), ...rest], direct: true };
    }
  }
  return shell;
}
