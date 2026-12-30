// Settings: the owner's page for this local server, a view of the home page (shell.tsx). People (links, devices,
// requests: /hub/api/people), Network, Notifications (this browser's own: hub-notify.ts) and Theme (/hub/api/settings).
// Nothing here runs a command: what names one (`server install`) stays at a terminal. Every setting here has a CLI
// form too; the hints name it. Each part is a card of rows (a title over one meta line, the control at the right).
// A new link is made where the page is: its Share section.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { useForm } from "react-hook-form";
import type { Control, FieldValues, Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
// zod/mini: the same schemas at a tenth of the size of classic zod (this bundle ships to the browser).
import * as z from "zod/mini";
import type {
  ActionResult,
  LocalNetwork,
  PagesResponse,
  SettingsResponse,
} from "../shared/hub-api.ts";
import type {
  AccessRequestSummary,
  AccessRequestsResponse,
  AccessSummary,
  ShareListResponse,
} from "../cli/server.ts";
import { plural, when } from "./format.ts";
import { tilde } from "./hub-env.ts";
import { notifyState, setNotify } from "./hub-notify.ts";
import type { NotifyState } from "./hub-notify.ts";
import { get, openLink, send } from "./hub-http.ts";
import { useLoad } from "./hub-load.ts";
import { HUB_IO, ViewSkeleton } from "./hub-parts.tsx";
import { reload, useHub } from "./hub-store.ts";
import { fail, say } from "./hub-toast.ts";
import { confirmDialog, promptDialog } from "./hub-ask.ts";
import { saveThemeChoice, setThemeChoice, themeChoice, useThemeChoice } from "./theme.ts";
import { Icon } from "./icon.tsx";
import { Alert, AlertDescription } from "@/chrome/ui/alert";
import { Button as UiButton } from "@/chrome/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/chrome/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/chrome/ui/dropdown-menu";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/chrome/ui/form";
import { Input } from "@/chrome/ui/input";
import { Label } from "@/chrome/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/chrome/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/chrome/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/chrome/ui/select";
import { Switch } from "@/chrome/ui/switch";

/** A project as a scope or a switch names it. */
type Project = PagesResponse["projects"][number];

/** How a device got in, as the Devices table's column says it. */
const GOT_IN: Record<string, string> = {
  link: "Named link",
  request: "Approved request",
  tailscale: "Tailscale login",
};

/** Text with `backticked` parts as code: a command or a variable the owner types at a terminal. */
function Words({ text }: { text: string }): ReactElement {
  return <>{text.split("`").map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</>;
}

type Option = [value: string, text: string];

/** A shadcn select as a form field: label, the choices, and an inline error. */
function SelectField<T extends FieldValues>({
  control,
  name,
  label,
  options,
  ariaLabel,
  onUserChange,
  placeholder,
  size,
}: {
  control: Control<T>;
  name: Path<T>;
  label?: string;
  options: Option[];
  /** `sm` (32px) in a row of row actions; the default (36px) in a form. */
  size?: "sm" | "default";
  /** What a screen reader hears when there is no visible label. */
  ariaLabel?: string;
  /** The owner chose (not a refresh that moved the value). */
  onUserChange?: () => void;
  placeholder?: string;
}) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className="field">
          {label ? <FormLabel>{label}</FormLabel> : null}
          <Select
            name={field.name}
            value={field.value}
            onValueChange={(v) => {
              onUserChange?.();
              field.onChange(v);
            }}
          >
            <FormControl>
              <SelectTrigger size={size} aria-label={ariaLabel ?? label} className="w-full min-w-0">
                <SelectValue placeholder={placeholder} />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              {options.map(([v, text]) => (
                <SelectItem key={v} value={v}>
                  {text}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** A text input as a form field: label, inline error. */
function TextField<T extends FieldValues>({
  control,
  name,
  label,
  mark,
  ...input
}: {
  control: Control<T>;
  name: Path<T>;
  label: string;
  /** Says on screen, and to a screen reader, whether the field must be filled. */
  mark: "required" | "optional";
} & Omit<React.ComponentProps<typeof Input>, "name" | "value" | "onChange" | "onBlur" | "ref">) {
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className="field">
          <FormLabel>
            {label}
            <span className="set-req">{` (${mark})`}</span>
          </FormLabel>
          <FormControl>
            <Input {...input} {...field} aria-required={mark === "required" || undefined} />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}

/** A switch the server decides: its answer shows, and a read that changes it redraws the switch. */
function Toggle({
  id,
  on,
  disabled,
  describedBy,
  onChange,
}: {
  /** The id its `Label` points at. */
  id: string;
  on: boolean;
  disabled?: boolean;
  describedBy?: string;
  /** Called with the new state; `undo` puts the switch back (a confirmation said no). Resolve to `false` when the server did not take the change: the switch goes back to what the server has. */
  onChange: (checked: boolean, undo: () => void) => unknown;
}) {
  const [shown, setShown] = useState(on);
  const [seen, setSeen] = useState(on);
  const [pending, setPending] = useState(false);
  if (seen !== on) {
    setSeen(on);
    // While a save runs, a read can be from before it (the one after the last save): the owner's choice stands.
    if (!pending) setShown(on);
  }
  return (
    <Switch
      id={id}
      checked={shown}
      disabled={disabled}
      // Not `disabled` while the POST runs: a disabled control loses focus. It stays focusable and says it is busy.
      aria-disabled={pending || undefined}
      aria-busy={pending || undefined}
      className={pending ? "opacity-50" : undefined}
      aria-describedby={describedBy}
      onCheckedChange={async (checked) => {
        if (pending) return;
        setShown(checked);
        setPending(true);
        try {
          if ((await onChange(checked, () => setShown(!checked))) === false) setShown(!checked);
        } finally {
          setPending(false);
        }
      }}
    />
  );
}

/** The head of a section card: its title, what it is for, and an action on the right. */
function CardHead({
  id,
  title,
  about,
  action = null,
}: {
  id: string;
  title: string;
  about: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="set-head">
      <div className="set-head-text">
        <h2 id={`set-${id}-h`} tabIndex={-1}>
          {title}
        </h2>
        <p className="summary">{about}</p>
      </div>
      {action}
    </div>
  );
}

/** A part of a section card: a small heading (with its count) over its body. Drawn only when it has something to list. */
function Part({
  id: key,
  title,
  count,
  children,
}: {
  id: string;
  title: string;
  count: number | null;
  children: ReactNode;
}) {
  const id = `set-h-${key}`;
  return (
    <section className="set-part" aria-labelledby={id}>
      <h3 id={id} tabIndex={-1}>
        {title}
        {count == null ? null : <span className="n">{` · ${count}`}</span>}
      </h3>
      {children}
    </section>
  );
}

/** A round badge with a name's first letter (decorative: the name is next to it), in the review log's two name tones. */
function Avatar({ name }: { name: string }) {
  const first = name.trim().charAt(0).toUpperCase();
  const tone = first ? ([...name].reduce((n, c) => n + c.charCodeAt(0), 0) % 2 ? " b" : " c") : "";
  return (
    <span className={`set-avatar${tone}`} aria-hidden="true">
      {first || <Icon name="person" size={16} width={1.8} />}
    </span>
  );
}

/** A command to type at a terminal, with a Copy button. */
function Command({ cmd }: { cmd: string }) {
  return (
    <div className="set-cmd">
      <code>{cmd}</code>
      <UiButton
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Copy ${cmd}`}
        onClick={() => HUB_IO.copy(cmd, "The command")}
      >
        Copy
      </UiButton>
    </div>
  );
}

/**
 * The notes selector of a form: it shows the saved default until the owner chooses, and follows the default when
 * Settings reads again with a new one. A choice the owner made stays, even when it equals the old default.
 * `chosen` is what to send: the owner's choice, else nothing, so the server applies the saved default itself.
 */
function useNotesMode(defaultMode: string, setMode: (mode: string) => void) {
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) setMode(defaultMode);
  }, [defaultMode, setMode]);
  return {
    touch: () => {
      touched.current = true;
    },
    untouch: () => {
      touched.current = false;
    },
    chosen: (mode: string): boolean | undefined => (touched.current ? mode === "auto" : undefined),
  };
}

/** Who a scope reaches, as a select: this page (when there is one), a project, or every page. */
function scopeOptions(
  projects: Project[],
  page: boolean,
  pageProject: { id: string; name: string } | null,
): [string, string][] {
  const out: [string, string][] = [];
  if (page) out.push(["page", "This page"]);
  if (pageProject) out.push([`project:${pageProject.id}`, `Every page in ${pageProject.name}`]);
  else for (const p of projects) out.push([`project:${p.id}`, `Every page in ${p.name}`]);
  out.push(["all", "Every page"]);
  return out;
}

/** `{scope, project?}` from a scope select's value. */
function scopeBody(value: string): { scope: string; project?: string } {
  return value.startsWith("project:")
    ? { scope: "project", project: value.slice("project:".length) }
    : { scope: value };
}

const NOTES: [string, string][] = [
  ["hold", "Hold notes for me"],
  ["auto", "Send notes straight to the agent"],
];

/**
 * Run a change, say how it went, and read again: null when the server took it, else its error. `leaving` is the row
 * the change removes: focus moves to a neighbour (or the section heading) before it unmounts, so it never falls to <body>.
 */
async function run<T>(
  route: string,
  body: object,
  ok: (data: T) => string,
  leaving?: Element | null,
): Promise<string | null> {
  const r = await send<T>(route, body);
  if (!r.ok) return r.error;
  say(ok(r.data));
  if (leaving) focusAround(leaving);
  reload();
  return null;
}

/** `run` for a button with no form: a failure is a toast; true when the server took it. */
type Act = <T>(
  route: string,
  body: object,
  ok: (data: T) => string,
  leaving?: Element | null,
) => Promise<boolean>;

const act: Act = async (route, body, ok, leaving) => {
  const error = await run(route, body, ok, leaving);
  if (error !== null) fail(error);
  return error === null;
};

function focusAround(row: Element): void {
  const control = "button:not(:disabled), a[href], [role=combobox]";
  for (const near of [row.nextElementSibling, row.previousElementSibling]) {
    const target = near?.querySelector<HTMLElement>(control);
    if (target) return target.focus();
  }
  // The card's heading, not the Part's: a Part is drawn only while it has rows, so its last row leaving takes the
  // Part's h3 with it.
  row.closest("section.set")?.querySelector<HTMLElement>("h2")?.focus();
}

/** A submit that is already running ignores the next one: the button stays focusable (aria-disabled), not `disabled`. */
async function once(busy: { current: boolean }, submit: () => Promise<void>): Promise<void> {
  if (busy.current) return;
  busy.current = true;
  try {
    await submit();
  } finally {
    busy.current = false;
  }
}

/** A form's server error, in the same place and role in every form. */
function FormError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

const askSchema = z.object({ scope: z.string(), mode: z.string() });

function RequestRow({
  q,
  projects,
  defaultMode,
}: {
  q: AccessRequestSummary;
  projects: Project[];
  defaultMode: string;
}) {
  const form = useForm({
    resolver: zodResolver(askSchema),
    defaultValues: { scope: "page", mode: defaultMode },
  });
  const page = q.file ? tilde(q.file) : "a page that is gone";
  // One line, as the artboard's: the browser, where it asks from, what it wants and when. With a mouse a long line is
  // cut short (the whole of it is the tooltip); on touch it wraps, so nothing is hidden.
  const meta = [
    q.browser,
    q.addr ? `${q.addr}${q.host ? ` (${q.host})` : ""}` : null,
    q.verifiedLogin
      ? `${q.verifiedLogin}${q.tailscaleDevice ? ` on ${q.tailscaleDevice}` : ""} (verified by Tailscale)`
      : null,
    `wants ${page}`,
    when(q.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");
  const { isSubmitting } = form.formState;
  const notes = useNotesMode(defaultMode, (m) => form.setValue("mode", m));
  const row = useRef<HTMLLIElement>(null);
  const approve = useRef<HTMLButtonElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const busy = useRef(false);
  /** Approve's popover: what they reach and where their notes go, then the approval itself. */
  const [asking, setAsking] = useState(false);
  /** The popover closed itself on submit and focus is already placed: it must not take focus back. */
  const placed = useRef(false);
  /** Block was chosen in the ⋯ menu: it asks once the menu has closed and focus is back on ⋯. */
  const blocking = useRef(false);
  /** The row's changes: a failure shows inline, in the row, not as a toast that goes away. */
  const post = async <T,>(route: string, body: object, ok: (data: T) => string): Promise<void> => {
    form.clearErrors("root");
    const error = await run<T>(route, body, ok, row.current);
    if (error !== null) form.setError("root", { message: error });
  };
  const block = async (): Promise<void> => {
    if (
      await confirmDialog(`${q.name}'s browser can no longer ask for access.`, true, {
        title: `Block ${q.name}?`,
        action: "Block",
      })
    )
      await post(
        `/hub/api/people/requests/${q.id}/block`,
        {},
        () => `Blocked ${q.name}'s browser: it can no longer ask.`,
      );
  };
  return (
    <li ref={row} className="set-ask" data-request={q.id}>
      <Avatar name={q.name} />
      <div className="set-who">
        <span className="row-title">
          {`${q.name} asks for access `}
          <span className="set-pill">Request</span>
        </span>
        <span className="meta" title={meta}>
          {meta}
        </span>
      </div>
      <div className="set-actions">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            {/* data-slot stays "button" (the trigger would rename it), so the card's button look applies. */}
            <UiButton
              ref={more}
              data-slot="button"
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`More for ${q.name}`}
            >
              <Ellipsis size={14} aria-hidden="true" />
            </UiButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="hub-menu"
            onCloseAutoFocus={(e) => {
              if (!blocking.current) return;
              blocking.current = false;
              e.preventDefault();
              more.current?.focus();
              void block();
            }}
          >
            <DropdownMenuItem
              className="hub-mi set-mi-danger"
              aria-label={`Block ${q.name}`}
              onSelect={() => {
                blocking.current = true;
              }}
            >
              Block…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <UiButton
          type="button"
          variant="ghost"
          size="xs"
          onClick={() =>
            post(
              `/hub/api/people/requests/${q.id}/deny`,
              {},
              () => `Denied ${q.name}. That browser may ask again.`,
            )
          }
          aria-label={`Deny ${q.name}`}
        >
          Deny
        </UiButton>
        <Popover open={asking} onOpenChange={setAsking}>
          <PopoverTrigger asChild>
            <UiButton
              ref={approve}
              data-slot="button"
              type="button"
              size="xs"
              aria-disabled={isSubmitting || undefined}
              aria-busy={isSubmitting || undefined}
              className={isSubmitting ? "opacity-50" : undefined}
              aria-label={`${isSubmitting ? "Approving" : "Approve"} ${q.name}`}
              onClick={(e) => {
                if (isSubmitting) e.preventDefault();
              }}
            >
              {isSubmitting ? "Approving…" : "Approve"}
            </UiButton>
          </PopoverTrigger>
          <PopoverContent
            className="set-pop"
            align="end"
            collisionPadding={8}
            aria-label={`Let ${q.name} in`}
            onCloseAutoFocus={(e) => {
              if (!placed.current) return;
              placed.current = false;
              e.preventDefault();
            }}
          >
            <Form {...form}>
              <form
                className="set-approve"
                onSubmit={form.handleSubmit((v) =>
                  once(busy, async () => {
                    // Focus goes back to Approve before the popover goes, so it never falls to <body>.
                    placed.current = true;
                    approve.current?.focus();
                    setAsking(false);
                    await post<{ device?: AccessSummary }>(
                      `/hub/api/people/requests/${q.id}/approve`,
                      { ...scopeBody(v.scope), auto: notes.chosen(v.mode) },
                      (d) =>
                        `${q.name} is in: ${d.device?.reaches ?? "approved"}. The browser that asked opens the page by itself.`,
                    );
                  }),
                )}
              >
                <SelectField
                  control={form.control}
                  name="scope"
                  size="sm"
                  label="They can review"
                  options={scopeOptions(projects, Boolean(q.file), q.project)}
                />
                <SelectField
                  control={form.control}
                  name="mode"
                  size="sm"
                  label="Their notes"
                  onUserChange={notes.touch}
                  options={NOTES}
                />
                <div className="set-pop-foot">
                  <UiButton type="submit" size="xs">
                    Approve
                  </UiButton>
                </div>
              </form>
            </Form>
          </PopoverContent>
        </Popover>
      </div>
      <FormError message={form.formState.errors.root?.message} />
    </li>
  );
}

/** Where browsers without a link may ask: every page, or a project (whose own choice, when it has one, wins). */
function SwitchBox({
  label,
  on,
  own = false,
  project,
}: {
  label: string;
  on: boolean;
  own?: boolean;
  project: string | null;
}) {
  const id = useId();
  const state = on ? "on" : "off";
  const about = project
    ? `Browsers without a link may ask for its pages: ${state} (${own ? "its own choice, which wins over every page's" : "as for every page"})`
    : `Browsers without a link may ask for access: ${state}`;
  return (
    <div className="switch set-switch-row">
      <div className="set-switch-text">
        <Label htmlFor={id} className="set-title leading-normal">
          {label}
        </Label>
        <span className="meta" id={`${id}-d`}>
          {about}
        </span>
      </div>
      <Toggle
        id={id}
        on={on}
        describedBy={`${id}-d`}
        onChange={(checked) =>
          act(
            "/hub/api/people/requests/switch",
            project ? { on: checked, project } : { on: checked },
            () =>
              `Requests ${checked ? "on" : "off"} ${project ? `for ${label}` : "for every page"}.`,
          )
        }
      />
    </div>
  );
}

function LinkRow({ l }: { l: AccessSummary }) {
  return (
    <li className="set-line" data-link={l.id}>
      <div className="set-who">
        <span className="row-title">{l.name}</span>
        <span className="meta">
          {`Reaches ${l.reaches} · ${l.auto ? "notes go straight to the agent" : "notes held for you"} · ${l.reusable ? "old-style link: any browser can use it, no expiry" : `made ${when(l.createdAt)}, expires ${when(l.expiresAt)}`}`}
        </span>
      </div>
      <div className="set-actions">
        {l.link ? (
          <UiButton
            type="button"
            variant="outline"
            size="sm"
            onClick={() => HUB_IO.copy(l.link as string, `${l.name}'s link`)}
            aria-label={`Copy link for ${l.name}`}
          >
            Copy link
          </UiButton>
        ) : null}
        {l.reusable ? (
          <UiButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              act<AccessSummary>(
                `/hub/api/people/${l.id}/single-use`,
                {},
                () =>
                  `${l.name}'s link now works once and expires in 7 days. Send the new link; the old one stopped.`,
              )
            }
            aria-label={`Make single-use for ${l.name}`}
          >
            Make single-use
          </UiButton>
        ) : null}
        <UiButton
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Cancel link for ${l.name}`}
          onClick={(e) =>
            act(
              `/hub/api/people/${l.id}/revoke`,
              {},
              () => `Cancelled ${l.name}'s link.`,
              e.currentTarget.closest("li"),
            )
          }
        >
          Cancel link
        </UiButton>
      </div>
    </li>
  );
}

/** One cell of the Devices table; its label is read out, and shown when the table stacks on a narrow screen. */
function Cell({
  label,
  value,
  meta = null,
}: {
  label: string;
  value: string;
  meta?: string | null;
}) {
  return (
    <div className="set-cell">
      <span className="set-lbl">{`${label}: `}</span>
      <span>{value}</span>
      {meta ? <span className="meta">{meta}</span> : null}
    </div>
  );
}

function DeviceRow({ d, projects }: { d: AccessSummary; projects: Project[] }) {
  const rename = async (): Promise<void> => {
    const name = await promptDialog(`New name for ${d.name}`, d.name, { maxLength: 40 });
    if (name && name.trim() !== d.name)
      await act<AccessSummary>(
        `/hub/api/people/${d.id}/rename`,
        { name: name.trim() },
        (s) => `Renamed ${d.name} to ${s.name}.`,
      );
  };
  const where = d.lastAddr ? `from ${d.lastAddr}${d.lastHost ? ` (${d.lastHost})` : ""}` : null;
  return (
    <li className="set-dev" data-device={d.id}>
      <div className="set-cell name">
        <span className="row-title">{d.name}</span>
        {d.verifiedLogin ? (
          <span className="meta verified">{`Tailscale: ${d.verifiedLogin} (verified)`}</span>
        ) : null}
      </div>
      <Cell label="Got in by" value={GOT_IN[d.origin] ?? d.origin} meta={when(d.claimedAt)} />
      <Cell label="Reaches" value={d.reaches} />
      <Cell label="Notes go" value={d.auto ? "Straight to the agent" : "Held for you"} />
      <Cell
        label="Last seen"
        value={d.lastSeenAt ? when(d.lastSeenAt) : "Not seen yet"}
        meta={where}
      />
      <div className="set-actions">
        <UiButton
          type="button"
          variant="link"
          size="sm"
          aria-label={`Rename ${d.name}`}
          onClick={rename}
        >
          Rename
        </UiButton>
        <UiButton
          type="button"
          variant="link"
          size="sm"
          className="text-destructive"
          aria-label={`Revoke ${d.name}`}
          onClick={async (e) => {
            const row = e.currentTarget.closest("li");
            return (
              (await confirmDialog("Their open pages stop at once.", true, {
                title: `Revoke ${d.name}?`,
                action: "Revoke",
              })) &&
              act(
                `/hub/api/people/${d.id}/revoke`,
                {},
                () => `Revoked ${d.name}. Their open pages stopped.`,
                row,
              )
            );
          }}
        >
          Revoke
        </UiButton>
        {/* One choice, applied at once: no submit. The placeholder comes back with the next read. */}
        <Select
          key={d.reaches}
          onValueChange={(v) =>
            void act<AccessSummary>(
              `/hub/api/people/${d.id}/scope`,
              scopeBody(v),
              (s) => `${d.name} now reaches ${s.reaches}.`,
            )
          }
        >
          <SelectTrigger size="sm" aria-label={`What ${d.name} can review`}>
            <SelectValue placeholder="Change what they reach…" />
          </SelectTrigger>
          <SelectContent>
            {scopeOptions(projects, false, null).map(([v, text]) => (
              <SelectItem key={v} value={v}>
                {text}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </li>
  );
}

// ── Network ──

const KIND: Record<string, string> = {
  this_computer: "this computer",
  tailscale: "Tailscale",
  local_network: "local network, reviewers only",
  added: "added at a terminal",
};
const FROM: Record<string, string> = {
  link_url: "set by AUSTERE_AXI_LINK_URL",
  link_host: "set by AUSTERE_AXI_LINK_HOST",
  tailscale: "this computer's Tailscale address",
  host: "the address AUSTERE_AXI_HOST names",
  lan: "the local-network address you switched on",
};

const tailscaleSchema = z.object({
  login: z
    .string()
    .check(
      z.trim(),
      z.minLength(1, "Enter a Tailscale login."),
      z.maxLength(200, "At most 200 characters."),
    ),
  name: z.string().check(z.trim(), z.maxLength(40, "At most 40 characters.")),
  scope: z.string(),
  mode: z.string(),
});

/**
 * Settings → Network → Names from Tailscale: what Tailscale tells about reviewers here, and a
 * form that lets a Tailscale login in without a link (`share tailscale <login>`).
 */
function TailscaleNames({
  on,
  projects,
  defaultMode,
}: {
  on: boolean;
  projects: Project[];
  defaultMode: string;
}) {
  const reach = scopeOptions(projects, false, null);
  const form = useForm({
    resolver: zodResolver(tailscaleSchema),
    defaultValues: { login: "", name: "", scope: reach[0][0], mode: defaultMode },
  });
  const status = on
    ? "On: a reviewer who comes in over Tailscale is named by Tailscale (login and device, shown as verified). Asked only for connections to this server's Tailscale address, never from a header."
    : "Off: the server does not listen on Tailscale here, so nobody is named by it. A reviewer is known by the device you let in.";
  const { isSubmitting } = form.formState;
  const notes = useNotesMode(defaultMode, (m) => form.setValue("mode", m));
  const busy = useRef(false);
  return (
    <>
      <span className="set-title">Names from Tailscale</span>
      <span className="meta">{status}</span>
      <p className="meta">
        <Words text="A Tailscale login gets in without a link or a request: any device signed in to Tailscale as that login opens what it reaches, over Tailscale only. At a terminal: `austere-axi share tailscale <login> --all`." />
      </p>
      <Form {...form}>
        <form
          className="login-form"
          data-form="tailscale-login"
          onSubmit={form.handleSubmit((v) =>
            once(busy, async () => {
              const error = await run<AccessSummary>(
                "/hub/api/people/tailscale",
                {
                  login: v.login,
                  name: v.name || undefined,
                  ...scopeBody(v.scope),
                  auto: notes.chosen(v.mode),
                },
                (d) =>
                  `${d.verifiedLogin ?? d.name} is in on any of their Tailscale devices: ${d.reaches}. Listed under Devices; Revoke there.`,
              );
              if (error !== null) return form.setError("root", { message: error });
              notes.untouch();
              form.reset({ login: "", name: "", scope: v.scope, mode: defaultMode });
            }),
          )}
        >
          <TextField
            control={form.control}
            name="login"
            label="Tailscale login"
            mark="required"
            maxLength={200}
            placeholder="ana@example.com"
            autoComplete="off"
          />
          <TextField
            control={form.control}
            name="name"
            label="Name"
            mark="optional"
            maxLength={40}
            placeholder="Name to show (default: the login)"
            autoComplete="off"
          />
          <SelectField
            control={form.control}
            name="scope"
            label="They can review"
            options={reach}
          />
          <SelectField
            control={form.control}
            name="mode"
            label="Their notes"
            options={NOTES}
            onUserChange={notes.touch}
          />
          <UiButton
            type="submit"
            variant="outline"
            aria-disabled={isSubmitting || undefined}
            aria-busy={isSubmitting || undefined}
            className={isSubmitting ? "opacity-50" : undefined}
          >
            {isSubmitting ? "Letting in…" : "Let in"}
          </UiButton>
        </form>
      </Form>
      <FormError message={form.formState.errors.root?.message} />
    </>
  );
}

/** The text the local-network switch shows (P6). */
const LAN_WARNING =
  "Traffic on this network is not encrypted. Others on the same network could read pages, notes and reviewers' access. Use it on a network you trust, or use Tailscale or HTTPS.";

/**
 * Turning the local network on: the warning, and the address to listen on (a choice when this computer has more
 * than one). `done` answers with the address, or null for Cancel, Escape or a click outside.
 */
function LanDialog({
  options,
  opener,
  done,
}: {
  options: Option[];
  opener: Element | null;
  done: (address: string | null) => void;
}) {
  const [picked, setPicked] = useState(options[0]?.[0] ?? "");
  return (
    <Dialog open onOpenChange={(open) => open || done(null)}>
      <DialogContent
        showCloseButton={false}
        // No trigger to go back to: focus returns to the switch that asked.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
        }}
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            done(picked);
          }}
        >
          <DialogHeader>
            <DialogTitle>Listen on the local network?</DialogTitle>
            <DialogDescription>{LAN_WARNING}</DialogDescription>
          </DialogHeader>
          {options.length > 1 ? (
            <div className="field">
              <Label htmlFor="set-lan-address">Address</Label>
              <Select name="lan-address" value={picked} onValueChange={setPicked}>
                <SelectTrigger id="set-lan-address" className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options.map(([v, text]) => (
                    <SelectItem key={v} value={v}>
                      {text}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <p className="set-lan-note">
              {"Address: "}
              <code className="set-lan-address">{options[0]?.[1]}</code>
            </p>
          )}
          <p className="set-lan-note">
            <Words text="Reviewers only: the owner never signs in there, and no link with the owner key points there. At a terminal: `austere-axi server lan <address>`." />
          </p>
          <DialogFooter>
            <UiButton type="button" variant="ghost" onClick={() => done(null)}>
              Cancel
            </UiButton>
            <UiButton type="submit">Listen</UiButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Settings → Network → Local network (P6): off by default; on, the server also listens on one address, for reviewers
 * only. One row, as the artboard draws it: turning it on asks first, with the warning and the address to use.
 */
function LocalNetworkBlock({ lan }: { lan: LocalNetwork }) {
  const on = lan.address != null;
  const options: Option[] = lan.choices.map((c) => [c.address, `${c.address} (${c.iface})`]);
  const [asking, setAsking] = useState<{
    opener: Element | null;
    done: (address: string | null) => void;
  } | null>(null);
  const state = !on
    ? options.length
      ? "off"
      : "off. This computer is on no local network."
    : lan.listening
      ? `on at ${lan.url}`
      : `on, but this computer does not have ${lan.address} now`;
  return (
    <div className="switch">
      <div className="set-switch-text">
        <Label htmlFor="set-lan" className="set-title leading-normal">
          Local network
        </Label>
        <span className="meta" id="set-lan-state">
          {`Listen on the local network, for reviewers only: ${state}`}
        </span>
      </div>
      <Toggle
        id="set-lan"
        on={on}
        // On, it can always go off, even when this computer no longer has the address.
        disabled={!on && !options.length}
        describedBy="set-lan-state"
        onChange={async (checked, undo) => {
          const address = checked
            ? await new Promise<string | null>((done) =>
                setAsking({ opener: document.activeElement, done }),
              )
            : null;
          if (checked && !address) return undo();
          return act<ActionResult>("/hub/api/settings/network", { lan: address }, (d) => d.message);
        }}
      />
      {asking ? (
        <LanDialog
          options={options}
          opener={asking.opener}
          done={(address) => {
            setAsking(null);
            asking.done(address);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The radio group of the notes default. The owner's choice shows at once and stands until the server has answered for
 * it: a read that lands sooner can be from before it. Otherwise this shows what the server has.
 */
function DefaultMode({
  review,
  children,
}: {
  /** From the last read: each read is a new object, also when it says the same. */
  review: SettingsResponse["review"];
  children: ReactNode;
}) {
  const [shown, setShown] = useState(review.auto);
  // What the server has: the last read, or the save it took since.
  const kept = useRef(review.auto);
  // The owner's choice, until the server has answered for it. `picks` counts the choices made, so a save can tell
  // whether another came after the one it sent.
  const choice = useRef<boolean | null>(null);
  const picks = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  // One save at a time, so the last choice is also the last to reach the server.
  const saves = useRef(Promise.resolve());
  useEffect(() => {
    kept.current = review.auto;
    if (choice.current === null) setShown(review.auto);
  }, [review]);
  const save = useCallback(() => {
    window.clearTimeout(timer.current);
    saves.current = saves.current.then(async () => {
      const auto = choice.current;
      const pick = picks.current;
      if (auto === null) return;
      const ok =
        auto === kept.current ||
        (await act<ActionResult>("/hub/api/settings/review", { auto }, (d) => d.message));
      if (ok) kept.current = auto;
      // Chosen again meanwhile, even the same: that choice has its own save.
      if (picks.current !== pick) return;
      choice.current = null;
      // Not taken: the saved choice comes back, and the other can be chosen again.
      setShown(kept.current);
    });
  }, []);
  // Leaving Settings inside the pause saves the choice now.
  useEffect(() => save, [save]);
  return (
    <RadioGroup
      asChild
      value={shown ? "auto" : "hold"}
      onValueChange={(v) => {
        choice.current = v === "auto";
        picks.current++;
        setShown(choice.current);
        // Arrow keys move the choice one option at a time: save where the owner stops, not on every key.
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(save, 400);
      }}
    >
      {children}
    </RadioGroup>
  );
}

/** What the notifications switch says under its label, by state. */
const NOTIFY_TEXT: Record<NotifyState, string> = {
  on: "On: this browser tells you when a page joins Needs you.",
  off: "Off. When on, this browser tells you when a page joins Needs you.",
  blocked:
    "Blocked: this browser refuses notifications from this address. Allow them in the browser's settings for this address, then switch this on.",
  unavailable:
    "Not available at this address: a browser shows notifications only for this computer's own address (127.0.0.1 or localhost) or over HTTPS.",
};

/**
 * Settings → Notifications: this browser's switch (hub-notify.ts). Turning it on is the one place the browser's
 * permission prompt opens from; a "no" there leaves the switch off and says the browser blocks it. The permission can
 * change outside the page (the browser's own settings): the switch follows it, and reads it again when the owner
 * comes back to the tab.
 */
function NotifyBlock() {
  const [state, setState] = useState(notifyState);
  useEffect(() => {
    const sync = (): void => setState(notifyState());
    let gone = false;
    let permission: PermissionStatus | null = null;
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    // Not in every browser; where it is missing, coming back to the tab is what reads the permission again.
    void navigator.permissions?.query({ name: "notifications" }).then(
      (status) => {
        if (gone) return;
        permission = status;
        status.addEventListener("change", sync);
      },
      () => {},
    );
    return () => {
      gone = true;
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
      permission?.removeEventListener("change", sync);
    };
  }, []);
  return (
    <div className="switch">
      <div className="set-switch-text">
        <Label htmlFor="set-notify" className="set-title leading-normal">
          Notify me when a page needs me
        </Label>
        <span className="meta" id="set-notify-state">
          {NOTIFY_TEXT[state]}
        </span>
      </div>
      <Toggle
        id="set-notify"
        on={state === "on"}
        disabled={state === "blocked" || state === "unavailable"}
        describedBy="set-notify-state"
        onChange={async (checked) => {
          const next = await setNotify(checked);
          setState(next);
          const taken = next === (checked ? "on" : "off");
          if (taken) say(`Notifications are ${next} in this browser.`);
          return taken;
        }}
      />
    </div>
  );
}

/** Saves the theme on screen, one save at a time (theme.ts); refused, the toast says why. */
function saveTheme(): void {
  void saveThemeChoice((theme) =>
    run<ActionResult>("/hub/api/settings/appearance", { theme }, (d) => d.message),
  ).then((error) => {
    if (error !== null) fail(error);
  });
}

/**
 * Settings → Theme: the theme shows the moment it is picked; the server's answer keeps it (the list and the owner's
 * review pages start in it). Not taken: the saved one comes back.
 */
function ThemeMode() {
  const shown = useThemeChoice();
  const timer = useRef<number | undefined>(undefined);
  // Leaving Settings inside the pause sends the pick now: the theme on screen is the one kept.
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      saveTheme();
    },
    [],
  );
  const pick = (v: string) => {
    setThemeChoice(themeChoice(v));
    // Arrow keys move the choice one option at a time: save where the owner stops.
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(saveTheme, 400);
  };
  return (
    <RadioGroup asChild value={shown} onValueChange={pick}>
      <fieldset className="modes">
        <legend>Theme</legend>
        {(
          [
            [
              "system",
              "System",
              "Light or dark as this computer is set, and switches when it does",
            ],
            ["dark", "Dark", "Always dark"],
            ["light", "Light", "Always light"],
          ] as const
        ).map(([v, text, about]) => (
          <div className="set-opt" key={v}>
            <RadioGroupItem value={v} id={`set-theme-${v}`} aria-describedby={`set-theme-${v}-d`} />
            <Label htmlFor={`set-theme-${v}`}>{text}</Label>
            <span className="meta" id={`set-theme-${v}-d`}>
              {about}
            </span>
          </div>
        ))}
      </fieldset>
    </RadioGroup>
  );
}

function ModeOption({ value, text, about }: { value: string; text: string; about: string }) {
  const id = `set-mode-${value}`;
  return (
    <div className="set-opt">
      <RadioGroupItem value={value} id={id} aria-describedby={`${id}-d`} />
      <Label htmlFor={id}>{text}</Label>
      <span className="meta" id={`${id}-d`}>
        {about}
      </span>
    </div>
  );
}

// ── the page ──

interface Loaded {
  settings: SettingsResponse;
  access: ShareListResponse;
  asks: AccessRequestsResponse;
}

async function loadSettings(signal: AbortSignal): Promise<Loaded> {
  const [settings, access, asks] = await Promise.all([
    get<SettingsResponse>("/hub/api/settings", signal),
    get<ShareListResponse>("/hub/api/people", signal),
    get<AccessRequestsResponse>("/hub/api/people/requests", signal),
  ]);
  return { settings, access, asks };
}

export function SettingsView(): ReactElement {
  // Not on the pulse: Settings is forms under the owner's hands, and reading it has the server ask Tailscale again.
  // The people waiting for access are counted in the header, which does follow the pulse. A restart is read
  // (reloadForPulse): this server's version and the service's line describe another server then.
  const { data, error: refused } = useLoad(loadSettings);
  // The projects come with the list: the forms start on the first of them, so they wait for it. Without them a form would
  // start on "Every page".
  const listed = useHub((s) => s.listed);
  const unread = useHub((s) => !s.listed && s.status === "error");
  const error = refused || (unread ? "Could not read your projects." : null);
  return (
    <div className="set-page">
      <h1>Settings</h1>
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>
            <p>{error}</p>
            <UiButton type="button" variant="outline" size="sm" onClick={() => reload()}>
              Try again
            </UiButton>
          </AlertDescription>
        </Alert>
      ) : null}
      {data && listed ? <SettingsBody {...data} /> : error ? null : <ViewSkeleton />}
    </div>
  );
}

function SettingsBody({ settings, access, asks }: Loaded): ReactElement {
  const projects = useHub((s) => s.projects);
  const defaultMode = settings.review.auto ? "auto" : "hold";
  const net = settings.network;
  const waiting = asks.waiting.length;
  const always = net.always_on;
  const alwaysText =
    always.mode === "service"
      ? always.supervisor === "schtasks"
        ? `On: Task Scheduler starts it when you sign in${always.unit ? ` (${always.unit})` : ""}, and its launcher starts it again when it fails (up to 5 times in 2 minutes).`
        : `On: ${always.supervisor === "launchd" ? "launchd" : "systemd"} runs it${always.unit ? ` (${always.unit})` : ""} and starts it again when it stops.`
      : always.mode === "kept_on"
        ? "On while this process runs: it was started to stay on, but no service starts it again after a restart of the computer."
        : `Off: it stops after ${plural(always.idle_minutes ?? 30, "minute")} without use, and the next command starts it again.`;
  const ownSwitch = new Map(asks.switch.projects.map((p) => [p.id, p.on]));
  // A project with a choice of its own is listed whatever the list hides: its switch is how the owner takes it back.
  const switches = [
    ...projects,
    ...asks.switch.projects.filter((p) => !projects.some((q) => q.id === p.id)),
  ];
  return (
    <>
      <section id="set-people" className="set" aria-labelledby="set-people-h">
        <CardHead
          id="people"
          title="People and access"
          about={
            <Words text="Who may open your pages from another device, and what they reach. To invite someone, open a page and choose Share: a link works for one browser, the first one that opens it. At a terminal: `austere-axi share`." />
          }
        />
        {/* Requests sit straight under the head, each with its own Request pill: no heading, no empty line. */}
        {waiting ? (
          <ul className="set-asks" aria-label="Waiting for access">
            {asks.waiting.map((q) => (
              <RequestRow key={q.id} q={q} projects={projects} defaultMode={defaultMode} />
            ))}
          </ul>
        ) : null}
        {access.links.length ? (
          <Part id="links" title="Links nobody has opened yet" count={access.links.length}>
            <ul className="set-lines">
              {access.links.map((l) => (
                <LinkRow key={l.id} l={l} />
              ))}
            </ul>
          </Part>
        ) : null}
        {access.devices.length ? (
          <Part id="devices" title="Devices with access" count={access.devices.length}>
            <div className="set-devices">
              <div className="set-dev-head" aria-hidden="true">
                {["Device", "Got in by", "Reaches", "Notes go", "Last seen", ""].map((t, i) => (
                  <span key={i}>{t}</span>
                ))}
              </div>
              <ul className="set-dev-list">
                {access.devices.map((d) => (
                  <DeviceRow key={d.id} d={d} projects={projects} />
                ))}
              </ul>
            </div>
          </Part>
        ) : null}
        {settings.review.viewing.length ? (
          <Part id="viewing" title="On pages now" count={settings.review.viewing.length}>
            <ul className="set-viewing">
              {settings.review.viewing.map((v) => (
                <li key={v.id}>
                  <a className="row-title" href={openLink(v.id)} title={v.file}>
                    {v.title}
                  </a>
                  <span className="meta">
                    {v.viewers.map((x) => (x.role === "owner" ? "you" : x.name)).join(", ")}
                  </span>
                </li>
              ))}
            </ul>
          </Part>
        ) : null}
        {asks.blocked.length ? (
          <Part id="blocked" title="Blocked" count={asks.blocked.length}>
            <ul className="set-lines">
              {asks.blocked.map((q) => (
                <li key={q.id} className="set-line">
                  <div className="set-who">
                    <span className="row-title">{q.name}</span>
                    <span className="meta">
                      {[q.addr, q.host, q.browser, when(q.decidedAt)].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </Part>
        ) : null}
        {/* Where browsers without a link may ask: one switch row each, the state in its meta line. */}
        <div className="switches">
          <SwitchBox label="Every page" on={asks.switch.all} project={null} />
          {switches.length ? (
            <details className="set-more">
              <summary>One project at a time</summary>
              {switches.map((p) => (
                <SwitchBox
                  key={p.id}
                  label={p.name}
                  on={ownSwitch.get(p.id) ?? asks.switch.all}
                  own={ownSwitch.has(p.id)}
                  project={p.id}
                />
              ))}
            </details>
          ) : null}
        </div>
        <DefaultMode review={settings.review}>
          <fieldset className="modes">
            <legend>Notes of people you let in from now on</legend>
            <ModeOption
              value="hold"
              text="Hold notes for me"
              about="You read each note and decide which ones the agent gets"
            />
            <ModeOption
              value="auto"
              text="Send notes straight to the agent"
              about="They reach it without you reading them first"
            />
          </fieldset>
        </DefaultMode>
      </section>

      <section id="set-network" className="set" aria-labelledby="set-network-h">
        <CardHead
          id="network"
          title="Network"
          about="Where this server can be reached. It never listens on every address."
        />
        <div className="set-block">
          <span className="set-title">Answers on</span>
          <ul className="plain set-addrs">
            {net.addresses.map((a) => (
              <li key={a.url} data-kind={a.kind}>
                <code>{a.url}</code>
                <span className="k">{KIND[a.kind]}</span>
                {net.share?.url === a.url ? (
                  <span className="set-pill">Address to share</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
        <div className="set-block">
          <span className="set-title">Address to share</span>
          <div className="share-addr">
            {net.share ? (
              <>
                <code>{net.share.url}</code>
                <UiButton
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="Copy share address"
                  onClick={() => HUB_IO.copy(net.share!.url, "The address")}
                >
                  Copy
                </UiButton>
                <span className="meta">{FROM[net.share.from]}</span>
              </>
            ) : (
              <span className="warn">
                None: only this computer can reach the server, so no link can be shared. Start
                Tailscale, switch on the local network below, or set AUSTERE_AXI_HOST at a terminal.
              </span>
            )}
          </div>
        </div>
        <div className="set-block" data-slot="tailscale">
          <div className="set-switch-text">
            <span className="set-title">Tailscale</span>
            <span className="meta">
              {net.tailscale
                ? `On · ${net.tailscale.dns_name || net.tailscale.ip}`
                : "Off: not running here."}
            </span>
          </div>
        </div>
        <div className="set-block setting" data-slot="tailscale-identity">
          <TailscaleNames on={net.tailscale_names} projects={projects} defaultMode={defaultMode} />
        </div>
        <div className="set-block setting" data-slot="local-network">
          <LocalNetworkBlock lan={net.lan} />
        </div>
        <div className="set-block" data-always={always.mode}>
          <span className="set-title">Always on</span>
          <span className="meta">{alwaysText}</span>
          {always.mode === "service" ? null : (
            <>
              <span className="meta">To keep it running, at a terminal:</span>
              <Command cmd="austere-axi server install" />
            </>
          )}
        </div>
      </section>

      <section id="set-notifications" className="set" aria-labelledby="set-notifications-h">
        <CardHead
          id="notifications"
          title="Notifications"
          about="How you learn that a page needs you while austere is in the background. The number of such pages is always in the tab's title."
        />
        <div className="set-block setting" data-slot="notify">
          <NotifyBlock />
        </div>
        <div className="set-block" data-slot="install">
          <span className="set-title">A window of its own</span>
          <span className="meta">
            {window.matchMedia("(display-mode: standalone)").matches
              ? "This is the installed app: its icon shows how many pages need you."
              : window.isSecureContext
                ? "In Chrome or Edge, open the browser's menu and choose “Install austere-axi hub” (Chrome lists it under “Cast, save and share”, Edge under “Apps”). austere then opens in its own window, and its icon shows how many pages need you."
                : "Not available at this address either: a browser installs austere as an app under the same rule."}
          </span>
          {always.mode === "service" || !window.isSecureContext ? null : (
            <span className="meta">
              The window, the count and notifications work only while this server runs: see Always
              on, under Network.
            </span>
          )}
        </div>
      </section>

      <section id="set-theme" className="set" aria-labelledby="set-theme-h">
        <CardHead
          id="theme"
          title="Theme"
          about="How the list and your review pages look. Reviewers' browsers follow their own setting."
        />
        <ThemeMode />
      </section>

      <footer className="set-about">
        {settings.about.newer_cli ? (
          <p className="warn note-older">
            <Words
              text={`This server runs ${settings.about.version}, older than the austere-axi ${settings.about.newer_cli} you use at the terminal. Restart it to update: \`austere-axi server restart\`.`}
            />
          </p>
        ) : null}
        <p className="meta">
          {`austere-axi ${settings.about.version} · data in `}
          <code title={settings.about.state_dir}>{tilde(settings.about.state_dir)}</code>
        </p>
      </footer>
    </>
  );
}
