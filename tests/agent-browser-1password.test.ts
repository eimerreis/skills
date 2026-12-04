import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const PLUGIN = resolve(import.meta.dir, "../plugins/agent-browser-1password.mjs");

// Fake `op`: serves items per vault, only to that vault's service account token,
// and refuses to run when any user-session OP_ variable leaks through.
const FAKE_OP = `#!/usr/bin/env node
const data = JSON.parse(require("fs").readFileSync(process.env.FAKE_OP_DATA, "utf8"));
const leaked = Object.keys(process.env).filter((k) => k.startsWith("OP_") && !["OP_SERVICE_ACCOUNT_TOKEN", "OP_BIOMETRIC_UNLOCK_ENABLED"].includes(k));
const args = process.argv.slice(2);
const vault = args[args.indexOf("--vault") + 1];
if (leaked.length || process.env.OP_SERVICE_ACCOUNT_TOKEN !== data.tokens[vault]) process.exit(1);
const items = data.items[vault] ?? [];
if (args[0] === "item" && args[1] === "list") {
  console.log(JSON.stringify(items.map(({ id, title, urls }) => ({ id, title, urls }))));
} else if (args[0] === "item" && args[1] === "get") {
  const item = items.find((i) => i.id === args[2]);
  if (!item) process.exit(1);
  console.log(JSON.stringify(item));
} else process.exit(1);
`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ab-1password-test-"));
  writeFileSync(join(dir, "op"), FAKE_OP);
  writeFileSync(join(dir, "security"), "#!/bin/sh\nexit 44\n");
  chmodSync(join(dir, "op"), 0o755);
  chmodSync(join(dir, "security"), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function login(id: string, title: string, url: string | null, fields: object[]) {
  return { id, title, urls: url ? [{ href: url, primary: true }] : [], fields };
}
const user = (value: string) => ({ purpose: "USERNAME", value });
const pass = (value: string) => ({ purpose: "PASSWORD", value });

const DATA = {
  tokens: { "agent-work-test": "tok-work", "agent-freelance-test": "tok-freelance" },
  items: {
    "agent-work-test": [
      login("w1", "Test-Customer-User", "https://login.mywoodworld.one", [user("customer@test"), pass("pw-customer")]),
      login("w2", "Shared Name", "https://a.example", [user("work-user"), pass("pw-work")]),
      login("w3", "No Password", "https://c.example", [user("nopw")]),
      login("w4", "Custom Form", "https://d.example", [user("u"), pass("p"), { label: "submitSelector", value: "#go" }]),
    ],
    "agent-freelance-test": [
      login("f1", "Shared Name", "https://b.example", [user("freelance-user"), pass("pw-freelance")]),
      login("f2", "Vivenu (Sandbox)", "https://dashboard.vivenu.dev", [user("viv"), pass("pw-viv")]),
    ],
  },
};

function call(message: object, data: object = DATA, extraEnv: Record<string, string> = {}) {
  const dataFile = join(dir, "data.json");
  writeFileSync(dataFile, JSON.stringify(data));
  const result = spawnSync("node", [PLUGIN], {
    input: JSON.stringify(message),
    encoding: "utf8",
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      FAKE_OP_DATA: dataFile,
      AGENT_BROWSER_1PASSWORD_TOKEN_AGENT_WORK_TEST: "tok-work",
      AGENT_BROWSER_1PASSWORD_TOKEN_AGENT_FREELANCE_TEST: "tok-freelance",
      ...extraEnv,
    },
  });
  return JSON.parse(result.stdout);
}
const resolveCredential = (request: object, data?: object, env?: Record<string, string>) =>
  call({ protocol: "agent-browser.plugin.v1", type: "credential.resolve", capability: "credential.read", request }, data, env);

test("answers the manifest request", () => {
  expect(call({ type: "plugin.manifest", capability: "plugin.manifest" })).toEqual({
    protocol: "agent-browser.plugin.v1",
    success: true,
    manifest: {
      name: "1password",
      capabilities: ["credential.read"],
      description: "Logins from 1Password agent vaults via read-only service accounts.",
    },
  });
});

test("resolves a vault-qualified item to username, password and primary URL", () => {
  expect(resolveCredential({ itemRef: "agent-work-test/Test-Customer-User" })).toEqual({
    protocol: "agent-browser.plugin.v1",
    success: true,
    credential: { username: "customer@test", password: "pw-customer", url: "https://login.mywoodworld.one" },
  });
});

test("accepts op:// references and item ids", () => {
  expect(resolveCredential({ itemRef: "op://agent-freelance-test/f2" }).credential.username).toBe("viv");
});

test("searches all agent vaults for a bare title", () => {
  expect(resolveCredential({ itemRef: "Vivenu (Sandbox)" }).credential.password).toBe("pw-viv");
});

test("refuses a title that matches in several vaults", () => {
  expect(resolveCredential({ itemRef: "Shared Name" })).toEqual({
    protocol: "agent-browser.plugin.v1",
    success: false,
    userMessage: "Several logins match \"Shared Name\": agent-work-test/Shared Name; agent-freelance-test/Shared Name.",
  });
});

test("matches by URL host when no item is given", () => {
  expect(resolveCredential({ url: "https://dashboard.vivenu.dev/login" }).credential.username).toBe("viv");
});

test("never reaches vaults outside the agent vault map", () => {
  expect(resolveCredential({ itemRef: "Private/Test-Customer-User" })).toEqual({
    protocol: "agent-browser.plugin.v1",
    success: false,
    userMessage: "No login for \"Private/Test-Customer-User\" in agent-work-test, agent-freelance-test.",
  });
});

test("skips vaults without a token", () => {
  const result = resolveCredential({ itemRef: "agent-freelance-prod/Cloudflare" });
  expect(result.success).toBe(false);
  expect(result.userMessage).toBe("No service account token for agent-freelance-prod. Run the plugin's setup command.");
});

test("drops signed-in user sessions before calling op", () => {
  const result = resolveCredential({ itemRef: "agent-work-test/w1" }, DATA, { OP_SESSION_my: "user-session", OP_ACCOUNT: "my" });
  expect(result.credential.username).toBe("customer@test");
});

test("passes per-item selector fields through", () => {
  expect(resolveCredential({ itemRef: "agent-work-test/Custom Form" }).credential).toEqual({
    username: "u",
    password: "p",
    url: "https://d.example",
    submitSelector: "#go",
  });
});

test("rejects items without a password", () => {
  expect(resolveCredential({ itemRef: "agent-work-test/No Password" }).userMessage).toBe(
    "\"agent-work-test/No Password\" needs a username and a password field.",
  );
});

test("rejects unknown request types", () => {
  expect(call({ type: "captcha.solve" })).toEqual({
    protocol: "agent-browser.plugin.v1",
    success: false,
    userMessage: "Unsupported request type: captcha.solve",
  });
});

function command(args: string[], env: Record<string, string> = {}) {
  return spawnSync("node", [PLUGIN, ...args], {
    encoding: "utf8",
    env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, ...env },
  });
}

test("register adds the plugin and keeps other agent-browser config", () => {
  mkdirSync(join(dir, ".agent-browser"));
  const path = join(dir, ".agent-browser", "config.json");
  writeFileSync(path, JSON.stringify({ headed: true, plugins: [{ name: "captcha", command: "/bin/captcha", capabilities: [] }] }));
  command(["register"]);
  command(["register"]);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    headed: true,
    plugins: [
      { name: "captcha", command: "/bin/captcha", capabilities: [] },
      { name: "1password", command: PLUGIN, capabilities: ["credential.read"] },
    ],
  });
});

test("status lists which agent vaults have a token", () => {
  const out = command(["status"], { AGENT_BROWSER_1PASSWORD_TOKEN_AGENT_WORK_TEST: "tok-work" }).stdout;
  expect(out).toContain("  agent-work-test: token present\n");
  expect(out).toContain("  agent-freelance-prod: no token (to enable: ");
  expect(out).toContain(" setup agent-freelance-prod)\n");
  expect(out).not.toContain("tok-work");
});
