---
name: issue-sweep
description: Tidy the issues in the user's GitHub repos, close finished and dead ones, hang stray tasks under their goal, and report what is left to finish.
disable-model-invocation: true
---

# Issue sweep

Bring the issues of the user's GitHub repos to a state where every open issue is live work, sitting under the goal it serves.
GitHub only; Azure DevOps work items are out of scope.
Invoking this skill is the go-ahead to close and re-parent issues.
Every change carries a comment saying why, so the user can reverse it.

Two kinds of issue:

- A **goal** is the user's high-level issue: an outcome, often rich in content.
- A **task** is a concrete piece of work, usually filed by an agent.
  It belongs as a sub-issue under a goal (`gh issue edit <task> --parent <goal>`).

## Steps

1. **Scope.** Inside a GitHub repo: its open issues.
   Anywhere else: the open issues of every non-archived GitHub repo the user owns, one sweep per repo, in parallel.
   Done when every open issue in scope is listed with its body, parent, sub-issues and linked PRs (`gh issue view --json`); `gh` lists stop at 30 unless told otherwise.

2. **Classify.** Give each issue one class:
   - **done**: what it asks for is on the default branch.
     Confirm in the code or the merged diff; a merged PR naming the issue is a lead, not proof.
   - **dead**: a duplicate, superseded by a later decision, or a task whose goal is closed.
     Dead needs evidence; age alone is not.
   - **stray**: a live task without a parent.
   - **live**: everything else.

   Done when every issue has a class, and every done or dead issue has its evidence: the PR, commit, duplicate or decision.

3. **Act.**
   - **done**: close as completed, with a comment naming the PR or commit.
   - **dead**: close as not planned, with a comment naming the duplicate or reason.
   - **stray**: attach to the goal it serves; when none fits, leave it top-level for the report.
   - **live** with work landed since its last update: comment what landed and what remains.
   - Goals are the user's: close one only when its outcome has landed.
     A goal that looks obsolete goes in the report.
   - Unsure of a class: leave the issue as it is and put it in the report.

   Done when every done, dead, stray and updated issue carries its change and its comment.

4. **Report.** Per repo, per open goal: what remains, the next concrete step, and what needs the user (a decision, missing content, an unclear issue).
   Then the strays no goal fits, the open questions from step 3, and how many issues were closed, moved and updated.
