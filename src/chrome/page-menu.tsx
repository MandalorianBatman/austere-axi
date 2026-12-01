// The one ⋯ menu of a page, on a sidebar row and on the review page. `PAGE_MENU` is the full order; a surface hands over
// only the items that apply to it now, so a later feature adds an item to its slot and nothing here changes.
import { useState } from "react";
import type { ComponentType, DragEvent, MouseEvent, ReactElement, ReactNode } from "react";
import type { PageDrag } from "./page-drag.ts";
import { Lock } from "lucide-react";
import { cn } from "cn";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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

/** The items in `PAGE_MENU` order, for the inside of a `DropdownMenuContent`. */
export function PageMenuList({
  items,
  className,
}: {
  items: PageMenuItems;
  className?: string;
}): ReactNode {
  return PAGE_MENU.map((slot) => {
    const it = items[slot];
    if (!it) return null;
    const cmd = it.cmd ?? slot;
    if (it.choices)
      return (
        <DropdownMenuSub key={slot}>
          <DropdownMenuSubTrigger data-cmd={cmd} className={className} title={it.title}>
            {it.label}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
            {it.choices.map((c) => (
              <DropdownMenuItem
                key={c.project}
                data-project={c.project}
                className={className}
                disabled={c.current}
                aria-current={c.current ? "true" : undefined}
                onSelect={c.onSelect}
              >
                {c.label}
                {c.current ? <span className="sr-only"> (current)</span> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      );
    if (it.copies)
      return (
        <DropdownMenuSub key={slot}>
          <DropdownMenuSubTrigger data-cmd={cmd} className={className} title={it.title}>
            {it.label}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {it.copies.map((c) => (
              <DropdownMenuItem
                key={c.href}
                asChild
                className={cn("font-mono text-popover-foreground", className)}
              >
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
          key={slot}
          data-cmd={cmd}
          data-locked="true"
          aria-disabled="true"
          className={cn("opacity-50", className)}
          title={it.title}
          // Stays open and focusable, so the tooltip can be read.
          onSelect={(e) => e.preventDefault()}
        >
          <span className="grid min-w-0 flex-1">
            {it.label}
            {/* Visible and read with the item: a `title` shows on hover only. */}
            <span
              className="text-xs whitespace-normal text-muted-foreground"
              style={{ maxWidth: "14rem" }}
            >
              {it.title}
            </span>
          </span>
          <Lock className="ml-auto size-3.5" aria-hidden="true" />
        </DropdownMenuItem>
      );
    // A link item takes the menu's text colour, not the page's link blue.
    if (it.href)
      return (
        <DropdownMenuItem key={slot} asChild className={cn("text-popover-foreground", className)}>
          <a data-cmd={cmd} href={it.href} title={it.title}>
            {it.label}
          </a>
        </DropdownMenuItem>
      );
    return (
      <DropdownMenuItem
        key={slot}
        data-cmd={cmd}
        className={className}
        title={it.title}
        onSelect={it.onSelect}
      >
        {it.label}
      </DropdownMenuItem>
    );
  });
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
  children,
  "data-page": dataPage,
}: {
  as: ComponentType<{
    className?: string;
    onContextMenu?: (e: MouseEvent) => void;
    draggable?: boolean;
    onDragStart?: (e: DragEvent) => void;
    children?: ReactNode;
    "data-page"?: string;
  }>;
  items: PageMenuItems | undefined;
  /** The page's title: names the button. */
  name: string;
  className?: string;
  /** Makes the row draggable onto a project (`pageDrag`). */
  drag?: PageDrag;
  children: ReactNode;
  "data-page"?: string;
}): ReactElement {
  const [open, setOpen] = useState(false);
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
            className="row-menu-btn absolute top-1/2 right-1 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 md:opacity-0"
          >
            {DOTS}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-48">
          <PageMenuList items={items} />
        </DropdownMenuContent>
      </DropdownMenu>
    </Item>
  );
}
