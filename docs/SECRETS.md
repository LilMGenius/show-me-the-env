# Secrets automation needs

Some passwords have no other way in: the passphrase of a commit signing key, or a site whose sign-in offers no token. `agenv secret` asks a person for one once, checks it where it can, and keeps it in the store the system locks to the signed-in account. Programs then get it on their standard input with nobody at the keyboard. The code is [`src/commands/secret.mjs`](../src/commands/secret.mjs) and [`src/secret/`](../src/secret/).

## Commands

| Command | What it does |
| --- | --- |
| `agenv secret set <name> --caller <program> --what <whose password> --why <reason>` | Opens a password window, checks what was typed and keeps it. A refused entry opens the window again with the reason in it. |
| `agenv secret set <name> --stdin` | Takes the value from standard input, less one line end, for a computer with no screen. At a terminal it reads one line without echoing it. |
| `agenv secret list` | Prints each name and when it was saved. It opens nothing. |
| `agenv secret check <name>` | Says whether the value opens on this computer and, for the signing key, whether it signs. |
| `agenv secret run <name> [--input-json <json>] [--timeout <minutes>] -- <command>` | Starts the command with the value on its standard input and returns its exit code. |
| `agenv secret remove <name>` | Previews the deletion; `--approve <digest>` deletes it. |
| `agenv secret unlock` | Opens the signing key in gpg-agent. An open key is left alone. |
| `agenv secret install-unlock` | Runs `unlock` at each sign-in. Removing `signing-key` takes the registration away. |

A name holds letters, digits and `. _ : @ + -`. The name `signing-key` is the passphrase of the OpenPGP key git signs commits with. A register of sign-ins you keep yourself can point at a secret by name alone: name the secret as the register names the sign-in, such as `example.com:me@example.com`, and compare it with `agenv secret list --json`. agenv never reads such a register.

## The window

A password window that does not say who opened it cannot be told from a stranger's. It therefore shows four lines: the program that asks, whose password it is, why it is needed and where it will be kept. The caller gives the first three in words a person understands. If one is missing, no window opens and the command exits 2.

The box is a window because a terminal leaves an input method on, and a passphrase typed under a Korean one arrives as Hangul. Windows warns about characters outside ASCII while you type. The macOS and Linux dialogs warn after you submit the entry and ask you to confirm it. Its text is Korean or English, after the system's language. It waits 20 minutes. Closing it saves nothing and exits 3.

## Checking

- `signing-key`: gpg first tries the passphrase with `--dry-run --passwd`, then signs. The first step matters because an agent that already holds the key signs whatever passphrase comes with the request. A passphrase must fit on one line and contain no null byte because gpg reads only the first part otherwise.
- Any other name: agenv has no way to try the value and says `not verified`. A value with characters outside ASCII is asked for a second time in the window.

## Where a value is kept

| System | Store | What agenv's own record holds |
| --- | --- | --- |
| Windows | Data protection (DPAPI), current user | The name, the time and the sealed text |
| macOS | The login keychain, through `security` | The name and the time |
| Linux | The Secret Service, through `secret-tool` | The name and the time |

Records lie in `secrets/` under the state root. A computer without its store keeps nothing: the command says what is missing and exits 5, and there is no plain-text file to fall back to. A value counts as saved only after the store has given the same bytes back.

The lock holds against another account, another computer and a copied disk. It does not hold against a program running as you: that program can ask the store as agenv does. The same is true of the keyring `gh` uses.

## Handing a value to a program

```bash
agenv secret run registry.example.com:me -- docker login registry.example.com --username me --password-stdin
```

A program that reads JSON gets the value inside it. Every string holding `{secret}` receives the value after the JSON is parsed, so no character of a password can break it. BrowserSkill 0.7.1 takes a password this way:

```bash
agenv secret run example.com:me --input-json '[{"action":"fill","selector":"#password","value":"{secret}"}]' -- bsk plan --scope <scope> --steps -
```

`bsk fill` takes a value only as an argument, which other programs can read while it runs, so it is not used.

agenv puts a value in no argument, variable, file or message. If the program prints the value, as it is or as JSON, a URL or base64 spell it, the output shows `[redacted:secret]`. What the program itself writes elsewhere is its own.

## The signing key at sign-in

gpg-agent forgets a passphrase when the computer restarts. `install-unlock` registers `agenv-secret-unlock`: a hidden logon task on Windows, a systemd user unit on Linux, a launchd agent on macOS. A failed unlock is tried again three times, a minute apart, on Windows and Linux. The registration names the agenv it was run from, so run `install-unlock` again after moving that installation.

gpg-agent also forgets on its own: by default 10 minutes after the last use and 2 hours after the passphrase was given. `unlock` prints the limits of this computer. Raise `default-cache-ttl` and `max-cache-ttl` in `gpg-agent.conf`, or run `agenv secret unlock` before signing.

## Another computer

A sealed value opens on no other computer, so `agenv save` refuses the records whatever a profile calls them. The profile can carry the names: `agenv lists add sealedSecrets` starts the list and each save fills it. `agenv load` on another computer then lists every name that computer lacks as a step for a person, with the command to run. A registered runner holds no credentials and is never asked.

## What was run

| System | Run | Not run |
| --- | --- | --- |
| Windows 11 | Keeping, opening and deleting through data protection; the window, on a private desktop; a wrong and a right passphrase with gpg 2.4.9; `unlock` started by Task Scheduler against a locked key | An unlock after a real sign-out and sign-in |
| Ubuntu 24.04 | Keeping, opening and deleting through a real Secret Service (gnome-keyring 46.1); the zenity window; a wrong and a right passphrase with gpg 2.4.4; the secret tests and systemd registration, including running the installed command with an unlocked keyring | Automatic unlocking after a graphical sign-in, kdialog |
| macOS | The commands agenv gives `security` and `osascript`, against a store played in memory; the text of the launchd agent | A real keychain, the window, the agent |

The Linux unit needs the login keyring to be open in its own session. After a headless Ubuntu restart the login collection on the unit's bus was still locked, even after the test requested an unlock. The signing key stayed locked. In a separate session with the collection open, systemd ran the installed command and a fresh agent signed. If the key stays locked after signing in, open the login keyring in that session and run `agenv secret unlock`.

## Prior art

- [Git Credential Manager](https://github.com/git-ecosystem/git-credential-manager/blob/main/docs/credstores.md) (MIT) offers DPAPI files beside the Windows Credential Manager, which it says does not work over a network session. agenv takes the DPAPI files. It also offers a plain-text store it calls not secure, which agenv leaves out.
- [gh](https://github.com/cli/cli) (MIT) keeps its token through [go-keyring](https://github.com/zalando/go-keyring) (MIT). agenv follows its macOS route: the value goes to `security -i` on standard input, as base64, on a line that program reads whole. gh can write a token to a plain file with `--insecure-storage`; agenv has no such option.
- [`op run`](https://developer.1password.com/docs/cli/reference/commands/run/) (1Password, proprietary) hands secrets to a program and conceals them in its output. agenv takes the concealing and uses standard input in place of environment variables, which every child process inherits.
- [pass](https://www.passwordstore.org/) (GPL-2.0-or-later) encrypts each password to a gpg key. The first secret here is that key's own passphrase, so it could not be opened that way.

No package was added: each store is reached through the program its system ships or its distribution packages.
