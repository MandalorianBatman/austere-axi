// The owner's navigation in the review header (state and routes: review-nav.ts): the way back to the list, the project
// the page is in, and search.
import { useEffect } from "react";
import type { ReactElement } from "react";
import { ArrowLeft, Folder, Search } from "lucide-react";
import { Button } from "@/chrome/ui/button";
import { SID, shortcut } from "./review-env.ts";
import { useSide } from "./review-side.ts";
import { loadPage, openSwitcher, useNav } from "./review-nav.ts";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/chrome/ui/breadcrumb";

/** The bar's first buttons: back to the list, and search (on a phone the ⋯ menu has it: Go to page…). */
export function BarNav(): ReactElement {
  return (
    <>
      <Button asChild variant="ghost" size="icon-sm" className="bar-nav flex-none">
        <a href="/" aria-label="All pages" title="All pages">
          <ArrowLeft aria-hidden="true" />
        </a>
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="bar-nav flex-none max-xs:hidden"
        aria-label="Search"
        aria-keyshortcuts="Control+K Meta+K"
        title={`Search (${shortcut("K")})`}
        onClick={(e) => openSwitcher(e.currentTarget)}
      >
        <Search aria-hidden="true" />
      </Button>
    </>
  );
}

/** The breadcrumb `project › ` before the title (nothing before it on a page with no project). A phone shows only the title. */
export function Crumbs(): ReactElement {
  const local = useNav((s) => s.page?.project);
  // The list follows a move; the page's own summary was read when it opened (an archived page is only there).
  const listed = useSide((s) => s.pages.find((p) => p.copies.some((c) => c.id === SID)));
  const project = !listed
    ? local
    : listed.project_id
      ? { id: listed.project_id, name: listed.project ?? "" }
      : null;
  const name = project?.name ?? "Hub";
  return (
    <Breadcrumb aria-label="Breadcrumb" className="flex-none max-xs:hidden">
      <BreadcrumbList className="flex-nowrap gap-1.5 text-[length:var(--fs)] sm:gap-1.5">
        <BreadcrumbItem>
          {project ? (
            <Folder aria-hidden="true" className="size-3.5 flex-none text-muted-foreground" />
          ) : null}
          <BreadcrumbLink
            href={project ? `/?project=${encodeURIComponent(project.id)}` : "/"}
            title={project ? `The pages of ${name}` : undefined}
            className={`${project ? "inline-flex" : "hidden"} max-w-[180px] min-w-0 items-center rounded-sm max-[860px]:max-w-[22vw]`}
          >
            <span className="truncate">{name}</span>
          </BreadcrumbLink>
        </BreadcrumbItem>
        <BreadcrumbSeparator
          className={project ? "text-[color:var(--faint-foreground)]" : "hidden"}
        >
          ›
        </BreadcrumbSeparator>
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/** Reads the page's summary when it opens, for the crumb, its copies and "opened lately". */
export function OwnerNav(): null {
  useEffect(() => {
    const ctl = new AbortController();
    void loadPage(ctl.signal);
    return () => ctl.abort();
  }, []);
  return null;
}
