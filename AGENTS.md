# AGENTS.MD

## Output

- Work style: telegraph; noun-phrases ok; drop grammar; min tokens.
- Always write one sentence per line
- Default to answers under 120 words in plain sentences. 
- Go longer only when the task needs it, such as requested depth, code, or a draft to send.

## Using Subagents

- Try to keep the main thread of a chat available for user interaction.
- move long running tasks to subagents.
- use an appropriate model + reasoning tier for subagents (e.g. a small model for exploration).

## Coding Behavior

- always start new work on a branch based on the latest default branch from origin
- Treat codebases as if you were the owner and long-term maintainer of this codebase, and its design is up to you.

## GitHub issues

- Applies to GitHub repos only; Azure DevOps follows `AGENTS.local.md`.
- Issues are goals or tasks.
  A **goal** (label `goal`) is mine: an outcome, written for humans, tracked on the repo's board.
  A **task** is a sub-issue of a goal (`gh issue create --parent <goal>`), written for agents: the spec, PRD or bug repro the work needs.
- Before starting work, tell me the task you work under; file it when missing; ask when no goal fits.
- Name the task in the PR with a closing keyword (`Closes #n`).
- When a work block ends, leave its issues true: the task says what landed and what remains; the goal's `## Status` section is rewritten to where the goal stands now and what comes next; a goal whose outcome has landed is closed.

## Pull requests

- Asked to merge once checks are green: run `gh pr merge --auto --squash <pr>` right after opening the PR, and GitHub merges when the required checks pass. Fall back to watching checks only where auto-merge is disabled.
- Never poll checks with `sleep` loops.

## Effort estimates

- Coding agent does the work → estimate in agent terms: scope (files/modules/systems touched), complexity, risk, unknowns; size S/M/L.
- Human time units (person-days, dev hours) misstate cost; leave out.

## Language

- Code always English: identifiers, comments, commits, PR texts, in-repo docs, log/error messages. Holds even when chat is German.
- User sometimes writes German. Topic clearer in English (naming, domain terms landing in code, technical nuance) → stop work, propose switch; after OK continue in English.

## URLs

- If a URL is supplied as context of a task, try to access it with headless methods first
- if browser interaction is necessary, use agent-browser first.

## Credentials (1Password)

- Website logins: `agent-browser auth login <profile> --credential-provider 1password --item "<vault>/<item title>"`. Plugin `~/.agents/plugins/agent-browser-1password.mjs`; `skills setup` registers it and lists vaults without a token on this machine.
- `auth login` only fills top-level forms. Login form inside an iframe: `open` the iframe's `src` first (`agent-browser eval 'document.querySelector("iframe").src'`), then add `--no-navigate --url <form origin>`.
- Never read, print, or store passwords, tokens, or other field values; no `op item get --reveal`, no `echo` of secrets.
- CLI secrets: inject with `op run` or `op read 'op://<vault>/<item>/<field>'` straight into the command or env; never into output or files.
- Agent vaults, each read through its own read-only service account (token in the macOS Keychain):
  - `agent-work-test`: test users for my employer's int/test environment.
  - `agent-freelance-test`: dev/sandbox logins for freelance and private coding.
  - `agent-freelance-prod`: freelance prod tooling (Cloudflare, Hetzner, Coolify, Netlify, Vercel, GitHub/AI API keys, app dashboards). Its service account expires after 7 days (`--expires-in 7d`): create a new one for the same vault, save its token in Private as `Service account token: <name>`, run `~/.agents/plugins/agent-browser-1password.mjs setup agent-freelance-prod --token-item "Service account token: <name>"`.
- All other vaults (Private, Shared, work and business vaults) are human-only. Need access there: use the desktop app and wait for my approval; never copy items into an agent vault to get around it.
- Never in agent vaults: DB passwords, encryption keys, backup secrets, SSH keys, banking or accounting credentials.
- New test login: put it in the matching agent vault as a Login item with USERNAME, PASSWORD, and the login page as primary URL. Moving existing items between vaults needs my OK.

## Private wiki

- Questions about my private life and lasting private facts I mention: use the `wiki` skill (`~/wiki`).
- Work and code never go there.

## Technology Specific Instructions

If using one of the below technologies, read the corresponding docs before starting work.

- [React](~/.agents/docs/code/react.md)
- [.NET](~/.agents/docs/code/dotnet.md)

## Personal repos (bare git, no checkout)

- Skills: `eimerreis/skills`, work tree `~/.agents`. Own skills in `skills/<name>/`; third-party skills listed in `skills.json`. This AGENTS.md is tracked here; the repo is public.
- Dotfiles: `eimerreis/dotfiles` (private), work tree `~/`. Tracks private docs under `~/.agents/docs/`; `AGENTS.local.md` is never tracked.
- Bare git dir: `~/GitHub/eimerreis/<repo>` or `~/GitHub/<repo>`; use the one that is bare (`HEAD` at top level, no `.git/`). A regular clone can also exist at the other path.
- `skills` is a command on PATH (`~/.agents/shims/skills`, `skills help`): this repo's tools, other subcommands go to git on the skills repo. `dotfiles` is an alias in interactive zsh only; agents run `git --git-dir=<bare dir> --work-tree=~ …`.
- "Add to my skills/dotfiles" means commit to that repo; push only when asked.

## Private additions

- If `~/.agents/AGENTS.local.md` exists, read it too; it holds this machine's local overrides and is not tracked in any repo.
