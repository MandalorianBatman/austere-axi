// Which harness a page's runs use, as the popover's fields stand (resolveTarget in
// src/cli/attach.ts decides the same on the server from the saved settings).

/**
 * Mode New starts the Harness field's harness, whatever Session names. Same and fork resume the
 * session, so they use its harness when it is known (`bound`), else the Harness field's.
 */
export function attachRunHarness(
  mode: string,
  sessionHarness: string | undefined,
  harness: string,
): { harness: string; bound: boolean } {
  const bound = mode !== "new" && !!sessionHarness;
  return { harness: bound && sessionHarness ? sessionHarness : harness, bound };
}
