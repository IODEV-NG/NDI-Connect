/**
 * Contrast regression test for the connect screen's colour tokens in both themes.
 * Reads the real CSS: Phone.css supplies the dark tokens, ConnectScreen.css adds
 * its own and overrides everything under prefers-color-scheme: light.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p: string[]) => fs.readFileSync(path.join(here, ...p), "utf8");

function tokens(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1]!, m[2]!]));
}

function themes(): Record<"dark" | "light", Record<string, string>> {
  const phoneRoot = /:root\s*\{([^}]*)\}/.exec(read("..", "..", "mobile", "src", "screens", "Phone.css"))![1]!;
  const css = read("..", "src", "native", "ConnectScreen.css");
  const base = /^\.connect-screen\s*\{([^}]*)\}/m.exec(css)![1]!;
  const light = /@media \(prefers-color-scheme: light\)\s*\{\s*\.connect-screen\s*\{([^}]*)\}/.exec(css)![1]!;
  const dark = { ...tokens(phoneRoot), ...tokens(base) };
  return { dark, light: { ...dark, ...tokens(light) } };
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// [what, foreground token, background token, minimum]. 4.5 = text, 3 = UI boundary.
const PAIRS: Array<[string, string, string, number]> = [
  ["body text", "--p-text", "--p-bg", 4.5],
  ["secondary text", "--p-muted", "--p-bg", 4.5],
  ["typed text", "--p-text", "--p-surface", 4.5],
  ["placeholder", "--p-muted", "--p-surface", 4.5],
  ["input border", "--c-field-border", "--p-bg", 3],
  ["focus ring", "--p-accent", "--p-bg", 3],
  ["caret", "--p-accent", "--p-surface", 3],
  ["button text", "--c-on-accent", "--p-accent", 4.5],
  ["button text, pressed", "--c-on-accent", "--c-accent-pressed", 4.5],
  ["button text, disabled", "--c-disabled-text", "--c-disabled-bg", 4.5],
  ["button edge", "--p-accent", "--p-bg", 3],
  ["selected text", "--c-on-accent", "--p-accent", 4.5],
  ["info banner text", "--p-text", "--p-surface", 4.5],
  ["warning banner text", "--c-warn-text", "--c-warn-bg", 4.5],
  ["warning banner border", "--c-warn-border", "--p-bg", 3],
  ["error banner text", "--c-bad-text", "--c-bad-bg", 4.5],
  ["error banner border", "--c-bad-border", "--p-bg", 3],
];

for (const theme of ["dark", "light"] as const) {
  test(`${theme} theme meets contrast minimums`, () => {
    const t = themes()[theme];
    const failures: string[] = [];
    for (const [what, fg, bg, min] of PAIRS) {
      assert.ok(t[fg] && t[bg], `${theme}: missing token for ${what} (${fg} / ${bg})`);
      const value = ratio(t[fg]!, t[bg]!);
      if (value < min) failures.push(`${what}: ${value.toFixed(2)} < ${min} (${t[fg]} on ${t[bg]})`);
    }
    assert.deepEqual(failures, []);
  });
}

test("the two themes really differ: light text on dark, and dark text on light", () => {
  const { dark, light } = themes();
  assert.ok(luminance(dark["--p-text"]!) > luminance(dark["--p-bg"]!));
  assert.ok(luminance(light["--p-text"]!) < luminance(light["--p-bg"]!));
});
