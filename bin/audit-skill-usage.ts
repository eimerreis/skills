import { Database } from "bun:sqlite";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { createInterface } from "node:readline";
import { installedSkills } from "./installed-skills.ts";

const PROVIDERS = ["codex", "claude", "opencode", "t3"];
type RecordValue = Record<string, unknown>;
type Observation = {
  provider: string;
  session: string;
  skill: string;
  time: string;
  kind: string;
  source: string;
  event: string;
};
type Source = { status: "available" | "missing" | "partial"; records: number };
type Counts = { sessions: number; providers: Record<string, number> };
type Options = {
  home: string;
  sources: string[];
  since: string | null;
  until: string | null;
  excludeCwds: string[];
  groups: Map<string, Set<string>>;
  format: "table" | "json" | "names";
  evidence: boolean;
  output?: string;
  verbose: boolean;
  includeUninstalled: boolean;
  skillsDirs: string[];
  top: number | null;
  last: number | null;
  unused: boolean;
  cache: "use" | "refresh" | "off";
};
function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function record(value: unknown): RecordValue {
  return isRecord(value) ? value : {};
}
function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function key(...parts: string[]): string {
  return JSON.stringify(parts);
}
function rows(db: Database, sql: string): IterableIterator<RecordValue> {
  return db.query<RecordValue, []>(sql).iterate();
}
function providerName(value: unknown): string {
  return value === "codex_latest"
    ? "codex"
    : value === "claudeAgent"
      ? "claude"
      : text(value);
}
function skillName(value: string): string | undefined {
  let name = value
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\/+$/, "");
  if (basename(name).toLowerCase() === "skill.md")
    name = basename(dirname(name));
  else if (name.includes("/")) name = basename(name);
  name = name.split(":").at(-1) ?? "";
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) && name !== "."
    ? name
    : undefined;
}
function canonical(path: string): string {
  const absolute = resolve(
    path.startsWith("~/") ? join(homedir(), path.slice(2)) : path,
  );
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  return parent === absolute
    ? absolute
    : join(canonical(parent), basename(absolute));
}
function expandedSkills(value: unknown): Set<string> {
  const result = new Set<string>();
  for (const match of text(value).matchAll(
    /Base directory for this skill:\s*([^\s<>]+)/g,
  )) {
    const name = skillName(match[1]);
    if (name) result.add(name);
  }
  return result;
}

// Recognize literal reads without evaluating shell syntax or executing commands.
function shellTokens(command: string): string[] | undefined {
  const tokens: string[] = [];
  let word = "",
    quote = "",
    active = false;
  const emit = () => {
    if (active) tokens.push(word);
    word = "";
    active = false;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    if (quote) {
      if (char === quote) quote = "";
      else if (
        char === "\\" &&
        quote === '"' &&
        ['"', "\\", "$", "`"].includes(command[i + 1])
      )
        word += command[++i];
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      active = true;
    } else if (char === "\\") {
      if (i + 1 === command.length) return undefined;
      word += command[++i];
      active = true;
    } else if (char === "#") {
      while (i + 1 < command.length && command[i + 1] !== "\n") i++;
    } else if (" \t\r".includes(char)) emit();
    else if (";&|<>\n".includes(char)) {
      emit();
      let punctuation = char;
      while (char !== "\n" && command[i + 1] === char)
        punctuation += command[++i];
      tokens.push(punctuation);
    } else {
      word += char;
      active = true;
    }
  }
  if (quote) return undefined;
  emit();
  return tokens;
}
function shellSkills(value: unknown, cwd?: string, depth = 0): Set<string> {
  const command = text(value),
    found = new Set<string>();
  if (!command.toLowerCase().includes("skill.md") || depth > 16) return found;
  const tokens = shellTokens(command.split("<<", 1)[0]);
  if (!tokens) return found;
  let directory = cwd,
    words: string[] = [];
  const consume = () => {
    while (
      words.length &&
      (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) ||
        ["env", "command"].includes(words[0]))
    )
      words.shift();
    if (!words.length) return;
    const program = basename(words[0]);
    if (
      ["sh", "bash", "zsh"].includes(program) &&
      words.length >= 3 &&
      words[1].includes("c")
    ) {
      for (const name of shellSkills(words[2], directory, depth + 1))
        found.add(name);
    } else if (program === "cd" && words.length === 2) {
      const target = words[1].startsWith("~/")
        ? join(homedir(), words[1].slice(2))
        : words[1];
      directory =
        isAbsolute(target) || !directory ? target : resolve(directory, target);
    } else if (
      ["cat", "head", "tail", "bat", "less", "more"].includes(program) ||
      (program === "sed" && words.includes("-n"))
    ) {
      for (let path of words.slice(1)) {
        if ([">", ">>", "<", "2>"].includes(path)) break;
        if (path.includes("$") || basename(path).toLowerCase() !== "skill.md")
          continue;
        if (!isAbsolute(path) && directory) path = resolve(directory, path);
        const name = skillName(path);
        if (name) found.add(name);
      }
    }
  };
  for (const token of [...tokens, ";"]) {
    if ([";", "&&", "||", "|", "&", "\n"].includes(token)) {
      consume();
      words = [];
    } else words.push(token);
  }
  return found;
}
function toolSkills(name: string, input: unknown, cwd?: string): Set<string> {
  const short = name.split(".").at(-1)?.toLowerCase() ?? "";
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      /* May be functions.exec JavaScript. */
    }
  }
  const args = record(input);
  if (["skill", "use_skill"].includes(short)) {
    const name = skillName(text(args.skill || args.name));
    return new Set(name ? [name] : []);
  }
  cwd = text(args.workdir || args.cwd) || cwd;
  if (["read", "read_file", "read_text_file", "view"].includes(short)) {
    let path = text(args.filePath || args.file_path || args.path);
    if (basename(path).toLowerCase() === "skill.md") {
      if (!isAbsolute(path) && cwd) path = resolve(cwd, path);
      const name = skillName(path);
      return new Set(name ? [name] : []);
    }
  }
  if (
    [
      "bash",
      "shell",
      "exec_command",
      "run_command",
      "command_execution",
    ].includes(short)
  )
    return shellSkills(args.cmd || args.command, cwd);
  const found = new Set<string>();
  if (["exec", "js"].includes(short) && typeof input === "string") {
    const pattern =
      /(?:\b(?:cmd|command)|"(?:cmd|command)")\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g;
    for (const match of input.matchAll(pattern)) {
      const quoted = match[1];
      let command: unknown;
      try {
        command = quoted.startsWith('"')
          ? JSON.parse(quoted)
          : quoted.slice(1, -1).replaceAll("\\'", "'").replaceAll("\\n", "\n");
      } catch {
        continue;
      }
      for (const name of shellSkills(command, cwd)) found.add(name);
    }
  }
  return found;
}
function failedResult(value: unknown): boolean {
  if (typeof value === "string") {
    try {
      return failedResult(JSON.parse(value));
    } catch {
      const match = value
        .slice(0, 1000)
        .match(/(?:Process exited with code|Exit code:)\s*(\d+)/);
      return !!match && match[1] !== "0";
    }
  }
  if (Array.isArray(value))
    return value.some((part) => failedResult(record(part).text));
  const result = record(value);
  return !!(result.isError || result.is_error || result.exit_code);
}

type Report = {
  schema_version: number;
  metric: string;
  filters: {
    since: string | null;
    until: string | null;
    include_uninstalled: boolean;
    top: number | null;
    last: number | null;
    unused: boolean;
  };
  installed_skills: string[];
  matching_skills: number;
  observed_utc_range: string[];
  sessions_scanned: number;
  sessions_with_loads: number;
  skill_session_pairs: number;
  skills: (Counts & { skill: string })[];
  groups: (Counts & { group: string; members: string[] })[];
  sources: Record<string, Source>;
  errors: string[];
  evidence?: Observation[];
};
// Cache of scan results, one unit per history input (a JSONL file or a database), stored under
// <home>/.cache/skill-usage. Units hold raw, filter-independent evidence; --since, --until and
// --exclude-cwd apply when reporting. A JSONL file or the Codex database is reused while its
// size and mtime are unchanged. OpenCode and T3 databases are read incrementally: by rowid plus
// rows that were still running (OpenCode's small session_message table by time_updated).
// Deleted database rows keep their evidence until --refresh.
const CACHE_VERSION = 1;
// Rows updated shortly before the newest one seen are read again: writers may commit late
const OPENCODE_OVERLAP_MS = 60_000;
const T3_FINAL = new Set(["completed", "failed", "interrupted", "cancelled"]);
type Unit = {
  fingerprint: string; // "" = not cacheable (failed scan)
  marks: Record<string, string | number>;
  sessions: Map<string, Set<string>>; // session key -> cwds seen
  observations: Map<string, Observation>;
  tools: Map<string, Set<string>>; // key(provider, event) -> session ids
  records: number;
  rowKeys: Set<string>; // incremental sources count distinct rows, not reads
  errors: Set<string>;
  partial: boolean;
};
type StoredUnit = {
  fingerprint: string;
  marks: Record<string, string | number>;
  sessions: [string, string[]][];
  observations: Observation[];
  tools: [string, string[]][];
  records: number;
  rowKeys: string[];
  errors: string[];
  partial: boolean;
};
function newUnit(fingerprint = ""): Unit {
  return {
    fingerprint,
    marks: {},
    sessions: new Map(),
    observations: new Map(),
    tools: new Map(),
    records: 0,
    rowKeys: new Set(),
    errors: new Set(),
    partial: false,
  };
}
function storeUnit(unit: Unit): StoredUnit {
  return {
    fingerprint: unit.fingerprint,
    marks: unit.marks,
    sessions: [...unit.sessions].map(([k, v]) => [k, [...v]]),
    observations: [...unit.observations.values()],
    tools: [...unit.tools].map(([k, v]) => [k, [...v]]),
    records: unit.records,
    rowKeys: [...unit.rowKeys],
    errors: [...unit.errors],
    partial: unit.partial,
  };
}
function loadUnit(stored: StoredUnit): Unit {
  return {
    fingerprint: stored.fingerprint,
    marks: stored.marks,
    sessions: new Map(stored.sessions.map(([k, v]) => [k, new Set(v)])),
    observations: new Map(
      stored.observations.map((o) => [observationKey(o), o]),
    ),
    tools: new Map(stored.tools.map(([k, v]) => [k, new Set(v)])),
    records: stored.records,
    rowKeys: new Set(stored.rowKeys),
    errors: new Set(stored.errors),
    partial: stored.partial,
  };
}
const OBSERVATION_FIELDS: (keyof Observation)[] = [
  "provider",
  "session",
  "skill",
  "time",
  "kind",
  "source",
  "event",
];
function observationKey(o: Observation): string {
  return key(...OBSERVATION_FIELDS.map((field) => o[field]));
}
// Content version of a file: changes when it is rewritten or appended to
function fileStamp(path: string): string {
  try {
    const s = statSync(path);
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}`;
  } catch {
    return "-";
  }
}
// Identity of a database file: stable while it is modified in place
function fileIdentity(path: string): string {
  try {
    const s = statSync(path);
    return `${s.dev}:${s.ino}:${s.birthtimeMs}`;
  } catch {
    return "-";
  }
}
function unitSource(id: string): string {
  return id.split("\0", 1)[0];
}
function columns(db: Database, table: string): Set<string> {
  return new Set(
    [...rows(db, `PRAGMA table_info(${table})`)].map((row) => text(row.name)),
  );
}

// Incremental reads of a table by rowid: rows added since the last run plus rows that were
// still in progress then. Starts over (resume = false) when the row at the stored high-water
// mark changed, e.g. after a rebuild or VACUUM. Marks are stored under `prefix`.
function rowWindow(
  db: Database,
  table: string,
  keyColumn: string,
  marks: Record<string, string | number>,
  prefix: string,
) {
  const keyAt = (rowid: number) =>
      text(
        db
          .query<RecordValue, [number]>(
            `SELECT ${keyColumn} AS id FROM ${table} WHERE rowid=?`,
          )
          .get(rowid)?.id,
      ),
    last = Number(marks[`${prefix}rowid`] ?? 0),
    top = Number(
      db.query<RecordValue, []>(`SELECT max(rowid) AS top FROM ${table}`).get()
        ?.top ?? 0,
    ),
    resume =
      last > 0 && last <= top && keyAt(last) === marks[`${prefix}rowidKey`],
    pending: string[] = resume
      ? JSON.parse(text(marks[`${prefix}pending`], "[]"))
      : [];
  return {
    resume,
    // [WHERE clause, parameters] per query
    batches: (resume
      ? [
          ["rowid > ? AND rowid <= ?", [last, top]],
          [
            `${keyColumn} IN (SELECT value FROM json_each(?))`,
            [JSON.stringify(pending)],
          ],
        ]
      : [["rowid <= ?", [top]]]) as [string, (string | number)[]][],
    commit(unfinished: string[]) {
      marks[`${prefix}rowid`] = top;
      marks[`${prefix}rowidKey`] = top ? keyAt(top) : "";
      marks[`${prefix}pending`] = JSON.stringify([...new Set(unfinished)]);
    },
  };
}

class Audit {
  private present: Record<string, boolean> = {};
  private units = new Map<string, Unit>();
  private previous = new Map<string, Unit>();
  private unit: Unit = newUnit();
  private errors = new Set<string>();
  private excludeCwds: Set<string>;
  private cachePath: string;
  constructor(private options: Options) {
    this.excludeCwds = new Set(options.excludeCwds.map(canonical));
    this.cachePath = join(options.home, ".cache/skill-usage/cache.json");
    if (options.cache === "use") this.load();
  }
  private load() {
    try {
      const body = JSON.parse(readFileSync(this.cachePath, "utf8"));
      if (body?.version !== CACHE_VERSION) return;
      for (const [id, stored] of Object.entries(
        body.units as Record<string, StoredUnit>,
      ))
        this.previous.set(id, loadUnit(stored));
    } catch {
      /* Missing or unreadable cache: scan everything. */
    }
  }
  save() {
    if (this.options.cache === "off") return;
    const units: Record<string, StoredUnit> = {};
    // Keep units of sources not scanned this run; drop vanished inputs of scanned ones
    for (const [id, unit] of this.previous)
      if (!(unitSource(id) in this.present)) units[id] = storeUnit(unit);
    for (const [id, unit] of this.units)
      if (unit.fingerprint) units[id] = storeUnit(unit);
    try {
      mkdirSync(dirname(this.cachePath), { recursive: true, mode: 0o700 });
      const temporary = `${this.cachePath}.${process.pid}.tmp`;
      writeFileSync(
        temporary,
        JSON.stringify({ version: CACHE_VERSION, units }),
        { mode: 0o600 },
      );
      renameSync(temporary, this.cachePath);
    } catch (error) {
      if (this.options.verbose)
        console.error(
          `Cache not written: ${error instanceof Error ? error.message : error}`,
        );
    }
  }
  // Reuse the cached unit when its input is unchanged
  private reuse(id: string, fingerprint: string): boolean {
    const cached = this.previous.get(id);
    if (!cached || cached.fingerprint !== fingerprint) return false;
    this.units.set(id, cached);
    return true;
  }
  private open(id: string, fingerprint: string, base?: Unit): Unit {
    const unit = base ?? newUnit();
    unit.fingerprint = fingerprint;
    this.units.set(id, unit);
    this.unit = unit;
    return unit;
  }
  // Drop everything the current unit holds, e.g. when an incremental read must start over
  private reset() {
    const fresh = newUnit(this.unit.fingerprint);
    Object.assign(this.unit, fresh);
  }
  private fail(message: string) {
    this.unit.partial = true;
    this.unit.errors.add(message);
  }
  private session(provider: string, sid: string, cwd?: string) {
    const id = key(provider, sid),
      cwds = this.unit.sessions.get(id) ?? new Set<string>();
    if (cwd) cwds.add(cwd);
    this.unit.sessions.set(id, cwds);
  }
  private add(
    provider: string,
    session: string,
    names: Set<string>,
    stamp: unknown,
    kind: string,
    source: string,
    event: string,
  ) {
    if (!names.size) return;
    let time: string;
    try {
      if (typeof stamp !== "string" && typeof stamp !== "number")
        throw new Error();
      const utc =
        typeof stamp === "string" && !/(Z|[+-]\d\d:\d\d)$/.test(stamp)
          ? stamp + "Z"
          : stamp;
      time = new Date(utc).toISOString().replace("Z", "+00:00");
    } catch {
      this.fail(`${source}: invalid skill-evidence timestamp (${event})`);
      return;
    }
    for (const skill of names) {
      const o = { provider, session, skill, time, kind, source, event };
      this.unit.observations.set(observationKey(o), o);
    }
  }
  private tool(
    provider: string,
    sid: string,
    name: string,
    args: unknown,
    stamp: unknown,
    source: string,
    event: string,
    cwd?: string,
  ) {
    if (event) {
      const id = key(provider, event),
        sessions = this.unit.tools.get(id) ?? new Set<string>();
      sessions.add(sid);
      this.unit.tools.set(id, sessions);
    }
    const kind = ["skill", "use_skill"].includes(
      name.split(".").at(-1)?.toLowerCase() ?? "",
    )
      ? "skill_call"
      : "manifest_read";
    this.add(
      provider,
      sid,
      toolSkills(name, args, cwd),
      stamp,
      kind,
      source,
      event,
    );
  }
  private begin(source: string, present: boolean) {
    this.present[source] = present;
    if (present && this.options.verbose) console.error(`Scanning ${source}`);
  }
  // One database = one unit. Whole: reused while the files are unchanged. Incremental: the
  // cached unit (same file identity, accepted by `valid`) is the base that `read` extends.
  private database(
    path: string,
    source: string,
    read: (db: Database) => void,
    incremental?: { valid?: (unit: Unit) => boolean },
  ) {
    const present = existsSync(path);
    this.begin(source, present);
    if (!present) return;
    const fingerprint = incremental
      ? fileIdentity(path)
      : `${fileStamp(path)}|${fileStamp(path + "-wal")}`;
    if (!incremental && this.reuse(source, fingerprint)) return;
    const cached = this.previous.get(source),
      base =
        incremental &&
        cached?.fingerprint === fingerprint &&
        (incremental.valid?.(cached) ?? true)
          ? cached
          : undefined;
    const unit = this.open(source, fingerprint, base);
    let db: Database | undefined;
    try {
      db = new Database(path, { readonly: true, create: false });
      db.run("PRAGMA query_only=ON");
      db.run("BEGIN");
      read(db);
    } catch (error) {
      unit.fingerprint = ""; // incomplete: scan again next time
      this.fail(
        `${source}: ${error instanceof Error ? error.message : "database error"}`,
      );
    } finally {
      db?.close();
    }
  }
  private *files(root: string): Generator<string> {
    if (!existsSync(root)) return;
    for (const entry of readdirSync(root, { withFileTypes: true }).sort(
      (a, b) => compare(a.name, b.name),
    )) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) yield* this.files(path);
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) yield path;
    }
  }
  // Open a unit for a JSONL file unless the cached one is still current
  private jsonlUnit(source: string, path: string): boolean {
    const id = `${source}\0${path}`,
      fingerprint = fileStamp(path);
    if (this.reuse(id, fingerprint)) return false;
    this.open(id, fingerprint);
    return true;
  }
  private async *jsonl(
    path: string,
    source: string,
  ): AsyncGenerator<RecordValue> {
    const input = createReadStream(path, { encoding: "utf8" }),
      lines = createInterface({ input, crlfDelay: Infinity });
    let lineNumber = 0;
    try {
      for await (const line of lines) {
        lineNumber++;
        try {
          const item: unknown = JSON.parse(line);
          if (!item || Array.isArray(item) || typeof item !== "object")
            throw new Error();
          this.unit.records++;
          yield record(item);
        } catch {
          this.fail(
            `${source}: ${relative(this.options.home, path)}:${lineNumber}: invalid JSONL object`,
          );
        }
      }
    } finally {
      lines.close();
      input.destroy();
    }
  }

  async scanCodex() {
    const source = "codex_jsonl",
      roots = [".codex/sessions", ".codex/archived_sessions"].map((p) =>
        join(this.options.home, p),
      );
    this.begin(source, roots.some(existsSync));
    for (const path of roots
      .flatMap((root) => [...this.files(root)])
      .sort(compare)) {
      if (!this.jsonlUnit(source, path)) continue;
      let sid = basename(path, ".jsonl"),
        cwd: string | undefined;
      const calls = new Map<string, { payload: RecordValue; stamp: unknown }>(),
        failures = new Map<string, boolean>();
      for await (const item of this.jsonl(path, source)) {
        const p = record(item.payload),
          call = text(p.call_id || p.id);
        if (item.type === "session_meta") {
          sid = text(p.id || p.session_id, sid);
          cwd = text(p.cwd) || undefined;
        } else if (item.type === "response_item") {
          if (["function_call", "custom_tool_call"].includes(text(p.type)))
            calls.set(call, { payload: p, stamp: item.timestamp });
          else if (
            ["function_call_output", "custom_tool_call_output"].includes(
              text(p.type),
            )
          )
            failures.set(call, failedResult(p.output));
        }
      }
      this.session("codex", sid, cwd);
      for (const [call, { payload: p, stamp }] of calls)
        if (failures.get(call) === false)
          this.tool(
            "codex",
            sid,
            text(p.name),
            p.arguments ?? p.input,
            stamp,
            source,
            call,
            cwd,
          );
    }
    this.database(
      join(this.options.home, ".codex/thread_history_1.sqlite"),
      "codex_history",
      (db) => {
        for (const row of rows(
          db,
          "SELECT DISTINCT thread_id FROM thread_items",
        ))
          this.session("codex", text(row.thread_id));
        for (const row of rows(
          db,
          "SELECT thread_id,created_at_ms,item_json FROM thread_items WHERE item_type='commandExecution'",
        )) {
          this.unit.records++;
          const item = record(JSON.parse(text(row.item_json))),
            cwd = text(item.cwd) || undefined;
          this.session("codex", text(row.thread_id), cwd);
          if (item.status !== "completed" || item.exitCode) continue;
          this.tool(
            "codex",
            text(row.thread_id),
            "exec_command",
            { command: item.command },
            row.created_at_ms,
            "codex_history",
            text(item.id),
            cwd,
          );
        }
      },
    );
  }
  async scanClaude() {
    const source = "claude_jsonl",
      root = join(this.options.home, ".claude/projects");
    this.begin(source, existsSync(root));
    for (const path of this.files(root)) {
      if (!this.jsonlUnit(source, path)) continue;
      let sid = basename(path, ".jsonl"),
        cwd: string | undefined;
      const calls = new Map<string, { part: RecordValue; stamp: unknown }>(),
        failed = new Set<string>();
      const expansions: {
        names: Set<string>;
        stamp: unknown;
        event: string;
      }[] = [];
      for await (const item of this.jsonl(path, source)) {
        sid = text(item.agentId || item.sessionId, sid);
        cwd = text(item.cwd) || cwd;
        const content = record(item.message).content;
        for (const value of typeof content === "string"
          ? [{ type: "text", text: content }]
          : array(content)) {
          const part = record(value);
          if (item.type === "assistant" && part.type === "tool_use")
            calls.set(text(part.id), { part, stamp: item.timestamp });
          else if (item.type === "user") {
            if (part.type === "tool_result" && part.is_error)
              failed.add(text(part.tool_use_id));
            else if (part.type === "text")
              expansions.push({
                names: expandedSkills(part.text),
                stamp: item.timestamp,
                event: text(item.uuid, basename(path, ".jsonl")),
              });
          }
        }
      }
      this.session("claude", sid, cwd);
      for (const [call, { part, stamp }] of calls)
        if (!failed.has(call))
          this.tool(
            "claude",
            sid,
            text(part.name),
            part.input,
            stamp,
            source,
            call,
            cwd,
          );
      for (const expansion of expansions)
        this.add(
          "claude",
          sid,
          expansion.names,
          expansion.stamp,
          "expanded_prompt",
          source,
          expansion.event,
        );
    }
  }
  scanOpencode() {
    this.database(
      join(this.options.home, ".local/share/opencode/opencode.db"),
      "opencode_db",
      (db) => {
        const tables = new Set(
          [
            ...rows(db, "SELECT name FROM sqlite_master WHERE type='table'"),
          ].map((row) => text(row.name)),
        );
        if (!tables.has("part") && !tables.has("session_message"))
          throw new Error("no supported OpenCode history tables");
        // part: new rows by rowid plus unfinished tool calls; session_message (small): by
        // time_updated. Without those columns every run is a full scan.
        const tracked =
            !tables.has("session_message") ||
            columns(db, "session_message").has("time_updated"),
          window = () =>
            tables.has("part") && columns(db, "part").has("id")
              ? rowWindow(db, "part", "id", this.unit.marks, "part.")
              : undefined;
        let part = window();
        if (!tracked || (tables.has("part") && !part?.resume)) {
          this.reset();
          part = window();
        }
        const unit = this.unit,
          since = tracked ? Number(unit.marks.session_message ?? 0) : 0,
          updated = tracked ? "time_updated" : "0";
        let newest = since;
        const directories = new Map<string, string>();
        for (const table of ["session", "session_v2"])
          if (tables.has(table)) {
            for (const row of rows(db, `SELECT id,directory FROM ${table}`)) {
              this.session("opencode", text(row.id), text(row.directory));
              directories.set(text(row.id), text(row.directory));
            }
          }
        const call = (row: RecordValue) => {
          unit.rowKeys.add(
            key("call", text(row.id), text(row.mid), text(row.call)),
          );
          const sid = text(row.session_id);
          this.session("opencode", sid, directories.get(sid));
          if (row.status === "completed")
            this.tool(
              "opencode",
              sid,
              text(row.name),
              row.args ? JSON.parse(text(row.args)) : {},
              row.stamp,
              "opencode_db",
              text(row.call || row.mid),
              directories.get(sid),
            );
        };
        const expansion = (row: RecordValue) => {
          unit.rowKeys.add(key("text", text(row.id)));
          const sid = text(row.session_id);
          this.session("opencode", sid, directories.get(sid));
          this.add(
            "opencode",
            sid,
            expandedSkills(row.text),
            row.stamp,
            "expanded_prompt",
            "opencode_db",
            text(row.id),
          );
        };
        const marker = "'%Base directory for this skill:%'";
        if (tables.has("part")) {
          // One pass over the large table for both tool calls and expanded prompts
          const role = tables.has("message")
              ? db.query<RecordValue, [string]>(
                  "SELECT json_extract(data,'$.role') AS role FROM message WHERE id=?",
                )
              : undefined,
            unfinished: string[] = [],
            select = `SELECT session_id,message_id AS mid,id,time_created AS stamp,
        json_extract(data,'$.type') AS type,json_extract(data,'$.callID') AS call,
        json_extract(data,'$.tool') AS name,json_extract(data,'$.state.status') AS status,
        json_extract(data,'$.state.input') AS args,
        CASE WHEN data LIKE ${marker} THEN json_extract(data,'$.text') END AS text
        FROM part WHERE (json_extract(data,'$.type')='tool' OR data LIKE ${marker})`;
          for (const [where, params] of part?.batches ?? [["1", []]])
            for (const row of db
              .query<RecordValue, (string | number)[]>(`${select} AND ${where}`)
              .iterate(...params)) {
              if (row.type === "tool") {
                if (!["completed", "error"].includes(text(row.status)))
                  unfinished.push(text(row.id));
                call(row);
              } else if (
                row.type === "text" &&
                row.text !== null &&
                role &&
                role.get(text(row.mid))?.role === "user"
              )
                expansion(row);
            }
          part?.commit(unfinished);
        }
        if (tables.has("session_message")) {
          for (const row of db
            .query<RecordValue, [number]>(
              `SELECT m.session_id,m.id AS mid,json_extract(t.value,'$.id') AS call,
        json_extract(t.value,'$.name') AS name,json_extract(t.value,'$.state.status') AS status,
        json_extract(t.value,'$.state.input') AS args,m.time_created AS stamp,${tracked ? "m.time_updated" : "0"} AS updated
        FROM session_message m,json_each(m.data,'$.content') t
        WHERE ${tracked ? "m.time_updated" : "0"} >= ? AND m.type='assistant' AND json_extract(t.value,'$.type')='tool'`,
            )
            .iterate(since)) {
            newest = Math.max(newest, Number(row.updated) || 0);
            call(row);
          }
          for (const row of db
            .query<RecordValue, [number]>(
              `SELECT session_id,id,time_created AS stamp,${updated} AS updated,json_extract(data,'$.text') AS text
        FROM session_message WHERE ${updated} >= ? AND type IN ('user','synthetic') AND data LIKE ${marker}`,
            )
            .iterate(since)) {
            newest = Math.max(newest, Number(row.updated) || 0);
            expansion(row);
          }
          if (tracked)
            unit.marks.session_message = Math.max(
              since,
              newest - OPENCODE_OVERLAP_MS,
            );
        }
      },
      { valid: () => true },
    );
  }
  scanT3() {
    // T3 rows are matched to sessions of the other providers scanned in the same run;
    // a cached T3 unit is only valid for the same set of providers
    const scope = this.options.sources
      .filter((s) => s !== "t3")
      .sort(compare)
      .join(",");
    this.database(
      join(this.options.home, ".t3/userdata/statev2.sqlite"),
      "t3_history",
      (db) => {
        const mapping = new Map<string, { provider: string; sid: string }>();
        for (const row of rows(
          db,
          "SELECT provider_thread_id,payload_json FROM orchestration_v2_projection_provider_threads",
        )) {
          const item = record(JSON.parse(text(row.payload_json))),
            ref = record(item.nativeThreadRef);
          if (ref.nativeId)
            mapping.set(text(row.provider_thread_id), {
              provider: providerName(item.driver || ref.driver),
              sid: text(ref.nativeId),
            });
        }
        const table = "orchestration_v2_projection_turn_items",
          cols = columns(db, table),
          // Incremental by rowid needs the row key and status; otherwise a full scan
          incremental = cols.has("turn_item_id") && cols.has("status");
        let window = incremental
          ? rowWindow(db, table, "turn_item_id", this.unit.marks, "")
          : undefined;
        if (!window?.resume) {
          this.reset();
          if (incremental)
            window = rowWindow(db, table, "turn_item_id", this.unit.marks, "");
        }
        const unit = this.unit,
          select = `SELECT ${incremental ? "turn_item_id AS id,status AS state," : ""}thread_id,provider_thread_id,payload_json FROM ${table} WHERE type IN ('command_execution','dynamic_tool')`;
        // Tool events of the other providers in this run, plus T3's own
        const others = new Map<string, Set<string>>();
        for (const other of this.units.values())
          if (other !== unit)
            for (const [id, sids] of other.tools) {
              const merged = others.get(id) ?? new Set<string>();
              for (const sid of sids) merged.add(sid);
              others.set(id, merged);
            }
        const candidates = (id: string) => {
          const a = others.get(id),
            b = unit.tools.get(id);
          return a && b ? new Set([...a, ...b]) : (a ?? b);
        };
        const unfinished: string[] = [];
        for (const [where, params] of window?.batches ?? [["1", []]])
          for (const row of db
            .query<RecordValue, (string | number)[]>(`${select} AND ${where}`)
            .iterate(...params)) {
            if (incremental) unit.rowKeys.add(text(row.id));
            else unit.records++;
            if (incremental && !T3_FINAL.has(text(row.state)))
              unfinished.push(text(row.id));
            const item = record(JSON.parse(text(row.payload_json)));
            if (
              item.status !== "completed" ||
              item.exitCode ||
              failedResult(item.output)
            )
              continue;
            const ref = record(item.nativeItemRef),
              thread = text(row.thread_id);
            let { provider, sid } = mapping.get(
              text(row.provider_thread_id),
            ) ?? {
              provider: providerName(ref.driver) || "t3",
              sid: thread,
            };
            const matches = candidates(key(provider, text(ref.nativeId)));
            if (matches?.size === 1) sid = [...matches][0];
            else if (provider === "claude") {
              const match = decodeURIComponent(thread).match(/:(a[0-9a-f]+)$/);
              if (match) sid = match[1];
            }
            for (const imported of PROVIDERS.slice(0, -1))
              if (thread.startsWith(`import:${imported}:`)) {
                provider = imported;
                sid = thread.slice(`import:${imported}:`.length);
              }
            this.session(provider, sid);
            const name =
              item.type === "command_execution"
                ? "command_execution"
                : text(item.toolName);
            this.tool(
              provider,
              sid,
              name,
              name === "command_execution"
                ? { command: item.input }
                : item.input,
              item.startedAt || item.updatedAt,
              "t3_history",
              text(ref.nativeId || item.id),
            );
          }
        window?.commit(unfinished);
        unit.marks.scope = scope;
      },
      { valid: (cached) => cached.marks.scope === scope },
    );
  }
  report(): Report {
    const inventory = installedSkills(
      this.options.home,
      this.options.skillsDirs,
    );
    for (const error of inventory.errors) this.errors.add(error);
    const sources: Record<string, Source> = {},
      sessions = new Map<string, Set<string>>(),
      merged = new Map<string, Observation>();
    for (const [source, present] of Object.entries(this.present))
      sources[source] = {
        status: present ? "available" : "missing",
        records: 0,
      };
    for (const [id, unit] of this.units) {
      const source = sources[unitSource(id)];
      source.records += unit.records + unit.rowKeys.size;
      if (unit.partial) source.status = "partial";
      for (const error of unit.errors) this.errors.add(error);
      for (const [session, cwds] of unit.sessions) {
        const all = sessions.get(session) ?? new Set<string>();
        for (const cwd of cwds) all.add(cwd);
        sessions.set(session, all);
      }
      for (const [k, o] of unit.observations) merged.set(k, o);
    }
    // Excluded sessions: any working directory matches an --exclude-cwd
    const excluded = new Set<string>();
    if (this.excludeCwds.size) {
      const canonicalCwd = new Map<string, string>();
      for (const [session, cwds] of sessions)
        for (const cwd of cwds) {
          if (!canonicalCwd.has(cwd)) canonicalCwd.set(cwd, canonical(cwd));
          if (this.excludeCwds.has(canonicalCwd.get(cwd) ?? "")) {
            excluded.add(session);
            break;
          }
        }
    }
    const observations = [...merged.values()]
      .filter((o) => {
        const day = o.time.slice(0, 10);
        return (
          !(this.options.since && day < this.options.since) &&
          !(this.options.until && day > this.options.until) &&
          !excluded.has(key(o.provider, o.session)) &&
          (this.options.includeUninstalled || inventory.skills.has(o.skill))
        );
      })
      .sort((a, b) => {
        for (const field of OBSERVATION_FIELDS) {
          const order = compare(a[field], b[field]);
          if (order) return order;
        }
        return 0;
      });
    const pairs = new Map(
      observations.map((o) => [key(o.provider, o.session, o.skill), o]),
    );
    const count = (items: Iterable<Observation>): Counts => {
      const providers: Record<string, number> = {};
      let sessions = 0;
      for (const item of items) {
        sessions++;
        providers[item.provider] = (providers[item.provider] ?? 0) + 1;
      }
      return { sessions, providers };
    };
    const bySkill = new Map<string, Observation[]>();
    for (const skill of inventory.skills) bySkill.set(skill, []);
    for (const item of pairs.values()) {
      const list = bySkill.get(item.skill) ?? [];
      list.push(item);
      bySkill.set(item.skill, list);
    }
    const ranked = [...bySkill]
      .map(([skill, items]) => ({ skill, ...count(items) }))
      .filter((row) => !this.options.unused || row.sessions === 0)
      .sort(
        (a, b) =>
          (this.options.last === null
            ? b.sessions - a.sessions
            : a.sessions - b.sessions) || compare(a.skill, b.skill),
      );
    const skills = ranked.slice(
      0,
      this.options.top ?? this.options.last ?? ranked.length,
    );
    const shown = new Set(skills.map((row) => row.skill));
    const groups = [...this.options.groups]
      .sort(([a], [b]) => compare(a, b))
      .map(([group, members]) => {
        const distinct = new Map(
          [...pairs.values()]
            .filter((o) => members.has(o.skill))
            .map((o) => [key(o.provider, o.session), o]),
        );
        return {
          group,
          members: [...members].sort(compare),
          ...count(distinct.values()),
        };
      });
    const times = observations.map((o) => o.time).sort(compare);
    return {
      schema_version: 1,
      metric:
        "sessions with observed skill loads; once per skill per provider session",
      filters: {
        since: this.options.since,
        until: this.options.until,
        include_uninstalled: this.options.includeUninstalled,
        top: this.options.top,
        last: this.options.last,
        unused: this.options.unused,
      },
      installed_skills: [...inventory.skills].sort(compare),
      matching_skills: ranked.length,
      observed_utc_range: times.length
        ? [times[0], times[times.length - 1]]
        : [],
      sessions_scanned: [...sessions.keys()].filter((s) => !excluded.has(s))
        .length,
      sessions_with_loads: new Set(
        [...pairs.values()].map((o) => key(o.provider, o.session)),
      ).size,
      skill_session_pairs: pairs.size,
      skills,
      groups,
      sources,
      errors: [...this.errors].sort(compare),
      ...(this.options.evidence
        ? { evidence: observations.filter((row) => shown.has(row.skill)) }
        : {}),
    };
  }
}

class ArgumentError extends Error {}
const HELP = `Audit saved skill usage. All source databases are read-only.
Scan results are cached in ~/.cache/skill-usage; later runs read only what changed.

Usage: skills usage [options]
  --home PATH           History root (default: current user's home)
  --sources PROVIDER... codex, claude, opencode, t3 (default: all)
  --since YYYY-MM-DD    Inclusive UTC start date
  --until YYYY-MM-DD    Inclusive UTC end date
  --top N               Show the N most-used skills
  --last N              Show the N least-used skills, including zero usage
  --unused              Show only installed skills without any usage
  --list-unused         Same as --unused --format names, e.g.
                        skills usage --list-unused | skills cleanup
  --include-uninstalled Include historical skills no longer installed
  --skills-dir PATH     Also discover skills in this directory; repeatable
  --exclude-cwd PATH    Exclude whole sessions; repeatable
  --group NAME=A,B      Count unique sessions across member skills; repeatable
  --format table|json|names
                        Output format (default: table); names prints one skill
                        per line, warnings go to stderr
  --evidence            Include event identifiers and timestamps in JSON
  --output PATH         Atomically write a report instead of stdout
  --refresh             Rescan all histories and rebuild the cache
  --no-cache            Scan without reading or writing the cache
  --verbose             Print source progress to stderr
  --help                Show this help
`;
function parseOptions(rawArgs: string[]): Options {
  const args = rawArgs.flatMap((arg) => {
    const equals = arg.indexOf("=");
    return arg.startsWith("--") && equals > 0
      ? [arg.slice(0, equals), arg.slice(equals + 1)]
      : [arg];
  });
  const options: Options = {
    home: homedir(),
    sources: [...PROVIDERS],
    since: null,
    until: null,
    excludeCwds: [],
    groups: new Map(),
    format: "table",
    evidence: false,
    verbose: false,
    includeUninstalled: false,
    skillsDirs: [],
    top: null,
    last: null,
    unused: false,
    cache: "use",
  };
  const value = (index: number): string => {
    if (!args[index + 1] || args[index + 1].startsWith("--"))
      throw new ArgumentError(`${args[index]} requires a value`);
    return args[index + 1];
  };
  for (let i = 0; i < args.length; i++)
    switch (args[i]) {
      case "--home":
        options.home = canonical(value(i++));
        break;
      case "--since":
      case "--until": {
        const flag = args[i],
          day = value(i++);
        if (
          !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
          !Number.isFinite(Date.parse(day)) ||
          new Date(day).toISOString().slice(0, 10) !== day
        )
          throw new ArgumentError("expected YYYY-MM-DD");
        if (flag === "--since") options.since = day;
        else options.until = day;
        break;
      }
      case "--sources": {
        options.sources = [];
        while (args[i + 1] && !args[i + 1].startsWith("--"))
          options.sources.push(args[++i]);
        if (
          !options.sources.length ||
          options.sources.some((s) => !PROVIDERS.includes(s))
        )
          throw new ArgumentError(
            "--sources expects codex, claude, opencode, or t3",
          );
        break;
      }
      case "--exclude-cwd":
        options.excludeCwds.push(value(i++));
        break;
      case "--skills-dir":
        options.skillsDirs.push(canonical(value(i++)));
        break;
      case "--include-uninstalled":
        options.includeUninstalled = true;
        break;
      case "--top":
      case "--last": {
        const flag = args[i],
          raw = value(i++),
          count = Number(raw);
        if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(count))
          throw new ArgumentError(`${flag} expects a positive integer`);
        if (flag === "--top") options.top = count;
        else options.last = count;
        break;
      }
      case "--unused":
        options.unused = true;
        break;
      case "--list-unused":
        options.unused = true;
        options.format = "names";
        break;
      case "--format": {
        const format = value(i++);
        if (format !== "table" && format !== "json" && format !== "names")
          throw new ArgumentError("--format expects table, json, or names");
        options.format = format;
        break;
      }
      case "--group": {
        const definition = value(i++),
          equals = definition.indexOf("="),
          name = definition.slice(0, equals),
          members = definition.slice(equals + 1).split(",");
        if (
          equals < 1 ||
          !skillName(name) ||
          members.some((m) => !skillName(m))
        )
          throw new ArgumentError("--group expects NAME=SKILL,SKILL");
        if (options.groups.has(name))
          throw new ArgumentError(`duplicate group: ${name}`);
        options.groups.set(
          name,
          new Set(members.map((m) => skillName(m) ?? m)),
        );
        break;
      }
      case "--refresh":
        options.cache = "refresh";
        break;
      case "--no-cache":
        options.cache = "off";
        break;
      case "--evidence":
        options.evidence = true;
        break;
      case "--verbose":
        options.verbose = true;
        break;
      case "--output":
        options.output = canonical(value(i++));
        break;
      default:
        throw new ArgumentError(`unknown argument: ${args[i]}`);
    }
  if (options.since && options.until && options.since > options.until)
    throw new ArgumentError("--since must be on or before --until");
  if (options.top !== null && options.last !== null)
    throw new ArgumentError("--top and --last cannot be combined");
  if (options.output) {
    const directories = [
      ".codex/sessions",
      ".codex/archived_sessions",
      ".claude/projects",
    ].map((p) => canonical(join(options.home, p)));
    const databases = [
      ".codex/thread_history_1.sqlite",
      ".local/share/opencode/opencode.db",
      ".t3/userdata/statev2.sqlite",
    ];
    const files = databases
      .flatMap((p) => [p, p + "-wal", p + "-shm"])
      .map((p) => canonical(join(options.home, p)));
    if (
      files.includes(options.output) ||
      directories.some(
        (p) => options.output === p || options.output?.startsWith(p + "/"),
      )
    )
      throw new ArgumentError(
        "--output must be outside the history source files and directories",
      );
  }
  return options;
}
function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => compare(a, b))
        .map(([k, v]) => [k, stableValue(v)]),
    );
  return value;
}
function names(report: Report): string {
  for (const error of report.errors)
    process.stderr.write(`skills usage: warning: ${error}\n`);
  return report.skills.map((row) => `${row.skill}\n`).join("");
}
function table(report: Report): string {
  const providers = [
    ...new Set(report.skills.flatMap((s) => Object.keys(s.providers))),
  ].sort(compare);
  const labels: Record<string, string> = {
    codex: "Codex",
    claude: "Claude",
    opencode: "OpenCode",
    t3: "T3",
  };
  const showInstalled = report.filters.include_uninstalled;
  const installed = new Set(report.installed_skills);
  const headers = [
    "Skill",
    "Sessions",
    ...(showInstalled ? ["Installed"] : []),
    ...providers.map((p) => labels[p] ?? p),
  ];
  const values = report.skills.map((row) => [
    row.skill,
    String(row.sessions),
    ...(showInstalled ? [installed.has(row.skill) ? "yes" : "no"] : []),
    ...providers.map((p) => String(row.providers[p] ?? 0)),
  ]);
  const widths = headers.map((label, column) =>
    Math.max(label.length, ...values.map((row) => row[column].length)),
  );
  const border = (left: string, middle: string, right: string) =>
    left + widths.map((width) => "─".repeat(width + 2)).join(middle) + right;
  const renderRow = (row: string[]) =>
    "│ " +
    row
      .map((value, column) =>
        column === 0 || (showInstalled && column === 2)
          ? value.padEnd(widths[column])
          : value.padStart(widths[column]),
      )
      .join(" │ ") +
    " │";
  const lines = [
    `Showing ${report.skills.length} of ${report.matching_skills} matching skills; ${report.skill_session_pairs} skill/session pairs; ${report.sessions_scanned} sessions scanned.`,
    "Counts are observed usage sessions, not individual invocations.",
    "",
    border("┌", "┬", "┐"),
    renderRow(headers),
    border("├", "┼", "┤"),
    ...values.map(renderRow),
    border("└", "┴", "┘"),
  ];
  if (!report.skills.length) lines.push("No skills match the current filters.");
  if (report.groups.length) {
    lines.push("", "Groups (unique sessions across member skills):");
    for (const g of report.groups)
      lines.push(`${g.group}: ${g.sessions} (${g.members.join(", ")})`);
  }
  lines.push(
    "",
    "Sources: " +
      Object.entries(report.sources)
        .sort(([a], [b]) => compare(a, b))
        .map(([n, s]) => `${n}=${s.status}`)
        .join(", "),
  );
  if (report.errors.length) lines.push("", "Errors:", ...report.errors);
  return lines.join("\n") + "\n";
}
async function main(): Promise<number> {
  if (process.argv.slice(2).some((a) => a === "--help" || a === "-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  const options = parseOptions(process.argv.slice(2)),
    audit = new Audit(options);
  if (options.sources.includes("codex")) await audit.scanCodex();
  if (options.sources.includes("claude")) await audit.scanClaude();
  if (options.sources.includes("opencode")) audit.scanOpencode();
  if (options.sources.includes("t3")) audit.scanT3();
  audit.save();
  const report = audit.report();
  if (Object.values(report.sources).every((s) => s.status === "missing"))
    report.errors.push("No supported history sources found");
  const rendered =
    options.format === "json"
      ? JSON.stringify(stableValue(report), null, 2) + "\n"
      : options.format === "names"
        ? names(report)
        : table(report);
  if (options.output) {
    mkdirSync(dirname(options.output), { recursive: true });
    const temporary = mkdtempSync(
      join(dirname(options.output), ".skill-audit-"),
    );
    try {
      const file = join(temporary, "report");
      writeFileSync(file, rendered, { mode: 0o600 });
      renameSync(file, options.output);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  } else process.stdout.write(rendered);
  return report.errors.length ? 1 : 0;
}
try {
  process.exitCode = await main();
} catch (error) {
  console.error(
    `skills usage: ${error instanceof Error ? error.message : "audit failed"}`,
  );
  process.exitCode = error instanceof ArgumentError ? 2 : 1;
}
