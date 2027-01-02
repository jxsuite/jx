/// <reference lib="dom" />
/**
 * The AI provider credentials form as a mounted document.
 *
 * `ui/ai-credentials-form.ts` is the flow — it holds the drafts, decides which credentials a
 * listing is made with, what Save persists and re-reads, and whether there is anything to commit —
 * and this is the surface it draws into.
 *
 * **The host element belongs to this module, not to the gate.** Every credentials gate is still a
 * lit template that interpolates the form beside the keyless offer, so there is no container in the
 * host to mount into and no way to make one without editing three surfaces this conversion does not
 * own. So the surface carries its own: one `<div>` per controller, mounted once and handed to lit
 * as a child value. lit inserts a Node it is given rather than cloning it, and re-inserting the
 * same node is a no-op, so the document survives every repaint of the gate around it — which
 * matters more here than anywhere else in the batch, because this surface is three fields a reader
 * is typing into and a repaint that rebuilt them would take the caret with it. The model field is
 * the one that makes this concrete: it is a `jx-combobox` whose catalogue arrives from a fetch
 * AFTER the field is drawn, and a rebuild on that arrival would have lost whatever id the reader
 * had typed while they waited.
 *
 * The host is `display: contents` for the same reason `surfaces/ai-managed-connect.ts` gives: the
 * gates lay their children out in a flex column (`.prefs-assistant` centres them,
 * `.new-project-creds` stretches them), and a wrapper box would become the flex item in the
 * document root's place and take the `max-width` below it with it.
 *
 * @docs studio/ai
 */

import { reactive } from "../reactivity";
import { mountSurface, registerSurface } from "../ui/surface";
import credentialsDoc from "./ai-credentials-form.jxn?document";
import type { SurfaceHandle, SurfaceOption } from "../ui/surface";

registerSurface("ai-credentials-form", credentialsDoc);

/** What the form says right now. Every field is the flow's, never a state it derives. */
export interface AiCredentialsView {
  /** The line under the title: where the key goes, and where it does not. */
  intro: string;
  /** The drafts, exactly as the flow holds them. */
  providerDraft: string;
  keyDraft: string;
  modelDraft: string;
  baseUrlDraft: string;
  /**
   * Whether the provider picker is drawn: the backend reaches another family, or the drafted or
   * stored family already is one (specs/ai.md §2.6).
   */
  showProvider: boolean;
  /** The families the picker offers. */
  providerOptions: SurfaceOption[];
  /** What each field says while it is empty; they follow the drafted family. */
  keyPlaceholder: string;
  modelPlaceholder: string;
  endpointPlaceholder: string;
  /** The catalogue the last successful listing returned; empty draws no chevron on the field. */
  models: SurfaceOption[];
  /** A listing is in flight: the button says so, and `loading` swallows a second press. */
  modelsLoading: boolean;
  /** What the fetch button reads — including while it is working, and once a list has landed. */
  fetchLabel: string;
  /** Why the last listing did not finish. Empty draws nothing. */
  modelsError: string;
  /**
   * The drafts differ from what is stored — there is something to Save and something to Cancel. The
   * flow compares them as the store would hold them, so whitespace a Save would trim is not a
   * difference. False at rest, which is when the document draws neither button.
   */
  dirty: boolean;
}

/** Everything the reader can do here. */
export interface AiCredentialsActions {
  setProvider: (value: string) => void;
  setKey: (value: string) => void;
  setModel: (value: string) => void;
  setBaseUrl: (value: string) => void;
  fetchModels: () => void;
  save: () => void;
  cancel: () => void;
}

export interface AiCredentialsSurface {
  /** The element the document lives in — handed to a gate's lit template as a child value. */
  readonly host: HTMLElement;
  /** Bring the standing surface up to date, remounting only if its root has been taken away. */
  update: (view: AiCredentialsView) => void;
}

/** What the document discriminates on, derived here so the flow never has to spell it. */
interface AiCredentialsFlags {
  /** Whether there is a refusal to draw beside the fetch button. */
  hasError: boolean;
  /** The catalogue as the kit's combobox draws it — the list, never a corpus it matches against. */
  modelOptions: SurfaceOption[];
}

interface AiCredentialsScope extends AiCredentialsView, AiCredentialsActions, AiCredentialsFlags {}

/** The view plus the flags the document renders from. */
function derive(view: AiCredentialsView): AiCredentialsView & AiCredentialsFlags {
  return {
    ...view,
    hasError: view.modelsError !== "",
    modelOptions: view.models,
  };
}

/**
 * Create the form's surface, mounted into a host of its own.
 *
 * There is no teardown, deliberately: a controller lives as long as the gate that made it, and the
 * host it owns is the thing lit takes in and out of the page.
 *
 * @param {AiCredentialsView} view - What the form says to begin with.
 * @param {AiCredentialsActions} actions - What each control does.
 * @returns {AiCredentialsSurface}
 */
export function createAiCredentialsSurface(
  view: AiCredentialsView,
  actions: AiCredentialsActions,
): AiCredentialsSurface {
  const host = document.createElement("div");
  host.style.display = "contents";
  const scope: AiCredentialsScope = reactive<AiCredentialsScope>({ ...derive(view), ...actions });

  /** `null` while a mount is in flight — which is a standing surface, not a missing one. */
  let handle: SurfaceHandle | null = null;
  let mounting = false;

  function mount(): void {
    mounting = true;
    void mountSurface("ai-credentials-form", scope, host).then((mounted) => {
      mounting = false;
      handle = mounted;
    });
  }

  mount();

  return {
    host,
    update(next) {
      /* Save and Cancel exist only while the form is dirty, so answering either takes away the
         button the reader just pressed — and a removed element's focus falls to `<body>`, which in
         a modal sheet leaves a keyboard or screen-reader user nowhere. The key field is where it
         lands instead: the top of the form that now shows what is stored. Only when focus WAS on
         the pair and the update actually lost it, so a repaint never takes the caret from a field. */
      const answering =
        !next.dirty && host.querySelector('[part="actions"]')?.contains(document.activeElement);
      Object.assign(scope, derive(next));
      if (answering && !host.contains(document.activeElement)) {
        host.querySelector<HTMLElement>('[part="key"] [part="input"]')?.focus();
      }
      /* A standing mount is only ASSIGNED to: rebuilding it on every repaint of the gate around it
         would empty the field the reader is typing in. The remount below answers the one case
         assignment cannot — a host the document has been taken out of — and it cannot fire while a
         mount is in flight, because a record with no handle yet IS the standing one. */
      if (mounting || (handle !== null && host.contains(handle.root))) {
        return;
      }
      handle?.dispose();
      handle = null;
      host.textContent = "";
      mount();
    },
  };
}
