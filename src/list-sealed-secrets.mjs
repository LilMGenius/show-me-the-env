// The names of the secrets kept on this computer with agenv secret (src/secret/store.mjs), never a value.
import { item } from './list-program.mjs';
import { records } from './secret/store.mjs';

export const sealedSecretsList = {
  key: 'sealedSecrets',
  // A value locked to one computer opens on no other, so the profile holds the names and each missing one is a step for a person. A
  // runner keeps no credential (docs/MACHINES.md), so none is asked for there.
  items: (p, ctx) => (ctx.runner ? [] : p.sealedSecrets ?? []).map((x) => item('sealedSecrets', x, { person: 'type ' + x + ' once on this computer: agenv secret set ' + x + ' --caller <program> --what <whose password> --why <reason>' })),
  read: async (ctx) => ({ ok: true, have: records(ctx.stateRoot).map((r) => r.name) }),
  present: (e, r) => r.have.includes(e.item),
  operation: 'auth', resource: (id) => 'config:sealed-secret/' + id, permissions: [],
  save: (ctx, { have }) => have,
};
