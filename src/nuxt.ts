import fs from "node:fs";
import path from "node:path";

/**
 * Nuxt registers every `.vue` file under `components/` (`app/components/` in Nuxt 4) by a name built from its path,
 * so a page uses `<BaseButton>` with no `import`. This finds that file the way Nuxt names it: the folders and the
 * file name in PascalCase, a folder name the file name already starts with written once
 * (`components/base/BaseButton.vue` is `BaseButton`, `components/base/Button.vue` is `BaseButton` too), `index.vue`
 * named after its folder, and `Lazy` in front of any name. Custom `components` dirs or prefixes in `nuxt.config`
 * are not read.
 */

const CONFIG_FILES = ["nuxt.config.ts", "nuxt.config.js", "nuxt.config.mjs", "nuxt.config.mts"];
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

const listings = new Map<string, { readonly at: number; readonly byName: ReadonlyMap<string, string> }>();

/** Component name -> file, for the Nuxt project at `root`. The first file in path order wins a name, as in Nuxt. */
function componentsOf(root: string): ReadonlyMap<string, string> {
  const cached = listings.get(root);
  if (cached && Date.now() - cached.at < LISTING_TTL_MS) return cached.byName;
  const byName = new Map<string, string>();
  for (const dir of COMPONENT_DIRS) {
    const base = path.join(root, dir);
    const files: string[] = [];
    listVueFiles(base, 0, files);
    for (const file of files) {
      const name = nuxtComponentName(path.relative(base, file));
      if (name && !byName.has(name)) byName.set(name, file);
    }
  }
  listings.set(root, { at: Date.now(), byName });
  return byName;
}

/**
 * The file of the auto-imported component a tag stands for, or null. Only a tag written as a component
 * (`BaseButton`, `base-button`, `LazyBaseButton`) is looked up: a lowercase tag with no hyphen is an HTML element.
 */
export function nuxtComponentFile(tag: string, fromFile: string): string | null {
  if (!/^[A-Z]/.test(tag) && !tag.includes("-")) return null;
  const root = nuxtRoot(fromFile);
  if (!root) return null;
  const name = pascal(tag);
  const components = componentsOf(root);
  return components.get(name) ?? (name.startsWith("Lazy") ? components.get(name.slice(4)) ?? null : null);
}
