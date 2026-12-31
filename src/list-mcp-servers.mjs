// The mcpServers section, read on save from the config file each agent declares its servers in.

// One line per MCP server a host's config declares: name, transport and what it runs (the
// executable's file name, plus the package a runner such as npx fetches) or the address without its
// query (Get-McpServerLines in the interim common.ps1).
function mcpServerLines(text, file) {
  const line = (name, command, args, url, transport) => {
    if (url) return name + ' ' + (transport === 'sse' ? 'sse' : 'http') + ' ' + String(url).replace(/\?.*$/, '');
    const leaf = String(command ?? '').split(/[\\/]/).pop();
    const pkg = /^(npx|bunx|uvx|pnpx)(\.cmd|\.exe)?$/i.test(leaf) ? (args ?? []).find((a) => !/^-/.test(String(a))) : null;
    return [name, 'stdio', leaf, pkg].filter(Boolean).join(' ');
  };
  if (/\.toml$/i.test(file)) {
    const str = String.raw`"((?:[^"\\]|\\.)*)"|'([^']*)'`;
    const value = (m) => (m[1] !== undefined ? m[1].replaceAll('\\\\', '\\') : m[2]);
    return [...text.matchAll(/^\[mcp_servers\.([^\].]+)\]\r?\n((?:(?!^\[)[\s\S])*)/gm)].map((m) => {
      const body = m[2];
      const field = (k) => { const f = body.match(new RegExp('^' + k + '\\s*=\\s*(?:' + str + ')', 'm')); return f ? value(f) : null; };
      const argsBody = body.match(/^args\s*=\s*\[([\s\S]*?)\]/m)?.[1] ?? '';
      return line(m[1], field('command'), [...argsBody.matchAll(new RegExp(str, 'g'))].map(value), field('url'), '');
    });
  }
  const json = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (json.mcp) return Object.entries(json.mcp).map(([n, s]) => { const cmd = [].concat(s.command ?? []); return line(n, cmd[0], cmd.slice(1), s.url, s.type); });
  return Object.entries(json.mcpServers ?? {}).map(([n, s]) => line(n, s.command, s.args ?? [], s.httpUrl ?? s.url, s.type));
}

// MCP servers: one list per agent, derived from the config file each one names under sources. The
// servers come back only with that file (COVERAGE.mcpServers in src/profiles/sections.mjs), so a list whose file the profile does
// not hold restores nothing and is emptied: skipping it kept a deleted server in the profile with no
// save ever correcting it (Gemini and Kiro, measured 2026-12-10).
export function readMcpServers(profile, file) {
  const values = {};
  const skipped = [];
  for (const [agent, repo] of Object.entries(profile.mcpServers?.sources ?? {})) {
    if (!Array.isArray(profile.mcpServers[agent])) continue;
    const text = file(repo);
    if (text === null) { values['mcpServers.' + agent] = []; continue; }
    try { values['mcpServers.' + agent] = mcpServerLines(text, repo); } catch (e) { skipped.push({ key: 'mcpServers.' + agent, reason: repo + ': ' + e.message }); }
  }
  return { values, skipped };
}
