import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { compareVersions } from "../astro/install.mjs";
import {
  patchEmbeddedBlockForms,
  eventualEditorCompatibility,
  patchOrPassThrough,
  isAdminPresentationModule,
} from "../astro/editor-compat.mjs";

const legacyFixture = `import { useCallback, useEffect, useMemo, useState } from "react";
function FormBlockComponent({ block, onAction }) {
 const [values, setValues] = useState(() => getInitialValues(block.fields));
 function handleClick(e) {
  e.preventDefault();
  const form = e.currentTarget.form;
  if (form && !form.reportValidity()) return;
  submit();
 }
 function handleSubmit(e) {
  e.preventDefault();
  submit();
 }
 return jsxs("form", { onSubmit: handleSubmit, children: [block.fields.map((field) => {
  return jsx("div", {}, field.action_id);
 }), jsx(Button, { type: "submit", onClick: handleClick, children: block.submit.label })] });
}
//#endregion
function DateInputElementComponent({ element, onAction, onChange }) {
 return jsxs("div", { children: [jsx("label", { children: element.label }), jsx("input", { type: "date", value: "" })] });
}
//#endregion
function HeaderBlockComponent({ block }) {
 return jsx("h2", { children: block.text });
}
//#endregion
`;

const modernFixture = `import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
function FormBlockComponent({ block, onAction }) {
 const [values, setValues] = useState(() => getInitialValues(block.fields));
 function handleClick() { submit(); }
 function handleKeyDown(e) {
  if (e.key !== "Enter") return;
  e.preventDefault();
 }
 return jsx(FormOwnerContext.Provider, { value: "", children: jsxs("div", { role: "group", onKeyDown: handleKeyDown, children: [block.fields.map((field) => {
  return jsx("div", {}, field.action_id);
 }), jsx(Button, { type: "button", onClick: handleClick, children: block.submit.label })] }) });
}
//#endregion
function DateInputElementComponent({ element, onAction, onChange }) {
 return jsxs("div", { children: [jsx("label", { children: element.label }), jsx("input", { type: "date", value: "" })] });
}
//#endregion
function HeaderBlockComponent({ block }) {
 return jsx("h2", { children: block.text });
}
//#endregion
`;

function region(code, name) {
  const start = code.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} missing`);
  return code.slice(start, code.indexOf("//#endregion", start));
}

function assertCommonPatches(patched) {
  assert.ok(
    patched.includes(
      "useEffect(() => setValues(getInitialValues(block.fields)), [block.fields])",
    ),
  );
  assert.ok(
    patched.includes(
      "field.action_id + JSON.stringify(field.initial_value)",
    ),
  );
  assert.ok(patched.includes("htmlFor:eventualDateId"));
  assert.ok(patched.includes('type: "date", id:eventualDateId'));
  assert.match(
    patched.slice(0, patched.indexOf('from "react"')),
    /\buseId\b/,
  );
}

test("legacy form renderer keeps the nesting workaround", () => {
  const patched = patchEmbeddedBlockForms(legacyFixture);
  const component = region(patched, "FormBlockComponent");
  assert.ok(component.includes("e.stopPropagation()"));
  assert.ok(component.includes('jsxs("div"'));
  assert.ok(component.includes('type: "button", onClick: handleSubmit'));
  assert.ok(!component.includes('jsxs("form"'));
  assert.ok(component.includes("invalid.reportValidity"));
  assert.ok(component.includes("event.isComposing"));
  assertCommonPatches(patched);
  assert.equal(
    region(patched, "HeaderBlockComponent"),
    region(legacyFixture, "HeaderBlockComponent"),
  );
});

test("blocks 1.4 renderer is patched without the legacy form rewrite", () => {
  const patched = patchEmbeddedBlockForms(modernFixture);
  const component = region(patched, "FormBlockComponent");
  assert.ok(component.includes('role: "group"'));
  assert.ok(component.includes('type: "button", onClick: handleClick'));
  assert.ok(!component.includes("e.stopPropagation()"));
  assert.ok(!component.includes("data-eventual-block-form"));
  assert.ok(!component.includes('jsxs("form"'));
  assertCommonPatches(patched);
  assert.equal(
    region(patched, "HeaderBlockComponent"),
    region(modernFixture, "HeaderBlockComponent"),
  );
});

test("the installed renderer is patched in either supported shape", () => {
  const source = readFileSync(
    new URL(
      "../node_modules/@emdash-cms/blocks/dist/index.js",
      import.meta.url,
    ),
    "utf8",
  );
  const patched = patchEmbeddedBlockForms(source);
  const installed = region(source, "FormBlockComponent");
  const component = region(patched, "FormBlockComponent");
  assertCommonPatches(patched);
  if (installed.includes('jsxs("form", {')) {
    assert.ok(component.includes("e.stopPropagation()"));
    assert.ok(component.includes("invalid.reportValidity"));
  } else {
    assert.ok(component.includes('role: "group"'));
    assert.ok(!component.includes("data-eventual-block-form"));
    assert.ok(!component.includes("invalid.reportValidity"));
  }
  const plugin = eventualEditorCompatibility();
  assert.ok(
    plugin.config({}, { command: "serve" }).optimizeDeps.rolldownOptions
      .plugins[0].transform,
  );
  assert.equal(plugin.transform(source, "other.js"), null);
  assert.ok(
    plugin.config().optimizeDeps.exclude.includes("@emdash-cms/blocks"),
  );
  assert.equal(
    plugin.transform(
      source,
      "C:/site/node_modules/@emdash-cms/blocks/dist/index.js",
    ).code,
    patched,
  );
});

test("unsupported dependency builds are left untouched with a warning instead of failing the site build", () => {
  assert.throws(
    () => patchEmbeddedBlockForms("different renderer"),
    /Unsupported/,
  );
  const warnings = [];
  assert.equal(patchOrPassThrough(patchEmbeddedBlockForms, "different renderer", "form adapter", message => warnings.push(message)), null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /form adapter did not match this EmDash build \(Unsupported/);
  const plugin = eventualEditorCompatibility();
  plugin.config({}, { command: "build" });
  const originalWarn = console.warn;
  const logged = [];
  console.warn = message => logged.push(message);
  try {
    assert.equal(plugin.transform("different admin", "C:/site/node_modules/@emdash-cms/admin/dist/index.js"), null);
    assert.equal(plugin.transform("different renderer", "C:/site/node_modules/@emdash-cms/blocks/dist/index.js"), null);
  } finally { console.warn = originalWarn; }
  assert.equal(logged.length, 2);
});

test("the Block Kit form adapter applies to every tested EmDash build", async () => {
  const { adapterMatrix, hostBuild } = await import("./host-builds.mjs");
  for (const version of adapterMatrix) {
    const source = readFileSync(new URL("dist/index.js", pathToFileURL(hostBuild("@emdash-cms/blocks", version) + "/")), "utf8");
    const patched = patchEmbeddedBlockForms(source);
    assertCommonPatches(patched);
    const legacy = region(source, "FormBlockComponent").includes('jsxs("form", {');
    // Block Kit 1.2/1.3 render a nested <form>; 1.4 replaced it with its own role="group".
    assert.equal(legacy, version === "1.2.0", version);
    assert.equal(region(patched, "FormBlockComponent").includes("invalid.reportValidity"), legacy, version);
    // 1.7 lets number inputs take decimals (step="any"); Eventual's own server checks still
    // refuse a fractional interval or day of month.
    assert.equal(source.includes('type: "number",\n\t\tstep: "any",'), compareVersions(version, "1.7.0") >= 0, version);
  }
});

test("an admin build's entry module is skipped when the editor lives in a chunk", () => {
  const admin = "/site/node_modules/@emdash-cms/admin/dist/";
  assert.equal(isAdminPresentationModule(admin + "index.js", 'export { a as App } from "./App-CpdiRFzC.js";\nimport { t } from "./App-CpdiRFzC.js";'), false);
  assert.equal(isAdminPresentationModule(admin + "App-CpdiRFzC.js", "function ContentEditPage() {}"), true);
  assert.equal(isAdminPresentationModule(admin + "locales-BXI6DeJs.js", "export const x = 1;"), false);
  // An entry of an unknown shape goes to the adapter, which warns and leaves it alone.
  assert.equal(isAdminPresentationModule(admin + "index.js", "different admin"), true);
  assert.equal(isAdminPresentationModule("/site/node_modules/other/dist/index.js", "function ContentEditPage() {}"), false);
});
