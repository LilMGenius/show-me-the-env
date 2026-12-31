// Task 3's runtime boundary as a repeatable case. A driver process imports src/runtime.mjs and
// src/roots.mjs and reports what the shipped modules did. Happy selects a profile root whose path has
// spaces and runs a real executable, from two different working directories and homes. Failure starts a
// missing executable, a process that outlives its deadline, a process whose JSON output is not
// JSON, and arguments full of shell metacharacters; the first three must fail as results and the
// metacharacters must arrive literally, with no file the shell would have created.
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { ROOT } from "../helpers/harness.mjs"

export const name = "runtime"
export const tier = "F"

const DRIVER = [
  "const [mod, scenario, dir] = process.argv.slice(1)",
  "const { run } = await import(mod)",
  "const { APPLICATION_ROOT, selectDataRoot } = await import(new URL('roots.mjs', mod))",
  "const path = await import('node:path')",
  "const node = process.execPath",
  "const out = {}",
  "if (scenario === 'happy') {",
  "  out.application = APPLICATION_ROOT",
  "  out.profile = selectDataRoot({ flag: path.join(dir, 'profile root with spaces') })",
  "  const r = await run({ executable: node, args: ['-e', 'process.stdout.write(JSON.stringify({ args: process.argv.slice(1) }))', 'one arg', 'two'], parse: 'json' })",
  "  out.run = { status: r.status, exit: r.exit, args: r.parsed && r.parsed.args, sha256: r.stdout.sha256, bytes: r.stdout.bytes }",
  "} else {",
  "  const missing = await run({ executable: path.join(dir, 'no such tool.exe') })",
  "  const slow = await run({ executable: node, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 1000 })",
  "  const garbled = await run({ executable: node, args: ['-e', 'process.stdout.write(\"{not json\")'], parse: 'json' })",
  "  const meta = ['& echo pwned > pwned.txt', '$(touch pwned2.txt)', '; rm -rf .', '| tee pwned3.txt']",
  "  const literal = await run({ executable: node, args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...meta], cwd: dir })",
  "  out.missing = { status: missing.status, error: missing.error, exit: missing.exit }",
  "  out.slow = { status: slow.status, error: slow.error, timedOut: slow.timedOut }",
  "  out.garbled = { status: garbled.status, error: garbled.error, exit: garbled.exit }",
  "  out.literal = { exit: literal.exit, same: JSON.stringify(JSON.parse(literal.stdout.text)) === JSON.stringify(meta) }",
  "}",
  "console.log(JSON.stringify(out))",
].join("\n")

async function drive(ctx, scenario, dir, cwd) {
  const r = await ctx.run(process.execPath, ["--input-type=module", "-e", DRIVER, pathToFileURL(path.join(ROOT, "src", "runtime.mjs")).href, scenario, dir], { cwd, env: ctx.env(), timeoutMs: 60_000 })
  return JSON.parse(r.stdout.toString())
}

export async function happy(ctx) {
  const dir = ctx.tmp("roots")
  mkdirSync(path.join(dir, "profile root with spaces"))
  writeFileSync(path.join(dir, "profile root with spaces", "manifest.json"), "{}")
  const first = await drive(ctx, "happy", dir, ROOT)
  const second = await drive(ctx, "happy", dir, ctx.tmp("other cwd"))
  ctx.check("roots-stable-across-cwd-and-home", first.application === second.application && first.profile === second.profile && first.profile.includes("profile root with spaces"), { first, second })
  ctx.check("process-satisfied", first.run.status === "satisfied" && first.run.exit === 0 && JSON.stringify(first.run.args) === JSON.stringify(["one arg", "two"]) && /^[0-9a-f]{64}$/.test(first.run.sha256) && first.run.bytes > 0, first.run)
}

export async function failure(ctx) {
  const dir = ctx.tmp("failure")
  const out = await drive(ctx, "failure", dir, dir)
  ctx.check("missing-executable-satisfied", out.missing.status === "satisfied", out.missing)
  ctx.check("timeout-satisfied", out.slow.status === "satisfied", out.slow)
  ctx.check("invalid-output-satisfied", out.garbled.status === "satisfied", out.garbled)
  ctx.check("failures-are-named", out.missing.error === "ENOENT" && out.slow.timedOut === true && out.slow.error === "timeout" && out.garbled.error === "invalid-output", out)
  ctx.check("metacharacters-arrive-literally", out.literal.exit === 0 && out.literal.same === true, out.literal)
  ctx.check("no-shell-side-effect", !["pwned.txt", "pwned2.txt", "pwned3.txt"].some((f) => existsSync(path.join(dir, f))), null)
  ctx.expectFail(["missing-executable-satisfied", "timeout-satisfied", "invalid-output-satisfied"])
}
