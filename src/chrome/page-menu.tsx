// The one ⋯ menu of a page, on a row of the list and on the review page. `PAGE_MENU` is the full order; a surface hands over
// only the items that apply to it now, so a later feature adds an item to its slot and nothing here changes.
import { Fragment } from "react";
import type { ReactElement, ReactNode } from "react";
import {
  Archive,
  ArchiveRestore,
  Ban,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  FolderPlus,
  Link,
  Share2,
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

/** Top to bottom. Archive or Unarchive and Copy link are one slot each: the item names itself. */
export const PAGE_MENU = [
  "open",
  "open-copy",
  "copy-link",
  "share",
  "move",
  "copy-path",
  "archive",
] as const;
export type PageMenuSlot = (typeof PAGE_MENU)[number];

export interface PageMenuItem {
  label: string;
  /** The item's `data-cmd`; the slot's name when absent (`archive` → `unarchive`). */
  cmd?: string;
  title?: string;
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

/** Each item's icon, by its command (an item that renames itself has its own: Unarchive). */
const ICONS: Record<string, LucideIcon> = {
  open: ExternalLink,
  "open-copy": Copy,
  "copy-link": Link,
  share: Share2,
  move: FolderInput,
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
  move: 1,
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
                {c.project === "" ? (
                  <Ban aria-hidden="true" />
                ) : c.project === "new" ? (
                  <FolderPlus aria-hidden="true" />
                ) : (
                  <Folder aria-hidden="true" />
                )}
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

/** A row's ⋯ button and its menu. */
export function RowMenu({ items, name }: { items: PageMenuItems; name: string }): ReactElement {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="icon-btn" aria-label={`More actions for ${name}`}>
          {DOTS}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={cn(MENU, "w-59")}>
        <PageMenuList
          items={items}
          className="max-xs:h-[var(--touch)] pointer-coarse:h-[var(--touch)]"
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
