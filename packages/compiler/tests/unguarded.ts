/** Emitted row templates read each hole through `__jxRow`; this takes the guards back off. */
export function unguarded(code: string): string {
  const guard = /__jxRow\(\(\) => \(((?:(?!__jxRow\()[\s\S])*?)\), index, item(?:, noChange)?\)/g;
  let out = code;
  let next = out.replaceAll(guard, "$1");
  while (next !== out) {
    out = next;
    next = out.replaceAll(guard, "$1");
  }
  return out;
}
