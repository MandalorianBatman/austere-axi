// The tab's title: what is on screen (a view, a page) and, before it, how many pages need the owner, so a tab in the
// background says when to come back: "(2) Inbox · austere-axi hub". Only the owner's app counts
// (hub-watch.ts); a reviewer's page never sets a count.
let name = document.title;
let count = 0;

function draw(): void {
  document.title = count > 0 ? `(${count}) ${name}` : name;
}

/** Name the tab for what is now shown. */
export function nameTab(text: string): void {
  name = text;
  draw();
}

/** How many pages need the owner; 0 shows no count. */
export function countTab(n: number): void {
  if (n === count) return;
  count = n;
  draw();
}
