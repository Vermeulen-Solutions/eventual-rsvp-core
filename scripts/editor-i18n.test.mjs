import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { editorText, localizeEventualBlocks, draftSummary,fillFrenchCoreMessages,loadEditorCatalog } from "../astro/editor-i18n.mjs";
import {setupI18n} from "@lingui/core";
import { patchEventualPresentation, patchOrPassThrough, isAdminPresentationModule, eventualEditorCompatibility } from "../astro/editor-compat.mjs";
import { compareVersions } from "../astro/install.mjs";
import { adapterMatrix, distModules, hostBuild } from "./host-builds.mjs";
await loadEditorCatalog("fr");
test("French presentation follows UI language and preserves editable data and row titles", () => {
  const source = [{ type: "context", block_id: "eventual-ui", text: "When" }, { type: "form", fields: [{ label: "Repeat", initial_value: "Daily", options: [{ value: "daily", label: "Daily" }] }], submit: { action_id: "apply", label: "Apply dates to draft" } }, { type: "table", columns: [{ label: "Event" }], rows: [{ title: "Repeat", status: "draft", edit: {type:"button",label:"Edit",value:"Daily"} }] }];
  const original = structuredClone(source);
  const translated = localizeEventualBlocks(source, "fr-CH");
  assert.equal(translated[0].text, "Quand");
  assert.equal(translated[1].fields[0].initial_value, "Daily");
  assert.deepEqual(translated[1].fields[0].options[0], { value: "daily", label: "Chaque jour" });
  assert.equal(translated[2].rows[0].title, "Repeat");
  assert.equal(translated[2].rows[0].status, "Brouillon");
  assert.equal(translated[2].rows[0].edit.value, "Daily");
  assert.deepEqual(source, original);
  assert.equal(localizeEventualBlocks([{ type:"header",text:"When" }], "fr")[0].text, "When");
  assert.deepEqual(localizeEventualBlocks(source, "en"), source);
});
test("narrow panels present occurrence dates without a wide table or changed recurrence IDs",()=>{
  const action={type:"button",action_id:"edit-occurrence",label:"Manage date",value:"2026-11-02T10:00"};
  const source=[{type:"context",block_id:"eventual-ui"},{type:"table",rows:[{date:"2 nov. 2026",effective:"2 nov. 2026",status:"scheduled",action}]}];
  const result=localizeEventualBlocks(source,"fr");
  assert.equal(result.some(block=>block.type === "table"),false);
  assert.deepEqual(result[1].fields,[{label:"Date",value:"2 nov. 2026"}]);
  assert.equal(result[2].elements[0].value,action.value);
  assert.equal(source[1].rows[0].action.label,"Manage date");
});
test("French catalog repairs preserve host translations and English messages",()=>{
  const i18n=setupI18n({locale:"fr",messages:{fr:{xVT291:["Live version"],vaizKG:["Publication personnalisée"]},en:{xVT291:["Live version"]}}});
  assert.equal(fillFrenchCoreMessages(i18n),true);
  assert.equal(i18n._("xVT291"),"Version publiée");
  assert.equal(i18n._("vaizKG"),"Publication personnalisée");
  assert.equal(fillFrenchCoreMessages(i18n),false);
  i18n.activate("en");assert.equal(fillFrenchCoreMessages(i18n),false);assert.equal(i18n._("xVT291"),"Live version");
});
test("recurrence summaries explain weekdays and monthly missing-day behavior", () => {
  assert.equal(editorText("every 2 weeks on Monday, Thursday through 2026-12-17", "fr"), "Toutes les 2 semaines, le lundi et jeudi jusqu’au 17 décembre 2026");
  assert.equal(editorText("monthly on last monday through 2026-12-17", "fr"), "Chaque mois, le dernier lundi jusqu’au 17 décembre 2026");
  assert.match(editorText("monthly on day 31 (use last day if missing) through 2026-12-17", "fr"), /dernier jour du mois/);
});
// Real admin builds from the registry (scripts/host-builds.mjs). From 1.6 the editor moved out of
// dist/index.js into a hashed App chunk; before this matrix the adapter silently missed it there.
const adminBuilds = adapterMatrix.map(version => {
  const modules = distModules(hostBuild("@emdash-cms/admin", version));
  const editor = modules.filter(([path, code]) => isAdminPresentationModule("/site/node_modules/@emdash-cms/admin/dist/" + path, code));
  return { version, modules, editor };
});
const editPage = code => code.slice(code.indexOf("function ContentEditPage() {"), code.indexOf("\n//#endregion", code.indexOf("function ContentEditPage() {")));
test("the admin adapter localizes presentation on every tested EmDash build and leaves the rest alone", () => {
  for (const { version, modules, editor } of adminBuilds) {
    assert.equal(editor.length, 1, `${version}: exactly one admin module carries the content editor`);
    const [[path, source]] = editor;
    assert.equal(path, compareVersions(version, "1.6.0") < 0 ? "index.js" : path.match(/^App-[\w-]+\.js$/)?.[0], `${version}: patched module`);
    const translated = patchEventualPresentation(source);
    for (const marker of [/localizeEventualBlocks/, /EventualOriginalBlockRenderer/, /if\(pluginId === "eventual"\) title=eventualEditorText\(title,eventualUiLocale\)/,
      /field\?\.options\?\.eventualEditor \? eventualEditorText\(label,i18n\.locale\)/, /eventualOriginalT/, /eventualPreview \? eventualEditorText\(fields\[operation\.field\]/,
      /id: "pxQAFW",\s*message: "Failed to publish"\s*\}\),\s*description: error instanceof Error \? eventualErrorText\(error\.message\)/])
      assert.match(translated, marker, `${version}: ${marker}`);
    assert.equal(translated.match(/eventualDraftSummary\(operation\.field,/g)?.length, 2, `${version}: before and after values`);
    assert.equal(editPage(translated).includes("error instanceof Error ? error.message :"), false, `${version}: every editor error passes through Eventual's text`);
    assert.equal(translated.includes("eventualEditorText(error.message,i18n.locale)"), false);
    // Presentation only: the host's draft, RPC and receipt code is kept as shipped.
    for (const call of ["onDraftResponse(", "apiFetch(", "captureDraft(", "onApply"])
      assert.equal(translated.split(call).length, source.split(call).length, `${version}: ${call}`);
    const file = join(mkdtempSync(join(tmpdir(), "eventual-admin-")), "patched.mjs");
    writeFileSync(file, translated);
    execFileSync(process.execPath, ["--check", file]);
    // The vite plugin patches only that module; a chunked build's entry passes through silently.
    const plugin = eventualEditorCompatibility();
    plugin.config({}, { command: "build" });
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = message => warnings.push(message);
    try {
      for (const [modulePath, code] of modules) {
        const result = plugin.transform(code, "C:\\site\\node_modules\\@emdash-cms\\admin\\dist\\" + modulePath.replaceAll("/", "\\"));
        assert.equal(result?.code ?? null, modulePath === path ? translated : null, `${version}: ${modulePath}`);
      }
    } finally { console.warn = originalWarn; }
    assert.deepEqual(warnings, [], `${version}: no adapter warning`);
  }
  assert.throws(() => patchEventualPresentation("different build"), /Unsupported/);
});
test("each tested admin build has a shape the adapter knows, and a missing piece fails the whole adapter", () => {
  const shapes = Object.fromEntries(adminBuilds.map(({ version, editor: [[, code]] }) => [version, [
    code.includes("onEntryRefresh, reserveHeaderEnd = false }) {") ? "panel 1.4" : "panel 1.5",
    code.includes("children: describe(currentValues[operation.field], fields[operation.field])") ? "describe" : "summarize",
  ].join(", ")]));
  assert.deepEqual(shapes, {
    "1.2.0": "panel 1.4, summarize", "1.4.0": "panel 1.4, summarize", "1.5.0": "panel 1.5, summarize",
    "1.6.0": "panel 1.5, summarize", "1.7.1": "panel 1.5, describe", "1.8.0": "panel 1.5, describe",
  });
  // 1.5 once lost the translated publish errors without a warning. Each required piece now
  // refuses the build instead, so patchOrPassThrough reports it and EmDash's editor is used.
  const [[, newest]] = adminBuilds.at(-1).editor;
  for (const [piece, needle] of [["Block Kit import", "import { BlockRenderer,"], ["plugin panel host", "function SandboxedContentEditorPanel("],
    ["field label", "return field?.label ||"], ["content edit page errors", 'id: "pxQAFW"'], ["draft review", "function EditorDraftPatchPreview("],
    ["draft review label", "children: fields[operation.field]?.label"], ["draft review before value", "children: describe(currentValues"],
    ["draft review after value", 'children: describe(operation.op === "clear"']]) {
    assert.ok(newest.includes(needle), needle);
    assert.throws(() => patchEventualPresentation(newest.replaceAll(needle, "changed" + needle.slice(7))), new RegExp("Unsupported " + piece), piece);
  }
  const warnings = [];
  assert.equal(patchOrPassThrough(patchEventualPresentation, newest.replaceAll('id: "pxQAFW"', 'id: "changed"'), "admin adapter", message => warnings.push(message)), null);
  assert.match(warnings[0], /admin adapter did not match this EmDash build \(Unsupported content edit page errors/);
});
test("draft review shows names, civil dates and human recurrence without changing values", () => {
  localizeEventualBlocks([{type:"context",block_id:"eventual-ui"},{type:"combobox",action_id:"venue",options:[{value:"stable-row",label:"School — Rue de l’École [EN]"}]}],"fr");
  assert.equal(draftSummary("venue_id","stable-row","fr"),"School — Rue de l’École [EN]");
  const rule={frequency:"weekly",interval:2,weekdays:["monday"],until:"2030-12-01"};
  const source=JSON.stringify(rule);
  assert.match(draftSummary("recurrence",source,"fr"),/^Toutes les 2 semaines, le lundi jusqu’au/);
  assert.equal(JSON.stringify(rule),source);
  assert.equal(draftSummary("categories","[]","fr"),"—");
  assert.equal(draftSummary("start_date","2030-11-04","fr","America/New_York"),"4 novembre 2030");
  assert.match(draftSummary("exceptions",[{recurrenceId:"2030-11-04T11:00",status:"cancelled"}],"fr"),/Annulé/);
  const changed=draftSummary("exceptions",[{recurrenceId:"2030-11-04T11:00",status:"modified",overrides:{start:"2030-11-05T13:00:00Z",end:"2030-11-05T14:00:00Z",timezone:"Europe/Paris"}}],"fr");
  assert.match(changed,/Nouvelle date/);assert.match(changed,/5 novembre 2030.*14:00/);
  assert.match(draftSummary("occurrence_content",[{recurrenceId:"2030-11-04",overrides:{description:[{children:[{text:"Une annonce"}]}]}}],"fr"),/Description: Une annonce/);
  assert.match(editorText("Publish a valid referenced venue before publishing or scheduling this event.","fr"),/Publiez d’abord/);
});
