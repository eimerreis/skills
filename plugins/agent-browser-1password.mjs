#!/usr/bin/env node
// agent-browser credential plugin backed by the 1Password CLI (`op`).
//
// Register (once per machine):
//   agent-browser plugin add ~/.agents/plugins/agent-browser-1password.mjs --name 1password
// Use:
//   agent-browser auth login <profile> --credential-provider 1password --item "<item>"
//
// <item> is an item name or ID, optionally scoped to a vault as "op://<vault>/<item>".
// Username and password come from the item's USERNAME/PASSWORD fields, the login URL from
// its primary website. Optional custom text fields `usernameSelector`, `passwordSelector`
// and `submitSelector` override agent-browser's form detection.
//
// Auth relies on op's own session (desktop app integration or `op signin`); no tokens here.
// Only stdout is parsed by agent-browser, so nothing else is written to it.

import { execFile } from "node:child_process";

const PROTOCOL = "agent-browser.plugin.v1";
const SELECTOR_FIELDS = ["usernameSelector", "passwordSelector", "submitSelector"];

const reply = (body) => {
  process.stdout.write(JSON.stringify({ protocol: PROTOCOL, ...body }));
};
const fail = (userMessage) => reply({ success: false, userMessage });

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
};

const op = (args) =>
  new Promise((resolve, reject) => {
    execFile("op", args, { maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr }));
      else resolve(stdout);
    });
  });

const parseItemRef = (ref) => {
  const match = /^op:\/\/([^/]+)\/(.+)$/.exec(ref);
  return match ? { vault: match[1], item: match[2] } : { item: ref };
};

const toCredential = (item, fallbackUrl) => {
  const fields = item.fields ?? [];
  const byPurpose = (purpose) => fields.find((f) => f.purpose === purpose)?.value;
  const byLabel = (label) => fields.find((f) => f.label === label)?.value;
  const url = (item.urls ?? []).find((u) => u.primary)?.href ?? item.urls?.[0]?.href;

  const credential = {
    username: byPurpose("USERNAME") ?? byLabel("username"),
    password: byPurpose("PASSWORD") ?? byLabel("password"),
    url: url ?? fallbackUrl,
  };
  for (const name of SELECTOR_FIELDS) {
    const value = byLabel(name);
    if (value) credential[name] = value;
  }
  return credential;
};

const resolveCredential = async ({ itemRef, url }) => {
  if (!itemRef) return fail("Pass the 1Password item with --item.");

  const { vault, item } = parseItemRef(itemRef);
  const args = ["item", "get", item, "--format", "json", "--reveal"];
  if (vault) args.push("--vault", vault);

  let json;
  try {
    json = await op(args);
  } catch (error) {
    if (error.code === "ENOENT") return fail("1Password CLI (op) is not installed.");
    if (/not (currently )?signed in|session expired|authorization/i.test(error.stderr ?? "")) {
      return fail("1Password CLI is not signed in. Unlock 1Password or run op signin, then retry.");
    }
    if (/isn't an item|not found|more than one item/i.test(error.stderr ?? "")) {
      return fail("1Password item not found or ambiguous. Use the item ID or op://<vault>/<item>.");
    }
    return fail("1Password CLI failed to read the item.");
  }

  const credential = toCredential(JSON.parse(json), url);
  if (!credential.username || !credential.password) {
    return fail("1Password item has no username or password field.");
  }
  return reply({ success: true, credential });
};

const main = async () => {
  const input = await readStdin();
  if (input.protocol !== PROTOCOL) return fail("Unsupported plugin protocol.");

  switch (input.type) {
    case "plugin.manifest":
      return reply({
        success: true,
        manifest: {
          name: "1password",
          capabilities: ["credential.read"],
          description: "Resolve login credentials from 1Password via the op CLI",
        },
      });
    case "credential.resolve":
      return resolveCredential(input.request ?? {});
    default:
      return fail(`Unsupported request type: ${input.type}`);
  }
};

main().catch(() => fail("1Password plugin crashed."));
