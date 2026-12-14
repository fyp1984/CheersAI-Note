import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Bundle raw YAML exactly as Vite does in the app, without starting a server.
const result = await build({
  configFile: false, logLevel: "silent", esbuild: { jsx: "automatic" },
  build: {
    ssr: fileURLToPath(new URL("../src/SkillEditor.tsx", import.meta.url)),
    write: false, rollupOptions: { external: ["react","react/jsx-runtime"], output: { format: "cjs" } },
  },
});
const exports = {};
new Function("exports", "require", result.output[0].code)(exports, createRequire(import.meta.url));

function render(skill, value, en = true) {
  return renderToStaticMarkup(createElement(exports.SkillEditor, {
    skill, value, en, onChange: () => assert.fail("Rendering modified the draft"),
  }));
}

for (const [id, version, name] of [
  ["better-notes", "", "Better Notes"],
  ["socratic-question", "", "Socratic questions"],
  ["yitang-checklist-notes", "", "Checklist notes"],
  ["yitang-checklist-notes", ".v1", "Checklist notes"],
]) {
  const path = new URL(`../../../../skills/${id}/skill${version}.yaml`, import.meta.url);
  const yaml = readFileSync(path, "utf8");
  test(id + version + " preserves original settings in English preview", () => {
    for (const source of ["builtin", "user"]) {
      const html = render({ id, source }, yaml.replaceAll("\n", "\r\n"));
      assert.match(html, /readonly/i);
      assert.ok(html.includes("name: " + name));
      assert.doesNotMatch(html, /\p{Script=Han}/u);
      for (const line of yaml.split("\n")) {
        if (!/name:|_pattern:/.test(line)) assert.ok(html.includes(line.split("#")[0].trimEnd()), line);
      }
      assert.equal(html.includes("reading_rules:"), yaml.includes("reading_rules:"));
    }
  });
  test(id + version + " shows custom and Chinese source verbatim", () => {
    const skill = { id, source: "user" };
    const custom = yaml + "\n# 保留自定义内容";
    assert.match(render(skill, custom), /保留自定义内容/);
    assert.doesNotMatch(render(skill, custom), /readonly/i);
    assert.doesNotMatch(render(skill, yaml, false), /readonly/i);
  });
}
