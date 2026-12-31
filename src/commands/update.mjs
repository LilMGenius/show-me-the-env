import { spawn } from 'node:child_process';
import path from 'node:path';
import { EXIT } from '../exit-codes.mjs';
import { APPLICATION_ROOT } from '../roots.mjs';
import { profileRoot, UsageError } from './context.mjs';

export async function update(values, { env, live }) {
  if (values.approve !== undefined) throw new UsageError('update applies with --apply');
  if (values['stop-holders'] && !values.apply) throw new UsageError('--stop-holders requires --apply');
  const { dataRoot } = profileRoot(values, env);
  const scope = values.scope ?? 'All';
  const mode = values.apply ? 'Apply' : 'Audit';
  const args = ['-NoProfile', '-File', path.join(APPLICATION_ROOT, 'scripts', 'maintain.ps1'), '-DataRoot', dataRoot, '-Scope', scope, '-Mode', mode];
  if (values['stop-holders']) args.push('-StopHolders');
  const lines = [];
  const exitCode = await new Promise((resolve, reject) => {
    const child = spawn('pwsh', args, { env, windowsHide: true, stdio: ['inherit', 'pipe', 'pipe'] });
    const output = (stream) => stream.setEncoding('utf8').on('data', (chunk) => {
      if (live) live(chunk);
      else lines.push(chunk);
    });
    output(child.stdout);
    output(child.stderr);
    child.once('error', (error) => reject(new UsageError('could not start PowerShell 7: ' + error.message)));
    child.once('close', (code, signal) => {
      if (signal === 'SIGINT' || code === 130) return resolve(EXIT.cancelled);
      if (code === EXIT.ok || code === EXIT.invalidInput) return resolve(code);
      resolve(EXIT.failure);
    });
  });
  const output = lines.join('').trimEnd();
  return { status: exitCode === EXIT.ok ? (values.apply ? 'completed' : 'audited') : exitCode === EXIT.cancelled ? 'cancelled' : 'failed', exitCode, mode, scope, dataRoot, output, lines: output ? [output] : [] };
}
