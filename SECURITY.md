# Security

## Report a problem in private

GitHub's private report form is the route for a security problem in this repository. Open the [new advisory page](https://github.com/LilMGenius/show-me-the-env/security/advisories/new). If it lets you write a report, use it, and only the maintainer reads it.

The form was switched off when this page was last checked on 2026-12-31, and this repository names no security mailbox. While the form is off, choose one of these.

1. Use a contact on the [maintainer's GitHub profile](https://github.com/LilMGenius) and say the message is about `show-me-the-env` security.
2. Open a [blank issue](https://github.com/LilMGenius/show-me-the-env/issues/new) titled `security: private contact needed`. Leave out what the problem is, where it is and how to trigger it. The maintainer answers there with a private way to continue.

There is no promised response time.

## What to include once the channel is private

- The output of `agenv --version`, the operating system and how you installed `agenv`.
- The smallest steps that show the problem, tried on a throwaway profile such as [`test/fixtures/profile`](./test/fixtures/profile).
- What someone could read, change or run because of it.

Never send a live token, key, journal or settings file, even in private. If one was exposed, revoke it first.

## What belongs here

A security problem is one where `agenv` writes a secret where it should not, applies a change nobody approved, runs or downloads something its plan did not show, lets another site or another account reach the local screen, or publishes private data in a draft or a profile. Anything else goes through [CONTRIBUTING.md](./CONTRIBUTING.md#where-to-bring-it).

## Versions

Fixes go into the next release from `main`. Earlier versions get no separate fix, so check a problem against `npm view show-me-the-env version` before you report it.
