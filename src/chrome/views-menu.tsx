// The menu of the views that are no tab (Pages, Notes, Runs): in the top bar beside Settings, and the last item of the
// phone's tab bar. The trigger is the caller's, so each bar draws it as its own button.
import type { ReactElement, ReactNode } from "react";
import { Icon } from "./icon.tsx";
import { MENU_VIEWS } from "./views.ts";
import type { NavView, View } from "./views.ts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/chrome/ui/dropdown-menu";

export function ViewsMenu({
  view,
  onPick,
  align = "end",
  side,
  children,
}: {
  view: View | "";
  onPick(view: NavView): void;
  align?: "start" | "end";
  side?: "top" | "bottom";
  /** The trigger button. */
  children: ReactNode;
}): ReactElement {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} side={side} className="hub-menu" aria-label="More views">
        {MENU_VIEWS.map((v) => (
          // An item, not a link: a link's own click would stop the menu from closing on a choice.
          <DropdownMenuItem
            key={v.id}
            className="hub-mi"
            data-view={v.id}
            aria-current={view === v.id ? "page" : undefined}
            onSelect={() => onPick(v.id)}
          >
            <Icon name={v.icon} size={16} width={1.8} />
            <span>{v.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
