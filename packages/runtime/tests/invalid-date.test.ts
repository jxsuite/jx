/** A date that cannot be read is no value: one whole expression writes nothing (compiler.md §8.1). */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { describe, expect, test } from "bun:test";
import { reactive } from "@vue/reactivity";
import { bindDocumentTitle, Jx } from "../src/runtime";

try {
  GlobalRegistrator.register();
} catch {
  /* Already registered */
}
describe("a missing date in a text binding", () => {
  test("writes nothing instead of Invalid Date", async () => {
    const target = document.createElement("div");
    await Jx(
      {
        children: [
          {
            tagName: "time",
            textContent: "${new Date(state.entry.date).toLocaleDateString('en-US')}",
          },
          { tagName: "em", textContent: "${new Date(state.entry.date)}" },
          { tagName: "p", textContent: "${new Date(state.entry.date).getFullYear() || 'undated'}" },
        ],
        state: { entry: { default: {} } },
        tagName: "div",
      },
      target,
    );
    expect(target.querySelector("time")!.textContent).toBe("");
    expect(target.querySelector("em")!.textContent).toBe("");
    expect(target.querySelector("p")!.textContent).toBe("undated");
  });
});

describe("a bound date that cannot be read", () => {
  test("writes nothing through a $ref as well", async () => {
    const target = document.createElement("div");
    await Jx(
      {
        children: [{ tagName: "time", textContent: { $ref: "#/state/when" } }],
        state: { when: { default: "Invalid Date" } },
        tagName: "div",
      },
      target,
    );
    expect(target.querySelector("time")!.textContent).toBe("");
  });
});

describe("a templated page title", () => {
  test("is written once the state it reads arrives", async () => {
    document.title = "Site";
    const scope = reactive<{ entry: { title: string } | null }>({ entry: null });
    bindDocumentTitle("${state.entry.title} | Site", scope);
    expect(document.title).toBe("Site");
    scope.entry = { title: "Kitchen" };
    await Promise.resolve();
    expect(document.title).toBe("Kitchen | Site");
  });
});
