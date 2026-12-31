/// <reference lib="dom" />
/**
 * Data section actions — the owner console entry points over the platform's data surface.
 *
 * Integration: the settings modal's contributed sections stay fully generic — extension-sections
 * passes this module's {@link dataSectionActions} into the ContributedSectionOptions.actions slot
 * for the data-domain sections ("connections"/"data") whenever the platform implements the
 * protocol's data routes. Those actions surface Test Connection, Push Schema (dry-run plan
 * confirmation before apply), and Open Data Grid — which opens the grid-tab source picker; table
 * editing itself lives in the spreadsheet grid tabs (src/grid/), which replaced the old modal grid
 * at feature parity (paging, cell edit, add/delete row) and added batch save with undo.
 *
 * **The markup left.** The row is `surfaces/data-actions.json` and the push plan is
 * `surfaces/push-plan.json`, mounted into the confirm dialog `ui/layers.ts` already owns — a push
 * is a confirm, and a second answer to that question is a defect (studio-ui-guidelines.md §12.5).
 * The actions slot became a MOUNT rather than a template: the section redraws on every keystroke
 * its form takes, and re-rendering the row each time replaced the button the reader was pressing.
 */

import { layerHost } from "../ui/layers";
import { openDialogSurface } from "../surfaces/dialog";
import { mountDataActionsSurface } from "../surfaces/data-actions";
import { mountPushPlanSurface } from "../surfaces/push-plan";
import {
  connectionTestAvailable,
  dataSurfaceAvailable,
  pushSchema,
  testConnection,
} from "../services/data-service";
import { optimizeStoreImages, removeUnusedSizes, upkeepAvailable } from "../media/store-upkeep";
import { openGridSourcePicker } from "../grid/grid-open";
import type { DataActionsSurfaceHandle, DataActionsView } from "../surfaces/data-actions";
import type { DialogSurfaceHandle } from "../surfaces/dialog";
import type { PushPlanSurfaceHandle, PushPlanView } from "../surfaces/push-plan";
import type { DataConnectionTestResult, DataPushRequest, DataPushResult } from "../types";
import type { SectionActionsContext } from "../settings/contributed-section";
import { shownWhen } from "../ui/surface-states";

// ─── Grid opening (delegates to the grid-tab source picker) ──────────────────

/** Reset all module UI state and close any open surfaces (test hook / project switch). */
export function resetDataGridState(): void {
  actionsState = { pushing: false, testResult: null, testing: null, upkeep: null };
  closePushDialog();
  for (const mount of mounted.values()) {
    mount.row.dispose();
  }
  mounted.clear();
}

/** True when the platform serves the data grid. */
export function isDataGridAvailable(): boolean {
  return dataSurfaceAvailable();
}

// ─── Push dialog (dry-run plan confirmation before apply) ─────────────────────

interface PushDialogState {
  handle: DialogSurfaceHandle;
  /** The plan body, once the dialog's island exists. */
  plan: PushPlanSurfaceHandle | null;
  connection: string | undefined;
  phase: "loading" | "confirm" | "applying" | "done";
  dryRun: DataPushResult | null;
  result: DataPushResult | null;
  onDone: () => void;
}

let pushDialog: PushDialogState | null = null;

/** Close the push dialog (also part of resetDataGridState). */
function closePushDialog(): void {
  const open = pushDialog;
  pushDialog = null;
  open?.plan?.dispose();
  open?.handle.close();
}

/** Give every row of the plan an identity, so a re-projection reconciles rather than rebuilds. */
function noteRows(texts: readonly string[], prefix: string) {
  return texts.map((text, index) => ({ key: `${prefix}:${index}`, text }));
}

/** What the body lists: the dry run until it has been applied, then what actually happened. */
function planView(state: Pick<PushDialogState, "dryRun" | "phase" | "result">): PushPlanView {
  const shown = state.phase === "done" ? state.result : state.dryRun;
  return {
    errors: noteRows(shown?.errors ?? [], "error"),
    steps: (shown?.plan ?? []).map((step, index) => ({
      key: `${step.kind}:${index}`,
      kind: step.kind,
      summary: step.summary,
    })),
    warnings: noteRows(shown?.warnings ?? [], "warning"),
  };
}

/**
 * The sentence under the headline.
 *
 * The empty plan gets one of its own: "nothing to push" is the answer an author most needs and the
 * one an empty list says worst.
 */
function planMessage(state: PushDialogState): string {
  if (state.phase === "loading") {
    return "Compiling plan…";
  }
  if (state.phase === "applying") {
    return "Applying…";
  }
  if (state.phase === "done") {
    return state.result?.applied ? "Schema applied." : "Push failed.";
  }
  const steps = state.dryRun?.plan.length ?? 0;
  const errors = state.dryRun?.errors?.length ?? 0;
  return steps === 0 && errors === 0 ? "Nothing to push — the schema is up to date." : "";
}

/** Put the dialog's three moving parts — its buttons, its sentence and its list — in step. */
function paintPushDialog(): void {
  const state = pushDialog;
  if (!state) {
    return;
  }
  const confirmable = state.phase === "confirm" && (state.dryRun?.plan.length ?? 0) > 0;
  state.handle.update({
    cancelLabel: state.phase === "done" ? "Close" : "Cancel",
    confirmLabel: confirmable ? "Apply" : "",
    message: planMessage(state),
  });
  state.plan?.update(planView(state));
}

/** Start a push: dry-run first, then a confirmation dialog gates the apply. */
export async function startPush(connection: string | undefined, onDone: () => void) {
  if (pushDialog) {
    return;
  }
  /* The dialog's callbacks need the state record and the record needs the dialog's handle, so the
     record is built first and completed with the handle below; it stays one object throughout. */
  const pending: Omit<PushDialogState, "handle"> = {
    connection,
    dryRun: null,
    onDone,
    phase: "loading",
    plan: null,
    result: null,
  };
  const handle = openDialogSurface({
    cancelLabel: "Cancel",
    confirmLabel: "",
    headline: connection ? `Push Schema — ${connection}` : "Push Schema",
    island: (host) => {
      pending.plan = mountPushPlanSurface(host, planView(pending));
    },
    layer: layerHost("dialog"),
    message: "Compiling plan…",
    onCancel: closePushDialog,
    onClosed: () => {
      if (pushDialog === pending) {
        closePushDialog();
      }
    },
    onConfirm: () => {
      void applyPush();
    },
    region: "data/push",
  });
  const state: PushDialogState = Object.assign(pending, { handle });
  pushDialog = state;

  const request: DataPushRequest = { dryRun: true };
  if (connection !== undefined) {
    request.connection = connection;
  }
  const plan = await pushSchema(request);
  if (pushDialog !== state) {
    return;
  }
  state.dryRun = plan;
  state.phase = "confirm";
  paintPushDialog();
}

async function applyPush(): Promise<void> {
  const state = pushDialog;
  if (!state) {
    return;
  }
  state.phase = "applying";
  paintPushDialog();
  const result = await pushSchema(
    state.connection === undefined ? {} : { connection: state.connection },
  );
  if (pushDialog !== state) {
    return;
  }
  state.result = result;
  state.phase = "done";
  paintPushDialog();
  state.onDone();
}

// ─── Contributed-section actions (Test / Push / Open grid) ────────────────────

interface ActionsState {
  /** Connection currently being tested, when any. */
  testing: string | null;
  testResult: (DataConnectionTestResult & { connection: string; section: string }) | null;
  pushing: boolean;
  /** The store upkeep in progress, when there is one: which, and what Optimize's label reads. */
  upkeep: { kind: UpkeepKind; label: string } | null;
}

type UpkeepKind = "optimize" | "prune";

/** What the other upkeep button says while one runs. */
const UPKEEP_WAIT: Record<UpkeepKind, string> = {
  optimize: "Wait for the image optimization to finish",
  prune: "Wait for the removal of unused sizes to finish",
};

let actionsState: ActionsState = {
  pushing: false,
  testResult: null,
  testing: null,
  upkeep: null,
};

/** A mounted row, and what its section last said about itself. */
interface ActionsMount {
  ctx: SectionActionsContext;
  row: DataActionsSurfaceHandle;
}

/**
 * The row mounted in each host the settings machinery has handed us.
 *
 * Keyed by the host node, because one settings pane per stage means one host per stage (§18) and a
 * module-level single would make the second pane's row replace the first's.
 */
const mounted = new Map<HTMLElement, ActionsMount>();

/** What the row says right now, for one section and its selected entry. */
function projectActions(sectionKey: string, selected: string | null): DataActionsView {
  const { testing, upkeep } = actionsState;
  const testResult =
    actionsState.testResult?.section === sectionKey ? actionsState.testResult : null;
  const testDisabled = !selected && testing === null;
  const noun = upkeepAvailable(sectionKey) ? "store" : "connection";
  /* The button that started an upkeep is busy; the other waits for it. */
  const upkeepButton = (kind: UpkeepKind, toChoose: string) => {
    const busy = upkeep?.kind === kind;
    const disabled = !busy && (!selected || upkeep !== null);
    const hint = !disabled ? "" : upkeep ? UPKEEP_WAIT[upkeep.kind] : toChoose;
    return { busy, disabled, hint };
  };
  const optimize = upkeepButton("optimize", "Select a store to optimize its images");
  const prune = upkeepButton("prune", "Select a store to remove its unused sizes");
  return {
    dataState: shownWhen(isDataSection(sectionKey)),
    optimizeBusy: optimize.busy,
    optimizeDisabled: optimize.disabled,
    optimizeHint: optimize.hint,
    optimizeLabel: upkeep?.kind === "optimize" ? upkeep.label : OPTIMIZE_LABEL,
    pruneBusy: prune.busy,
    pruneDisabled: prune.disabled,
    pruneHint: prune.hint,
    resultOk: testResult?.ok ? "true" : "false",
    resultState: shownWhen(testResult !== null),
    resultText: testResult
      ? `${testResult.connection}: ${testResult.ok ? (testResult.detail ?? "connected") : (testResult.error ?? "failed")}`
      : "",
    resultTitle: testResult?.error ?? "",
    testBusy: testing !== null,
    testDisabled,
    testHint: testDisabled ? `Select a ${noun} to test it` : "",
    testLabel: testing ? "Testing…" : "Test Connection",
    testState: shownWhen(sectionKey !== "data"),
    upkeepState: shownWhen(upkeepAvailable(sectionKey)),
  };
}

const OPTIMIZE_LABEL = "Optimize images";

/** Whether a section is one the data routes serve: the connector's host wire contract. */
function isDataSection(sectionKey: string): boolean {
  return sectionKey === "connections" || sectionKey === "data";
}

/**
 * The actions renderer for a contributed section, or null when it has none. A data-domain section
 * has the push and the data grid, and a section whose providers can be tested has the test; both
 * need the platform to serve the routes behind them. The generic contributed-section renderer
 * itself stays extension-agnostic.
 *
 * It is a MOUNT rather than a template: the returned function is handed the host the section
 * document made, and the second call for the same host projects into the row already there.
 *
 * @param {string} sectionKey
 * @param {boolean} [testable] - Whether a provider of the section's entries can be tested
 * @returns {((host: HTMLElement, ctx: SectionActionsContext) => void) | null}
 */
export function dataSectionActions(
  sectionKey: string,
  testable = false,
): ((host: HTMLElement, ctx: SectionActionsContext) => void) | null {
  const available = isDataSection(sectionKey)
    ? dataSurfaceAvailable()
    : testable && connectionTestAvailable();
  if (!available) {
    return null;
  }
  return (host, ctx) => paintSectionActions(host, sectionKey, ctx);
}

async function runTest(section: string, connection: string, rerender: () => void): Promise<void> {
  actionsState.testing = connection;
  actionsState.testResult = null;
  rerender();
  const result = await testConnection(connection, section === "connections" ? undefined : section);
  actionsState.testing = null;
  actionsState.testResult = { ...result, connection, section };
  rerender();
}

/**
 * Run one piece of a store's upkeep, its button saying how far it is. The outcome takes the place
 * of the last test's: both are one sentence about the selected store.
 */
async function runUpkeep(
  connection: string,
  ctx: Pick<SectionActionsContext, "sectionKey" | "rerender">,
  { kind, label }: { kind: UpkeepKind; label: string },
  work: (show: (label: string) => boolean) => Promise<DataConnectionTestResult | null>,
): Promise<void> {
  /* The state is replaced when the project is, and a pass that outlived its project then has nobody
     to report to. */
  const state = actionsState;
  const show = (text: string | null) => {
    if (actionsState !== state) {
      return false;
    }
    state.upkeep = text === null ? null : { kind, label: text };
    ctx.rerender();
    return true;
  };
  state.testResult = null;
  show(label);
  const result = await work(show);
  if (result) {
    state.testResult = { ...result, connection, section: ctx.sectionKey };
  }
  show(null);
}

function paintSectionActions(
  host: HTMLElement,
  sectionKey: string,
  ctx: SectionActionsContext,
): void {
  const view = projectActions(sectionKey, ctx.selected);
  const existing = mounted.get(host);
  if (existing) {
    existing.ctx = ctx;
    existing.row.update(view);
    return;
  }
  /* The row is mounted once and the reader goes on selecting entries, so a press reads the context
     of the last redraw and never the one it was mounted with. */
  const record: ActionsMount = {
    ctx,
    row: mountDataActionsSurface(host, view, {
      openGrid: () => {
        void openGridSourcePicker();
      },
      optimize: () => {
        const { selected } = record.ctx;
        if (selected) {
          void runUpkeep(selected, record.ctx, { kind: "optimize", label: "Optimizing…" }, (show) =>
            optimizeStoreImages(selected, show),
          );
        }
      },
      prune: () => {
        const { selected } = record.ctx;
        if (selected) {
          void runUpkeep(selected, record.ctx, { kind: "prune", label: OPTIMIZE_LABEL }, () =>
            removeUnusedSizes(selected),
          );
        }
      },
      push: () => {
        // On the connections section a selected entry scopes both Test and Push to that connection.
        const { rerender, selected } = record.ctx;
        void startPush(
          sectionKey === "connections" ? (selected ?? undefined) : undefined,
          rerender,
        );
      },
      test: () => {
        const { rerender, selected } = record.ctx;
        if (selected) {
          void runTest(sectionKey, selected, rerender);
        }
      },
    }),
  };
  mounted.set(host, record);
}
