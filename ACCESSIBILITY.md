# Accessibility

austere-axi should work for everyone who reviews an agent's work: the review page, the hub, and agent-written pages. Below: what works, what does not, and how to report a barrier.

## Supported environments

- **Browsers:** current Chrome and Firefox. The browser suite runs the review loop in headless Chrome, with one check in Firefox.
- **Screens:** desktop, and narrow screens down to 390 px. At 860 px and under, the review page's side panel becomes a bottom sheet.
- **Themes:** dark and light for the hub and the review page, and for the page inside it (Settings › Appearance; System, the default, follows the computer). In both, text has 4.5:1 contrast or more on the hub's and the panel's backgrounds, and the edges of fields, switches and radios 3:1. Reviewers' browsers follow their own light or dark setting.
- **CLI:** plain-text output, screen-reader readable in any terminal.

## What works

- Review page controls are buttons, form fields, menus and dialogs with their roles and names.
  - Labels on icon-only buttons (`More`, `Toggle the review panel`, `Close the agent panel`, `Close the notes`), the page tools, presence and attach controls.
  - State is exposed: the page tools (Annotate, Edit text; on a phone the mode switch with Pointer) are a radio group (`aria-checked`), Changes is `aria-pressed`, the Agent row and the panel and sidebar toggles are `aria-expanded`.
  - "Skip to the page" is the first Tab stop.
- Keyboard:
  - `Ctrl+I` (`⌘I` on macOS) turns Annotate on and off; from Edit it goes to Annotate. `Esc` leaves Annotate. In a text field outside the page (panel, sidebar, Go to page) it is left to the field. Arrow keys move along the tools.
  - Selected text offers Annotate under it; `Enter` opens the note, so text selected with Shift and the arrow keys can be annotated without a pointer.
  - In the note box and composer, `Enter` sends or queues; `Shift+Enter` adds a line.
  - `Escape` closes the empty note box, the Agent popover, History and the notes sheet.
  - While History covers the notes, the notes, queue and composer take no focus.
  - The line between the panel's two parts takes focus: arrow keys resize them (`Shift` for bigger steps), `Home` and `End` go to the ends.
  - Owner: `Ctrl+K` (`⌘K`) opens Go to page, also from the composer; `Ctrl+B` (`⌘B`) shows or hides the projects sidebar, except in a text field outside the page. Both work from inside the page too.
- Text selected with the keyboard (`Shift` + arrows) can be annotated, like mouse selections.
- The hub has a "Skip to content" link, labelled search and filter fields and a visible focus outline. `Ctrl+K` (`⌘K`) goes to its search and `Ctrl+B` (`⌘B`) folds the sidebar (not from a text field). A page row's status icon is named by its reason. Every page row's ⋯ menu opens from the keyboard (Tab to its button, or the Menu key); its **Move to project…** does what dragging a row onto a project does. Pinned pages move with `Alt+ArrowUp` and `Alt+ArrowDown`, and the new place is announced.

## Known limitations

- **Picking a part to annotate needs a pointer.** No keyboard way to move between parts yet. Workaround: select text with the keyboard and press Enter to annotate it, or write the note in the composer and name the part.
- **The notes callout opens on mouse hover only.** The dotted outline and its callout (Edit, Delete, Show in notes) have no keyboard or touch route yet. Workaround: every note is also in the notes panel, where the same actions work by keyboard.
- **Edit mode works by mouse first.** A block is chosen with a click (no key moves between blocks); once chosen, typing, `Enter` (keep) and `Escape` (undo) are the keyboard's.
- **Motion:** with `prefers-reduced-motion` set, changed parts of the page still flash after updates, and the dot of a working agent or a running run still blinks. The sidebar's run spinner and folds, the page tools, and the panel's folds and button presses follow it; the hub's and the sidebar's button presses do not.
- **Screen readers:** the review page is untested with one. New notes and agent replies are not announced.
- **Agent-written pages:** accessibility depends on the OpenUI and pack components and on what the agent writes; `austere-axi check` does not check accessibility.

## Report a barrier

Open an issue at <https://github.com/MandalorianBatman/austere-axi/issues/new> with:

- what you were trying to do and what stopped you,
- your browser, OS, and any assistive technology (screen reader, magnifier, voice control, switch access) with version,
- the output of `austere-axi --version` (or `npx -y austere-axi --version`).

To report privately, write to sid.kasat@gmail.com.
