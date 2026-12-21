/**
 * The Search panel's specimen: a query with matches in two files, and the three other states the
 * panel draws (studio.md §5.8).
 */
import { reactive } from "../reactivity";
import { defineSpecimen } from "./specimen";
import type { SearchGroupView, SearchScope } from "./panel-search";

/** Two files' matches for "pricing". */
function groups(): SearchGroupView[] {
  return [
    {
      count: "2",
      file: "content/posts/launch.md",
      fileTitle: "Open content/posts/launch.md",
      hits: [
        {
          after: " notes for the launch",
          before: "",
          detail: "title",
          id: "hit-0",
          match: "Pricing",
          title: "Pricing notes for the launch",
        },
        {
          after: " page",
          before: "Our ",
          detail: "h2 · alt",
          id: "hit-1",
          match: "pricing",
          title: "Our pricing page",
        },
      ],
    },
    {
      count: "1",
      file: "pages/about.json",
      fileTitle: "Open pages/about.json",
      hits: [
        {
          after: " tables",
          before: "We love ",
          detail: "h1",
          id: "hit-2",
          match: "pricing",
          title: "We love pricing tables",
        },
      ],
    },
  ];
}

/** A scope whose functions write the field, so typing is visible in the document. */
function scope(over: Partial<SearchScope> = {}): SearchScope {
  const state: SearchScope = reactive<SearchScope>({
    groups: groups(),
    hasProgress: false,
    hasProject: true,
    openFile: () => {},
    openHit: () => {},
    openProject: () => {},
    progress: "",
    query: "pricing",
    setQuery: (query) => {
      state.query = query;
    },
    summary: "3 matches in 2 files.",
    view: "results",
    ...over,
  });
  return state;
}

export const specimen = defineSpecimen<SearchScope>({
  drive: (root, state) => {
    const field = root.querySelector<HTMLElement>('[part="query"]');
    if (field) {
      Object.assign(field, { value: "pricing tables" });
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    root.querySelector<HTMLElement>('[part="file"]')?.click();
    root.querySelector<HTMLElement>('[part="hit"]')?.click();
    root.querySelector<HTMLElement>('[part="open-project"] [part="control"]')?.click();
    state.setQuery(state.query);
  },
  scope: () => scope(),
  variants: {
    idle: () => scope({ groups: [], query: "", summary: "", view: "idle" }),
    noProject: () => scope({ groups: [], hasProject: false, query: "", summary: "", view: "idle" }),
    reading: () =>
      scope({
        hasProgress: true,
        progress: "Reading 40 of 120 files…",
        summary: "1 match in 1 file.",
      }),
  },
});
