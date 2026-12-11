// This machine as doctor reports it, and the work agenv does on other machines, which runs from the
// CLI only: the screen shows what each command does and its command line.
import { CliLine, Fold, Unread } from "./ui.jsx"
import { plural, signingWord, toolHere } from "./vocab.js"

function Tools({ doctor }) {
  const failures = new Map((doctor.inventory?.failures ?? []).map((f) => [f.id, f.message]))
  const tools = doctor.inventory?.tools ?? []
  if (!tools.length) return <p class="dim">doctor checked no tools: the profile names none.</p>
  return (
    <table class="list-table">
      <thead><tr><th scope="col">Tool</th><th scope="col">Here</th><th scope="col">Location</th></tr></thead>
      <tbody>{tools.map((t) => (
        <tr key={t.id}><th scope="row" class="mono">{t.id}</th><td class="state" data-label="Here">{toolHere(t, failures.get(t.id))}</td><td class="path mono" data-label="Location">{t.route?.realPath ?? ""}</td></tr>
      ))}</tbody>
    </table>
  )
}

export function ThisMachine({ status }) {
  const d = status.data
  const summary = !d ? "" : d.status === "unavailable" ? "doctor could not run" : plural(d.inventory?.tools?.length ?? 0, "tool", "tools") + ", " + plural(d.problems?.length ?? 0, "problem", "problems")
  return (
    <Fold id="this-machine" title="This machine" summary={summary}>
      {status.phase === "reading" && !d && <p class="dim" role="status">Reading this machine.</p>}
      {status.phase === "failed" && <Unread what="This machine" state={status} />}
      {d?.status === "unavailable" && <Unread what="This machine" body={d} />}
      {d && d.status !== "unavailable" && (
        <>
          {d.problems?.length > 0 && <><h3>Problems</h3><ul class="plain">{d.problems.map((p) => <li key={p}>{p}</li>)}</ul></>}
          <h3>Tools the profile names</h3>
          <Tools doctor={d} />
          <h3>Commit signing</h3>
          <p>{signingWord(d.signing)}</p>
          {d.pending?.length > 0 && <><h3>Saves waiting for approval</h3><ul class="plain mono">{d.pending.map((p) => <li key={p}>{p}</li>)}</ul></>}
          <CliLine line="agenv doctor --gaps" name="agenv doctor --gaps" />
          <p class="dim">doctor --gaps inspects every tool agenv knows, not only the profile's.</p>
        </>
      )}
    </Fold>
  )
}

// Each command with what it does, its required part as its usage prints it; angle brackets mark the
// values the command needs.
const MACHINE = [
  ["agenv machine bootstrap --key-file <public key file>", "Write the setup script another computer runs to accept this one's key."],
  ["agenv machine serve --key-file <public key file>", "Hand that script over on this network for a limited time."],
  ["agenv machine specs --host <ssh host | local>", "Read a computer's hardware and system facts."],
  ["agenv machine lanes --host <ssh host | local> --runner-root <folder> --counts <1,3,6> <worktree> -- <command and arguments>", "Measure how many jobs a machine carries at once."],
  ["agenv machine register --host <ssh host | local> --id <name>", "Keep the computer's row in your register of machines."],
  ["agenv machine browser-skill --host <ssh host | local>", "Install and check BrowserSkill on a machine."],
  ["agenv machine fetch --host <ssh host | local> --from <the session clone on that machine> --branch <name> --sha <full commit id>", "Bring a write session's branch home at the commit it reported."],
  ["agenv machine skills pack <skill folder> --key-file <signing key>", "Pack and sign a skill folder as a bundle."],
  ["agenv machine skills install <bundle file> <allowed signers file>", "Install a signed skill bundle after checking its signer."],
  ["agenv run --host <ssh host | local> --runner-root <folder on that machine> <worktree> -- <command and arguments>", "Run a command at your commit on another machine, in a free lane there, and keep a receipt."],
]

export function Machines() {
  return (
    <Fold id="machines" title="Machines" summary="from the CLI only">
      <p>agenv works on other computers over ssh. This screen does not drive them; each line below is the command that does, with the values it needs in angle brackets.</p>
      <ul class="commands">{MACHINE.map(([line, what]) => <li key={line}><p>{what}</p><CliLine line={line} name={line.split(/ --| </)[0]} /></li>)}</ul>
      <p class="dim">agenv machine detach undoes what bootstrap set up on this computer; run it from a terminal. The queue moved to the machinekit skill.</p>
    </Fold>
  )
}
