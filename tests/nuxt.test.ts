import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { nuxtComponentFile, nuxtComponentName, nuxtUnfoundNote } from "../src/nuxt";
import { buildScriptModule, parseVueSfc } from "../src/parse-vue-sfc";

let root: string;

function write(rel: string, content = "<template><i /></template>") {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "eventra-nuxt-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("nuxtComponentName", () => {
  it("names a component by its folders and file, as Nuxt does", () => {
    expect(nuxtComponentName("Button.vue")).toBe("Button");
    expect(nuxtComponentName("base/Button.vue")).toBe("BaseButton");
    expect(nuxtComponentName("base/BaseButton.vue")).toBe("BaseButton");
    expect(nuxtComponentName("base/foo/Button.vue")).toBe("BaseFooButton");
    expect(nuxtComponentName("form/index.vue")).toBe("Form");
    expect(nuxtComponentName("my-forms/text-input.vue")).toBe("MyFormsTextInput");
  });
});

describe("nuxtComponentFile", () => {
  it("finds the file for a PascalCase, a kebab-case and a Lazy tag, in components/ and app/components/", () => {
    write("nuxt.config.ts", "export default {}");
    write("components/base/Button.vue");
    write("app/components/Card.vue");
    const page = path.join(root, "pages/index.vue");
    expect(nuxtComponentFile("BaseButton", page)).toBe(path.join(root, "components/base/Button.vue"));
    expect(nuxtComponentFile("base-button", page)).toBe(path.join(root, "components/base/Button.vue"));
    expect(nuxtComponentFile("LazyBaseButton", page)).toBe(path.join(root, "components/base/Button.vue"));
    expect(nuxtComponentFile("Card", page)).toBe(path.join(root, "app/components/Card.vue"));
  });

  it("finds nothing outside a Nuxt project, for an HTML tag, or for a name with no file", () => {
    write("components/Button.vue");
    expect(nuxtComponentFile("Button", path.join(root, "pages/index.vue"))).toBeNull();
    write("nuxt.config.ts", "export default {}");
    write("components/Button.vue");
    expect(nuxtComponentFile("button", path.join(root, "pages/x.vue"))).toBeNull();
    expect(nuxtComponentFile("Missing", path.join(root, "pages/y.vue"))).toBeNull();
  });
});

describe("a Nuxt component used with no import", () => {
  it("is imported and called with its props, like an imported one", () => {
    write("nuxt.config.ts", "export default {}");
    write("components/base/Button.vue");
    const page = path.join(root, "pages/index.vue");
    const source = `<template><BaseButton track="checkout.cta" :label="text" /><base-button track="again" /><button track="no" /></template>\n<script setup lang="ts">\nconst text = "t";\n</script>`;
    const content = buildScriptModule(parseVueSfc(source, page), page);
    expect(content).toContain(`import __eventraNuxt0 from "../components/base/Button.vue";`);
    expect(content).toContain(`__eventraNuxt0({ track: "checkout.cta", label: (text\n) });`);
    expect(content).toContain(`__eventraNuxt0({ track: "again" });`);
    expect(content.match(/import __eventraNuxt/g)).toHaveLength(1);
  });

  it("keeps an explicit import first, and is not used outside Nuxt", () => {
    write("components/Button.vue");
    const page = path.join(root, "pages/index.vue");
    const source = `<template><Button track="x" /></template>`;
    expect(buildScriptModule(parseVueSfc(source, page), page)).not.toContain("__eventraNuxt");
    write("nuxt.config.ts", "export default {}");
    const imported = `<template><Button track="x" /></template>\n<script setup>\nimport Button from "./Own.vue";\n</script>`;
    const content = buildScriptModule(parseVueSfc(imported, page), page);
    expect(content).not.toContain("__eventraNuxt");
    expect(content).toContain(`Button({ track: "x" });`);
  });
});

describe("the component list Nuxt generates (.nuxt/components.d.ts)", () => {
  const LIST_V4 = (entries: string) => `import type { DefineComponent } from 'vue'\n${entries}\nexport const componentNames: string[]\n`;

  it("finds a component from a custom dir or with a prefix, which the path rule cannot know", () => {
    write("nuxt.config.ts", `export default defineNuxtConfig({ components: [{ path: "~/ui", prefix: "Ui" }] })`);
    write("ui/Button.vue");
    write(
      ".nuxt/components.d.ts",
      LIST_V4(
        [
          `export const UiButton: typeof import("../ui/Button.vue")['default']`,
          `export const LazyUiButton: LazyComponent<typeof import("../ui/Button.vue")['default']>`,
          `export const NuxtWelcome: typeof import("../node_modules/nuxt/dist/app/components/welcome.vue")['default']`,
          `export const Gone: typeof import("../ui/Gone.vue")['default']`,
        ].join("\n"),
      ),
    );
    const page = path.join(root, "pages/x.vue");
    expect(nuxtComponentFile("UiButton", page)).toBe(path.join(root, "ui/Button.vue"));
    expect(nuxtComponentFile("ui-button", path.join(root, "pages/y.vue"))).toBe(path.join(root, "ui/Button.vue"));
    expect(nuxtComponentFile("LazyUiButton", path.join(root, "pages/z.vue"))).toBe(path.join(root, "ui/Button.vue"));
    // a package's component and a file that is gone are left out
    expect(nuxtComponentFile("NuxtWelcome", path.join(root, "pages/w.vue"))).toBeNull();
    expect(nuxtComponentFile("Gone", path.join(root, "pages/v.vue"))).toBeNull();
  });

  it("reads the Nuxt 3 form, and keeps the path rule for a component the list does not have yet", () => {
    write("nuxt.config.ts", "export default {}");
    write("widgets/Chart.vue");
    write("components/Fresh.vue");
    write(".nuxt/components.d.ts", `interface _GlobalComponents {\n  'WChart': typeof import("../widgets/Chart.vue")['default']\n}\n`);
    expect(nuxtComponentFile("WChart", path.join(root, "pages/a.vue"))).toBe(path.join(root, "widgets/Chart.vue"));
    expect(nuxtComponentFile("Fresh", path.join(root, "pages/b.vue"))).toBe(path.join(root, "components/Fresh.vue"));
  });
});

describe("nuxtUnfoundNote", () => {
  it("says to run nuxt prepare when nuxt.config sets components and nothing generated the list", () => {
    write("nuxt.config.ts", `export default defineNuxtConfig({ components: [{ path: "~/ui", prefix: "Ui" }] })`);
    const note = nuxtUnfoundNote(["UiButton", "ui-card", "NuxtLink", "RouterLink", "ClientOnly", "div"], path.join(root, "pages/x.vue"));
    expect(note).toBe(`<UiButton>, <ui-card>: not found. nuxt.config sets "components", which is read from .nuxt/components.d.ts: run "nuxt prepare" so the events of these components are in the scan.`);
  });

  it("says nothing with a generated list, without a components setting, outside Nuxt, or with only built-in tags", () => {
    const page = path.join(root, "pages/x.vue");
    expect(nuxtUnfoundNote(["UiButton"], page)).toBeNull();
    write("nuxt.config.ts", "export default defineNuxtConfig({ devtools: { enabled: true } })");
    expect(nuxtUnfoundNote(["UiButton"], path.join(root, "pages/a.vue"))).toBeNull();
    fs.rmSync(path.join(root, "nuxt.config.ts"));
    write("nuxt.config.js", "export default { components: { dirs: ['~/ui'] } }");
    expect(nuxtUnfoundNote(["NuxtLink", "Transition"], path.join(root, "pages/b.vue"))).toBeNull();
    expect(nuxtUnfoundNote([], path.join(root, "pages/c.vue"))).toBeNull();
    // a project that has run nuxt prepare (another folder: a listing is kept for a few seconds)
    write("other/nuxt.config.ts", "export default { components: ['~/ui'] }");
    write("other/.nuxt/components.d.ts", "export const componentNames: string[]\n");
    expect(nuxtUnfoundNote(["UiButton"], path.join(root, "other/pages/d.vue"))).toBeNull();
  });
});

describe("the scan note for a Nuxt component that may be missed", () => {
  it("is left on the file by the transform, and only for tags with no import", async () => {
    const { transformVueSfc } = await import("../src/transform");
    write("nuxt.config.ts", `export default defineNuxtConfig({ components: [{ path: "~/ui", prefix: "Ui" }] })`);
    const file = path.join(root, "pages/index.vue");
    const source = `<script setup>import Known from "../Known.vue";</script><template><UiButton track="a" /><Known track="b" /><NuxtLink to="/" /></template>`;
    const result = await transformVueSfc({ path: file, source });
    expect(result.notes).toEqual([`<UiButton>: not found. nuxt.config sets "components", which is read from .nuxt/components.d.ts: run "nuxt prepare" so the events of these components are in the scan.`]);
  });
});
