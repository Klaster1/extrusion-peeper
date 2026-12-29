# Extrusion Peeper

## Tests are required

Every change comes with tests: new behavior gets new tests, changed behavior gets its tests updated, and a fixed bug gets a test that fails without the fix. This holds for the page's JavaScript too, not just the server. Checking a change by hand in the browser is not a substitute.

Before calling a change done, run both and make sure they pass:

- `npm test`
- `npm run typecheck`

Use the Node version from `.node-version` (26.13, through fnm). The shell's default Node may be older, and npm 12 refuses to install with it.

## Where tests go

- Server code: `src/*.test.ts` next to the module, with `node:test`.
- Page code: `src/client/*.test.js`. Keep DOM logic in modules that take elements as arguments (like `sensor-list.js`, `tabs.js`, `readouts.js`), so `page.js` only wires them to sockets and can stay untested.
- DOM tests call `loadPage()` from `src/client/fakes.js`, which loads the real `src/index.html` into happy-dom, so they test the real templates. `fire()` there dispatches events with properties such as `clientY` or `key`. happy-dom lacks some browser APIs (`Option`, `draggable`), so fill gaps in `fakes.js` rather than in the code under test.

## Style

Format with `npx prettier --trailing-comma es5 --write <files>`.

## Commits and versions

The version, `CHANGELOG.md` and the releases come from the commit titles, through [release-please](https://github.com/googleapis/release-please). Never edit `version` in `package.json` or `package-lock.json`, or `CHANGELOG.md`, by hand.

- Write every commit title and pull request title as a [Conventional Commit](https://www.conventionalcommits.org): `type(scope): subject`, with the scope optional.
- `feat` bumps the minor version, `fix` the patch version. `feat!`, `fix!` or a `BREAKING CHANGE:` footer bumps the major version.
- `feat`, `fix`, `perf` and `revert` go into the changelog. `build`, `chore`, `ci`, `docs`, `refactor`, `style` and `test` do not, and do not make a release on their own.
- For `feat` and `fix`, the subject is the changelog line: one user-visible change in user terms, with no internals.
- Merge pull requests with a squash, and keep both the PR title and the commit title conventional.

## Releases

`.github/workflows/release.yml` runs the typecheck and the tests on every pull request and every push to `main`. After they pass on `main`, release-please opens a pull request titled `chore(main): release <version>` if there is something to release, and the workflow merges it at once. The same run then tags `v<version>` and publishes a GitHub Release with the new changelog section. Then it builds the Windows zip and attaches it to the release. So every pushed `feat` or `fix` is released within minutes.

- Keep the name of the zip the same in every release. The README links to the latest zip by that name.
- Rerun the `package` job if it is the only one that failed. The README's download link is broken until it passes.
- Failing tests block the release. Fix them and push again, and the next green run releases everything since the last version.
- The workflow uses the default token, so there is no secret to renew. The repo setting "Allow GitHub Actions to create and approve pull requests" has to stay on. The merge and the tag start no other workflows, so anything that has to run on a release belongs in this one.
- If the merge step fails, the release pull request stays open. Merge it by hand, and that push publishes the release.
