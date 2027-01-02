/**
 * What importing a `.jxn` file as a document gives a type checker (spec.md §23.2). A program that
 * imports one includes this file: `import type {} from "@jxsuite/schema/jxn-document";`, or its
 * path in the `include` of a `tsconfig.json`.
 *
 * It is a pattern and not the content mapper's answer because every document is the same type, so a
 * checker that cannot run a mapper (the type-aware lint, an editor) reads the import all the same.
 */
declare module "*/project.jxn?document" {
  import type { ProjectConfig } from "@jxsuite/schema/types";

  const project: ProjectConfig;
  export default project;
}

declare module "*.class.jxn?document" {
  import type { JxClassDef } from "@jxsuite/schema/types";

  const descriptor: JxClassDef;
  export default descriptor;
}

declare module "*.jxn?document" {
  import type { JxDocument } from "@jxsuite/schema/types";

  const document: JxDocument;
  export default document;
}
