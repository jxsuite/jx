/** `@jxsuite/storage/provider`: the contract a storage provider implements, and what helps it to. */

export * from "./provider.ts";
export { bodyOf, sendRequest } from "./http.ts";
export type { SendOptions, StoreRequest } from "./http.ts";
export { testStore } from "./probe.ts";
export { childOf, parseXml, textOfChild } from "./xml.ts";
export type { XmlElement } from "./xml.ts";
