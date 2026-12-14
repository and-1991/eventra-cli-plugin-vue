import ts from "typescript";
import { describe, expect, it } from "vitest";

import { buildScriptModule, parseVueSfc } from "../src/parse-vue-sfc";

// Two components whose script has no `import` or `export` and declares the same top-level name: the virtual
// modules used to be global scripts, so the second template's `e` was the first one's and its event was lost
// (docs/TODO-NEXT.md, fixed for CLI 2.9.0). Every virtual module is now a module of its own.

/** Compiles the virtual modules together, as the CLI does, and returns what `e` in each template call refers to. */
function templateNameValues(modules: Record<string, string>, callee: string): Record<string, string | undefined> {
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, noEmit: true, allowJs: true };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) =>
    name in modules ? ts.createSourceFile(name, modules[name], version, true) : read(name, version);
  host.fileExists = (name) => name in modules || ts.sys.fileExists(name);
  const program = ts.createProgram(Object.keys(modules), options, host);
  const checker = program.getTypeChecker();
  const result: Record<string, string | undefined> = {};
  for (const name of Object.keys(modules)) {
    const source = program.getSourceFile(name)!;
    expect(ts.isExternalModule(source), `${name} is a module`).toBe(true);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText(source) === callee && node.arguments[0] && ts.isIdentifier(node.arguments[0])) {
        const declaration = checker.getSymbolAtLocation(node.arguments[0])?.valueDeclaration;
        result[name] = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer?.getText(source) : undefined;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return result;
}

const CALLEE = "__eventra_vue_template_event__";
const build = (file: string, source: string) => buildScriptModule(parseVueSfc(source, file), file);

describe("each .vue file is a module of its own", () => {
  it.each([
    ["<script setup>", (v: string) => `<script setup>\nconst e = "${v}";\n</script>\n<template><button :event="e">x</button></template>`],
    ["<script> (options API)", (v: string) => `<script>\nconst e = "${v}";\nexport default { data() { return {}; } };\n</script>\n<template><button :event="e">x</button></template>`],
    ["<script lang=ts>", (v: string) => `<script setup lang="ts">\nconst e: string = "${v}";\n</script>\n<template><button :event="e">x</button></template>`],
  ])("reads each template's own name with %s", (_label, sfc) => {
    const values = templateNameValues({ "/p/A.vue.ts": build("/p/A.vue", sfc("vue_a")), "/p/B.vue.ts": build("/p/B.vue", sfc("vue_b")) }, CALLEE);
    expect(values).toEqual({ "/p/A.vue.ts": '"vue_a"', "/p/B.vue.ts": '"vue_b"' });
  });

  it("is a module with only a script, and with an import already", () => {
    for (const source of [`<script>\nconst e = 1;\n</script>`, `<script setup>\nimport x from "./x";\nconst e = x;\n</script>\n<template><button :event="e">x</button></template>`]) {
      expect(ts.isExternalModule(ts.createSourceFile("/p/C.vue.ts", build("/p/C.vue", source), ts.ScriptTarget.ES2022, true))).toBe(true);
    }
  });
});
