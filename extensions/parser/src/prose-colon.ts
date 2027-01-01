/**
 * A colon directly before anything but an ASCII letter is prose. remark-directive also reads a name
 * that opens with a digit or a non-ASCII letter, which no element can have: `10:30am[^1]` became an
 * element that swallowed the footnote, and an image's `alt` lost the rest of a time.
 *
 * @docs framework/site/jx-markdown
 */

import remarkDirective from "remark-directive";

/** The part of a micromark tokenizer's effects this construct drives. */
interface Effects {
  enter: (type: "data") => void;
  exit: (type: "data") => void;
  consume: (code: number) => void;
}

/** A tokenizer state: the next character code, `null` at the end of the input. */
type State = (code: number | null) => State | undefined;

const COLON = 58;

const isAsciiLetter = (code: number) => /[A-Za-z]/.test(String.fromCodePoint(code));

function tokenize(effects: Effects, ok: State, nok: State): State {
  const after: State = (code) => {
    // Line endings are negative codes in micromark, and a second colon belongs to the directive.
    if (code === null || code < 0 || code === COLON || isAsciiLetter(code)) {
      return nok(code);
    }
    effects.exit("data");
    return ok(code);
  };
  return (code) => {
    effects.enter("data");
    effects.consume(code ?? COLON);
    return after;
  };
}

/** What a `previous` check reads of micromark's tokenizer. */
interface TokenizeContext {
  events: [string, { type: string }][];
}

/**
 * The same condition remark-directive puts on its own colon. A construct without one makes
 * micromark try every construct on a second colon, which throws in its development build and reads
 * `::br` as an element in the other.
 */
function previous(this: TokenizeContext, code: number | null): boolean {
  return code !== COLON || this.events.at(-1)?.[1].type === "characterEscape";
}

/** The processor settings a remark plugin reads its syntax extensions from. */
interface ProcessorData {
  micromarkExtensions?: object[];
}

/** The part of a unified processor a plugin is called on. */
interface Processor {
  data: () => ProcessorData;
}

function proseColonPlugin(this: Processor) {
  // SAFETY: remark-directive is a unified attacher; it reads only the processor it is used on.
  (remarkDirective as (this: Processor) => void).call(this);
  const data = this.data();
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push({ text: { [COLON]: { name: "proseColon", previous, tokenize } } });
}

/**
 * `remark-directive` with this construct tried ahead of it: the syntax every reader and writer
 * uses.
 */
export const remarkJxDirective = proseColonPlugin;
