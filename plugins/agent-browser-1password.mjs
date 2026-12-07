#!/usr/bin/env node
// agent-browser credential plugin for 1Password.
//
// Resolves Login items from agent vaults with read-only 1Password service accounts,
// so agents log in without seeing passwords. Each agent vault has its own token;
// the plugin never falls back to the desktop app, so human vaults stay out of reach.
//
// Protocol: one JSON request on stdin, one JSON response on stdout
// (https://agent-browser.dev/plugins). Handles `plugin.manifest` and `credential.resolve`.
//
// Usage:
//   agent-browser auth login <profile> --credential-provider 1password --item "<ref>" [--url <login origin>]
//   <ref> is "<vault>/<item title or id>", "op://<vault>/<item>", or a bare title/id searched in all agent vaults.
//   An empty <ref> matches by the request URL's host.
//   Optional text fields usernameSelector, passwordSelector, submitSelector on the item override form detection.
//
// Setup (once per token, and after rotating a service account):
//   agent-browser-1password.mjs setup <vault> [--token-item "<title of token item in Private>"]
//   Copies the token from 1Password (desktop app) into the macOS Keychain without printing it.
//
// Machine wiring (run by `skills setup`):
//   agent-browser-1password.mjs register   add/refresh the entry in ~/.agent-browser/config.json
//   agent-browser-1password.mjs status     list agent vaults and whether this machine has a token
//
// Tokens per vault: env AGENT_BROWSER_1PASSWORD_TOKEN_<VAULT> (upper case, "-" -> "_"),
// else Keychain service "agent-browser-1password", account "<vault>" on macOS,
// else the file /run/secrets/agent-browser-1password/<vault> (sops-nix on NixOS; dir override:
// env AGENT_BROWSER_1PASSWORD_TOKEN_DIR).
// Vault map override: env AGENT_BROWSER_1PASSWORD_VAULTS='{"<vault>":"<service account>"}'.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PROTOCOL = "agent-browser.plugin.v1";
const KEYCHAIN_SERVICE = "agent-browser-1password";
const DEFAULT_VAULTS = {
  "agent-work-test": "agent-work",
  "agent-freelance-test": "agent-freelance",
  "agent-freelance-prod": "agent-freelance-prod",
};

class UserError extends Error {}

function vaults() {
  const raw = process.env.AGENT_BROWSER_1PASSWORD_VAULTS;
  return raw ? JSON.parse(raw) : DEFAULT_VAULTS;
}

function run(cmd, args, { env, input } = {}) {
  const result = spawnSync(cmd, args, { encoding: "utf8", env, input });
  if (result.error) throw new UserError(`Cannot run ${cmd}: ${result.error.code ?? result.error.message}`);
  return result;
}

function tokenEnvName(vault) {
  return `AGENT_BROWSER_1PASSWORD_TOKEN_${vault.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

function tokenFile(vault) {
  return join(process.env.AGENT_BROWSER_1PASSWORD_TOKEN_DIR ?? `/run/secrets/${KEYCHAIN_SERVICE}`, vault);
}

function token(vault) {
  const fromEnv = process.env[tokenEnvName(vault)];
  if (fromEnv) return fromEnv.trim();
  if (process.platform !== "darwin") {
    const file = tokenFile(vault);
    return existsSync(file) ? readFileSync(file, "utf8").trim() || undefined : undefined;
  }
  const result = run("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", vault, "-w"]);
  return result.status === 0 ? result.stdout.trim() : undefined;
}

// Run `op` as the vault's service account only; no desktop app, no signed-in user session.
function op(vault, args) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("OP_") && !k.startsWith("AGENT_BROWSER_1PASSWORD_TOKEN")),
  );
  env.OP_SERVICE_ACCOUNT_TOKEN = token(vault);
  env.OP_BIOMETRIC_UNLOCK_ENABLED = "false";
  const result = run("op", args, { env });
  if (result.status !== 0) throw new UserError(`1Password lookup in "${vault}" failed.`);
  return JSON.parse(result.stdout);
}

function host(url) {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).host.toLowerCase();
  } catch {
    return undefined;
  }
}

function parseRef(itemRef, known) {
  const ref = (itemRef ?? "").trim().replace(/^op:\/\//, "");
  const slash = ref.indexOf("/");
  if (slash > 0 && known.includes(ref.slice(0, slash))) {
    return { vaults: [ref.slice(0, slash)], item: ref.slice(slash + 1) };
  }
  return { vaults: known, item: ref };
}

function resolve(request) {
  const known = Object.keys(vaults());
  const { vaults: candidates, item } = parseRef(request.itemRef, known);
  const wantedHost = request.url ? host(request.url) : undefined;
  if (!item && !wantedHost) throw new UserError("Pass --item or a URL to pick a 1Password login.");

  const usable = candidates.filter((v) => token(v));
  if (usable.length === 0) {
    throw new UserError(`No service account token for ${candidates.join(", ")}. Run the plugin's setup command.`);
  }

  const matches = [];
  for (const vault of usable) {
    for (const entry of op(vault, ["item", "list", "--vault", vault, "--categories", "Login", "--format", "json"])) {
      const hit = item
        ? entry.id === item || entry.title.trim() === item
        : (entry.urls ?? []).some((u) => host(u.href) === wantedHost);
      if (hit) matches.push({ vault, id: entry.id, title: entry.title.trim() });
    }
  }
  const label = item ? `"${item}"` : `host ${wantedHost}`;
  if (matches.length === 0) throw new UserError(`No login for ${label} in ${usable.join(", ")}.`);
  if (matches.length > 1) {
    throw new UserError(`Several logins match ${label}: ${matches.map((m) => `${m.vault}/${m.title}`).join("; ")}.`.slice(0, 240));
  }

  const { vault, id, title } = matches[0];
  const full = op(vault, ["item", "get", id, "--vault", vault, "--format", "json", "--reveal"]);
  const field = (purpose) => full.fields?.find((f) => f.purpose === purpose && f.value)?.value;
  const username = field("USERNAME");
  const password = field("PASSWORD");
  if (!username || !password) throw new UserError(`"${vault}/${title}" needs a username and a password field.`);
  const primary = full.urls?.find((u) => u.primary)?.href ?? full.urls?.[0]?.href;
  // Optional per-item text fields override agent-browser's form detection.
  const selectors = Object.fromEntries(
    ["usernameSelector", "passwordSelector", "submitSelector"]
      .map((name) => [name, full.fields?.find((f) => f.label === name && f.value)?.value])
      .filter(([, value]) => value),
  );
  return { username, password, ...(primary ? { url: primary } : {}), ...selectors };
}

function handle(message) {
  switch (message?.type) {
    case "plugin.manifest":
      return {
        protocol: PROTOCOL,
        success: true,
        manifest: {
          name: "1password",
          capabilities: ["credential.read"],
          description: "Logins from 1Password agent vaults via read-only service accounts.",
        },
      };
    case "credential.resolve":
      return { protocol: PROTOCOL, success: true, credential: resolve(message.request ?? {}) };
    default:
      return { protocol: PROTOCOL, success: false, userMessage: `Unsupported request type: ${message?.type}` };
  }
}

function serve() {
  let response;
  try {
    response = handle(JSON.parse(readFileSync(0, "utf8")));
  } catch (error) {
    response = {
      protocol: PROTOCOL,
      success: false,
      userMessage: error instanceof UserError ? error.message : "1Password plugin failed.",
    };
  }
  process.stdout.write(JSON.stringify(response));
}

// Copies a service account token from the human Private vault into the Keychain.
// The token goes to `security` over stdin, never through argv or stdout.
function setup(args) {
  const vault = args[0];
  const map = vaults();
  if (!vault || !(vault in map)) {
    console.error(`Usage: setup <vault> [--token-item "<title>"]; vaults: ${Object.keys(map).join(", ")}`);
    process.exit(2);
  }
  const flag = args.indexOf("--token-item");
  const tokenItem = flag >= 0 ? args[flag + 1] : `Service account token: ${map[vault]}`;
  // Not `op read`: secret references reject ":" and other characters common in titles.
  const read = run("op", ["item", "get", tokenItem, "--vault", "Private", "--fields", "credential", "--reveal"]);
  const value = read.stdout.trim();
  if (read.status !== 0 || !value) {
    console.error(`Could not read "${tokenItem}" from the Private vault.`);
    process.exit(1);
  }
  if (/["\\\n]/.test(value)) {
    console.error("Token contains characters the Keychain import can't take.");
    process.exit(1);
  }
  const command = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a "${vault}" -l "${KEYCHAIN_SERVICE} ${vault}" -w "${value}"\n`;
  const add = run("security", ["-i"], { input: command });
  if (add.status !== 0 || /error/i.test(add.stdout + add.stderr)) {
    console.error(`Saving the token for ${vault} to the Keychain failed.`);
    process.exit(1);
  }
  console.error(`Saved token for ${vault} to Keychain (${KEYCHAIN_SERVICE}).`);
}

// Adds or refreshes this plugin's entry in ~/.agent-browser/config.json; other keys stay as they are.
function register() {
  const path = join(homedir(), ".agent-browser", "config.json");
  const config = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const entry = { name: "1password", command: fileURLToPath(import.meta.url), capabilities: ["credential.read"] };
  const others = (config.plugins ?? []).filter((p) => p.name !== entry.name);
  const current = (config.plugins ?? []).find((p) => p.name === entry.name);
  if (JSON.stringify(current) === JSON.stringify(entry)) {
    console.log("agent-browser 1password plugin: registered");
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ ...config, plugins: [...others, entry] }, null, 2)}\n`);
  console.log(`agent-browser 1password plugin: registered in ${path}`);
}

// Which agent vaults this machine has a token for. Never prints tokens.
function status() {
  const self = fileURLToPath(import.meta.url).replace(homedir(), "~");
  for (const vault of Object.keys(vaults())) {
    console.log(token(vault) ? `  ${vault}: token present` : `  ${vault}: no token (to enable: ${self} setup ${vault})`);
  }
}

const commands = { setup: () => setup(process.argv.slice(3)), register, status };
(commands[process.argv[2]] ?? serve)();
