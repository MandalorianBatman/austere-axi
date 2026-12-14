// The one ⋯ menu of a page, on a sidebar row and on the review page. `PAGE_MENU` is the full order; a surface hands over
// only the items that apply to it now, so a later feature adds an item to its slot and nothing here changes.
import { Fragment, useId, useState } from "react";
import type { ComponentType, DragEvent, MouseEvent, ReactElement, ReactNode } from "react";
import type { PageDrag } from "./page-drag.ts";
import {
  Archive,
  ArchiveRestore,
  Ban,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  Globe,
  Link,
  Lock,
  Pin,
  PinOff,
  Share2,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "cn";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/chrome/ui/dropdown-menu";

/** Top to bottom. Archive or Unarchive, Pin or Unpin and Copy link are one slot each: the item names itself. */
export const PAGE_MENU = [
  "open",
  "open-copy",
  "copy-link",
  "share",
  "publish",
  "move",
  "pin",
  "copy-path",
  "archive",
] as const;
export type PageMenuSlot = (typeof PAGE_MENU)[number];

export interface PageMenuItem {
  label: string;
  /** The item's `data-cmd`; the slot's name when absent (`archive` → `unarchive`). */
  cmd?: string;
  title?: string;
  /** Grey with a lock and does nothing; `title` says why (Publish while Hosted pages is off). */
  locked?: boolean;
  /** A link: opens like any link (a modifier key still works). */
  href?: string;
  onSelect?(): void;
  /** A submenu of links: the page in other worktrees. */
  copies?: { label: string; href: string; title?: string }[];
  /** A submenu of choices (Move to project…); `current` is where the page already is. */
  choices?: { label: string; project: string; current?: boolean; onSelect(): void }[];
}

/** The items that apply now; a slot left out is not drawn. */
export type PageMenuItems = Partial<Record<PageMenuSlot, PageMenuItem>>;

/** Each item's icon, by its command (an item that renames itself has its own: Unpin, Unarchive). */
const ICONS: Record<string, LucideIcon> = {
  open: ExternalLink,
  "open-copy": Copy,
  "copy-link": Link,
  // A public page's link, on the cloud hub's rows: the one anyone can read.
  "copy-public-link": Globe,
  share: Share2,
  // The share slot on the cloud hub's rows: who can open the page.
  people: Users,
  publish: Cloud,
  move: FolderInput,
  pin: Pin,
  unpin: PinOff,
  "copy-path": FileText,
  archive: Archive,
  unarchive: ArchiveRestore,
};

/** The menu's groups, a line between each: reach the page · where it lives · put it away. */
const GROUP: Record<PageMenuSlot, number> = {
  open: 0,
  "open-copy": 0,
  "copy-link": 0,
  share: 0,
  publish: 0,
  move: 1,
  pin: 1,
  "copy-path": 1,
  archive: 2,
};

/** An item: 30px, 13px, its icon in --muted-foreground; the highlighted one on --secondary. */
export const MENU_ITEM =
  "h-[30px] gap-2.5 rounded-sm px-2 py-0 text-sm text-[var(--secondary-foreground)] focus:bg-[var(--secondary)] focus:text-[var(--foreground)] data-[state=open]:bg-[var(--secondary)] data-[state=open]:text-[var(--foreground)] [&_svg:not([class*='text-'])]:text-[var(--muted-foreground)] focus:[&_svg:not([class*='text-'])]:text-[var(--secondary-foreground)]";
/** The menu itself, and its submenus: a 12px popover on --popover with a --border-strong edge. */
export const MENU =
  "rounded-lg border-[var(--border-strong)] bg-[var(--popover)] p-1.5 shadow-(--shadow-pop) data-[state=closed]:duration-100 data-[state=open]:duration-150";
const SEP = "-mx-1.5 my-1.5 bg-[var(--border-subtle)]";
/** What sits at an item's right: a key, a count. */
const RIGHT = "ml-auto flex items-center gap-1 text-xs text-[var(--muted-foreground)]";

function ItemIcon({ cmd }: { cmd: string }): ReactElement | null {
  const Glyph = ICONS[cmd];
  return Glyph ? <Glyph aria-hidden="true" /> : null;
}

/** The items in `PAGE_MENU` order, for the inside of a `DropdownMenuContent`; a line between the groups. */
export function PageMenuList({
  items,
  className,
}: {
  items: PageMenuItems;
  className?: string;
}): ReactNode {
  const item = cn(MENU_ITEM, className);
  let group = -1;
  return PAGE_MENU.map((slot) => {
    const it = items[slot];
    if (!it) return null;
    const cmd = it.cmd ?? slot;
    const line =
      group >= 0 && GROUP[slot] !== group ? <DropdownMenuSeparator className={SEP} /> : null;
    group = GROUP[slot];
    return (
      <Fragment key={slot}>
        {line}
        <PageMenuItemView slot={slot} cmd={cmd} it={it} item={item} />
      </Fragment>
    );
  });
}

function PageMenuItemView({
  slot,
  cmd,
  it,
  item,
}: {
  slot: PageMenuSlot;
  cmd: string;
  it: PageMenuItem;
  item: string;
}): ReactElement {
  if (it.choices)
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger
          data-cmd={cmd}
          className={cn(item, "[&>svg:last-child]:ml-1 [&>svg:last-child]:size-3.5")}
          title={it.title}
        >
          <ItemIcon cmd={cmd} />
          {it.label}
          <span className={RIGHT} />
        </DropdownMenuSubTrigger>
        {/* 4px clear of the menu (its 6px padding and 1px edge, then the gap); the first project level with the
            trigger, the "Move to" label above it (HubPages). */}
        <DropdownMenuSubContent
          sideOffset={11}
          alignOffset={-33}
          className={cn(MENU, "max-h-80 w-52 overflow-y-auto")}
        >
          <DropdownMenuLabel className="flex h-[26px] items-center px-2 py-0 text-2xs font-normal text-[var(--muted-foreground)]">
            Move to
          </DropdownMenuLabel>
          {it.choices.map((c) => (
            <Fragment key={c.project}>
              {c.project === "" ? <DropdownMenuSeparator className={SEP} /> : null}
              <DropdownMenuItem
                data-project={c.project}
                className={cn(item, "data-[disabled]:opacity-100")}
                disabled={c.current}
                aria-current={c.current ? "true" : undefined}
                onSelect={c.onSelect}
              >
                {c.project === "" ? <Ban aria-hidden="true" /> : <Folder aria-hidden="true" />}
                {c.label}
                {c.current ? (
                  <>
                    <span className="sr-only"> (current)</span>
                    <Check
                      className="ml-auto size-3.5 text-[var(--secondary-foreground)]"
                      aria-hidden="true"
                    />
                  </>
                ) : null}
              </DropdownMenuItem>
            </Fragment>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  if (it.copies)
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger
          data-cmd={cmd}
          className={cn(item, "[&>svg:last-child]:ml-1 [&>svg:last-child]:size-3.5")}
          title={it.title}
        >
          <ItemIcon cmd={cmd} />
          {it.label}
          <span className={RIGHT}>
            {it.copies.length === 1 ? "1 worktree" : `${it.copies.length} worktrees`}
          </span>
        </DropdownMenuSubTrigger>
        {/* As Move to's: 4px clear of the menu, the first copy level with the trigger. */}
        <DropdownMenuSubContent sideOffset={11} alignOffset={-7} className={MENU}>
          {it.copies.map((c) => (
            <DropdownMenuItem key={c.href} asChild className={cn(item, "font-mono text-xs")}>
              <a href={c.href} title={c.title}>
                {c.label}
              </a>
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  if (it.locked)
    return (
      <DropdownMenuItem
        data-cmd={cmd}
        data-locked="true"
        aria-disabled="true"
        className={cn(
          item,
          "h-auto min-h-[30px] items-start py-1.5 opacity-50 pointer-fine:h-[30px] pointer-fine:items-center pointer-fine:py-0",
        )}
        title={it.title}
        // Stays open and focusable, so the tooltip can be read.
        onSelect={(e) => e.preventDefault()}
      >
        <ItemIcon cmd={cmd} />
        <span className="grid min-w-0 flex-1">
          {it.label}
          {/* Read with the item. With a mouse it is the tooltip, as the board's one-line item; on touch, where a
              `title` never shows, it is visible. */}
          <span
            className="text-xs whitespace-normal text-[var(--muted-foreground)] pointer-fine:sr-only"
            style={{ maxWidth: "14rem" }}
          >
            {it.title}
          </span>
        </span>
        <Lock className="ml-auto size-3.5" aria-hidden="true" />
      </DropdownMenuItem>
    );
  if (it.href)
    return (
      <DropdownMenuItem asChild className={item}>
        <a data-cmd={cmd} href={it.href} title={it.title}>
          <ItemIcon cmd={cmd} />
          {it.label}
          {slot === "open" ? (
            <kbd
              className="ml-auto rounded-[calc(var(--radius)*0.5)] border border-[var(--border-strong)] bg-[var(--card)] px-[5px] font-sans text-2xs leading-4 text-[var(--muted-foreground)]"
              aria-hidden="true"
            >
              Enter
            </kbd>
          ) : null}
        </a>
      </DropdownMenuItem>
    );
  return (
    <DropdownMenuItem data-cmd={cmd} className={item} title={it.title} onSelect={it.onSelect}>
      <ItemIcon cmd={cmd} />
      {it.label}
    </DropdownMenuItem>
  );
}

const DOTS = (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
    {[5, 12, 19].map((cx) => (
      <circle key={cx} cx={cx} cy={12} r={1.6} />
    ))}
  </svg>
);

/** A page row's `li` with its ⋯ button (on the row's right edge) and its right-click menu: the sidebar's rows and the hub's lists. */
export function MenuRow({
  as: Item,
  items,
  name,
  className,
  drag,
  menuOffset,
  edge,
  note,
  children,
  "data-page": dataPage,
}: {
  as: ComponentType<{
    className?: string;
    onContextMenu?: (e: MouseEvent) => void;
    draggable?: boolean;
    onDragStart?: (e: DragEvent) => void;
    onDragEnd?: (e: DragEvent) => void;
    children?: ReactNode;
    "data-page"?: string;
  }>;
  items: PageMenuItems | undefined;
  /** The page's title: names the button. */
  name: string;
  className?: string;
  /** Makes the row draggable onto a project (`pageDrag`). */
  drag?: PageDrag;
  /** Where the menu hangs from the ⋯ button (Radix `sideOffset`, `alignOffset`); 4px under it, its edge level, when absent. */
  menuOffset?: { side: number; align: number };
  /** How far the menu keeps from the window's edges (Radix `collisionPadding`); flush when absent. */
  edge?: number;
  /** A muted line under the items, below a rule, that describes the menu: what the row hides while the ⋯ takes its
   * place (the cloud's expiry date). */
  note?: string;
  children: ReactNode;
  "data-page"?: string;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const noteId = useId();
  if (!items)
    return (
      <Item className={className} data-page={dataPage} {...drag}>
        {children}
      </Item>
    );
  return (
    <Item
      className={cn("group/row", className)}
      data-page={dataPage}
      {...drag}
      onContextMenu={(e) => {
        // The row's own menu, not the browser's; Shift+F10 and the Menu key come here too.
        e.preventDefault();
        setOpen(true);
      }}
    >
      {children}
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-sidebar="menu-action"
            aria-label={`More actions for ${name}`}
            className="row-menu-btn absolute top-1/2 right-1 grid size-6 -translate-y-1/2 place-items-center rounded-sm bg-[var(--muted)] text-[var(--foreground)] transition-opacity duration-(--dur-hover) group-focus-within/row:duration-0 group-hover/row:duration-0 hover:bg-[var(--border-strong)] focus-visible:opacity-100 data-[state=open]:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 md:opacity-0"
          >
            {DOTS}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          sideOffset={menuOffset?.side ?? 4}
          alignOffset={menuOffset?.align ?? 0}
          collisionPadding={edge}
          aria-describedby={note ? noteId : undefined}
          className={cn(MENU, "w-59")}
        >
          <PageMenuList items={items} />
          {note ? (
            <>
              <DropdownMenuSeparator className={SEP} />
              <DropdownMenuLabel
                id={noteId}
                className="menu-note flex h-[26px] items-center px-2 py-0 text-2xs font-normal text-[var(--muted-foreground)]"
              >
                {note}
              </DropdownMenuLabel>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </Item>
  );
}
