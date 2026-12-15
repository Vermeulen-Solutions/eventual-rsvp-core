/**
 * Legacy source-install transform for `@vermeulen.solutions/eventual/install`. Registry installs
 * never execute this file; the host renders plugin panels directly.
 *
 * Blocks 1.2-1.3 render a form block as <form> inside the content editor's
 * <form>. Blocks 1.4+ render a div[role="group"] with its own Enter handling.
 * This patches both shapes plus Eventual-specific form state and date-label
 * behaviour that the host renderer does not provide.
 */
import { fileURLToPath } from "node:url";
const warned = new Set();
export function warnOnce(message) {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn("[eventual] " + message);
}
const presentationModule = fileURLToPath(new URL("./editor-i18n.mjs",import.meta.url)).replaceAll("\\","/");
export function patchEmbeddedBlockForms(source) {
  const marker = "function FormBlockComponent({ block, onAction }) {";
  const start = source.indexOf(marker);
  if (start < 0)
    throw new Error(
      "Unsupported EmDash Block Kit renderer: FormBlockComponent changed.",
    );
  const end = source.indexOf("\n//#endregion", start);
  if (end < 0) throw new Error("Unsupported EmDash Block Kit form boundary.");
  let component = source.slice(start, end);
  const initializer =
    "const [values, setValues] = useState(() => getInitialValues(block.fields));";
  if (!component.includes(initializer))
    throw new Error("Unsupported EmDash Block Kit form state initializer.");
  component = component.replace(
    initializer,
    initializer +
      "\n useEffect(() => setValues(getInitialValues(block.fields)), [block.fields]);",
  );
  const legacyForm =
    component.includes('jsxs("form", {') &&
    component.includes("onSubmit: handleSubmit,") &&
    component.includes('type: "submit",') &&
    component.includes("e.preventDefault();");
  const modernForm =
    !component.includes('jsxs("form", {') &&
    component.includes('role: "group"') &&
    component.includes('type: "button"') &&
    component.includes("onClick: handleClick");
  if (!legacyForm && !modernForm)
    throw new Error("Unsupported EmDash Block Kit form renderer.");
  const fieldKey = "}, field.action_id);";
  if (!component.includes(fieldKey))
    throw new Error("Unsupported EmDash Block Kit form field key.");
  component = component.replace(
    fieldKey,
    '}, field.action_id + JSON.stringify(field.initial_value));',
  );
  if (legacyForm) {
    for (const needle of [
      "e.preventDefault();",
      'jsxs("form", {',
      "onSubmit: handleSubmit,",
      'type: "submit",',
    ]) {
      if (!component.includes(needle))
        throw new Error("Unsupported EmDash Block Kit form: " + needle);
    }
    component = component.replace(
      "e.preventDefault();",
      `e.preventDefault();
  e.stopPropagation();
  const root=e.currentTarget.closest('[data-eventual-block-form]');
  const invalid=root?.querySelector(':invalid');
  if (invalid) { invalid.reportValidity?.(); return; }`,
    );
    component = component
      .replace('jsxs("form", {', 'jsxs("div", {')
      .replace(
        "onSubmit: handleSubmit,",
        `role: "group",
  "data-eventual-block-form": "",
  onKeyDown: (event) => {
   if (event.key === "Enter" && !event.defaultPrevented && !event.isComposing && event.target.tagName !== "TEXTAREA" && event.target.tagName !== "BUTTON" && event.target.getAttribute("role") !== "combobox") handleSubmit(event);
  },`,
      )
      .replace('type: "submit",', 'type: "button", onClick: handleSubmit,');
  }
  let patched = source.slice(0, start) + component + source.slice(end);
  // The 1.2/1.3 renderer omits the option key, producing warnings on every
  // venue choice. Use its stable value, including the empty "no venue" option.
  const optionKey = "children: item.label\n\t\t})";
  if (patched.includes(optionKey))
    patched = patched.replace(
      optionKey,
      "children: item.label\n\t\t}, item.value)",
    );
  const dateMarker =
    "function DateInputElementComponent({ element, onAction, onChange }) {";
  const dateStart = patched.indexOf(dateMarker),
    dateEnd = patched.indexOf("\n//#endregion", dateStart);
  if (dateStart < 0 || dateEnd < 0)
    throw new Error("Unsupported Block Kit date input.");
  const date = patched.slice(dateStart, dateEnd);
  if (!date.includes('jsx("label", {') || !date.includes('type: "date",'))
    throw new Error("Unsupported Block Kit date label.");
  patched =
    patched.slice(0, dateStart) +
    date
      .replace(dateMarker, dateMarker + "\n const eventualDateId=useId();")
      .replace('jsx("label", {', 'jsx("label", { htmlFor:eventualDateId,')
      .replace('type: "date",', 'type: "date", id:eventualDateId,') +
    patched.slice(dateEnd);
  return addUseIdImport(patched);
}

function addUseIdImport(source) {
  const reactImport = /import \{([^}]+)\} from "react";/;
  const match = source.match(reactImport);
  if (!match) throw new Error("Unsupported Block Kit React import.");
  const names = match[1].split(",").map((name) => name.trim());
  if (names.includes("useId")) return source;
  names.push("useId");
  return source.replace(
    reactImport,
    `import { ${names.join(", ")} } from "react";`,
  );
}
/**
 * Apply an adapter patch, or leave the host module untouched when its build is not one we recognise.
 * A newer EmDash then shows stock editor behaviour (untranslated labels, host form handling) instead
 * of failing the whole site build.
 */
export function patchOrPassThrough(patch, source, what, warn = warnOnce) {
  try { return { code: patch(source), map: null }; }
  catch (error) {
    warn(`${what} did not match this EmDash build (${error.message}); using the stock EmDash editor for it. Check the event editor and report the EmDash version.`);
    return null;
  }
}
export function eventualEditorCompatibility() {
  let command = "serve";
  return {
    name: "eventual-embedded-block-forms-1.0.1",
    enforce: "pre",
    config(_config, env = { command: "serve" }) {
      command = env.command ?? "serve";
      // Keep core's admin prebundle (including its CommonJS dependencies) and
      // apply presentation before optimization in dev. Production builds use
      // the regular transform below; applying both duplicates the admin module.
      return { optimizeDeps: { exclude: ["@emdash-cms/blocks"], rolldownOptions: {plugins:[{name:"eventual-admin-presentation-1.0.1", transform(source,id) {
        if (command !== "serve") return null;
        if (isAdminPresentationModule(id.replaceAll("\\", "/").split("?")[0], source)) return patchOrPassThrough(patchEventualPresentation, source, "Eventual's admin presentation adapter");
        return null;
      }}]} } };
    },
    transform(source, id) {
      const path = id.replaceAll("\\", "/").split("?")[0];
      if (path.includes("/@emdash-cms/admin/dist/"))
        return command === "serve" || !isAdminPresentationModule(path, source)
          ? null
          : patchOrPassThrough(patchEventualPresentation, source, "Eventual's admin presentation adapter");
      if (
        !id
          .replaceAll("\\", "/")
          .split("?")[0]
          .endsWith("/@emdash-cms/blocks/dist/index.js")
      )
        return null;
      return patchOrPassThrough(patchEmbeddedBlockForms, source, "Eventual's Block Kit form adapter");
    },
  };
}

/**
 * Which admin module carries the content editor. Admin 1.2-1.5 ship it in dist/index.js; from
 * 1.6 that file only re-exports, and the editor lives in a hashed chunk (dist/App-<hash>.js).
 * Returns true when this module should be patched (a mismatch then warns), false to skip it.
 */
export function isAdminPresentationModule(path, source) {
  if (!/\/@emdash-cms\/admin\/dist\/[^/]+\.js$/.test(path)) return false;
  if (source.includes("function ContentEditPage() {")) return true;
  // The entry of a chunked build: nothing to patch here. Any other entry shape is unknown, so it
  // goes to the adapter, which reports the mismatch.
  return path.endsWith("/dist/index.js") && !/from "\.\/App-[\w-]+\.js";/.test(source);
}

/** Replace one required piece of host code; `needles` lists the shapes of each tested build. */
function replaceRequired(source, needles, replace, what) {
  for (const needle of [needles].flat()) {
    const at = source.indexOf(needle);
    if (at >= 0) return source.slice(0, at) + replace(needle) + source.slice(at + needle.length);
  }
  throw new Error("Unsupported " + what + ".");
}

/**
 * Presentation adapter for the tested admin builds (1.2.0, 1.4.0, 1.5.0, 1.6.0, 1.7.1, 1.8.0). It only
 * changes what the editor shows for Eventual's own fields; RPC, drafts and receipts stay untouched.
 * Every edit is required: a build that misses one is left to EmDash (patchOrPassThrough warns).
 */
export function patchEventualPresentation(source) {
  if (!source.includes("function ContentEditPage() {")) throw new Error("Unsupported EmDash admin presentation adapter: no content editor in this module. Use the tested compatibility matrix.");
  const original = [
    'import { BlockRenderer, isSafePluginPagePath, normalizePluginPagePath } from "@emdash-cms/blocks";',
    'import { BlockRenderer, findDarkVariantErrors, isSafePluginPagePath, normalizePluginPagePath } from "@emdash-cms/blocks";',
  ];
  let patched = replaceRequired(source, original, needle => needle.replace("{ BlockRenderer,", "{ BlockRenderer as EventualOriginalBlockRenderer,") + `
import { localizeEventualBlocks, draftSummary as eventualDraftSummary, editorText as eventualEditorText, loadEditorCatalog as eventualLoadCatalog, onEditorCatalog as eventualOnCatalog } from ${JSON.stringify(presentationModule)};
function BlockRenderer(props) {
 const {locale}=useLocale();
 const [eventualCatalogTick,eventualSetCatalogTick]=React$1.useState(0);
 React$1.useEffect(()=>{ const off=eventualOnCatalog(()=>eventualSetCatalogTick(n=>n+1)); eventualLoadCatalog(locale); return off; },[locale]);
 const blocks=React$1.useMemo(()=>localizeEventualBlocks(props.blocks, locale), [props.blocks,locale,eventualCatalogTick]);
 return jsx(EventualOriginalBlockRenderer, {...props,blocks});
}`, "Block Kit import");
  // 1.5 dropped the unused `reserveHeaderEnd` prop from the panel host.
  patched = replaceRequired(patched, [
    'function SandboxedContentEditorPanel({ pluginId, panelId, title, collection, entryId, locale, versionToken, draftAccess, captureDraft, onDraftResponse, onEntryRefresh, reserveHeaderEnd = false }) {',
    'function SandboxedContentEditorPanel({ pluginId, panelId, title, collection, entryId, locale, versionToken, draftAccess, captureDraft, onDraftResponse, onEntryRefresh }) {',
  ], panel => panel + '\n const {locale: eventualUiLocale}=useLocale();\n if(pluginId === "eventual") title=eventualEditorText(title,eventualUiLocale);', "plugin panel host");
  patched = replaceRequired(patched, 'return field?.label || slug.charAt(0).toUpperCase() + slug.slice(1);',
    () => 'const label=field?.label || slug.charAt(0).toUpperCase() + slug.slice(1); return field?.options?.eventualEditor ? eventualEditorText(label,i18n.locale) : label;', "field label");
  // Errors the editor page shows (publish, schedule, save) carry Eventual's hook reasons as their
  // message. ContentEditPage's local i18n is the content configuration, not Lingui; the field
  // set is read when an error arrives, after the page has rendered.
  const pageStart = patched.indexOf("function ContentEditPage() {"), pageEnd = patched.indexOf("\n//#endregion", pageStart);
  if (pageEnd < 0) throw new Error("Unsupported content edit page boundary.");
  let page = patched.slice(pageStart, pageEnd);
  const hostError = "error instanceof Error ? error.message :";
  if (!page.includes('id: "pxQAFW"') || !page.includes(hostError) || !page.includes("collectionFields")) throw new Error("Unsupported content edit page errors.");
  page = page.replace("function ContentEditPage() {", 'function ContentEditPage() {\n const {locale:eventualPageUiLocale}=useLocale(); const eventualErrorText=message=>collectionFields?.start?.options?.eventualEditor ? eventualEditorText(message,eventualPageUiLocale) : message;')
    .replaceAll(hostError, "error instanceof Error ? eventualErrorText(error.message) :");
  patched = patched.slice(0, pageStart) + page + patched.slice(pageEnd);
  // Draft review: Eventual's labels and readable values; the applied operations stay the host's.
  const preview = 'function EditorDraftPatchPreview({ operations, fields, currentValues, onApply, onClose }) {';
  patched = replaceRequired(patched, preview + '\n\tconst { _: _t } = useLingui();', () => preview + '\n const {locale: eventualPreviewLocale}=useLocale(); const eventualPreview=fields.start?.options?.eventualEditor===true;\n const {_: eventualOriginalT}=useLingui(); const _t=eventualPreview ? message=>eventualEditorText(eventualOriginalT(message), eventualPreviewLocale):eventualOriginalT;', "draft review");
  patched = replaceRequired(patched, 'children: fields[operation.field]?.label ?? operation.field', needle => 'children: eventualPreview ? eventualEditorText(fields[operation.field]?.label ?? operation.field,eventualPreviewLocale) : ' + needle.slice("children: ".length), "draft review label");
  // 1.7 replaced summarize(value) with describe(value, field).
  for (const [value, which] of [["currentValues[operation.field]", "before"], ['operation.op === "clear" ? null : operation.value', "after"]])
    patched = replaceRequired(patched, [`children: summarize(${value})`, `children: describe(${value}, fields[operation.field])`],
      needle => `children: eventualPreview ? eventualDraftSummary(operation.field,${value},eventualPreviewLocale,currentValues.timezone) : ` + needle.slice("children: ".length), `draft review ${which} value`);
  return patched;
}
