/**
 * A colon directly before anything but an ASCII letter is prose. remark-directive also reads a name
 * that opens with a digit or a non-ASCII letter, which no element can have: `10:30am[^1]` became an
 * element that swallowed the footnote, and an image's `alt` lost the rest of a time.
 */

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

/** The processor settings a remark plugin reads its syntax extensions from. */
interface ProcessorData {
  micromarkExtensions?: object[];
}

function proseColonPlugin(this: { data: () => ProcessorData }) {
  const data = this.data();
  data.micromarkExtensions ??= [];
  data.micromarkExtensions.push({ text: { [COLON]: { name: "proseColon", tokenize } } });
}

/** Use after `remark-directive`, so this construct is tried first. */
export const remarkProseColon = proseColonPlugin;
