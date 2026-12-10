---
name: wiki
description: The owner's private-life wiki at ~/wiki, a git repo of Markdown pages the agent maintains. Use when the owner asks about their private life (people, family, friends, relationships, places, events, trips, health, finances, home, hobbies, goals, plans), shares a lasting fact about it, gives a source or URL to file, or asks to process the inbox or lint the wiki. Not for employer work, client projects or coding.
---

# Wiki

The owner keeps a wiki about their private life in `~/wiki` (override: `$WIKI_DIR`).
The agent answers private questions from it and keeps it current, following the LLM wiki pattern (https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f).

## Before anything

1. If `~/wiki` is missing, say so and stop; it is not cloned on every machine on purpose (e.g. work laptops).
2. `git -C ~/wiki pull --rebase --autostash`.
3. Read `~/wiki/AGENTS.md`: the schema with scope, page format and the operations Frage, Erfassen, Einarbeiten, Inbox and Prüfen. The wiki is written in German.
   Follow it; it overrides this file.

## When to act

- Private question → Frage: answer from the wiki with links to its pages; say when it has no answer.
- The owner mentions a lasting private fact in any session (a new address, a friend's birthday, a diagnosis, a decision) → Erfassen: file it, then mention in one line what was filed.
- A source, URL or "inbox" → Einarbeiten or Inbox.
- Private facts belong in the wiki, not in the agent's own memory.
- Work, clients and code never go into the wiki.

## After writing

Update `index.md` and `log.md`, commit and push, as the schema says.
Edits made from another working directory still go through `git -C ~/wiki`.
