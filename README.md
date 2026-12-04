# Personal agent config

Shared agent instructions (`AGENTS.md`), docs, and personal skills, managed as a bare Git repository with `~/.agents` as work tree.

```
~/.agents/
  AGENTS.md          # global instructions for all harnesses
  docs/              # docs referenced from AGENTS.md
  skills/<name>/     # personal skills

  # not tracked here (public repo); tracked in the private eimerreis/dotfiles
  AGENTS.local.md    # private additions, read via AGENTS.md
  skills.local.json  # private skill sources, same shape as skills.json
```

## Setup

```zsh
git clone --bare git@github.com:eimerreis/skills.git "$HOME/GitHub/eimerreis/skills"
git --git-dir="$HOME/GitHub/eimerreis/skills" --work-tree="$HOME/.agents" checkout
~/.agents/bin/setup   # repo config (hooks, autostash, untracked files hidden), then sync
```

Put `skills` on PATH once in the shell config:

```zsh
export PATH="$HOME/.agents/shims:$PATH"
```

`~/.agents/shims` holds only the `skills` command (`bin/skills`), so the other scripts in
`bin/` (e.g. `install`) never shadow system commands. It runs this repo's commands
(`skills help`) and passes everything else to Git on this repo (`skills pull`,
`skills git status`). It also works in scripts and for agents, not just interactive shells.
New commands need no change outside this repo.

## Skills

- **Own skills**: tracked here under `skills/<name>/`; arrive with `skills pull`.
- **Validation**: CI (`.github/workflows/skill-validator.yml`) runs `skill-validator check --strict` on `skills/`; any warning fails. Locally: `skill-validator check --strict skills/<name>` (release binary from agent-ecosystem/skill-validator).
- **Third-party skills**: declared in `skills.json` (hand-maintained):
  `{ "agents": [...], "skills": { "<npx skills source>": ["<skill>", ...] } }`.
  To add or drop one, edit `skills.json`, commit, push, then `skills sync` (or
  `skills pull` on other machines). Don't use `npx skills add/remove -g` directly; sync
  would undo it.
- **Try out**: `skills install <source> [skill ...]` installs via `npx skills add -g` and
  declares it in `skills.json` without committing (sync keeps it on this machine).
  Keep it: `skills commit -m "..." skills.json && skills push`. Drop it: `skills purge`
  removes every skill the committed `skills.json` doesn't declare, plus its uncommitted
  entries (`--dry-run` lists them). Own skills and local-path installs stay.
  `merge.autostash` keeps `skills pull` working with an edited `skills.json`.
- **Overview**: `skills status` (`bin/status`) prints a table of every skill with its state
  (`own`, `declared`, `private`, `trial`, `kept`, `local-path`, `npx`, `unmanaged`, `not-a-skill`,
  `missing`) and source, lists the local-only ones (not in this repo or a manifest), then the
  repo's `git status -sb`. Plain git status: `skills git status`.
- **List**: `skills list [--long] [--names] [<state>|repo|local|all]` lists installed skills
  with state and source plus a count per state; `--long` adds descriptions, `--names` prints
  bare names for pipes (`skills list npx --names | skills cleanup`).
- **Cleanup**: `skills cleanup [--dry-run] a,b,c` removes local-only skills from disk via
  `npx skills remove -g`. Refuses own and declared skills; nothing happens unless every name
  qualifies. Also reads names from stdin, skips tracked ones and lets you pick in a terminal
  list (↑/↓ move, space toggles, a all/none, enter removes, q cancels):
  `skills usage --list-unused | skills cleanup` (`--yes` removes all without the picker).
- **Remove**: `skills remove [--dry-run] a,b,c` removes tracked skills: own ones get their
  deletion staged, skills.json / skills.local.json entries are dropped and the skill
  uninstalled. Nothing is committed. Refuses local-only skills.
- **Interactive selection**: `skills sync --interactive` (`-i`) lists every skill (own,
  declared, private, local) with state, source and description, all checked. Uncheck to
  remove; after a summary and confirmation the selection becomes the truth: kept npx skills
  are declared (GitHub sources in skills.json, others in skills.local.json), kept skills
  without a source go on the `keep` list of skills.local.json (state `kept`; sync, purge and
  status leave them alone), unchecked ones go through `skills remove` / `skills cleanup`.
  skills.json and own-skill deletions are committed here, skills.local.json in dotfiles;
  nothing is pushed. Then it syncs as usual.
- **Sync**: `skills sync` (`~/.agents/bin/sync`) installs declared skills that are missing (`npx skills add -g`
  for the declared agents) and removes npx-installed skills that are not declared.
  Directories that are neither own, declared nor npx-installed are only reported.
  `--pull` fast-forwards this repo first, `--update` also updates installed skills.
  Runs after every `skills pull` (`.githooks/post-merge`).
- **Claude Code** reads only `~/.claude/skills`: sync links every skill there
  (`~/.claude/skills/<name>` → `~/.agents/skills/<name>`) and drops stale links.
  Codex and OpenCode read `~/.agents/skills` directly.
- `.skill-lock.json` is machine-local state of `npx skills` (not tracked).
- **Per-machine opt-out**: `skills config --add skills.excludeSource <substring>` skips
  sources matching it (not installed, removed if present), e.g. a work org on a private
  Mac (`install-mac.sh --private` sets that). `--unset-all skills.excludeSource` undoes it.
- The first sync on a machine never removes anything; it lists what the next run would remove.
- **Licensed skills from a URL**: `"urls": { "<skill>": { "url": "...", "headers": { ... } } }` in
  `skills.json` (e.g. React Bits Pro). Sync downloads `skills/<skill>/SKILL.md` when it is missing
  (`--update` refreshes it). Header values only name environment variables (`${REACTBITS_LICENSE_KEY}`);
  keep the secret in a password manager and export it for that run, e.g.
  `REACTBITS_LICENSE_KEY=… skills sync`. Without it the skill is skipped; the content is never committed.
- **Private sources**: `skills.local.json` (same `skills` shape, not tracked here) adds sources
  that must stay out of this public repo, e.g. work repos. `sync` installs and keeps them,
  `purge` keeps them, `install` never writes there.

## Harness wiring (tracked in eimerreis/dotfiles)

| Harness  | File                           | Points to                     |
| -------- | ------------------------------ | ----------------------------- |
| Claude   | `~/.claude/CLAUDE.md`          | `@~/.agents/AGENTS.md` import |
| Codex    | `~/.codex/AGENTS.md`           | symlink → `~/.agents/AGENTS.md` |
| OpenCode | `~/.config/opencode/AGENTS.md` | symlink → `~/.agents/AGENTS.md` |

## Usage audits

`skills usage` (`~/.agents/bin/audit-skill-usage`) deterministically counts sessions with observed
skill loads across local Codex, Claude, OpenCode, and T3 histories. Results are cached in
`~/.cache/skill-usage`, so repeat runs only read new history (`--refresh` rebuilds,
`--no-cache` bypasses). TypeScript on
Bun 1.3+; no runtime dependencies or AI calls. Supports date filters, wrapper groups, and JSON
snapshots; `skills usage` forwards all audit flags.
Only installed skills are listed by default, including those with zero recorded
usage. Use `skills usage --top 10` for the most used, `--last 10` for the least
used, `--include-uninstalled` to include removed skills, or `--list-unused` for
unused skill names one per line (`--format names` works with any filter). Terminal output is a
bordered table; `--format json` retains machine-readable reports.
See [audit instructions](docs/skill-usage-audits.md).

## agent-browser 1Password plugin

`plugins/agent-browser-1password.mjs` is an [agent-browser](https://agent-browser.dev/plugins) credential
plugin. It fills logins from 1Password agent vaults through read-only service accounts, one token per
vault, and never falls back to the desktop app, so human vaults stay unreachable. Node 22, no dependencies.

```zsh
plugins/agent-browser-1password.mjs setup agent-work-test   # token from Private → macOS Keychain
agent-browser auth login int --credential-provider 1password --item "agent-work-test/<item>" --url https://login.example
```

`skills setup` registers it in `~/.agent-browser/config.json` when agent-browser is installed and lists
which agent vaults have a token on this machine. Tokens stay a manual, per-machine step (`setup <vault>`),
so each machine only holds the vaults it needs. The vault → service account map and token lookup are
documented in the file header.

## Use

Only explicitly added paths are tracked; skills installed via `npx skills` stay untracked:

```zsh
skills add skills/lean-grill
skills commit -m "Add lean-grill skill"
skills push
```
