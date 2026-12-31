// Task 45 adapter wsl: wsl --version read from its UTF-16 output, ~/.wslconfig captured by digest,
// installing and updating it through one elevated change each, and removing it left to the person
// (needs-consent). The elevated change is a stand-in that reports what it was asked for. Failure
// plants the inbox wsl.exe that answers --version with a usage error, which must not read as WSL.
import { checkSettings, mod, plantFiles } from "../adapters/settings-case.mjs"

export const name = "wsl"
export const tier = "F"

async function run(ctx, { inbox }) {
  const A = await mod("adapters/wsl/adapter.mjs")
  const L = await mod("src/lifecycle.mjs")
  const Apply = await mod("src/lifecycle-apply.mjs")
  const a = A.adapters[0]
  const extra = plantFiles(ctx, A.FILES, ctx.home)
  const text = Buffer.from("WSL version: 2.7.13.0\r\nKernel version: 6.18.33.2-2\r\n", "utf16le").toString("latin1")
  const asked = []
  const windowsHost = { apply: async (names) => { asked.push(...names); return Object.fromEntries(names.map((n) => [n, { reason: null, restart: false }])) } }
  const c = { windowsHost, platform: "win32", home: ctx.home, env: { ...ctx.env(), ...extra }, wslVersion: async () => (inbox ? { exit: 1, stdout: { text: "Usage: wsl.exe [Argument]" } } : { exit: 0, stdout: { text } }) }
  const d = await a.detect(c)
  ctx.check("wsl-detected", d.installed === true && d.route?.version === "2.7.13.0", d.route)
  checkSettings(ctx, d, A.FILES)
  for (const op of ["install", "update"]) {
    const r = await Apply.applyOperation(a, op, c, { version: "2.7.13.0" })
    ctx.check(op + "-is-one-elevated-change", asked.join() === "wsl-" + op && r.status === (inbox ? "failed" : "changed"), { asked: [...asked], r })
    asked.length = 0
  }
  ctx.check("uninstall-is-persons-step", (await Apply.applyOperation(a, "uninstall", c)).status === "needs-consent", null)
  ctx.check("service-never-run", L.planOperation(a, "service", c).status === "unsupported", null)
  await ctx.run(process.execPath, ["-e", "process.exit(0)"])
}

export async function happy(ctx) { await run(ctx, { inbox: false }) }
export async function failure(ctx) {
  await run(ctx, { inbox: true })
  ctx.expectFail(["wsl-detected"])
}


export async function live(ctx, target) {
  const { liveCase } = await import("../adapters/settings-case.mjs")
  // wsl --install takes no version, so there is no unpublished one to refuse.
  if (target.variant === "failure") return ctx.inconclusive("wsl --install always brings the newest WSL")
  await liveCase(ctx, target, "wsl", { version: "2.7.14", needNode: false, newest: true })
}
