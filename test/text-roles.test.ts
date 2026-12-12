// "austere-axi/text-roles" (src/shared/text-roles.ts): every component of the library and of the
// bundled packs says how its arguments read as plain text, and each role fits the argument's type.
import assert from "node:assert/strict";
import fs from "node:fs";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadLibrary } from "../scripts/lib/plugins.ts";
import type { LoadedLibrary } from "../scripts/lib/plugins.ts";
import { ROLES, TEXT_ROLES } from "../src/shared/text-roles.ts";
import type { TextRole } from "../types/text-roles.d.ts";

interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
}

let lib: LoadedLibrary;
let defs: Record<string, { properties: Record<string, Schema> }>;
before(async () => {
  lib = await loadLibrary();
  defs = lib.schema().$defs as typeof defs;
});

const components = () => Object.keys(lib.austereLibrary.components);

/** What an argument's values can be: "string", "number", "boolean", "enum", "object", "any", or "<Component>". */
function kinds(s: Schema | undefined, out = new Set<string>()): Set<string> {
  if (!s || !Object.keys(s).some((k) => k !== "default")) out.add("any");
  else if (s.$ref) out.add(s.$ref.replace("#/$defs/", ""));
  else if (s.enum || "const" in s) out.add("enum");
  else if (s.anyOf) for (const a of s.anyOf) kinds(a, out);
  else if (s.type === "array") kinds(s.items, out);
  else
    for (const t of [s.type].flat()) if (t && t !== "null") out.add(t === "integer" ? "number" : t);
  return out;
}

/** The fields of an object argument, or of each object in a list. */
const fieldsOf = (s: Schema): string[] =>
  Object.keys((s.type === "array" ? s.items : s)?.properties || {});

const STRING_ROLES = new Set<TextRole>([
  "text",
  "heading",
  "label",
  "markdown",
  "code",
  "language",
  "diff",
  "markup",
]);

test("every component has text roles, and every entry is a component", () => {
  const names = components();
  const missing = names.filter((n) => !TEXT_ROLES[n]);
  assert.deepEqual(missing, [], `no entry in src/shared/text-roles.ts: ${missing.join(", ")}`);
  const unknown = Object.keys(TEXT_ROLES).filter((n) => !names.includes(n));
  assert.deepEqual(unknown, [], `not a component: ${unknown.join(", ")}`);
});

test("each entry has one role per argument, and each role fits the argument", () => {
  const isComponent = (k: string) => k in lib.austereLibrary.components;
  for (const name of components()) {
    const props = Object.entries(defs[name].properties);
    const roles = TEXT_ROLES[name];
    if (!roles) continue; // the test above names it
    assert.equal(
      roles.length,
      props.length,
      `${name} has ${props.length} arguments (${props.map(([p]) => p).join(", ")}) and ${roles.length} roles`,
    );
    roles.forEach((role, i) => {
      const [prop, schema] = props[i];
      const at = `${name}(${prop})`;
      const k = kinds(schema);
      if (typeof role === "object") {
        assert.deepEqual(
          [...k],
          ["object"],
          `${at}: a role per field is for an object or a list of them`,
        );
        const fields = fieldsOf(schema);
        for (const [f, r] of Object.entries(role)) {
          assert.ok(fields.includes(f), `${at}: no field ${f}`);
          assert.ok(ROLES.includes(r), `${at}.${f}: ${r} is not a role`);
        }
        return;
      }
      assert.ok(ROLES.includes(role), `${at}: ${role} is not a role`);
      if (STRING_ROLES.has(role))
        assert.deepEqual([...k], ["string"], `${at} is ${role}, so a string or strings`);
      if ([...k].every((x) => x === "enum" || x === "boolean"))
        assert.equal(role, "option", `${at} takes only fixed values or a flag: option`);
      if ([...k].some(isComponent))
        assert.ok(
          ["children", "ref", "table"].includes(role),
          `${at} takes a component: children, ref or table, not ${role}`,
        );
      if (role === "children")
        assert.ok(
          [...k].some((x) => x === "any" || isComponent(x)),
          `${at} takes no component`,
        );
      if (role === "table") assert.deepEqual([...k], ["Col"], `${at}: table is a list of Col`);
      if (role === "language") assert.ok(roles.includes("code"), `${at}: language without code`);
    });
  }
});

test("Drawing's SVG is never text; its caption is", () => {
  assert.deepEqual(TEXT_ROLES.Drawing, ["markup", "text"]);
});

test("the published module (austere-axi/text-roles) imports nothing and holds the same roles", async () => {
  const code = fs.readFileSync(
    fileURLToPath(import.meta.resolve("austere-axi/text-roles")),
    "utf8",
  );
  assert.doesNotMatch(code, /\bimport\s*[{*"'(]|\bimport\s+\w|\brequire\(/);
  // Dynamic on purpose: this loads the built dist/text-roles.mjs, which `npm test` (pretest) builds.
  const pub = await import("austere-axi/text-roles");
  assert.deepEqual(pub.TEXT_ROLES, TEXT_ROLES);
  assert.deepEqual(pub.ROLES, ROLES);
});
