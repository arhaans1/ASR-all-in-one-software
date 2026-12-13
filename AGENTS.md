# Notes for people and agents working in parallel

`CLAUDE.md` holds the rules that protect tenant data and the code conventions. This file covers what matters when
several sessions work on the repository at the same time.

## Migration numbers and journal slots

Migrations live in `packages/db/migrations` (`NNNN_name.sql`). Drizzle's journal
(`packages/db/migrations/meta/_journal.json`) lists them in order. Each entry has an `idx` (its slot) and a `tag` (the
file name without `.sql`), and `meta/NNNN_snapshot.json` files are named by that `idx`. Drizzle finds a migration by
its tag, so two files can share a number as long as their names differ.

The rule, for every session:

1. **Right before you create a migration**, fetch the latest `main`. Take the next unused migration file number and
   the next journal slot (`idx`) from it. Don't pick them from memory or from an older branch.
2. **There are no reserved number ranges.** Ranges noted in older docs (for example `docs/handoff-s2.md`) no longer
   apply.
3. **If `main` moves before you merge** and now uses your number or slot, renumber yours to the next free number and
   slot, then push again. Keep your journal `when` values later than `main`'s last entry.
4. **Never rename a migration that has been applied to production.** If it is already applied, keep its file name and
   tag, and move only its journal slot (and its snapshot's file name). The duplicate numbers already on `main`
   (0970–0974) stay as they are.

### Moving to new slots after `main` moved

1. `git merge origin/main`. For `meta/_journal.json`, take `main`'s version (`git checkout --theirs`). Make sure every
   snapshot from `main` is byte-for-byte the same as on `main`.
2. Append your entries after `main`'s last one with the next `idx` values, keeping your tags and `when` values. Keep
   the file's existing trailing-newline style.
3. Rename your snapshot(s) to the new `idx` (`git mv meta/0577_snapshot.json meta/0578_snapshot.json`). Check that its
   `prevId` is the `id` of the latest snapshot on `main`; if it isn't, regenerate it (below).
4. In `packages/db`, run `npx drizzle-kit generate`. It must report "No schema changes". If you changed a table and
   need a fresh snapshot, move your SQL files aside, generate, check that the new SQL matches yours, then put your
   files back under the generated slot.
5. Run the checks in `CLAUDE.md` (`packages/db` tests apply every migration in journal order), commit, and push.
