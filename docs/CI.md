# CI (`.github/workflows/ci.yml`)

Wait for **`check`** and **`e2e`** before merging (and `wa-worker`, which shows as skipped when the WhatsApp worker
didn't change). Both are one-line results over jobs that run side by side:

| Job | What it does |
| --- | --- |
| `plan` | Decides what the run needs (see "What isn't repeated") |
| `build` | The one production build of the web app. Skipped when the same code was already built |
| `check (types and other tests)` | Type check, then every package's unit tests but `packages/core`'s |
| `check (core tests)` | `packages/core`'s unit tests, two files at a time |
| `e2e (1/6)` … `e2e (6/6)` | The Playwright tests in six parts, each with its own servers and database |
| `check`, `e2e` | Pass only when every part above passed. When a part failed, `e2e` uploads one Playwright report of the failed parts |
| `passed` | Leaves a marker that this exact code passed |

To see why `check` or `e2e` failed, open the part that failed.

## Cost

The account has about 2,000 Linux minutes a month ($12), and each job is rounded up to a whole minute. So:
- The jobs run on GitHub's ARM runners (`ubuntu-26.04-arm`): the same size as `ubuntu-latest`, a sixth cheaper, and faster
  at this. The small ones run on `ubuntu-slim`, a third of the price.
- More shards finish sooner but cost about 2 minutes each to set up.

## What isn't repeated

- **A merge that changes nothing.** A pull request's run tests it merged into `main`. When that is, file for file, what
  lands on `main`, `main` doesn't run the same tests again. If `main` moved in between, it does. Re-running a `main` run by
  hand always tests everything.
- **The web build**, when nothing it reads changed (`plan` lists the files), for example in a pull request that changes only
  tests. Otherwise it starts from the build cache `main` saved (26 seconds instead of 4 minutes when little changed).
- **The type check** of packages that didn't change (Turbo).
- **The WhatsApp worker's job**, when `apps/wa-worker` didn't change.

Unit and e2e test results are never reused from a cache.

## Rebalancing the e2e shards

`PWTEST_SHARD_WEIGHTS` is how many tests each shard gets, in order, chosen so the shards take about as long as each other.
New tests need nothing. When one shard takes several minutes more than the others, move some of its weight to the next ones
(the numbers are shares: they don't have to add up to the number of tests). Keep the first shard big enough for specs 01-06:
06 checks what 02-05 made. All other specs make their own data, and new ones must too.
