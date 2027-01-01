// The script a new machine runs once, generated from arguments: it turns on the OpenSSH server, lets only the named networks reach
// its port, adds one public key, turns password sign-in off, makes PowerShell the SSH shell and keeps the machine awake on mains
// power. It carries no secret and no address of anyone's: the key is a public key a caller names, and the network the rule admits is
// the keyword LocalSubnet plus any extra network written as a.b.c.d/n. The server is the Windows optional feature, or the Microsoft
// release pinned in manifest.json (mcKit.openSshServer) when Windows cannot supply it. The steps are the PowerShell files in
// bootstrap/, so each parses as PowerShell and the ones a test can feed run in a test; a step that changes nothing writes nothing.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { looksSecret } from '../redact.mjs';
import { parseCidr } from './subnet.mjs';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bootstrap');
const part = (name) => readFileSync(path.join(DIR, name), 'utf8').replace(/\r\n/g, '\n');
const KEY_LINE = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com) [A-Za-z0-9+/]+={0,3}(?: [A-Za-z0-9._@:+-]{1,64})?$/;
const RULE_NAME = /^agenv-[A-Za-z0-9-]{1,48}$/;

function publicKeyLine(text) {
  const line = String(text ?? '').trim();
  if (looksSecret(line) || /[\r\n]/.test(line) || !KEY_LINE.test(line)) {
    throw new Error('The key must be one SSH public key line (ssh-ed25519 AAAA... comment), the contents of a .pub file. A private key, or anything else, is never put into the script.');
  }
  return line;
}

function extraNetwork(text) {
  const net = String(text ?? '').trim();
  if (!parseCidr(net)) throw new Error('The extra network "' + net + '" is not written as a.b.c.d/n.');
  if (Number(net.split('/')[1]) < 8) throw new Error('The extra network ' + net + ' is wider than a /8 and would let in a large part of the whole internet.');
  return net;
}

// Needs $f and $key, sets $changed.
export const addKeySnippet = () => part('add-key.ps1');
// Needs $cfg, sets $changed.
export const passwordsOffSnippet = () => part('passwords-off.ps1');
// Needs $release, sets $installedBy.
export const installServerSnippet = () => part('install-server.ps1');

export const serverRelease = () => JSON.parse(readFileSync(path.join(DIR, '..', '..', '..', 'manifest.json'), 'utf8')).mcKit.openSshServer;

const releaseTable = () => '@{ ' + Object.entries(serverRelease().windows).map(([processor, file]) => processor + " = @{ url = '" + file.url + "'; sha256 = '" + file.sha256 + "' }").join('; ') + ' }';

const fill = (text, token, value) => text.split(token).join(value);

export function bootstrapScript({ publicKey, ruleName = 'agenv-runner-ssh', alsoAllow = [] }) {
  const key = publicKeyLine(publicKey);
  if (!RULE_NAME.test(ruleName)) throw new Error('A firewall rule is named with the agenv- prefix, then letters, digits and hyphens: ' + ruleName);
  const remote = ['LocalSubnet', ...alsoAllow.map(extraNetwork)].join(',');
  let text = part('main.ps1');
  text = fill(text, '#@install-server\n', installServerSnippet());
  text = fill(text, '#@close-open-rules\n', part('close-open-rules.ps1'));
  text = fill(text, '#@add-key\n', addKeySnippet());
  text = fill(text, '#@passwords-off\n', passwordsOffSnippet());
  text = fill(text, '__RELEASE__', releaseTable());
  text = fill(text, '__RULE__', ruleName);
  text = fill(text, '__REMOTE__', remote);
  return fill(text, '__KEY__', key);
}

// A file a person opens on the new computer instead of typing a line: it asks Windows for administrator rights itself, runs the
// script that follows the marker and stays open so what it printed can be read.
export function doubleClickFile(script) {
  const head = [
    '@echo off',
    'chcp 65001 >nul',
    'set "AGENV_SELF=%~f0"',
    'set "PSModulePath="',
    'fltmc >nul 2>&1',
    'if errorlevel 1 (',
    '  powershell -NoProfile -Command "Start-Process -FilePath $env:AGENV_SELF -Verb RunAs"',
    '  exit /b',
    ')',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:AGENV_SELF,[Text.Encoding]::UTF8); Invoke-Expression $t.Substring($t.IndexOf(\'#BE\'+\'GIN#\'))"',
    'pause',
    'exit /b',
    '#BEGIN#',
  ];
  return [...head, script.trimEnd(), ''].join('\n').replace(/\r?\n/g, '\r\n');
}
