/**
 * Timing.ts — Studio's latency vocabulary.
 *
 * Every user-visible delay in Studio expresses one of a small number of intents: "wait until the
 * user stops typing", "hold a message on screen long enough to read", "check the repo again". Each
 * call site used to pick its own number for its intent, so the same intent shipped as 350, 400 and
 * 600 ms in three different panels and a retune meant a grep. Name the intent once here, import the
 * name, and the retune is a single edit.
 *
 * All values are milliseconds. The two form delays are contractual: `studio-ui-guidelines.md` §4.4
 * names them, and `tests/timing.test.ts` refuses a form delay declared anywhere else. Do not change
 * either without releasing that spec section.
 */

/**
 * Every live text field: the draft layer's, a style value, an attribute, a table cell, a media
 * path. Long enough that a normal typing cadence produces one write per pause rather than one per
 * keystroke, short enough that the canvas still feels live.
 */
export const INPUT_DEBOUNCE = 400;

/**
 * Text that is parsed or is source: JSON, a `$compute` expression, a function or handler body, a
 * script or style body. Longer than {@link INPUT_DEBOUNCE} because half-typed code is usually
 * invalid, so writing eagerly spends a parse on a state the reader is about to leave.
 */
export const CODE_DEBOUNCE = 500;

/*
 * `STATUS_MESSAGE = 3000` used to live here: how long a transient message stayed in the status bar
 * before it erased itself. It had one reader, `statusMessage`, which is deleted — the bar carries
 * ambient state now and outcomes go to `services/notify.ts`, whose `TOAST_LIFETIME_MS` is per
 * SEVERITY (4s, or 8s for a warning or an error: studio-ui-guidelines.md §13.2) rather than one
 * number for a failure and a save alike.
 */

/**
 * Git status poll while the Publish workspace is showing. A fallback: the file watcher's batches
 * re-read the status ({@link GIT_REFRESH_DEBOUNCE}), so the poll exists for what no watcher reports
 * (a commit made in a terminal touches only `.git`). Deliberately coarse, because each tick shells
 * out to git, so a faster cadence buys little and costs I/O.
 */
export const POLL_GIT = 30_000;

/**
 * Background fetch while a project with a remote is open, so "there are updates to pull" is true
 * without anyone asking. Coarser than the status poll because it is a network round trip.
 */
export const POLL_REMOTE = 3 * 60_000;

/** The least time between two fetches that returning to the window asks for. */
export const REMOTE_FOCUS_THROTTLE = 60_000;

/** How long background fetching stays quiet after one fails (offline, or credentials refused). */
export const REMOTE_RETRY_DELAY = 15 * 60_000;

/**
 * How long the file watcher's batches must go quiet before git status is re-read. A burst (a
 * starter scaffolded, a branch checked out, a formatter run over the tree) arrives as many batches,
 * and each read shells out to git, so the burst is one read; short enough that the Publish tab's
 * count follows a save or an outside edit without anyone reaching for Refresh.
 */
export const GIT_REFRESH_DEBOUNCE = 400;
