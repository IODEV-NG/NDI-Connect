/**
 * "Change desktop" reloads the app, so it must not be reachable while the phone
 * holds a camera session. These tests render the REAL mobile screens and apply
 * the hide rules from ConnectScreen.css to each screen's root element.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire, register } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const mobile = path.resolve(here, "..", "..", "mobile");
const read = (...p: string[]) => fs.readFileSync(path.join(here, ...p), "utf8");

// The mobile components import CSS and resolve react from apps/mobile.
register(pathToFileURL(path.join(mobile, "test", "css-stub-hooks.mjs")).href);
const requireFromMobile = createRequire(path.join(mobile, "package.json"));
const React = requireFromMobile("react");
const { createElement } = React;
// tsx compiles files outside this package's tsconfig with the classic JSX runtime.
Object.assign(globalThis, { React });
const { renderToStaticMarkup } = requireFromMobile("react-dom/server");
const load = (file: string) => import(pathToFileURL(path.join(mobile, "src", file)).href);
const { PhoneCamera } = await load("screens/PhoneCamera.tsx");
const { PhonePairing } = await load("screens/PhonePairing.tsx");
const { PhoneDisconnected } = await load("screens/PhoneDisconnected.tsx");
const { deriveScreen } = await load("lib/screens.ts");

const noop = () => undefined;
type Screen = "pairing" | "waiting" | "preview" | "transmitting" | "reconnecting" | "disconnected";

function renderPairing(state: { connecting: boolean; error: string | null }, initialCode = ""): string {
  return renderToStaticMarkup(
    createElement(PhonePairing, { initialCode, initialName: "", cameraOk: true, notice: null, onPair: noop, ...state })
  );
}

function render(screen: Screen): string {
  if (screen === "pairing") return renderPairing({ connecting: false, error: null });
  if (screen === "disconnected") {
    return renderToStaticMarkup(createElement(PhoneDisconnected, { title: "Disconnected", message: "m", onPairAgain: noop }));
  }
  return renderToStaticMarkup(
    createElement(PhoneCamera, {
      mode: screen, stream: null, slot: 1, desktopName: "PC", facingMode: "environment", cameraError: null,
      cameraStarting: false, switchError: null, senderError: null, profile: "standard", transmission: null,
      reconnect: null, onStart: noop, onStop: noop, onFlip: noop, onProfile: noop, onRetryCamera: noop, onLeave: noop,
    })
  );
}

const css = read("..", "src", "native", "ConnectScreen.css").replace(/\/\*[\s\S]*?\*\//g, "");

/** Selectors (left of `~ .change-desktop`) of every rule that hides the button. */
function hidingSelectors(): string[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /display:\s*none/.test(body!))
    .flatMap(([, selectors]) => selectors!.split(","))
    .map((s) => /^\s*(.+?)\s*~\s*\.change-desktop\s*$/.exec(s)?.[1])
    .filter((s): s is string => Boolean(s));
}

/**
 * Matches a compound of `.class`, `[attr="value"]` and `:has(.class:disabled)` parts
 * against the screen's <main> (and, for :has, its descendants).
 */
function matches(selector: string, markup: string): boolean {
  const main = /^<main\b[^>]*>/.exec(markup)![0];
  const classes = (/\bclass="([^"]*)"/.exec(main)?.[1] ?? "").split(/\s+/);
  const parts = selector.match(/:has\(\.[\w-]+:disabled\)|\.[\w-]+|\[[\w-]+="[^"]*"\]/g) ?? [];
  assert.equal(parts.join(""), selector, `unsupported selector: ${selector}`);
  return parts.every((part) => {
    if (part.startsWith(":has")) {
      const wanted = /\.([\w-]+)/.exec(part)![1]!;
      return [...markup.matchAll(/<(?:input|button)\b[^>]*>/g)].some(
        ([tag]) => new RegExp(`class="[^"]*\\b${wanted}\\b`).test(tag) && /\sdisabled=""/.test(tag)
      );
    }
    return part.startsWith(".") ? classes.includes(part.slice(1)) : main.includes(part.slice(1, -1));
  });
}

const visibleOn = (markup: string) => !hidingSelectors().some((s) => matches(s, markup));
const buttonVisible = (screen: Screen) => visibleOn(render(screen));

for (const [screen, visible] of [
  ["pairing", true],
  ["disconnected", true],
  ["waiting", false],
  ["preview", false],
  ["transmitting", false],
  ["reconnecting", false],
] as const) {
  test(`Change desktop is ${visible ? "available" : "hidden"} on the ${screen} screen`, () => {
    assert.equal(buttonVisible(screen), visible);
  });
}

test("Stop then Leave, using the app's own screen rules, brings the button back", () => {
  const paired = { phase: "paired" };
  const steps = [
    deriveScreen({ link: paired, hasCameraStream: true, wantTransmit: true }), // live
    deriveScreen({ link: paired, hasCameraStream: true, wantTransmit: false }), // after Stop
    deriveScreen({ link: { phase: "idle" }, hasCameraStream: false, wantTransmit: false }), // after Leave
  ] as Screen[];
  assert.deepEqual(steps, ["transmitting", "preview", "pairing"]);
  assert.deepEqual(steps.map(buttonVisible), [false, false, true]);
  // While live there is no Leave at all: the user has to Stop first.
  assert.ok(!render("transmitting").includes("Leave"));
  assert.ok(render("transmitting").includes("Stop transmitting"));
  assert.ok(render("preview").includes("Leave this desktop"));
});

test("Change desktop is hidden while a pairing attempt is being processed", () => {
  assert.equal(visibleOn(renderPairing({ connecting: true, error: null }, "123456")), false);
});

test("it returns when the attempt fails, and stays available while only typing", () => {
  assert.equal(visibleOn(renderPairing({ connecting: false, error: "That code is not valid." }, "123456")), true);
  // An empty or partial code disables the Connect button, which must not hide it.
  assert.equal(visibleOn(renderPairing({ connecting: false, error: null }, "")), true);
  assert.equal(visibleOn(renderPairing({ connecting: false, error: null }, "12")), true);
});

test("the :has rule stands alone, so a WebView without :has keeps the other hide rules", () => {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector]) => selector!.trim());
  const withHas = rules.filter((selector) => selector.includes(":has("));
  assert.equal(withHas.length, 1);
  assert.ok(!withHas[0]!.includes(","), "must not share a selector list");
});

test("the button is rendered after the app, so the sibling selectors can apply", () => {
  const source = read("..", "src", "main-native.tsx");
  assert.ok(source.indexOf("<App />") > 0);
  assert.ok(source.indexOf("change-desktop") > source.indexOf("</ThemeProvider>"));
});

test("screens that show the button reserve a safe-area-aware row; camera screens do not", () => {
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, s]) => s!.trim().startsWith("#root > .phone"));
  assert.ok(rule, "reserved-row rule missing");
  const [, selector, body] = rule;
  for (const excluded of [".phone--stage", ".connect-screen", '[aria-labelledby="wait-heading"]']) {
    assert.ok(selector!.includes(`:not(${excluded})`), `row must not apply to ${excluded}`);
  }
  assert.match(body!, /margin-top:\s*calc\(max\(4px, env\(safe-area-inset-top, 0px\)\) \+ 48px\)/);
  assert.match(body!, /height:\s*calc\(100% - /);
});

test("the button keeps a 44px minimum touch target", () => {
  const body = /\.phone-btn\.change-desktop\s*\{([^}]*)\}/.exec(css)![1]!;
  assert.match(body, /min-height:\s*44px/);
  assert.match(body, /min-width:\s*44px/);
});
