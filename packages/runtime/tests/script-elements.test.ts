/**
 * `script` elements as the runtime draws them (`spec.md` §23.2): a module script is one of its
 * document's own modules and is drawn as nothing, and the code of a script that runs is never a
 * template.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { describe, expect, test } from "bun:test";
import { reactive } from "@vue/reactivity";
import { renderNode } from "../src/runtime";
import type { JxElement } from "@jxsuite/schema/types";
import type { JxScope } from "../src/types";

try {
  GlobalRegistrator.register();
} catch {
  /* Already registered */
}

/** A scope with one value a template could read. */
function scope(): JxScope {
  const values: JxScope = reactive({});
  values["count"] = 7;
  return values;
}

describe("a module script", () => {
  test("is drawn as an empty text node, and its siblings keep their places", () => {
    const def: JxElement = {
      children: [
        {
          attributes: { type: "module" },
          tagName: "script",
          textContent: "globalThis.__ranModule = true;",
        },
        { tagName: "p", textContent: "after" },
      ],
      tagName: "div",
    };
    const el = renderNode(def, scope());
    expect(el.childNodes).toHaveLength(2);
    expect(el.childNodes[0]?.nodeType).toBe(3);
    expect(el.childNodes[0]?.textContent).toBe("");
    expect([...el.childNodes].map((node) => node.nodeName)).not.toContain("SCRIPT");
    expect(el.childNodes[1]?.nodeName).toBe("P");
    expect("__ranModule" in globalThis).toBe(false);
  });

  test("with timing server is drawn as nothing too", () => {
    const node = renderNode(
      {
        attributes: { type: "module" },
        tagName: "script",
        textContent: "export async function a() {}",
        timing: "server",
      },
      scope(),
    );
    expect(node.nodeType).toBe(3);
    expect(node.textContent).toBe("");
  });

  test("with a src is a literal element", () => {
    const node = renderNode(
      { attributes: { src: "/x.js", type: "module" }, tagName: "script" },
      scope(),
    );
    expect(node.nodeName).toBe("SCRIPT");
  });
});

describe("a script that runs", () => {
  test("holds its code as written: a `${` in it is JavaScript's, not a binding", () => {
    const code = "const label = `${state.count} items`;";
    const node = renderNode({ tagName: "script", textContent: code }, scope());
    expect(node.textContent).toBe(code);
  });

  test("with a JavaScript MIME type holds its code as written too", () => {
    const code = "x(`${1 + 1}`)";
    const node = renderNode(
      { attributes: { type: "text/javascript" }, tagName: "script", textContent: code },
      scope(),
    );
    expect(node.textContent).toBe(code);
  });

  test("a data block's text is still a template", () => {
    const node = renderNode(
      {
        attributes: { type: "application/ld+json" },
        tagName: "script",
        textContent: '{"count": ${state.count}}',
      },
      scope(),
    );
    expect(node.textContent).toBe('{"count": 7}');
  });
});
