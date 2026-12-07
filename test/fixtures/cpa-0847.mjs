// Aliased 08:47 capture. Times are local wall times; Z is a replay axis, not the capture's timezone.
import { parseTable } from '../../scripts/quota-guard.mjs';

export const capturedAt = Date.parse('2026-12-04T08:47:00Z');
const table = `
seat-a@example.com on 0%   5h 81%, Fable 52% all 12-06 03:00
seat-b@example.com on 8%   Fable 79%            12-10 12:59 0/2
seat-c@example.com on 0%   Fable 100%       all 12-08 08:00 0/2
seat-d@example.com on 67%  Fable 89%            12-10 23:00 1/4 full until 03-09 16:59
seat-e@example.com on 0%   Fable 11%        all 12-06 05:59 0/2
seat-f@example.com on 100% Fable 100%           12-10 06:00 1/2 full until 03-09 16:59
seat-g@example.com on 0%   Fable 70%        all 12-06 07:59
`;
export const captureRows = () => parseTable(table.replace(/ (12-\d\d) (\d\d:\d\d)/g, ' 2026-$1T$2:00Z'));
export const seat = (letter) => `seat-${letter}@example.com`;