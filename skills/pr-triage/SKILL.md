---
name: pr-triage
description: Merge every open GitHub PR that needs no human, on the smallest CI budget, and update the linked issues.
disable-model-invocation: true
---

# PR triage

Land every open GitHub PR that needs no human; leave the rest untouched and report why.
Invoking this skill is the go-ahead to land everything that qualifies.
Spend the smallest **CI budget**: each push to a PR branch buys a CI run, and so does each landing on a base branch.

## Steps

1. **Scope.** Inside a repo: its open PRs.
   Anywhere else: the open PRs of every repo the user owns, one triage per repo, in parallel.
   Done when every open PR in scope is listed; `gh` lists stop at 30 unless told otherwise.

2. **Triage.** Sort each PR into one bucket:
   - **ready**: merges as it stands, or will once its running checks finish.
   - **needs-rebase**: ready except that its branch conflicts, or is behind a base whose rules demand an up-to-date branch.
   - **needs-human**: a reason from [the list below](#needs-a-human) applies.

   Done when every PR has a bucket and every needs-human PR a reason.

3. **Land.** Do git work in a scratch clone, leaving the user's checkouts as they are.
   - **ready**: merge it untouched.
     Checks still running: arm auto-merge where the rules require those checks, elsewhere wait for green.
   - **needs-rebase**: two or more in a repo go into a [stack](#stacking); a lone one is rebased and is then ready.
   - Where the base branch has a merge queue, it replaces the stack: queue each PR once it is free of conflicts.

   Done when every ready and needs-rebase PR is merged or armed, or has moved to needs-human with a reason.

4. **Issues.** Bring every issue a landed PR references in line with what landed: closed if resolved, otherwise a comment naming what landed and what remains.
   Done when each such issue is closed or carries that comment.

5. **Report.** One line per PR: landed, armed, or needs-human with the action only a human can take.
   End with whether each base branch is green after its last landing.

## Needs a human

Only these reasons count:

- Its author says not ready: a draft, or a WIP or hold marker.
- A review is open: approval required or requested but not given, changes requested, unresolved threads.
- A check is red for a real reason.
  Read the log first; rerun only what looks like an infra flake, once.
- A conflict where two intents collide.
  Mechanical conflicts (lockfiles, generated files, neighbouring edits) are yours to resolve.
- It is another human's PR: only the user's own and bot PRs are candidates.
- The repo's rules still block it.
  They are the bar: land only what passes them as they stand.

## Stacking

A **stack** chains PRs, each on the one below, so they rebase once and land in one atomic move.

- Order the layers safest first, riskiest on top: a red layer blocks only itself and the layers above it.
- Build and land with `gh stack` (extension `github/gh-stack`).
  Its commands prompt or open a TUI unless given explicit arguments, so read `gh stack <command> --help` before first use.
- While rebasing, resolve mechanical conflicts; a PR with any other conflict leaves the stack as needs-human.
- A stack lands only through `gh stack merge`, with the merge method named, once every layer is green.
- A layer that stays red: land the layers below it, move it to needs-human, restack the layers above without it.
- PRs already chained on each other count as a stack: link them into one where GitHub shows none yet, and land its ready layers from the bottom up.
- Where the repo has no stacked PRs, rebase and land one PR at a time.
