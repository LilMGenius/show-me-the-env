import { npmScriptFlags, ownPackageTrust } from '../src/npm-install.mjs';

const [version = '', spec, configured] = process.argv.slice(2);
for (const flag of npmScriptFlags(version, ownPackageTrust(spec, configured))) console.log(flag);
