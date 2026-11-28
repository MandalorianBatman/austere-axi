// Settings: the owner's page for this local server, a view of the hub shell (shell.tsx). People
// (links, devices, requests: /hub/api/people), Network, Review defaults, Cloud, Projects and About (/hub/api/settings).
// Nothing here runs a command: what names one (`server install`, `adapter set`, `trigger add`) stays at a
// terminal. Every setting here has a CLI form too; the hints name it.
// Drawn from the Hub-Settings artboard: each part is a card, People across the top, Network beside Review
// defaults, Cloud and About, Projects below.
import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { useForm, useWatch } from "react-hook-form";
import type { Control, FieldValues, Path } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
// zod/mini: the same schemas at a tenth of the size of classic zod (this bundle ships to the browser).
import * as z from "zod/mini";
import type {
  LocalNetwork,
  PagesResponse,
  ProjectActionResult,
  ProjectSummary,
  ProjectsResponse,
  SettingsResponse,
  ShellPage,
} from "../shared/hub-api.ts";
import type {
  AccessRequestSummary,
  AccessRequestsResponse,
  AccessSummary,
  ShareListResponse,
  ShareResponse,
} from "../cli/server.ts";
import { plural, when } from "./format.ts";
import { ON_CLOUD_LISTENER, tilde } from "./hub-env.ts";
import { get, send } from "./hub-http.ts";
import { useLoad } from "./hub-load.ts";
import { Empty, ViewLink, ViewSkeleton } from "./hub-parts.tsx";
import { reload } from "./hub-store.ts";
import { fail, say } from "./hub-toast.ts";
import { confirmDialog, promptDialog } from "./hub-dialog.tsx";
import { Icon, ShapeIcon } from "./icon.tsx";
import type { Shape } from "./icons.ts";
import { Alert, AlertDescription } from "@/chrome/ui/alert";
import { Button as UiButton } from "@/chrome/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/chrome/ui/form";
import { Input } from "@/chrome/ui/input";
import { Label } from "@/chrome/ui/label";
import { RadioGroup, RadioGroupItem } from "@/chrome/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/chrome/ui/select";
import { Switch } from "@/chrome/ui/switch";

/**
 * The parts of the page, in order: the anchors of its own small menu. On the cloud listener (owner-only, passkey
 * sign-in) People, Network and Cloud have no meaning: Sign-in takes People's place.
 */
const PARTS = ON_CLOUD_LISTENER
  ? [
      { id: "signin", label: "Sign-in" },
      { id: "review", label: "Review defaults" },
      { id: "projects", label: "Projects" },
      { id: "about", label: "About" },
    ]
  : [
      { id: "people", label: "People and access" },
      { id: "network", label: "Network" },
      { id: "review", label: "Review defaults" },
      { id: "cloud", label: "Cloud" },
      { id: "projects", label: "Projects" },
      { id: "about", label: "About" },
    ];

/** The "New link" button's plus. */
const PLUS: Shape[] = [["path", { d: "M12 5v14M5 12h14" }]];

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
    setShown(on);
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

/** A part of a section card: a small heading (with its count) over its body. */
function Part({
  id: key,
  title,
  count,
  children,
  cls = "",
}: {
  id: string;
  title: string;
  count: number | null;
  children: ReactNode;
  cls?: string;
}) {
  const id = `set-h-${key}`;
  return (
    <section className={`set-part${cls ? ` ${cls}` : ""}`} aria-labelledby={id}>
      <h3 id={id} tabIndex={-1}>
        {title}
        {count == null ? null : <span className="n">{` · ${count}`}</span>}
      </h3>
      {children}
    </section>
  );
}

/** A round badge with a name's first letter (decorative: the name is next to it). */
function Avatar({ name }: { name: string }) {
  const first = name.trim().charAt(0).toUpperCase();
  return (
    <span className="set-avatar" aria-hidden="true">
      {first || <Icon name="person" size={16} width={1.8} />}
    </span>
  );
}

function copy(text: string, what: string): void {
  // No Clipboard API over plain HTTP on a network address: show the text instead of doing nothing.
  if (!navigator.clipboard) {
    say(`Copy it by hand: ${text}`);
    return;
  }
  void navigator.clipboard.writeText(text).then(
    () => say(`${what} is copied.`),
    () => say(`Copy it by hand: ${text}`),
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
        onClick={() => copy(cmd, "The command")}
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
  projects: ProjectSummary[],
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
  row.closest("section")?.querySelector<HTMLElement>("h3, h2")?.focus();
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
  projects: ProjectSummary[];
  defaultMode: string;
}) {
  const form = useForm({
    resolver: zodResolver(askSchema),
    defaultValues: { scope: "page", mode: defaultMode },
  });
  const page = q.file ? tilde(q.file) : "a page no longer in the hub";
  const from = [
    q.verifiedLogin
      ? `${q.verifiedLogin}${q.tailscaleDevice ? ` on ${q.tailscaleDevice}` : ""} (verified by Tailscale)`
      : null,
    q.addr,
    q.host ? `(${q.host})` : null,
    q.browser,
  ]
    .filter(Boolean)
    .join(" · ");
  const { isSubmitting } = form.formState;
  const notes = useNotesMode(defaultMode, (m) => form.setValue("mode", m));
  const row = useRef<HTMLLIElement>(null);
  const busy = useRef(false);
  /** The row's changes: a failure shows inline, in the row, not as a toast that goes away. */
  const post = async <T,>(route: string, body: object, ok: (data: T) => string): Promise<void> => {
    form.clearErrors("root");
    const error = await run<T>(route, body, ok, row.current);
    if (error !== null) form.setError("root", { message: error });
  };
  return (
    <li ref={row} className="set-ask" data-request={q.id}>
      <Avatar name={q.name} />
      <div className="set-who">
        <span className="row-title">{q.name}</span>
        <span className="meta">{`Asks for ${page} · ${when(q.createdAt)}`}</span>
        {from ? <span className="meta">{from}</span> : null}
      </div>
      <Form {...form}>
        <form
          className="set-actions"
          onSubmit={form.handleSubmit((v) =>
            once(busy, () =>
              post<{ device?: AccessSummary }>(
                `/hub/api/people/requests/${q.id}/approve`,
                { ...scopeBody(v.scope), auto: notes.chosen(v.mode) },
                (d) =>
                  `${q.name} is in: ${d.device?.reaches ?? "approved"}. The browser that asked opens the page by itself.`,
              ),
            ),
          )}
        >
          <SelectField
            control={form.control}
            name="scope"
            size="sm"
            ariaLabel={`What ${q.name} can review`}
            options={scopeOptions(projects, Boolean(q.file), q.project)}
          />
          <SelectField
            control={form.control}
            name="mode"
            size="sm"
            onUserChange={notes.touch}
            ariaLabel={`Where ${q.name}'s notes go`}
            options={NOTES}
          />
          <UiButton
            type="submit"
            size="sm"
            aria-disabled={isSubmitting || undefined}
            aria-busy={isSubmitting || undefined}
            className={isSubmitting ? "opacity-50" : undefined}
            aria-label={`${isSubmitting ? "Approving" : "Approve"} ${q.name}`}
          >
            {isSubmitting ? "Approving…" : "Approve"}
          </UiButton>
          <UiButton
            type="button"
            variant="outline"
            size="sm"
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
          <UiButton
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive"
            onClick={async () =>
              (await confirmDialog(`${q.name}'s browser can no longer ask for access.`, true, {
                title: `Block ${q.name}?`,
                action: "Block",
              })) &&
              post(
                `/hub/api/people/requests/${q.id}/block`,
                {},
                () => `Blocked ${q.name}'s browser: it can no longer ask.`,
              )
            }
            aria-label={`Block ${q.name}`}
          >
            Block
          </UiButton>
        </form>
      </Form>
      <FormError message={form.formState.errors.root?.message} />
    </li>
  );
}

function SwitchBox({ label, on, project }: { label: string; on: boolean; project: string | null }) {
  const id = useId();
  return (
    <div className="switch">
      <Label htmlFor={id} className="min-w-0 flex-1 leading-normal">
        {label}
      </Label>
      <Toggle
        id={id}
        on={on}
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
            onClick={() => copy(l.link as string, `${l.name}'s link`)}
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

function DeviceRow({ d, projects }: { d: AccessSummary; projects: ProjectSummary[] }) {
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
        <ViewLink
          next={{ view: "notes", device: d.id, project: "", q: "", status: "", author: "" }}
        >
          {`Notes by ${d.name}`}
        </ViewLink>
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

const linkSchema = z.object({
  name: z
    .string()
    .check(
      z.trim(),
      z.minLength(1, "Enter their name."),
      z.maxLength(40, "At most 40 characters."),
    ),
  page: z.string().check(z.minLength(1, "Choose a page.")),
  scope: z.string(),
  mode: z.string(),
});

/** Settings → People → New link: a named link for a page, its project or every page, as the review page's Share makes it. */
function NewLinkForm({
  pages,
  projects,
  defaultMode,
  reachable,
}: {
  pages: ShellPage[];
  projects: ProjectSummary[];
  defaultMode: string;
  reachable: boolean;
}) {
  const form = useForm({
    resolver: zodResolver(linkSchema),
    defaultValues: { name: "", page: pages[0]?.open_id ?? "", scope: "", mode: defaultMode },
  });
  const notes = useNotesMode(defaultMode, (m) => form.setValue("mode", m));
  const busy = useRef(false);
  const pageId = useWatch({ control: form.control, name: "page" });
  const scope = useWatch({ control: form.control, name: "scope" });
  const chosen = pages.find((x) => x.open_id === pageId);
  const options = scopeOptions(
    projects,
    true,
    chosen ? { id: chosen.project_id, name: chosen.project } : null,
  );
  // The scope choices follow the page: when the chosen one is gone, the first one stands.
  const valid = options.some(([v]) => v === scope);
  const first = options[0][0];
  useEffect(() => {
    if (!valid) form.setValue("scope", first);
  }, [valid, first, form]);
  // A read that removed the chosen page does not hand the choice to another page: the owner picks again.
  const gone = pageId !== "" && !chosen;
  useEffect(() => {
    if (gone) form.setValue("page", "");
  }, [gone, form]);
  if (!reachable)
    return (
      <Empty>
        Only this computer can reach the server, so a link would not open anywhere else. See
        Network.
      </Empty>
    );
  if (!pages.length)
    return (
      <Empty>No page is open for review yet. Open one, then share it here or from its menu.</Empty>
    );
  const { isSubmitting } = form.formState;
  return (
    <div className="set-form">
      <Form {...form}>
        <form
          className="new-link"
          onSubmit={form.handleSubmit((v) =>
            once(busy, async () => {
              const r = await send<ShareResponse>("/hub/api/people/share", {
                page: v.page,
                name: v.name,
                ...scopeBody(valid ? v.scope : first),
                auto: notes.chosen(v.mode),
              });
              if (!r.ok) return form.setError("root", { message: r.error });
              const made = r.data;
              notes.untouch();
              form.reset({ name: "", page: v.page, scope: "", mode: defaultMode });
              // The new link is listed under "Links nobody has opened yet" once Settings reads again; the toast keeps it at hand.
              say(
                `Link for ${made.name}, reaching ${made.reaches}: ${made.link} — works once, until ${new Date(made.expiresAt).toLocaleString()} if nobody opens it. Send it only to ${made.name}.`,
                {
                  action: { label: "Copy link", onClick: () => copy(made.link, "The link") },
                  duration: 30_000,
                },
              );
              reload();
            }),
          )}
        >
          <TextField
            control={form.control}
            name="name"
            label="Name"
            mark="required"
            maxLength={40}
            placeholder="Their name"
            autoComplete="off"
          />
          <SelectField
            control={form.control}
            name="page"
            label="Page"
            placeholder="Choose a page"
            options={pages.map((p) => [p.open_id, `${p.title || p.rel_path} · ${p.project}`])}
          />
          <SelectField
            control={form.control}
            name="scope"
            label="They can review"
            options={options}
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
            aria-disabled={isSubmitting || undefined}
            aria-busy={isSubmitting || undefined}
            className={isSubmitting ? "opacity-50" : undefined}
          >
            {isSubmitting ? "Creating…" : "Create link"}
          </UiButton>
        </form>
      </Form>
      <FormError message={form.formState.errors.root?.message} />
    </div>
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
  projects: ProjectSummary[];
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

/** Settings → Network → Local network (P6): off by default; on, the server also listens on the chosen address, for reviewers only. */
function LocalNetworkBlock({ lan }: { lan: LocalNetwork }) {
  const on = lan.address != null;
  // The address switched on stays listed when this computer no longer has it, so the owner can switch it off.
  const options: [string, string][] = lan.choices.map((c) => [
    c.address,
    `${c.address} (${c.iface})`,
  ]);
  if (lan.address && !options.some(([a]) => a === lan.address))
    options.unshift([lan.address, `${lan.address} (not on this computer now)`]);
  const [picked, setPicked] = useState(lan.address ?? options[0]?.[0] ?? "");
  const chosen = on ? (lan.address ?? "") : picked;
  const state = !on
    ? "off"
    : lan.listening
      ? `on at ${lan.url}`
      : `on, but this computer does not have ${lan.address} now`;
  return (
    <>
      <div className="switch">
        <div className="set-switch-text">
          <Label htmlFor="set-lan" className="set-title leading-normal">
            Local network
          </Label>
          <span className="meta" id="set-lan-state">{`Listen on the local network: ${state}`}</span>
        </div>
        <Toggle
          id="set-lan"
          on={on}
          disabled={!options.length}
          describedBy="set-lan-state lan-warn"
          onChange={async (checked, undo) => {
            if (
              checked &&
              !(await confirmDialog(LAN_WARNING, false, {
                title: `Listen on ${chosen}?`,
                action: "Listen",
              }))
            )
              return undo();
            return act<ProjectActionResult>(
              "/hub/api/settings/network",
              { lan: checked ? chosen : null },
              (d) => d.message,
            );
          }}
        />
      </div>
      {options.length ? (
        <div className="login-form">
          <div className="field">
            {on ? (
              <>
                <span className="set-label">Address</span>
                <code className="set-lan-address">
                  {options.find(([a]) => a === chosen)?.[1] ?? chosen}
                </code>
              </>
            ) : (
              <>
                <Label htmlFor="set-lan-address">Address</Label>
                <Select name="lan-address" value={chosen} onValueChange={setPicked}>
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
              </>
            )}
          </div>
        </div>
      ) : (
        <span className="meta">This computer is on no local network.</span>
      )}
      <p className="meta" id="lan-warn">
        <Words
          text={`Reviewers only: the owner never signs in there, and no link with the owner key points there. ${LAN_WARNING} At a terminal: \`austere-axi server lan <address>\`.`}
        />
      </p>
    </>
  );
}

/** The radio group of the notes default: it shows the choice at once, and the server's answer settles it. */
function DefaultMode({ value, children }: { value: string; children: ReactNode }) {
  const [shown, setShown] = useState(value);
  const [seen, setSeen] = useState(value);
  const saved = useRef(value);
  const timer = useRef<number | undefined>(undefined);
  saved.current = value;
  if (seen !== value) {
    setSeen(value);
    setShown(value);
  }
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <RadioGroup
      asChild
      value={shown}
      onValueChange={(v) => {
        setShown(v);
        // Arrow keys move the choice one option at a time: save where the owner stops, not on every key.
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          if (v === saved.current) return;
          // The server did not take it: the saved choice stays selected, and the other can be chosen again.
          void act<ProjectActionResult>(
            "/hub/api/settings/review",
            { auto: v === "auto" },
            (d) => d.message,
          ).then((ok) => ok || setShown(saved.current));
        }, 400);
      }}
    >
      {children}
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

function ProjectRow({ p, gone }: { p: ProjectSummary; gone: Set<string> }) {
  const rename = async (): Promise<void> => {
    const name = await promptDialog(`New name for ${p.name}`, p.name);
    if (name && name.trim() !== p.name)
      await act<ProjectActionResult>(
        `/hub/api/projects/${p.id}/rename`,
        { name: name.trim() },
        (d) => d.message,
      );
  };
  return (
    <li className="set-line" data-project={p.id}>
      <div className="set-who">
        <span className="row-title">
          {p.name}
          <span className="set-dim">{` · ${plural(p.pages, "page")} · ${plural(p.roots.length, "folder")}`}</span>
        </span>
        <ul className="plain folders">
          {p.roots.map((root) => {
            const missing = gone.has(root);
            return (
              <li key={root} className={missing ? "gone" : ""}>
                <code title={root}>{tilde(root)}</code>
                {missing ? <span className="set-gone">folder is gone</span> : null}
                {p.roots.length > 1 || missing ? (
                  <UiButton
                    type="button"
                    variant={missing ? "outline" : "link"}
                    size="sm"
                    aria-label={`${missing ? "Forget the missing folder" : "Forget"} ${root}`}
                    onClick={async (e) => {
                      const row = e.currentTarget.closest("li");
                      return (
                        (!missing ||
                          (await confirmDialog(
                            `${root} is gone. Forgetting it archives its pages. Their notes are kept.`,
                            true,
                            { title: "Forget missing folder?", action: "Forget folder" },
                          ))) &&
                        act<ProjectActionResult>(
                          `/hub/api/projects/${p.id}/forget-root`,
                          { root, drop: missing },
                          (d) => d.message,
                          row,
                        )
                      );
                    }}
                  >
                    {missing ? "Forget the missing folder" : "Forget"}
                  </UiButton>
                ) : null}
              </li>
            );
          })}
        </ul>
        {p.same_as ? (
          <p className="same">
            {`Same repository as ${p.same_as.name}. `}
            <UiButton
              type="button"
              variant="ghost"
              size="sm"
              onClick={async (e) => {
                const row = e.currentTarget.closest("li");
                const into = p.same_as!;
                return (
                  (await confirmDialog(
                    `The folders and pages of ${p.name} move into ${into.name}. ${p.name} goes away.`,
                    true,
                    { title: `Merge ${p.name} into ${into.name}?`, action: "Merge" },
                  )) &&
                  act<ProjectActionResult>(
                    `/hub/api/projects/${into.id}/merge`,
                    { from: p.id },
                    (d) => d.message,
                    row,
                  )
                );
              }}
            >
              {`Merge into ${p.same_as.name}`}
            </UiButton>
          </p>
        ) : null}
      </div>
      <div className="set-actions">
        <UiButton
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Rename ${p.name}`}
          onClick={rename}
        >
          Rename
        </UiButton>
      </div>
    </li>
  );
}

/** Settings → Sign-in, on the cloud listener: passkeys and sessions live on their own page (/cloud/account). */
function SignInCard(): ReactElement {
  return (
    <section id="set-signin" className="set" aria-labelledby="set-signin-h">
      <CardHead
        id="signin"
        title="Sign-in"
        about="You sign in here with a passkey. Only you: share links and access requests are off on this address."
        action={
          <UiButton asChild variant="outline" size="sm">
            <a href="/cloud/account">Passkeys and sessions</a>
          </UiButton>
        }
      />
    </section>
  );
}

// ── the page ──

interface Loaded {
  settings: SettingsResponse;
  access: ShareListResponse;
  asks: AccessRequestsResponse;
  projects: ProjectSummary[];
  pages: ShellPage[];
}

// The cloud listener has no reviewers: People is not asked for there.
const NO_PEOPLE: ShareListResponse = { links: [], devices: [] };
const NO_ASKS: AccessRequestsResponse = {
  switch: { all: false, projects: [] },
  waiting: [],
  blocked: [],
};

async function loadSettings(_: null, signal: AbortSignal): Promise<Loaded> {
  const [settings, access, asks, projectList, pageList] = await Promise.all([
    get<SettingsResponse>("/hub/api/settings", signal),
    ON_CLOUD_LISTENER ? NO_PEOPLE : get<ShareListResponse>("/hub/api/people", signal),
    ON_CLOUD_LISTENER ? NO_ASKS : get<AccessRequestsResponse>("/hub/api/people/requests", signal),
    get<ProjectsResponse>("/hub/api/projects", signal),
    get<PagesResponse>("/hub/api/pages", signal),
  ]);
  return { settings, access, asks, projects: projectList.projects, pages: pageList.pages };
}

export function SettingsView(): ReactElement {
  const { loaded, error } = useLoad(null, loadSettings);
  if (!loaded && !error) return <ViewSkeleton />;
  return <SettingsPage data={loaded?.data ?? null} error={error} />;
}

function SettingsPage({
  data,
  error,
}: {
  data: Loaded | null;
  error: string | null;
}): ReactElement {
  const alert = error ? (
    <Alert variant="destructive">
      <AlertDescription>
        <p>{error}</p>
        <UiButton type="button" variant="outline" size="sm" onClick={() => reload()}>
          Try again
        </UiButton>
      </AlertDescription>
    </Alert>
  ) : null;
  if (!data)
    return (
      <div className="set-page">
        <div className="set-top">
          <h1>Settings</h1>
        </div>
        {alert}
      </div>
    );
  return <SettingsBody {...data} alert={alert} />;
}

function SettingsBody({
  settings,
  access,
  asks,
  projects,
  pages,
  alert,
}: Loaded & { alert: ReactNode }): ReactElement {
  const defaultMode = settings.review.auto ? "auto" : "hold";
  const net = settings.network;
  const waiting = asks.waiting.length;
  const always = net.always_on;
  const alwaysText =
    always.mode === "service"
      ? `On: ${always.supervisor === "launchd" ? "launchd" : "systemd"} runs it${always.unit ? ` (${always.unit})` : ""} and starts it again when it stops.`
      : always.mode === "kept_on"
        ? "On while this process runs: it was started to stay on, but no service starts it again after a restart of the computer."
        : `Off: it stops after ${plural(always.idle_minutes ?? 30, "minute")} without use, and the next command starts it again.`;
  const ownSwitch = new Map(asks.switch.projects.map((p) => [p.id, p.on]));
  const viewing = settings.review.viewing;
  const gone = new Set(settings.gone_folders);
  const c = settings.cloud;
  const toNewLink = (): void => {
    const el = document.getElementById("set-h-new-link")?.parentElement;
    el?.scrollIntoView({ block: "start" });
    el?.querySelector<HTMLInputElement>("input[name=name]")?.focus({ preventScroll: true });
  };

  return (
    <div className="set-page">
      <div className="set-top">
        <h1>Settings</h1>
        <p className="summary">
          This server only: who can review, where it is reachable, and how. Hosted pages keep their
          own invites.
        </p>
      </div>
      {alert}
      <nav className="set-nav" aria-label="Settings sections">
        {/* In-page jumps without a fragment: a fragment change is a popstate, and the shell would read the view again. */}
        {PARTS.map((p) => {
          const n = p.id === "people" ? waiting : 0;
          return (
            <a
              key={p.id}
              href={`#set-${p.id}`}
              className={n ? "waiting" : ""}
              aria-label={n ? `${p.label}, ${n} waiting` : undefined}
              onClick={(e) => {
                e.preventDefault();
                // The section takes focus too, so the next Tab goes into it, not on to the next pill.
                const section = document.getElementById(`set-${p.id}`);
                if (!section) return;
                section.tabIndex = -1;
                section.scrollIntoView({ block: "start" });
                section.focus({ preventScroll: true });
              }}
            >
              {p.label}
              {n ? <span className="n">{n}</span> : null}
            </a>
          );
        })}
      </nav>

      {ON_CLOUD_LISTENER ? (
        <SignInCard />
      ) : (
        <section id="set-people" className="set" aria-labelledby="set-people-h">
          <CardHead
            id="people"
            title="People and access"
            about={
              <Words text="Who may open your pages from another device, and what they reach. A link works for one browser: the first one that opens it. At a terminal: `austere-axi share`." />
            }
            action={
              <UiButton type="button" variant="outline" size="sm" onClick={toNewLink}>
                <ShapeIcon shapes={PLUS} size={14} width={2} />
                New link
              </UiButton>
            }
          />
          <Part
            id="waiting"
            title="Waiting for access"
            count={waiting}
            cls={waiting ? "waiting" : ""}
          >
            {waiting ? (
              <ul className="set-asks">
                {asks.waiting.map((q) => (
                  <RequestRow key={q.id} q={q} projects={projects} defaultMode={defaultMode} />
                ))}
              </ul>
            ) : (
              <Empty>Nobody is asking.</Empty>
            )}
          </Part>
          <Part id="links" title="Links nobody has opened yet" count={access.links.length}>
            {access.links.length ? (
              <ul className="set-lines">
                {access.links.map((l) => (
                  <LinkRow key={l.id} l={l} />
                ))}
              </ul>
            ) : (
              <Empty>None yet. Make one under New link.</Empty>
            )}
          </Part>
          <Part id="devices" title="Devices with access" count={access.devices.length}>
            {access.devices.length ? (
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
            ) : (
              <Empty>
                No device has access yet. Approve a request above, or make a link under New link.
              </Empty>
            )}
          </Part>
          <Part id="new-link" title="New link" count={null}>
            <NewLinkForm
              pages={pages}
              projects={projects}
              defaultMode={defaultMode}
              reachable={net.share != null}
            />
          </Part>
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
          <Part
            id="ask"
            title="Browsers without a link may ask for access"
            count={null}
            cls="set-asking"
          >
            <div className="switches">
              <SwitchBox label="Every page" on={asks.switch.all} project={null} />
              {projects.length ? (
                <p className="meta">A project's own choice wins over every page's:</p>
              ) : null}
              {projects.map((p) => (
                <SwitchBox
                  key={p.id}
                  label={p.name}
                  on={ownSwitch.get(p.id) ?? asks.switch.all}
                  project={p.id}
                />
              ))}
            </div>
          </Part>
        </section>
      )}

      <div className="set-grid">
        {ON_CLOUD_LISTENER ? null : (
          <section id="set-network" className="set" aria-labelledby="set-network-h">
            <CardHead
              id="network"
              title="Network"
              about="Where this server can be reached. It never listens on every address."
            />
            <div className="set-block">
              <span className="set-label">Answers on</span>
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
              <span className="set-label">Address to share</span>
              <div className="share-addr">
                {net.share ? (
                  <>
                    <code>{net.share.url}</code>
                    <UiButton
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label="Copy share address"
                      onClick={() => copy(net.share!.url, "The address")}
                    >
                      Copy
                    </UiButton>
                    <span className="meta">{FROM[net.share.from]}</span>
                  </>
                ) : (
                  <span className="warn">
                    None: only this computer can reach the server, so no link can be shared. Start
                    Tailscale, switch on the local network below, or set AUSTERE_AXI_HOST at a
                    terminal.
                  </span>
                )}
              </div>
            </div>
            <div className="set-block">
              <span className="set-label">Tailscale</span>
              <span>
                {net.tailscale
                  ? `${net.tailscale.dns_name ? `${net.tailscale.dns_name} · ` : ""}${net.tailscale.ip}`
                  : "Not running here."}
              </span>
            </div>
            <div className="set-block setting" data-slot="tailscale-identity">
              <TailscaleNames
                on={net.tailscale_names}
                projects={projects}
                defaultMode={defaultMode}
              />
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
        )}

        <div className="set-col">
          <section id="set-review" className="set" aria-labelledby="set-review-h">
            <CardHead
              id="review"
              title="Review defaults"
              about={
                <Words text="For reviewers you let in from now on, unless you say otherwise when you share or approve. Those already in keep their own. At a terminal: `austere-axi share default hold|auto`." />
              }
            />
            <DefaultMode value={defaultMode}>
              <fieldset className="modes">
                <legend>A new reviewer's notes</legend>
                <ModeOption
                  value="hold"
                  text="Hold notes for me"
                  about="You read each note and decide which ones the agent gets"
                />
                <ModeOption
                  value="auto"
                  text="Send notes straight to the agent"
                  about="Not available on pages an agent is attached to"
                />
              </fieldset>
            </DefaultMode>
            <Part id="viewing" title="On pages now" count={viewing.length}>
              {viewing.length ? (
                <ul className="set-viewing">
                  {viewing.map((v) => (
                    <li key={v.id}>
                      <a className="row-title" href={`/hub/open/${v.id}`} title={v.file}>
                        {v.title}
                      </a>
                      <span className="meta">
                        {v.viewers.map((x) => (x.role === "owner" ? "you" : x.name)).join(", ")}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>Nobody has a page open.</Empty>
              )}
            </Part>
          </section>

          {ON_CLOUD_LISTENER ? null : (
            <section id="set-cloud" className="set" aria-labelledby="set-cloud-h">
              <CardHead
                id="cloud"
                title="Cloud"
                about={
                  <Words text="Hosted share links: `publish`, `clone`, `cloud login` and the sync of hosted pages. Off by default; off, only local features work and nothing reaches the hosted service. At a terminal: `austere-axi cloud on|off`." />
                }
              />
              <div className="set-block setting" data-slot="cloud">
                <div className="switch">
                  <div className="set-switch-text">
                    <Label htmlFor="set-cloud-on" className="set-title leading-normal">
                      Cloud features
                    </Label>
                    <span className="meta" id="set-cloud-state">
                      {c.on ? `On: talks to ${c.service}.` : "Off: only local features work."}
                    </span>
                  </div>
                  <Toggle
                    id="set-cloud-on"
                    on={c.on}
                    describedBy="set-cloud-state"
                    onChange={async (checked, undo) => {
                      if (
                        !checked &&
                        c.published &&
                        !(await confirmDialog(
                          `Pages published from this machine (${c.published}) stay up on the service, but their notes stop reaching you here until you turn cloud back on.`,
                          true,
                          { title: "Turn cloud features off?", action: "Turn off" },
                        ))
                      )
                        return undo();
                      return act<ProjectActionResult>(
                        "/hub/api/settings/cloud",
                        { on: checked },
                        (d) => d.message,
                      );
                    }}
                  />
                </div>
                {c.account ? <span className="meta">{`Signed in as ${c.account}.`}</span> : null}
                {c.published ? (
                  <span className="meta">
                    {`${plural(c.published, "page")} published from this machine${c.on ? "." : ": still up on the service, not synced while cloud is off."}`}
                  </span>
                ) : null}
              </div>
            </section>
          )}

          <section id="set-about" className="set" aria-labelledby="set-about-h">
            <div className="set-head">
              <h2 id="set-about-h">About</h2>
            </div>
            <dl className="facts">
              <dt>Version</dt>
              <dd>{settings.about.version}</dd>
              <dt>State folder</dt>
              <dd>
                <code title={settings.about.state_dir}>{tilde(settings.about.state_dir)}</code>
              </dd>
              <dt>Port</dt>
              <dd>{String(net.port)}</dd>
            </dl>
            <div className="set-block">
              {settings.about.newer_cli ? (
                <p className="warn note-older">
                  <Words
                    text={`This server runs ${settings.about.version}, older than the austere-axi ${settings.about.newer_cli} you use at the terminal. Restart it to update: \`austere-axi server restart\`.`}
                  />
                </p>
              ) : null}
              <p className="meta">
                <Words text="Stays at a terminal: anything that runs a command, such as `server install`, `adapter set` and `trigger add`." />
              </p>
            </div>
          </section>
        </div>
      </div>

      <section id="set-projects" className="set" aria-labelledby="set-projects-h">
        <CardHead
          id="projects"
          title="Projects"
          about={
            <Words text="A project is a name and the folders its pages live in. Worktrees of one repository share a project. At a terminal: `austere-axi project`." />
          }
        />
        {projects.length ? (
          <ul className="set-lines set-flush">
            {projects.map((p) => (
              <ProjectRow key={p.id} p={p} gone={gone} />
            ))}
          </ul>
        ) : (
          <div className="set-block">
            <Empty>
              <Words text="No projects yet. Open a page with `austere-axi open <file>` and its project appears here." />
            </Empty>
          </div>
        )}
        <div className="missing set-foot">
          {settings.missing ? (
            <Fragment>
              <span>
                {`${plural(settings.missing, "page")} opened for review ${settings.missing === 1 ? "has" : "have"} a file that is gone. Archiving keeps ${settings.missing === 1 ? "its" : "their"} notes.`}
              </span>
              <UiButton
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  act<ProjectActionResult>(
                    "/hub/api/projects/archive-missing",
                    {},
                    (d) => d.message,
                  )
                }
              >
                Archive missing pages
              </UiButton>
            </Fragment>
          ) : (
            <span>No page opened for review has a missing file.</span>
          )}
        </div>
      </section>
    </div>
  );
}
