---
name: goal-board
description: Set up a GitHub kanban board that tracks a repo's goals.
disable-model-invocation: true
---

# Goal board

Give a GitHub repo a Projects board whose cards are its goals (AGENTS.md › GitHub issues), so the user sees where each goal stands.
Tasks stay off the board; they show as each goal's sub-issue progress.
Inside a repo: that repo; otherwise the repos the user names.

## Steps

1. **Access.** `gh project list --owner @me` must succeed.
   On a missing scope, have the user run `gh auth refresh -s project`; it is interactive.

2. **Board.** Per repo:
   - `gh label create goal --color 0E8A16 --description "Outcome tracked on the board" --force`
   - `gh project create --owner @me --title "<repo> goals"`, then `gh project link <number> --owner <login> --repo <owner/repo>` (`link` rejects `@me`).

   Done when the label exists and the board is linked to the repo.

3. **UI settings.** The API cannot set these; do them with agent-browser, or hand the user the board URL with this list and wait for their go:
   - Workflows: disable **Auto-add sub-issues to project** (on by default; it floods the board with tasks, closed ones too).
   - Workflows: enable **Auto-add to project** for the repo with filter `is:issue label:goal`; keep **Item closed → Done** on.
   - Default view: Board layout, columns by Status, field **Sub-issues progress** shown.

   Done when the sub-issue workflow is off and a newly labelled goal lands on the board by itself.

4. **Backfill.** List the repo's open top-level issues and label the outcomes `goal`; auto-add only fires on later changes, so add these with `gh project item-add`.
   Ask the user about any issue that could be either.
   Done when every open goal, and nothing else, is on the board.

5. **Report.** Board URL per repo, and the issues left unlabelled for the user to decide.
