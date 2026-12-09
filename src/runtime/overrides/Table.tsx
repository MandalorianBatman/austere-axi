import React from "react";
import type { ComponentRenderProps, ComponentRenderer } from "@openuidev/react-lang";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import type { ColumnDef, SortingState } from "@tanstack/react-table";
import {
  ScrollableTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@openuidev/react-ui/Table";
import type * as UI from "@openuidev/react-ui";
import { cellText } from "../../shared/text.ts";
import type { TextSpec } from "../../shared/text.ts";
import { compareKeys, rowMatches, searchLine, sortKeys } from "./_table-data.ts";
import type { SortKey } from "./_table-data.ts";

// The subpath's declarations re-export "./Table" without an extension, which
// NodeNext resolution cannot follow; name its exports from the package root.
declare module "@openuidev/react-ui/Table" {
  export const ScrollableTable: typeof UI.ScrollableTable;
  export const TableBody: typeof UI.TableBody;
  export const TableCell: typeof UI.TableCell;
  export const TableHead: typeof UI.TableHead;
  export const TableHeader: typeof UI.TableHeader;
  export const TableRow: typeof UI.TableRow;
}

/** A Col element as the parser hands it over: Col(label, data, type). */
interface ColNode {
  props?: { label?: unknown; data?: unknown; type?: unknown };
}

export interface TableProps {
  columns?: (ColNode | null | undefined)[];
}

interface Column {
  label: string;
  /** A column of buttons has nothing to sort by. */
  sortable: boolean;
}

interface Row {
  /** Its place in the source, from 1: what a note on it reports, however the reader has sorted or filtered. */
  at: number;
  cells: unknown[];
  keys: SortKey[];
  line: string;
}

/** A table with more rows than this is long: it gets a filter box, and scrolls in a frame of its own (austere.css). */
const LONG = 30;

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);

/** The columns turned into rows, each with what it sorts and filters by. `spec` is asked for only when a cell is a component. */
function rowsOf(
  cols: ColNode[],
  spec: () => TextSpec | undefined,
): { columns: Column[]; rows: Row[] } {
  const data = cols.map((c) => asArray(c.props?.data));
  const count = Math.max(0, ...data.map((d) => d.length));
  const texts = data.map((d) =>
    Array.from({ length: count }, (_, r) => {
      const v = d[r];
      return cellText(v, typeof v === "object" && v !== null ? spec() : undefined);
    }),
  );
  const keys = texts.map(sortKeys);
  return {
    columns: cols.map((c) => ({
      label: String(c.props?.label ?? ""),
      sortable: c.props?.type !== "action",
    })),
    rows: Array.from({ length: count }, (_, r) => ({
      at: r + 1,
      cells: data.map((d) => d[r]),
      keys: keys.map((k) => k[r]),
      line: searchLine(texts.map((t) => t[r])),
    })),
  };
}

const SORT_LABEL = { asc: "ascending", desc: "descending" } as const;

/**
 * The stock Table drew pages of 10 rows with no way to reorder or search them. This one is the same
 * <table> (the annotation layer reads its rows and cells, and a phone stacks them), with every row in
 * it and:
 *  - a heading that sorts its column: ascending, descending, then the source order again;
 *  - past LONG rows, a filter box, and a frame the rows scroll in under the heading row. No pages and
 *    nothing to unfold: find-in-page, a note's outline and a printout reach every row.
 * Each row carries its place in the source (`data-austere-row`), so a note on a sorted or filtered
 * table still names the row the agent wrote, and the body says how many rows there are
 * (`data-austere-rows`), so a note on a row that is not shown is not drawn on another one. The agent
 * writes nothing new: same props, no prompt text.
 *
 * A heading's label stays plain text, so Annotate and Edit reach it as before; the sort button beside
 * it is the control. In Pointer mode a click anywhere on the heading sorts. The row count and "No rows
 * match." are drawn by CSS from an attribute: they are the table's words, not text a note should quote.
 */
export function dataTableRenderer(spec: () => TextSpec | undefined): ComponentRenderer<TableProps> {
  function DataTable({ props, renderNode }: ComponentRenderProps<TableProps>) {
    const [sorting, setSorting] = React.useState<SortingState>([]);
    const [filter, setFilter] = React.useState("");
    const tableRef = React.useRef<HTMLTableElement>(null);
    // TanStack turns a comparator's answer round for a descending sort; a cell with no key stays last either way.
    const descending = React.useRef(false);
    descending.current = sorting[0]?.desc ?? false;

    const source = props.columns;
    const { columns, rows } = React.useMemo(
      () =>
        rowsOf(
          (source ?? []).filter((c): c is ColNode => !!c?.props),
          spec,
        ),
      [source],
    );
    const defs = React.useMemo(
      () =>
        columns.map((c, i): ColumnDef<Row> => ({
          id: String(i),
          accessorFn: (row) => row.keys[i],
          enableSorting: c.sortable,
          sortUndefined: false,
          sortingFn: (a, b) => {
            const [x, y] = [a.original.keys[i], b.original.keys[i]];
            if (x === undefined || y === undefined) {
              if (x === y) return 0;
              const last = x === undefined ? 1 : -1;
              return descending.current ? -last : last;
            }
            return compareKeys(x, y);
          },
        })),
      [columns],
    );
    const long = rows.length > LONG;
    const table = useReactTable({
      data: rows,
      columns: defs,
      state: { sorting, globalFilter: long ? filter : "" },
      onSortingChange: setSorting,
      getCoreRowModel: getCoreRowModel(),
      getFilteredRowModel: getFilteredRowModel(),
      getSortedRowModel: getSortedRowModel(),
      globalFilterFn: (row, _column, words: string) => rowMatches(row.original.line, words),
      getColumnCanGlobalFilter: () => true,
      enableMultiSort: false,
      sortDescFirst: false,
    });

    // The frame a long table scrolls in is OpenUI's own element (the table's parent): it is named and takes the
    // keyboard here, as a diagram's scroll region does.
    const labels = columns.map((c) => c.label).filter(Boolean);
    const name = `${labels.slice(0, 3).join(", ")}${labels.length > 3 ? ", …" : ""} table`;
    React.useLayoutEffect(() => {
      const frame = tableRef.current?.parentElement;
      if (!frame) return;
      if (long) {
        frame.setAttribute("role", "region");
        frame.setAttribute("aria-label", name);
        frame.tabIndex = 0;
      } else for (const a of ["role", "aria-label", "tabindex"]) frame.removeAttribute(a);
    }, [long, name]);
    // A new order starts at its top: the reader sorted to see what comes first.
    React.useEffect(() => {
      const frame = tableRef.current?.parentElement;
      if (frame) frame.scrollTop = 0;
    }, [sorting]);

    if (!columns.length) return null;
    const found = table.getRowModel().rows;

    return (
      <div className={long ? "austere-table austere-table-long" : "austere-table"}>
        {long && (
          <div className="austere-table-tools">
            <input
              type="search"
              className="austere-table-filter"
              placeholder="Filter rows"
              aria-label="Filter rows"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <span
              className="austere-table-count"
              data-count={
                found.length === rows.length
                  ? `${rows.length} rows`
                  : `${found.length} of ${rows.length} rows`
              }
            />
          </div>
        )}
        <ScrollableTable ref={tableRef}>
          <TableHeader>
            <TableRow>
              {table.getFlatHeaders().map((header, i) => {
                const { label, sortable } = columns[i];
                const sorted = header.column.getIsSorted();
                return (
                  <TableHead
                    key={header.id}
                    className={sortable ? "austere-table-sortable" : undefined}
                    aria-sort={sortable ? (sorted ? SORT_LABEL[sorted] : "none") : undefined}
                    onClick={
                      sortable
                        ? (e) => {
                            // A drag that selected the label is not a click on it.
                            const picked = window.getSelection();
                            if (picked?.toString() && e.currentTarget.contains(picked.anchorNode))
                              return;
                            header.column.toggleSorting();
                          }
                        : undefined
                    }
                  >
                    {label}
                    {
                      // Always there, hidden on a column that does not sort: while the heading shows a reviewer's
                      // edit the page holds this node beside the new text, so React must never remove it alone.
                      <button
                        type="button"
                        className="austere-table-sort"
                        hidden={!sortable}
                        data-austere-control=""
                        aria-label={`Sort by ${label || `column ${i + 1}`}`}
                        onClick={(e) => {
                          // Its own answer, not the heading's: text selected in the heading does not stop the button.
                          e.stopPropagation();
                          header.column.toggleSorting();
                        }}
                      >
                        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                          <path className="austere-table-sort-up" d="M3.5 4.75 6 2.25l2.5 2.5" />
                          <path className="austere-table-sort-down" d="M3.5 7.25 6 9.75l2.5-2.5" />
                        </svg>
                      </button>
                    }
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody data-austere-rows={rows.length}>
            {found.map((row) => (
              <TableRow key={row.original.at} data-austere-row={row.original.at}>
                {row.original.cells.map((cell, i) => (
                  <TableCell key={i} data-label={columns[i].label}>
                    {typeof cell === "object" && cell !== null
                      ? renderNode(cell)
                      : String(cell ?? "")}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </ScrollableTable>
        {long && !found.length && <div className="austere-table-none" data-text="No rows match." />}
      </div>
    );
  }
  return DataTable;
}
