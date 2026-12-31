const roots = ['root'];
const destination = ['out', 'approve'];
const folderRoots = '<new folder> --root <home-relative folder> [--root <folder> ...]';
const bulkRoots = '<destination> --root <folder> [--root <folder> ...] [--approve <digest>]';
const reviewedDestination = '<folder> --out <destination> [--approve <digest>]';

export const transferVerbs = {
  copy: { operands: bulkRoots, options: ['root', 'approve'] },
  move: { operands: bulkRoots, options: ['root', 'approve'] },
  plan: { operands: folderRoots, options: roots },
  pack: { operands: folderRoots, options: roots },
  'pack-sessions': { operands: '<new folder> --root <codex|claude> [--root <codex|claude>]', options: roots },
  verify: { operands: '<folder>', options: [] },
  restore: { operands: reviewedDestination, options: destination, requiresOut: true },
  retire: { operands: reviewedDestination, options: destination, requiresOut: true },
};

export const transferUsage = Object.entries(transferVerbs)
  .map(([verb, { operands }]) => 'agenv machine transfer ' + verb + ' ' + operands);
