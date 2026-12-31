<!-- For an adapter or capability change, fill this from the pull request draft agenv contribute printed. For anything else, keep What this changes and Checks and remove the rest.
Setup, checks, signing, the title form and how it lands are in https://github.com/LilMGenius/show-me-the-env/blob/main/CONTRIBUTING.md
If this fixes a security problem, stop here and follow https://github.com/LilMGenius/show-me-the-env/blob/main/SECURITY.md first. -->

## What this changes

## Evidence

- Tested revision:
- Receipts (case, variant, tier, result; guest and base snapshot for tier G):

A capability change needs a passing happy receipt and a failure variant that breaks exactly its planted checks. Without them, open a capability gap issue instead.

## Duplicate key

<!-- target repository, adapter or profile id, OS and operation -->

## Checks

- [ ] No journal, config file, home path, endpoint, account id or token is included
- [ ] The adapter declares every operation per OS, with a source for each route or unsupported entry
- [ ] Support cells are not raised past the evidence attached
