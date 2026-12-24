# Vercel builds: when they run and what they reuse

Build minutes on Vercel are paid (Build CPU is most of the bill), and every push to `main` is a production deploy.
This page is the rule for when the project `asr-all-in-one` builds, and what each build reuses so it costs less.
The plan and billing settings are not changed by any of this.

## Which commits build

The deciding script is `scripts/vercel-ignore-build.sh`, run as Vercel's Ignored Build Step (`ignoreCommand` in
`vercel.json`). It exits 0 to skip a build and 1 to build. Anything it can't work out builds.

**Previews (any branch except `main`).**
- `vercel.json` `git.deploymentEnabled` makes no deployment for any branch except `main` and `preview/*`.
- To get a preview of a pull request, add the **`preview`** label to it. `.github/workflows/preview-branch.yml`
  then moves `preview/pr-<number>` to the PR's head on every push. Removing the label, or closing the PR, deletes
  that branch.
- The script skips any other branch, as a second guard. It also skips bots' commits, and a `preview/*` branch whose
  difference from `main` is only in non-app files (the list below).

**Production (`main`).** Every change to app code on `main` is deployed. A commit's own build is skipped only
when another build will deploy it anyway:
- **Nothing in the app changed.** Every file changed since the last production deploy that was built is on the
  non-app list below.
- **`main` has moved on.** A newer commit's deploy builds this one's changes too, because Vercel compares each
  build with the last deploy that was actually built (`VERCEL_GIT_PREVIOUS_SHA`), never with a skipped one. So
  several merges in a row cost one build.
- **`[skip deploy]` is in the commit title**, for example the squash-merge title of a small follow-up that can wait.
  The next commit on `main` that builds deploys it. Don't use it for a fix someone is waiting to test live.

A redeploy of the same commit from the Vercel dashboard always builds. A commit with no earlier production deploy to
compare with also builds.

**Non-app files** never start a build. The web build and the running app never read them:
- `docs/**`, Markdown at the repository root, and any `README.md`, `AGENTS.md` or `CLAUDE.md`;
- tests: `**/test/**`, `*.test.ts(x)`, `*.spec.ts` and the e2e app `apps/e2e/**`;
- the phone app's native projects `apps/mobile/**` (docs/MOBILE-APP.md);
- `packages/db/migrations/**`, which are applied to the database separately;
- the WhatsApp worker `apps/wa-worker/**` and the social publisher `apps/worker/**`, the Google Drive import worker `services/**` (they deploy elsewhere) and `deploy/**`;
- `.github/**`, `.claude/**`, `skill-pack/**`, `scripts/perf/**` and `.env.example`.

`packages/core/kb/*.md` help articles are compiled into the app, so they **do** build. Keep the list narrow: when in
doubt, a file builds.

## What a build reuses

- **Turbo remote cache (Vercel Remote Cache).** Vercel runs `turbo run build` and remote caching is on for the team.
  A build whose inputs match an earlier one restores its `.next` output instead of running `next build`, for example
  a redeploy or a commit that changed nothing the web app's build reads. The inputs are set in `turbo.json`:
  - tests, migrations and READMEs are left out, so changing them doesn't start a new build;
  - changes in `packages/core` and `packages/db` source still do.
- **Next's build cache.** Vercel keeps `.next/cache` between deploys ("Restored build cache from previous
  deployment" in the log). Turbopack's file-system cache for builds (`experimental.turbopackFileSystemCacheForBuild`)
  is on by default in Next 16, so unchanged modules aren't compiled again.
- **No second type check.** `next build` on Vercel skips the TypeScript check, about 70 seconds of a roughly
  2.5-minute build (`typescript.ignoreBuildErrors` when `VERCEL=1`, in `apps/web/next.config.ts`). CI checks types
  on every pull request and every push to `main`: `pnpm typecheck`, and `next build` without `VERCEL`. Pull
  requests are merged only when CI is green.
  To turn the check back on for Vercel, set `VERCEL_TYPECHECK=1` in the project's environment variables.

## For everyone merging to `main`

- **Batch small fixes.** Put several small changes in one pull request, rather than one merge for each. Each merge
  is a production build of a few minutes, and with four sessions merging that adds up to dozens of builds a day.
- **One push to `main` at a time.** Wait for the previous production deploy to finish before merging the next PR,
  unless you mean the newer one to cover it.
- **Previews are opt-in.** Add the `preview` label only when someone needs to click through a branch before it
  merges.
- **`[skip deploy]`** goes in the merge title for docs-plus-code follow-ups that nobody needs live right away.
