# Hub redesign: edit notes on hosted pages (sync contract spec)

Hub redesign ticket 17, backend half (RLM-540). Status: spec, for review. No code changes.

Code references are to `main` at `802c7f9`.

## Decision

A hosted edit travels as an **`annotation` item with a new optional `edit` field**, not as a new item `kind`. The annotation's own fields carry a readable copy of the change, so a client before v3 shows a normal annotation with the new text in it. `SYNC_VERSION` goes from 2 to 3. There is no gate on the peer.

Why this option (finding: `.agents/hub-redesign-structural-edits.md` §3):

- **A new `kind` is not allowed.** `kind` is an existing string set. `docs/sync-protocol.md` (Versioning) says: never add a value to a string set, add a field. An older CLI, and the chrome of a page published by an older CLI, would reject the whole `changes` frame. They would lose the other rows in that frame and keep the old cursor (`src/shared/sync.ts:380-381`, `src/cli/peer.ts:568-572`).
- **A new field alone loses the edit without a sign.** An older CLI rebuilds the item as an annotation with no note (`src/cli/items.ts:111-122`). This spec prevents that: the old text goes in `excerpt`, and the new text is written out in `note`. An older CLI then gives the agent the statement, the old text, and the instruction to replace it with the new text.
- **A peer version gate costs more for the same result.** The service would have to note each socket's version (`?cli=` for the owner, the page's `cliVersion` for the chrome) and rewrite edit items for old sockets. That rewrite produces the same fallback annotation as this spec, so the gate only adds a translator to the Durable Object and a second shape on the wire.
- **Raising `MIN_CLI_VERSION` is rejected.** It needs no code, but every older CLI gets 426 and stops syncing all of its pages. The user would see that break.

What an older client shows: the edit as an annotation with a callout, not the struck-through edit callout. Nothing is lost, no frame fails, and sync does not stop. This is a degraded view, not a break.

## Wire contract (v3)

`types/sync.d.ts`:

```ts
/** v3: the reviewer changed the annotation's text on the page. The old text is `excerpt`. */
export interface NoteEdit {
  /** The new text, exactly as the reviewer wrote it. */
  new: string;
  /** The reviewer's comment on the change. */
  note?: string;
}

export interface NoteAnnotation {
  // … existing fields unchanged …
  /** v3. When set, this annotation is a text edit: `excerpt` → `edit.new`. */
  edit?: NoteEdit;
}
```

An edit item on the wire:

```json
{
  "kind": "annotation",
  "target": "intro",
  "component": "TextContent",
  "path": ["root", "intro"],
  "excerpt": "Ships in Q3.",
  "note": "Replace the excerpt with exactly:\nShips in Q4.\n\nComment: date moved",
  "edit": { "new": "Ships in Q4.", "note": "date moved" }
}
```

- `note` is the fallback text, built exactly as `Replace the excerpt with exactly:\n${edit.new}`, followed by `\n\nComment: ${edit.note}` when there is a comment. Only clients before v3 read it.
- `selection` is not set on an edit item: `describeItem` prints `selection` instead of `excerpt` (`src/shared/feedback.ts:57-58`).
- There is no `revision`. A hosted page has no local revision, and `revision` is optional in `poll`.

### Validation

**`addNote` args (service side, `parseClientFrame`).** These rules apply only to an annotation that has `edit`. A failure is `invalid`, and the message names the path, for example `addNote.args.items.0.edit.new: …`.

| Field | Rule |
|---|---|
| `target` | required |
| `excerpt` | required, at least 1 character |
| `edit.new` | string with at least one non-blank character, different from `excerpt` |
| `edit.note` | optional string |

- Size: the existing `LIMITS.noteItemsBytes` (4096 B for all items) applies. An edit costs about old + 2 × new + 2 × comment. The chrome's existing "Too long to send" error covers this. No new limit.

**Rows (client side, `parseServerFrame`).** On the `note` row, `edit` is `noteEdit.optional().catch(undefined)`. If `edit` is malformed, only that field is dropped and the item stays a plain annotation. The frame never fails because of `edit`. This matters because a service on the old dependency stores `edit` without checking it (`looseObject`, austere-cloud `src/page.ts:534`).

The implementation needs two item schemas: a strict one for `addNote` and a lenient one for rows. Both stay in `src/shared/sync.ts`.

## Version bump: `docs/sync-protocol.md`

Text to apply together with the code:

- Versioning, first bullet: `` `v` = integer protocol version (`SYNC_VERSION`, now 3; v2 added optional `project` and `relPath` to `publish`; v3 added optional `edit` to `annotation` note items). ``
- Versioning, additive rule: `` Never add a value to an existing string set (status, note state, error code, note item `kind`); add a field instead. ``
- Mutations, the `items` bullet, add after it:
  `` - `edit` (v3) on an `annotation` makes it a text edit: `excerpt` is the old text, `edit.new` the new text, `edit.note` the reviewer's comment, and `note` the same change in words for clients before v3. It needs `target` and `excerpt`, and `edit.new` must be non-blank and differ from `excerpt` (else `invalid`). On a row, a malformed `edit` is dropped, not the frame. The chrome offers Edit only when the service's frames carry `v` ≥ 3. ``
- `MIN_SYNC_VERSION` stays 1.

## CLI peer (owner)

- `reviewerItem` (`src/cli/items.ts`): when an `annotation` has an `edit` object with a string `new`, it builds `ReviewerEdit { kind: "edit", target, component, path, detail, old: excerpt, new: edit.new, note: edit.note }` with the existing sanitizers. If `usableItem` refuses that edit, it returns the plain annotation instead, which still has the readable `note`. It never drops the item.
- `applyNote` (`src/cli/peer.ts:630-656`) does not change. Edits are held and released like any other note: `held` unless the row is `released` (an auto page, or the owner's browser), and always held on an archived page.
- The local server shows the item as a normal `edit`. `poll` prints it with `EDIT_INSTRUCTION`.

## Chrome contract (RLM-541)

- The service's sync version is `v` on its frames. The service stamps `SYNC_VERSION` from its `austere-axi` dependency (austere-cloud `src/page.ts`). Edit is offered on a hosted page only when the first `changes` frame has `v` ≥ 3.
- `toNoteItem` (`src/chrome/review-outbox.ts:97`) turns an `edit` queue item into the wire item above. Today it would drop `old`/`new`.
- The chrome draws note rows that have a valid `edit` as edits, and the others as annotations.

## Compatibility

| Peer | Result |
|---|---|
| CLI before v3 (owner) | Annotation on `target`, `excerpt` = old text, `note` = the new text and the comment. The agent can still apply the change. |
| Chrome of a page published before v3 | Shows the annotation and its `note`. |
| Service before v3 (dependency at 0.27.x) | Frames carry `v: 2`, so the chrome hides Edit. |
| CLI, chrome and service at v3 | Full edit: the strike-through callout, and `poll` prints `old`/`new`. |

## Deploy order and rollback

1. Release austere-axi with v3: the module, the CLI and the chrome. This is safe before the service: Edit stays hidden while the service sends `v: 2`.
2. Bump the dependency in austere-cloud, run the tests, deploy (a human step: `wrangler deploy`).

- No storage or D1 migration. Note rows are JSON in the Durable Object.
- Rollback of the service: frames go back to `v: 2` and Edit hides. Stored edit notes still read as annotations with the fallback, or as edits on a v3 CLI.
- Rollback of the CLI: the fallback annotation, as in the compatibility table.

## Test plan

austere-axi:

- `test/sync.test.ts`:
  - `SYNC_VERSION` is 3.
  - An `addNote` with an edit item survives `mutation` → `parseClientFrame` unchanged.
  - A `note` row with `edit` survives `parseServerFrame`.
  - Invalid cases, each named: missing or blank `edit.new` → `/^addNote\.args\.items\.0\.edit\.new:/`; `edit.new` equal to `excerpt`; missing `excerpt`; missing `target`.
  - A `changes` frame whose note row has a malformed `edit` parses. That item has no `edit`, and the other rows are kept.
- `test/peer.test.ts`:
  - A hosted note row with an edit reaches the store as an `edit` item with `old`/`new`, held when the row is `held`.
  - A `released` row reaches the agent directly.
  - An unusable edit (`new` equal to `old`) arrives as an annotation with its `note`.

austere-cloud: see the ticket below.

## austere-cloud ticket (body)

> **Sync v3: carry edit notes (austere-axi RLM-540)**
>
> austere-axi sync v3 adds an optional `edit: { new, note? }` field to `annotation` note items (spec: austere-axi `.agents/hub-redesign-hosted-edits.md`, protocol: `docs/sync-protocol.md`). No new mutation, row or frame type.
>
> - [ ] Bump `austere-axi` in `package.json` to the release that has `SYNC_VERSION` 3. `page.ts` needs no code change: `addNote` stores `args.items` as parsed, and every frame carries `v: SYNC_VERSION`.
> - [ ] `test/sync.test.ts`:
>   - A reviewer `addNote` with an edit item is acked, and the owner receives the `note` row with `edit` unchanged.
>   - An edit with a blank `edit.new` is acked `invalid`, and the message names `edit.new`.
>   - Frames carry `v: 3`.
> - [ ] Held and released as today: held on a normal page, `released` on an `auto` page or from the owner's browser.
> - Deploy (`wrangler deploy`) is a human step, after the austere-axi release is on npm. The deploy order does not matter for safety: the chrome offers Edit only when it sees `v` ≥ 3.
