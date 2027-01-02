/** A name another entry already has is refused in words: a silent refusal reads as a dead button. */
import { notify } from "../services/notify";

export function sayNameTaken(name: string): void {
  notify.warn(`“${name}” already exists. Choose another name.`);
}
