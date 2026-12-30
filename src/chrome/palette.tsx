// The one search, over the home page and every review page: Ctrl/Cmd+K, the header's Search, and Go to page… in the ⋯ menu.
// It finds pages by title, project or chat name, and text inside pages, which opens with the part outlined. State and
// routes: review-nav.ts.
import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { FileText } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/chrome/ui/button";
import { openHref } from "./review-env.ts";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/chrome/ui/command";
import {
  GROUPS,
  closeSwitcher,
  recentItems,
  restoreFocus,
  search,
  toggleSwitcher,
  useNav,
} from "./review-nav.ts";
import type { Item } from "./review-nav.ts";

const kbd = "rounded-sm border px-1.5 font-mono text-2xs leading-normal text-muted-foreground";

/** `text` with the words searched for marked. */
function Marked({ text, words }: { text: string; words: string[] }): ReactElement {
  const lower = text.toLowerCase();
  const out: ReactNode[] = [];
  let at = 0;
  while (words.length && at < text.length) {
    let best = -1;
    let len = 0;
    for (const w of words) {
      const i = lower.indexOf(w, at);
      if (i >= 0 && (best < 0 || i < best || (i === best && w.length > len))) {
        best = i;
        len = w.length;
      }
    }
    if (best < 0) break;
    if (best > at) out.push(text.slice(at, best));
    out.push(
      <mark key={best} className="bg-transparent text-[var(--warning)]">
        {text.slice(best, best + len)}
      </mark>,
    );
    at = best + len;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

function Row({ item, words }: { item: Item; words: string[] }): ReactElement {
  return (
    <CommandItem
      value={`${item.kind}:${item.href}`}
      onSelect={() => {
        // The next page opens in this document: the search must not stay over it.
        closeSwitcher();
        openHref(item.href);
      }}
      className="group min-h-12 gap-3 px-2.5 py-1"
    >
      {item.kind === "part" ? (
        <span className="max-w-35 flex-none truncate rounded-sm bg-muted px-1.5 py-px font-mono text-2xs text-secondary-foreground">
          {item.chip}
        </span>
      ) : (
        <FileText aria-hidden="true" className="flex-none" />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate text-sm", item.kind !== "part" && "font-medium")}>
          {item.kind === "part" ? <Marked text={item.title} words={words} /> : item.title}
        </span>
        <span className="truncate text-xs text-muted-foreground">{item.sub}</span>
      </span>
      {item.status ? (
        <span
          className={cn(
            "max-w-[38%] flex-none truncate text-xs whitespace-nowrap sm:max-w-none",
            item.status.loud ? "text-[var(--warning)]" : "text-muted-foreground",
          )}
        >
          {item.status.text}
        </span>
      ) : null}
      <kbd
        aria-hidden="true"
        className={cn(kbd, "hidden max-xs:!hidden group-data-[selected=true]:inline-block")}
      >
        Enter
      </kbd>
    </CommandItem>
  );
}

function Switcher(): ReactElement {
  const [query, setQuery] = useState("");
  const [recent] = useState(recentItems);
  /** The answer for one text: the list shows nothing older than the text in the field. */
  const [answer, setAnswer] = useState<{ q: string; items: Item[]; failed: boolean } | null>(null);
  const [tries, setTries] = useState(0);
  const q = query.trim();
  const searching = q !== "" && answer?.q !== q;
  const items = !q ? recent : answer?.q === q ? answer.items : [];
  useEffect(() => {
    if (!q) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      void search(q, ctl.signal).then((found) => {
        if (!ctl.signal.aborted) setAnswer({ q, items: found ?? [], failed: found === null });
      });
    }, 150);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [q, tries]);
  const failed = answer?.q === q && answer.failed;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (
    <CommandDialog
      open
      onOpenChange={(open) => open || closeSwitcher()}
      title="Search"
      description="Search every page by its title, its text or its chat"
      showCloseButton={false}
      onCloseAutoFocus={restoreFocus}
      className="top-[12vh] max-h-[70vh] translate-y-0 gap-0 sm:max-w-[620px] max-xs:top-2 max-xs:max-h-[calc(100dvh-16px)] max-xs:max-w-[calc(100%-16px)]"
    >
      {/* The server ranks the matches: cmdk's own filter would drop a part whose title lacks the words. */}
      <Command shouldFilter={false} loop className="max-h-[inherit]">
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder="Search pages, chats and text"
          aria-label="Search pages, chats and text"
          className="max-xs:text-[16px]"
        />
        <CommandList className="max-h-none flex-1 p-2">
          <CommandEmpty>
            {searching ? (
              "Searching…"
            ) : failed ? (
              <span className="flex flex-col items-center gap-2">
                Could not reach austere-axi.
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setAnswer(null);
                    setTries((n) => n + 1);
                  }}
                >
                  Try again
                </Button>
              </span>
            ) : q ? (
              "Nothing matches."
            ) : (
              "No other page opened lately. Type to search every page."
            )}
          </CommandEmpty>
          {GROUPS.map(([kind, heading]) => {
            const rows = items.filter((it) => it.kind === kind);
            return rows.length ? (
              <CommandGroup key={kind} heading={heading}>
                {rows.map((it) => (
                  <Row key={it.href} item={it} words={words} />
                ))}
              </CommandGroup>
            ) : null;
          })}
        </CommandList>
        <div className="flex flex-none flex-wrap items-center gap-x-4 gap-y-2 border-t bg-card px-4 py-2.5 text-xs text-muted-foreground max-xs:py-0">
          <span className="flex items-center gap-1 max-xs:hidden">
            <kbd className={kbd}>↑</kbd>
            <kbd className={kbd}>↓</kbd> to move
          </span>
          <span className="flex items-center gap-1 max-xs:hidden">
            <kbd className={kbd}>Enter</kbd> to open
          </span>
          <span className="flex items-center gap-1 max-xs:hidden">
            <kbd className={kbd}>Esc</kbd> to close
          </span>
          <a
            href="/"
            onClick={closeSwitcher}
            className="ml-auto inline-flex items-center rounded-sm text-secondary-foreground hover:text-foreground hover:underline max-xs:min-h-[var(--touch)] pointer-coarse:min-h-[var(--touch)]"
          >
            All pages
          </a>
        </div>
      </Command>
    </CommandDialog>
  );
}

/** Listens for Ctrl/Cmd+K and shows the search. Mounted once (shell.tsx). */
export function Palette(): ReactElement | null {
  const open = useNav((s) => s.switcher);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        toggleSwitcher();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // Mounted only while open: its text and its dialog are not on the page otherwise.
  return open ? <Switcher /> : null;
}
