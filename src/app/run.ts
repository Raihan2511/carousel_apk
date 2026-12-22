// The one way a button starts an IPC flow: show `busy` while it runs, and
// turn a failure into the error line (in plain words, see errors.ts) instead
// of an unhandled rejection.

import { useEditor } from "../editor/store";
import { reportError } from "./errors";

const state = () => useEditor.getState();

export async function run(busy: string, job: () => Promise<void>) {
  state().patch({ busy, error: null });
  try {
    await job();
  } catch (e) {
    state().patch({ error: reportError(busy.replace(/…$/, ""), e) });
  } finally {
    state().patch({ busy: null });
  }
}
