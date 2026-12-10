#!/bin/bash
set -uo pipefail

# Updates everything the agenv profile names on this machine through scripts/maintain.ps1, as
# agenv-update-all.cmd does on Windows: it shows what would change, asks before it changes anything,
# and ends with an agenv save preview that approves nothing.
here=$(cd "$(dirname "$0")" && pwd)
root=""
if [[ -f "$here/../scripts/maintain.ps1" ]]; then
  root=$(cd "$here/.." && pwd)
elif command -v agenv >/dev/null 2>&1; then
  # A Desktop copy has no checkout beside it; the agenv command on PATH leads to the package that ships this file.
  agenv_bin=$(node -e 'console.log(require("fs").realpathSync(process.argv[1]))' "$(command -v agenv)" 2>/dev/null) && root=$(cd "$(dirname "$agenv_bin")/.." && pwd)
  [[ -f "$root/scripts/maintain.ps1" ]] || root=""
fi

status=1
if [[ -z "$root" ]]; then
  echo "Cannot find the show-me-the-env checkout this launcher belongs to; run it from the checkout or put agenv on PATH (references/install.md)."
elif ! command -v pwsh >/dev/null 2>&1; then
  echo "PowerShell 7 (pwsh) is not on PATH, and agenv maintenance runs in it; install it first (references/install.md)."
else
  # The profile: the folder the product's data-root variable names, else the snapshot repository agenv save makes by default.
  data=$(node -e 'const m = require(process.argv[1]); console.log(process.env[m.dataRootVariable] || m.snapshotDefaults.localPath.replace("{HOME}", require("os").homedir()))' "$root/manifest.json")
  if [[ ! -f "$data/manifest.json" ]]; then
    echo "No agenv profile at $data; set the data-root variable the product manifest names to the checkout that holds yours."
  else
    echo "=== What would change (maintain.ps1 -Mode Audit) ==="
    pwsh -NoProfile -File "$root/scripts/maintain.ps1" -Mode Audit -DataRoot "$data"
    echo
    read -r -p "Apply these updates? [y/N] " answer
    if [[ "$answer" =~ ^[Yy]([Ee][Ss])?$ ]]; then
      echo "=== Updating (maintain.ps1 -Mode Apply) ==="
      pwsh -NoProfile -File "$root/scripts/maintain.ps1" -Mode Apply -DataRoot "$data"
      status=$?
      echo "=== What agenv save would record (a preview; nothing is approved) ==="
      node "$root/bin/agenv.mjs" save --data-root "$data"
      saved=$?
      # 3 is agenv's answer for a preview that waits for approval.
      [[ $saved -eq 0 || $saved -eq 3 ]] || status=1
    else
      echo "Stopped without changes."
      status=0
    fi
  fi
fi

echo
read -r -p "Press Enter to close..." _
exit "$status"
