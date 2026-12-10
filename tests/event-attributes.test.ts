import { describe, expect, it } from "vitest";

import { parseVueSfc } from "../src/parse-vue-sfc";
import { transformVueSfc } from "../src/transform";

const SFC = `<template><button data-track="op.literal" /><i :data-track="name" /><b event="ev" /></template>
<script setup lang="ts">const name = "op.bound";</script>`;

describe("event attributes named by the host CLI", () => {
  it("reads only `event` when none are named (an older CLI)", () => {
    expect(parseVueSfc(SFC, "/p/A.vue").templateEvents).toEqual([{ kind: "literal", value: "ev" }]);
  });

  it("reads every named attribute, literal and bound", () => {
    expect(parseVueSfc(SFC, "/p/A.vue", ["event", "data-track"]).templateEvents).toEqual([
      { kind: "literal", value: "op.literal" },
      { kind: "dynamic", value: "name" },
      { kind: "literal", value: "ev" },
    ]);
  });

  it("takes them from the transform input", async () => {
    const { modules } = await transformVueSfc({ path: "/p/A.vue", source: SFC, eventAttributes: ["event", "data-track"] });
    expect(modules[0]!.content).toContain(`"op.literal"`);
  });
});
