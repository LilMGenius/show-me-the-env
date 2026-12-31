# Security

## Report a problem in private

Report a security problem through [GitHub's private report form](https://github.com/LilMGenius/show-me-the-env/security/advisories/new). You need a GitHub account. The report stays between you and the maintainer until an advisory is published, and the answer comes in the same place. There is no promised response time.

## What to include

- The output of `agenv --version`, the operating system and how you installed `agenv`.
- The smallest steps that show the problem, tried on a throwaway profile such as [`test/fixtures/profile`](./test/fixtures/profile).
- What someone could read, change or run because of it.

Never send a live token, key, journal or settings file, even in private. If one was exposed, revoke it first.

## What belongs here

A security problem is one where `agenv` writes a secret where it should not, applies a change nobody approved, runs or downloads something its plan did not show, lets another site or another account reach the local screen, or publishes private data in a draft or a profile. Anything else goes through [CONTRIBUTING.md](./CONTRIBUTING.md#where-to-bring-it).

## Versions

Fixes go into the next release from `main`. Earlier versions get no separate fix, so check a problem against `npm view show-me-the-env version` before you report it.
