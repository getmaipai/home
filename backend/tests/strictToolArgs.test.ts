// STRICT-ARGS-01: a model whose record says its engine enforces tool argument schemas at sample time is sent `strict: true` on every
// tool definition; every other model is sent the definitions exactly as before (so the tools block, and the prompt cache with it, is unchanged).
import { afterEach, describe, expect, test } from "bun:test";
import { toToolDefinition, toolDefinitionsFor, type ToolSpec } from "@/lib/llm";
import { chatCatalogEntry, strictToolArgsFor } from "@/lib/modelCatalog";

const specs: ToolSpec[] = [
  { id: "set_light", description: "Set a light.", args: { type: "object", required: ["room"], properties: { room: { type: "string", enum: ["kitchen", "garage"] } } } },
  { id: "lookup", description: "Look something up.", args: { type: "object", properties: { q: { type: "string" } } } },
];
const MODEL = "qwen3-8b-instruct-q4-k-m";
const entry = () => chatCatalogEntry(MODEL)!;
let saved: boolean | undefined;
afterEach(() => { if (saved !== undefined) entry().turn_budget!.strict_tool_args = saved; saved = undefined; });

describe("strict tool arguments follow the model's record", () => {
  test("no record, an unknown id and a record that does not say get no flag", () => {
    expect(strictToolArgsFor(undefined)).toBe(false);
    expect(strictToolArgsFor("no-such-model")).toBe(false);
    expect(entry().turn_budget?.strict_tool_args).toBeFalsy();
    expect(toolDefinitionsFor(specs, MODEL)).toEqual(specs.map((s) => toToolDefinition(s)));
    expect(JSON.stringify(toolDefinitionsFor(specs, MODEL))).not.toContain("strict");
  });

  test("a record with strict_tool_args true sends strict true on every definition and changes nothing else", () => {
    saved = entry().turn_budget?.strict_tool_args ?? false;
    entry().turn_budget!.strict_tool_args = true;
    expect(strictToolArgsFor(MODEL)).toBe(true);
    const defs = toolDefinitionsFor(specs, MODEL);
    expect(defs.every((d) => d.function.strict === true)).toBe(true);
    expect(defs.map((d) => ({ ...d, function: { ...d.function, strict: undefined } }))).toEqual(specs.map((s) => ({ ...toToolDefinition(s), function: { ...toToolDefinition(s).function, strict: undefined } })));
  });

  test("toToolDefinition itself never adds the flag (callers that map it by index stay safe)", () => {
    expect(specs.map(toToolDefinition).some((d) => "strict" in d.function)).toBe(false);
  });
});
