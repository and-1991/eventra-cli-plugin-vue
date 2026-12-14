import fs from "node:fs";
import path from "node:path";

/**
 * Nuxt registers every `.vue` file under `components/` (`app/components/` in Nuxt 4) by a name built from its path,
 * so a page uses `<BaseButton>` with no `import`. This finds that file the way Nuxt names it: the folders and the
 * file name in PascalCase, a folder name the file name already starts with written once
 * (`components/base/BaseButton.vue` is `BaseButton`, `components/base/Button.vue` is `BaseButton` too), `index.vue`
 * named after its folder, and `Lazy` in front of any name. Once the project has run `nuxt prepare` (or `nuxt dev`),
 * the list Nuxt itself writes to `.nuxt/components.d.ts` is read first: it holds custom `components` dirs and
 * prefixes from `nuxt.config`, which the path rule cannot know.
 */

const CONFIG_FILES = ["nuxt.config.ts", "nuxt.config.js", "nuxt.config.mjs", "nuxt.config.mts"];
// what `nuxt prepare` writes: Nuxt 3 and 4 put the list at the top of the build folder
const GENERATED_LIST = path.join(".nuxt", "components.d.ts");
// `export const BaseButton: typeof import("../components/base/Button.vue")['default']` (Nuxt 4), or
// `'BaseButton': typeof import("../components/base/Button.vue")['default']` (Nuxt 3); `Lazy` names are listed too
const GENERATED_ENTRY = /^\s*(?:export\s+const\s+)?['"]?([A-Za-z_$][\w$]*)['"]?\s*:\s*(?:LazyComponent<)?typeof\s+import\((["'])([^"'\n]+?\.vue)\2\)/gm;
// a list bigger than this is not read (a real one holds a few hundred lines)
const MAX_GENERATED_BYTES = 5_000_000;
const COMPONENT_DIRS = ["components", path.join("app", "components")];
// a project walk is never deeper than this, and never reads more files than this
const MAX_DEPTH = 12;
const MAX_FILES = 20_000;
// one listing serves every file of a scan; a later scan (`watch`) lists again, so a new component is seen
const LISTING_TTL_MS = 5_000;

const pascal = (segment: string): string =>
  segment.replace(/(?:^|[-_.\s]+)(\w)/g, (_, letter: string) => letter.toUpperCase()).replace(/[^\w$]/g, "");

/** The name Nuxt gives a component file, from its path below the components folder. */
export function nuxtComponentName(relative: string): string {
  const parts = relative.split(/[\\/]/);
  const file = parts.pop()!.replace(/\.vue$/i, "");
  const segments = [...parts.map(pascal), ...(file.toLowerCase() === "index" ? [] : [pascal(file)])];
  let name = "";
  for (const segment of segments) {
    // a segment that already starts with what is built so far replaces it (`base/BaseButton` -> `BaseButton`)
    name = name && segment.toLowerCase().startsWith(name.toLowerCase()) ? segment : name + segment;
  }
  return name;
}

/** The folder of the Nuxt project `file` is in: the nearest one up with a `nuxt.config`, or null. */
function nuxtRoot(file: string): string | null {
  let dir = path.dirname(path.resolve(file));
  for (;;) {
    if (CONFIG_FILES.some((name) => fs.existsSync(path.join(dir, name)))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function listVueFiles(dir: string, depth: number, out: string[]): void {
  if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    // a link is not followed: two links back to a parent would make the walk endless
    if (entry.isDirectory()) listVueFiles(path.join(dir, entry.name), depth + 1, out);
    else if (entry.isFile() && /\.vue$/i.test(entry.name)) out.push(path.join(dir, entry.name));
  }
}

/**
 * Component name -> file from the list Nuxt generated, or null when there is none. A component from a package
 * (`node_modules`) and a file that is no longer there (a list older than the code) are left out.
 */
function generatedComponents(root: string): Map<string, string> | null {
  const list = path.join(root, GENERATED_LIST);
  let text: string;
  try {
    if (fs.statSync(list).size > MAX_GENERATED_BYTES) return null;
    text = fs.readFileSync(list, "utf8");
  } catch {
    return null;
  }
  const byName = new Map<string, string>();
  for (const [, name, , target] of text.matchAll(GENERATED_ENTRY)) {
    const file = path.resolve(path.dirname(list), target!);
    if (byName.has(name!) || file.split(path.sep).includes("node_modules") || !fs.existsSync(file)) continue;
    byName.set(name!, file);
  }
  return byName;
}

const listings = new Map<string, { readonly at: number; readonly byName: ReadonlyMap<string, string>; readonly generated: boolean }>();

/**
 * Component name -> file, for the Nuxt project at `root`: what Nuxt generated first, then the path rule for a name
 * it does not list (a component added since). The first file in path order wins a name, as in Nuxt.
 */
function listingOf(root: string): { readonly byName: ReadonlyMap<string, string>; readonly generated: boolean } {
  const cached = listings.get(root);
  if (cached && Date.now() - cached.at < LISTING_TTL_MS) return cached;
  const generated = generatedComponents(root);
  const byName = new Map<string, string>(generated ?? []);
  for (const dir of COMPONENT_DIRS) {
    const base = path.join(root, dir);
    const files: string[] = [];
    listVueFiles(base, 0, files);
    for (const file of files) {
      const name = nuxtComponentName(path.relative(base, file));
      if (name && !byName.has(name)) byName.set(name, file);
    }
  }
  const listing = { at: Date.now(), byName, generated: generated !== null };
  listings.set(root, listing);
  return listing;
}

const looksLikeComponent = (tag: string): boolean => /^[A-Z]/.test(tag) || tag.includes("-");

// components Vue, Vue Router and Nuxt provide: never a component of the project
const BUILT_IN = /^(?:Lazy)?(?:Nuxt[A-Z]\w*|Router[A-Z]\w*|ClientOnly|DevOnly|ServerPlaceholder|Transition|TransitionGroup|KeepAlive|Teleport|Suspense|Component|Slot)$/;

/**
 * The file of the auto-imported component a tag stands for, or null. Only a tag written as a component
 * (`BaseButton`, `base-button`, `LazyBaseButton`) is looked up: a lowercase tag with no hyphen is an HTML element.
 */
export function nuxtComponentFile(tag: string, fromFile: string): string | null {
  if (!looksLikeComponent(tag)) return null;
  const root = nuxtRoot(fromFile);
  if (!root) return null;
  const name = pascal(tag);
  const components = listingOf(root).byName;
  return components.get(name) ?? (name.startsWith("Lazy") ? components.get(name.slice(4)) ?? null : null);
}

/**
 * Why tags of `fromFile` that were not found may be missed, or null. Said only when the path rule is all there is
 * and `nuxt.config` changes where components come from (`components:`): then a tag the rule cannot place is likely
 * one of them. A tag from a library looks the same, so this is a note, not an error.
 */
export function nuxtUnfoundNote(tags: readonly string[], fromFile: string): string | null {
  const unfound = [...new Set(tags.filter((tag) => looksLikeComponent(tag) && !BUILT_IN.test(pascal(tag))))];
  if (unfound.length === 0) return null;
  const root = nuxtRoot(fromFile);
  if (!root || listingOf(root).generated) return null;
  const config = CONFIG_FILES.map((name) => path.join(root, name)).find((file) => fs.existsSync(file));
  let text = "";
  try {
    text = config ? fs.readFileSync(config, "utf8") : "";
  } catch {
    return null;
  }
  if (!/\bcomponents\s*:/.test(text)) return null;
  const shown = unfound.slice(0, 5).map((tag) => `<${tag}>`).join(", ") + (unfound.length > 5 ? `, and ${unfound.length - 5} more` : "");
  return `${shown}: not found. nuxt.config sets "components", which is read from .nuxt/components.d.ts: run "nuxt prepare" so the events of these components are in the scan.`;
}
