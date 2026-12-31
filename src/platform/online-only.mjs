import { windowsPowerShell } from './desktop.mjs';

// Windows marks a file whose contents a cloud client has not downloaded, or an archive has moved away, with one of these attributes:
// OFFLINE, RECALL_ON_OPEN and RECALL_ON_DATA_ACCESS. Node shows none of them, and reading such a file makes the client fetch it.
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$folders = New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)',
  'while ($null -ne ($folder = $folders.ReadLine())) {',
  "  $long = if ($folder.StartsWith('\\\\')) { '\\\\?\\UNC\\' + $folder.Substring(2) } else { '\\\\?\\' + $folder }",
  '  foreach ($file in (New-Object IO.DirectoryInfo $long).EnumerateFiles()) {',
  "    if ([int]$file.Attributes -band 0x441000) { [Console]::WriteLine($folder + '\\' + $file.Name) }",
  '  }',
  '}',
].join('\n');

// The files directly in these folders whose contents are not on this machine, as full paths. It reads the folder listings only.
export async function onlineOnlyFiles(folders, env) {
  // It read 3,001 folders in 1.3 s (2026-12-31), so a million take about 7 minutes; an hour leaves room for a slow drive. A path is at
  // most 32,767 characters and usually below 260, so 256 MiB holds a million.
  const text = await windowsPowerShell(env, SCRIPT, {}, { input: folders.join('\n'), timeoutMs: 3_600_000, maxOutputBytes: 1 << 28 });
  return text.split(/\r?\n/).filter(Boolean);
}
