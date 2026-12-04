#!/usr/bin/env node
/**
 * Compares two firewall snapshots written by firewall-snapshot.ps1.
 *
 *   node scripts/windows/firewall-compare.mjs before.json after.json [--allow-iodev]
 *
 * Reports added, removed and changed inbound rules, split into rules that belong to
 * NDI Connect (name, group or program mentions IODEV / NDI Connect) and ALL OTHER rules.
 * Exit code 0: no other rule changed. 1: a rule that is not ours changed (an installer or
 * uninstaller must never do that). 2: bad input.
 */
import { readFileSync } from "node:fs";

const OURS = /iodev|ndi connect|ndi-connect/i;
const FIELDS = ["displayName", "group", "enabled", "action", "profile", "program", "protocol", "localPort"];

export function load(path) {
  // PowerShell's Set-Content -Encoding UTF8 may add a byte-order mark.
  const snapshot = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  if (!Array.isArray(snapshot.rules)) throw new Error(`${path} is not a firewall snapshot`);
  return snapshot;
}

const isOurs = (rule) => OURS.test(`${rule.displayName} ${rule.group} ${rule.program} ${rule.name}`);

export function compare(before, after) {
  const key = (rule) => rule.name;
  const beforeMap = new Map(before.rules.map((r) => [key(r), r]));
  const afterMap = new Map(after.rules.map((r) => [key(r), r]));
  const added = after.rules.filter((r) => !beforeMap.has(key(r)));
  const removed = before.rules.filter((r) => !afterMap.has(key(r)));
  const changed = [];
  for (const rule of after.rules) {
    const old = beforeMap.get(key(rule));
    if (!old) continue;
    const differences = FIELDS.filter((f) => String(old[f] ?? "") !== String(rule[f] ?? ""));
    if (differences.length) changed.push({ rule, before: old, differences });
  }
  const split = (list, pick = (x) => x) => ({
    ours: list.filter((x) => isOurs(pick(x))),
    others: list.filter((x) => !isOurs(pick(x))),
  });
  const a = split(added);
  const r = split(removed);
  const c = split(changed, (x) => x.rule);
  const profileChanges = [];
  for (const p of after.profiles ?? []) {
    const old = (before.profiles ?? []).find((x) => x.name === p.name);
    if (old && (old.enabled !== p.enabled || old.defaultInboundAction !== p.defaultInboundAction)) {
      profileChanges.push({ profile: p.name, before: old, after: p });
    }
  }
  return {
    added: a,
    removed: r,
    changed: c,
    profileChanges,
    othersTouched: a.others.length + r.others.length + c.others.length + profileChanges.length,
  };
}

const describe = (r) =>
  `${r.displayName || r.name} | ${r.action} ${r.direction} | profile=${r.profile} | ${r.protocol || "any"}:${r.localPort || "any"} | ${r.program || "(no program)"}`;

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("firewall-compare.mjs")) {
  const [beforeFile, afterFile] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!beforeFile || !afterFile) {
    console.error("usage: firewall-compare.mjs before.json after.json");
    process.exit(2);
  }
  let before, after;
  try {
    before = load(beforeFile);
    after = load(afterFile);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  const diff = compare(before, after);
  console.log(`Before: ${before.label} (${before.takenAt}, admin=${before.machine?.isAdmin}) | After: ${after.label}`);
  const show = (title, list, fmt) => {
    console.log(`\n${title}: ${list.length}`);
    for (const item of list) console.log("  " + fmt(item));
  };
  show("NDI Connect rules ADDED", diff.added.ours, describe);
  show("NDI Connect rules REMOVED", diff.removed.ours, describe);
  show("NDI Connect rules CHANGED", diff.changed.ours, (x) => `${describe(x.rule)}  [${x.differences.join(", ")}]`);
  show("OTHER rules added", diff.added.others, describe);
  show("OTHER rules removed", diff.removed.others, describe);
  show("OTHER rules changed", diff.changed.others, (x) => `${describe(x.rule)}  [${x.differences.join(", ")}]`);
  show("Firewall profile settings changed", diff.profileChanges, (x) => `${x.profile}: ${JSON.stringify(x.before)} -> ${JSON.stringify(x.after)}`);
  console.log(
    diff.othersTouched === 0
      ? "\nPASS: no rule that does not belong to NDI Connect was added, removed or changed."
      : `\nFAIL: ${diff.othersTouched} change(s) outside NDI Connect's own rules.`
  );
  process.exit(diff.othersTouched === 0 ? 0 : 1);
}
