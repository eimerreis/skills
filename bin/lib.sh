# Shared by bin/sync, bin/install, bin/purge (sourced). Bash 3.2 compatible.

AGENTS_DIR="$HOME/.agents"
# Bare repo: env override, else the git dir a hook runs in, else the known layouts
# (~/GitHub/eimerreis/<repo> new, ~/GitHub/<repo> old; same as the `skills` command)
if [[ -z "${SKILLS_GIT_DIR:-}" ]]; then
  if [[ -n "${GIT_DIR:-}" ]]; then
    SKILLS_GIT_DIR="$GIT_DIR"
  else
    for d in "$HOME/GitHub/eimerreis/skills" "$HOME/GitHub/skills"; do
      [[ -d "$d" ]] && { SKILLS_GIT_DIR="$d"; break; }
    done
  fi
fi
[[ -n "${SKILLS_GIT_DIR:-}" ]] || { echo "skills: repo not found (set SKILLS_GIT_DIR)" >&2; exit 1; }
SKILLS_GIT_DIR=$(cd "$SKILLS_GIT_DIR" && pwd)
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
MANIFEST="$AGENTS_DIR/skills.json"
# Optional, not tracked here (public repo): private sources such as work repos, same shape as
# skills.json. Its skills are installed and kept like declared ones; `install` never writes it.
LOCAL_MANIFEST="$AGENTS_DIR/skills.local.json"
LOCK="$AGENTS_DIR/.skill-lock.json"
cd "$AGENTS_DIR"
sk() { git --git-dir="$SKILLS_GIT_DIR" --work-tree="$AGENTS_DIR" "$@"; }
say() { echo "skills: $*"; }
# Uncommitted skills.json edits (tried-out skills) must not block `skills pull`
[[ "$(sk config --get merge.autostash 2>/dev/null)" == true ]] || sk config merge.autostash true

need_tools() {
  command -v jq >/dev/null || { say "jq missing" >&2; return 1; }
  if ! command -v npx >/dev/null && [[ -s "$HOME/.nvm/nvm.sh" ]]; then
    . "$HOME/.nvm/nvm.sh" >/dev/null
  fi
  command -v npx >/dev/null || { say "npx missing" >&2; return 1; }
}

# Skill names npx installed globally (machine-local lock)
locked() { [[ -f "$LOCK" ]] && jq -r '.skills // {} | keys[]' "$LOCK" || true; }
# Installed from a local path (work in progress, e.g. a checkout of a skills repo)
local_installs() {
  [[ -f "$LOCK" ]] && jq -r '.skills // {} | to_entries[]
    | select((.value.source // "") | test("^(/|~|\\.)")) | .key' "$LOCK" || true
}
# Own skills: tracked under skills/ in this repo
own_skills() { sk ls-files -- skills | cut -d/ -f2 | sort -u; }
# Declared skill names of a manifest JSON on stdin
declared() { jq -r '.skills // {} | to_entries[] | .value[]' | sort -u; }
# skills.json with the sources (and URL skills) of skills.local.json added
merged_manifest() {
  if [[ -f "$LOCAL_MANIFEST" ]]; then
    jq -s '.[0] + {skills: ((.[0].skills // {}) + (.[1].skills // {})), urls: ((.[0].urls // {}) + (.[1].urls // {}))}' "$MANIFEST" "$LOCAL_MANIFEST"
  else
    cat "$MANIFEST"
  fi
}
# Skills without a source kept on purpose: the "keep" list of skills.local.json
kept_skills() { if [[ -f "$LOCAL_MANIFEST" ]]; then jq -r '.keep // [] | .[]' "$LOCAL_MANIFEST"; fi; }
# Skill names declared in skills.local.json (empty without it)
local_declared() { if [[ -f "$LOCAL_MANIFEST" ]]; then declared <"$LOCAL_MANIFEST"; fi; }
# Agents from skills.json as `-a a b c` (sets agent_args)
load_agent_args() {
  local agents
  read -ra agents <<<"$(jq -r '(.agents // []) | join(" ")' "$MANIFEST")"
  agent_args=()
  [[ ${#agents[@]} -gt 0 ]] && agent_args=(-a "${agents[@]}")
  return 0
}

# Installed skills as reported by `npx skills ls -g --json` (JSON array)
installed_json() { npx -y skills ls -g --json </dev/null 2>/dev/null || echo '[]'; }

# Every skill on this machine or declared for it, one TSV line each: name, state, source.
# States, repo-backed first:
#   own          tracked in this repo under skills/
#   declared     in the committed skills.json
#   private      in skills.local.json (tracked in eimerreis/dotfiles)
#   trial        only in the uncommitted skills.json (`skills install`)
#   kept         on the "keep" list of skills.local.json: no source, kept on purpose
#   local-path   npx-installed from a local path (work in progress)
#   npx          npx-installed, not declared anywhere (next sync removes it)
#   unmanaged    on disk, unknown to npx skills and the repo
#   not-a-skill  entry in skills/ without SKILL.md
#   missing      declared, not installed (`skills sync` installs it)
# Pass the output of installed_json as $1 to avoid a second npx call.
skill_states() {
  local ls_json=${1:-$(installed_json)} entries n
  entries=$(for n in "$AGENTS_DIR"/skills/*; do
    [[ -e "$n" && ! -f "$n/SKILL.md" ]] && basename "$n"
  done)
  jq -r -n \
    --argjson ls "$ls_json" \
    --argjson committed "$(sk show HEAD:skills.json 2>/dev/null || echo '{}')" \
    --argjson working "$(cat "$MANIFEST" 2>/dev/null || echo '{}')" \
    --argjson private "$(cat "$LOCAL_MANIFEST" 2>/dev/null || echo '{}')" \
    --argjson lock "$(cat "$LOCK" 2>/dev/null || echo '{}')" \
    --arg own "$(own_skills)" \
    --arg keep "$(kept_skills)" \
    --arg entries "$entries" \
    --arg excludes "$(sk config --get-all skills.excludeSource 2>/dev/null || true)" '
    def lines: split("\n") | map(select(length > 0));
    def sources(m): [(m.skills // {} | to_entries[] | .key as $k | .value[] | {key: ., value: $k}),
      (m.urls // {} | to_entries[] | {key: .key, value: (.value.url // "url")})] | from_entries;
    def excluded($src): [$excludes | lines[] | select(. as $p | $src | contains($p))] | length > 0;
    ["own","declared","private","trial","kept","local-path","npx","unmanaged","not-a-skill","missing"] as $order
    | sources($committed) as $c | sources($private) as $p | sources($working) as $w
    | ($lock.skills // {}) as $l
    | ($own | lines) as $own
    | ($ls | map({key: .name, value: .}) | from_entries) as $inst
    | ([$ls[].name] + ($entries | lines) + [[$c, $p, $w][] | keys[]]) | unique[]
    | . as $n | $inst[$n] as $i | ($entries | lines | index($n)) as $junk
    | (if $i == null and $junk == null then
         (($c[$n] // $p[$n] // $w[$n]) as $s | if excluded($s) then empty else ["missing", $s] end)
       elif ($own | index($n)) then ["own", "skills/\($n)"]
       elif $c[$n] then ["declared", $c[$n]]
       elif $p[$n] then ["private", $p[$n]]
       elif $w[$n] then ["trial", $w[$n]]
       elif ($keep | lines | index($n)) then ["kept", ($l[$n].source // "-")]
       elif $junk != null then ["not-a-skill", "-"]
       elif ($l[$n].source // "" | test("^(/|~|\\.)")) then ["local-path", $l[$n].source]
       elif $l[$n] then ["npx", $l[$n].source]
       else ["unmanaged", ($i.source // "-")] end) as [$state, $src]
    | [($order | index($state)), $n, $state, $src] | @tsv' |
    sort -t $'\t' -k1,1n -k2,2 | cut -f2-
}

# Skill names from args, comma and/or space separated, one per line
split_names() { printf '%s\n' "$@" | tr ', ' '\n\n' | sed '/^$/d' | awk '!seen[$0]++'; }

# Interactive multi-select on the terminal (/dev/tty, so it works while stdin is a pipe).
#   pick_many <title> <item>...   all items start selected
# Keys: ↑/↓ or k/j move, space toggles, a selects all/none, enter confirms, q or esc cancels.
# Sets the global array PICKED to the chosen indexes; returns 1 when cancelled.
pick_many() {
  local title=$1; shift
  local n=$# i key rest cur=0 top=0 rows=24 cols=80 drawn=0 saved count
  local -a items sel
  items=("$@")
  for ((i = 0; i < n; i++)); do sel[i]=1; done
  read -r rows cols < <(stty size </dev/tty 2>/dev/null || echo 24 80)
  rows=$((${rows:-24} - 3)) cols=$((${cols:-80} - 7))
  ((rows > n)) && rows=$n
  ((rows < 1)) && rows=1
  saved=$(stty -g </dev/tty)
  _pick_restore() {
    ((drawn > 0)) && printf '\033[%dA\r\033[J' "$drawn" >/dev/tty
    printf '\033[?25h' >/dev/tty
    stty "$saved" </dev/tty
  }
  trap '_pick_restore; trap - INT TERM; exit 130' INT TERM
  stty -echo -icanon </dev/tty
  printf '\033[?25l' >/dev/tty
  while :; do
    count=0
    for ((i = 0; i < n; i++)); do ((sel[i])) && count=$((count + 1)); done
    {
      ((drawn > 0)) && printf '\033[%dA' "$drawn"
      printf '\r\033[J\033[1m%s: %d of %d selected\033[0m  ↑↓ move · space toggle · a all/none · enter confirm · q cancel\n' \
        "$title" "$count" "$n"
      for ((i = top; i < top + rows; i++)); do
        local mark='[ ]' line
        ((sel[i])) && mark='[x]'
        line="$mark ${items[i]}"
        line=${line:0:cols}
        if ((i == cur)); then printf '\033[7m> %s\033[0m\n' "$line"; else printf '  %s\n' "$line"; fi
      done
      drawn=$((rows + 1))
      if ((n > rows)); then
        printf '  \033[2m%d–%d of %d\033[0m\n' $((top + 1)) $((top + rows)) "$n"
        drawn=$((drawn + 1))
      fi
    } >/dev/tty
    IFS= read -rsn1 key </dev/tty || key=q
    case "$key" in
      $'\e')
        IFS= read -rsn2 -t 1 rest </dev/tty || rest=
        case "$rest" in
          '[A' | OA) ((cur > 0)) && cur=$((cur - 1)) ;;
          '[B' | OB) ((cur < n - 1)) && cur=$((cur + 1)) ;;
          '') key=q ;;
        esac ;;
      k) ((cur > 0)) && cur=$((cur - 1)) ;;
      j) ((cur < n - 1)) && cur=$((cur + 1)) ;;
      ' ') sel[cur]=$((1 - sel[cur])) ;;
      a)
        local v=1
        ((count == n)) && v=0
        for ((i = 0; i < n; i++)); do sel[i]=$v; done ;;
      '') break ;;
    esac
    [[ "$key" == q ]] && { _pick_restore; trap - INT TERM; return 1; }
    ((cur < top)) && top=$cur
    ((cur >= top + rows)) && top=$((cur - rows + 1))
  done
  _pick_restore
  trap - INT TERM
  PICKED=()
  for ((i = 0; i < n; i++)); do ((sel[i])) && PICKED+=("$i"); done
  return 0
}

# Print the calling script's header comment (lines after the shebang) as its help text
script_help() { sed -n '2,/^[^#]/{/^#/!q;s/^# \{0,1\}//;p;}' "$0"; }

# One-line description from a skill's SKILL.md frontmatter (plain, quoted, or folded block)
skill_description() {
  [[ -f "$1/SKILL.md" ]] || return 0
  awk '
    NR == 1 { if ($0 != "---") exit; next }
    /^---[[:space:]]*$/ { exit }
    block { if ($0 ~ /^[[:space:]]/) { sub(/^[[:space:]]+/, ""); d = d (d == "" ? "" : " ") $0; next } block = 0 }
    /^description:/ {
      v = $0; sub(/^description:[[:space:]]*/, "", v)
      if (v == "" || v ~ /^[>|][-+]?[[:space:]]*$/) { block = 1; d = "" } else d = v
    }
    END { gsub(/^["\047]|["\047]$/, "", d); print d }' "$1/SKILL.md"
}

# Bare dotfiles repo (tracks skills.local.json); empty when absent
dotfiles_git_dir() {
  local d
  for d in "$HOME/GitHub/eimerreis/dotfiles" "$HOME/GitHub/dotfiles"; do
    [[ -f "$d/HEAD" ]] && { echo "$d"; return; }
  done
}

# States per filter word of `skills list`: a state, or a group
LOCAL_STATES="local-path npx unmanaged not-a-skill"
REPO_STATES="own declared private trial kept"
INSTALLED_STATES="$REPO_STATES $LOCAL_STATES"

# Print skill_states output as a table; with $2 = 1 add a description column (cut to the
# terminal width on a terminal)
print_states() {
  local states=$1 long=${2:-0} width=5 srcw=6 cols n state src shown line
  [[ -n "$states" ]] || return 0
  while IFS=$'\t' read -r n _ src; do
    ((${#n} > width)) && width=${#n}
    ((${#src} > srcw)) && srcw=${#src}
  done <<<"$states"
  ((srcw > 36)) && srcw=36
  # Cut to the terminal width only when printing to one
  cols=0
  [[ -t 1 ]] && cols=$({ stty size </dev/tty; } 2>/dev/null | cut -d' ' -f2)
  printf '%-*s  %-11s %s\n' "$width" SKILL STATE SOURCE | sed 's/ *$//'
  while IFS=$'\t' read -r n state src; do
    shown=$src
    [[ ${#shown} -gt $srcw ]] && shown="..${shown: -$((srcw - 2))}"
    if [[ $long == 1 ]]; then
      line=$(printf '%-*s  %-11s %-*s  %s' "$width" "$n" "$state" "$srcw" "$shown" \
        "$(skill_description "$AGENTS_DIR/skills/$n")")
      ((${cols:-0} > 0)) && line=${line:0:cols}
      printf '%s\n' "$line"
    else
      printf '%-*s  %-11s %s\n' "$width" "$n" "$state" "$shown"
    fi
  done <<<"$states"
}
