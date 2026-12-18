// A card being written (`card post --draft`, then `card patch`): what the server and the hub share about it.

/** A draft with no patch for this long has stopped: the hub says so, and Done puts it away. */
export const DRAFT_STALL_MS = 30 * 60 * 1000;

/** Whether a draft last written at `at` has stopped. */
export const draftStalled = (at: number, now = Date.now()): boolean => now - at >= DRAFT_STALL_MS;
