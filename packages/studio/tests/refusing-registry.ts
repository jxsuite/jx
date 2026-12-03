/**
 * A registry whose named records refuse, published as the active one, for the cases that prove a
 * surface files a refusal in Problems under its own name rather than letting it out of the click.
 *
 * Each record's `run` throws a `RangeError`, the shape a coercion or argument refusal takes, so the
 * refusal reaches the control whatever the control draws. A test that needs the gate's refusal
 * registers its own record instead.
 */
import { setActiveRegistry } from "../src/commands/active-registry";
import { makeContext } from "../src/commands/context";
import { createCommandRegistry } from "../src/commands/registry";
import type { CommandRegistry } from "../src/commands/registry";

/** The sentence every refusing record throws. */
export const REFUSAL = "this command refuses";

/** Publish a registry whose records `ids` all refuse; returns it so a case can add more. */
export function publishRefusing(...ids: string[]): CommandRegistry {
  const registry = createCommandRegistry({ getContext: () => makeContext() });
  for (const id of ids) {
    registry.register({
      category: "File",
      id,
      level: "application",
      run: () => {
        throw new RangeError(REFUSAL);
      },
      title: id,
    });
  }
  setActiveRegistry(registry);
  return registry;
}
