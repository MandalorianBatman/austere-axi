// Copying through a hidden textarea: it works where `navigator.clipboard` does not exist or is
// refused (an http tailnet address, a sandboxed frame), but only while a click is being handled.
// The review chrome and the runtime's components share it.
export function copyLegacy(text: string): boolean {
  const before = document.activeElement as HTMLElement | null;
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  // A modal dialog makes everything outside it inert: copy from inside the open one.
  (document.querySelector("dialog[open], [role=dialog][data-state=open]") ?? document.body).append(
    ta,
  );
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    // refused
  }
  ta.remove();
  // Selecting the textarea took the focus: a keyboard user stays on the button they pressed.
  before?.focus({ preventScroll: true });
  return ok;
}
