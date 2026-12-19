/* A class file in Jx Notation is the module it carries (spec.md §22.7). Plain `tsc` cannot read
   one, so here an import of one is untyped; `tsconfig.class-files.json` reads each through the
   content mapper and checks it and its importers in full (`bun run typecheck:jxn`). */
declare module "*.class.jxn";
declare module "three";
declare module "@webref/elements" {
  interface WebrefElement {
    name: string;
    obsolete?: boolean;
    interface?: string;
  }
  interface WebrefElementsSpec {
    elements: WebrefElement[];
  }
  export function listAll(options?: {
    folder?: string;
  }): Promise<Record<string, WebrefElementsSpec>>;
}

declare module "@webref/css" {
  interface CssProperty {
    name: string;
    styleDeclaration?: string[];
  }
  interface CssData {
    properties: CssProperty[];
  }
  const css: {
    listAll: () => Promise<CssData>;
  };
  export default css;
}

declare module "@webref/idl" {
  interface IdlType {
    idlType?: string | IdlType | IdlType[];
  }
  interface IdlMember {
    type: string;
    name?: string;
    idlType?: IdlType;
    readonly?: boolean;
    extAttrs?: { name: string; rhs?: { value: unknown } }[];
  }
  interface IdlDefinition {
    type: string;
    name?: string;
    members?: IdlMember[];
    inheritance?: string | null;
    target?: string;
    includes?: string;
  }
  /** One `.idl` file in the package folder, keyed by its shortname in `listAll()`'s result. */
  interface IdlFile {
    filename: string;
    shortname: string;
    path: string;
    text: () => Promise<string>;
    parse: () => Promise<IdlDefinition[]>;
  }
  const idl: {
    parseAll: (options?: { folder?: string }) => Promise<Record<string, IdlDefinition[]>>;
    listAll: (options?: { folder?: string }) => Promise<Record<string, IdlFile>>;
  };
  export default idl;
}
declare module "glob";
declare module "unified";
declare module "remark-parse";
declare module "remark-frontmatter";
declare module "remark-parse-frontmatter";
declare module "remark-rehype";
declare module "rehype-stringify";
declare module "quikchat/md";
