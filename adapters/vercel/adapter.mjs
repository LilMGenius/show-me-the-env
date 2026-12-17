import { commandAdapter, launchCommand } from '../../src/adapters.mjs';
import { lifecycleAdapter, notApplicable, unsupported, userAuth } from '../../src/lifecycle.mjs';
import { run } from '../../src/runtime.mjs';
import { npmRoute } from '../npm-global.mjs';

const login = 'https://vercel.com/docs/cli/login';
const install = 'https://vercel.com/docs/cli';
const recovery = 'run vercel login in a live terminal; approve its current device request, then rerun doctor --readiness';

export async function authStatus(ctx, executable, execute = run) {
  const launch = await launchCommand(executable, ['whoami', '--no-color'], ctx);
  if (launch.ambiguity) return { status: 'failed', reason: launch.ambiguity.detail, provider: 'vercel', source: login };
  const result = await execute({ executable: launch.executable, args: launch.args, env: ctx.env, timeoutMs: 30_000 });
  const reply = result.stdout.text + '\n' + result.stderr.text;
  if (/\blogged out\b|\bno existing credentials found\b/i.test(reply)) {
    return { status: 'needs-auth', authenticated: false, provider: 'vercel', recovery, source: login };
  }
  if (result.exit === 0 && !result.stdout.truncated && reply.trim()) {
    return { status: 'satisfied', authenticated: true, provider: 'vercel', source: login };
  }
  return { status: 'failed', reason: 'vercel whoami did not verify sign-in', provider: 'vercel', recovery, source: login };
}

export const adapters = [
  lifecycleAdapter({
    id: 'vercel',
    commands: ['vercel'],
    detect: commandAdapter({ id: 'vercel', commands: ['vercel'] }).detect,
    sources: [install, login],
    operations: {
      install: npmRoute({ pkg: 'vercel', verb: 'install', source: install }),
      update: npmRoute({ pkg: 'vercel', verb: 'update', source: install }),
      configure: unsupported('project links are owned by the Vercel CLI', install),
      repair: unsupported('reinstall the pinned Vercel CLI and check sign-in separately', install),
      auth: userAuth({ instruction: recovery, source: login, probe: authStatus }),
      service: notApplicable('Vercel CLI starts no local background service', install),
      uninstall: npmRoute({ pkg: 'vercel', verb: 'uninstall', source: install }),
    },
  }),
];
