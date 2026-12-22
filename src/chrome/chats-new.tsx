// What starts and talks to a hub chat: the New chat dialog (what to do, folder, where it works, subchats, model), the
// composer under a chat, and the live line that shows the agent's thinking and tool calls before its record holds them.
// Only chats the hub started have these: a Claude Code session the plugin shows is typed in its own terminal.
import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactElement } from "react";
import { Send, Square } from "lucide-react";
import type {
  ChatActionResponse,
  ChatLiveResponse,
  HubChatPlace,
  HubChatSubchats,
  NewChatRequest,
} from "../shared/hub-api.ts";
import { Button } from "@/chrome/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/chrome/ui/dialog";
import { Input } from "@/chrome/ui/input";
import { Textarea } from "@/chrome/ui/textarea";
import { get, send } from "./hub-http.ts";

const PLACES: { value: HubChatPlace; label: string; hint: string }[] = [
  { value: "worktree", label: "A new worktree", hint: "its own copy of the repository and branch" },
  { value: "folder", label: "The folder itself", hint: "edits happen in place" },
  {
    value: "readonly",
    label: "Read only",
    hint: "plans and reads; no edit tools, but a command you allow can still write",
  },
];

const SUBCHATS: { value: HubChatSubchats; label: string; hint: string }[] = [
  { value: "agent", label: "Agent decides", hint: "Claude Code may start subagents itself" },
  { value: "ask", label: "Only when I ask", hint: "no subagent tool; you start a subchat" },
];

const MODELS = [
  { value: "", label: "Claude Code's default" },
  { value: "sonnet", label: "Sonnet" },
  { value: "opus", label: "Opus" },
  { value: "haiku", label: "Haiku" },
];

export function NewChatDialog({
  open,
  folders,
  onClose,
  onMade,
}: {
  open: boolean;
  /** Folders chats worked in, newest first, for the folder field to offer. */
  folders: string[];
  onClose(): void;
  onMade(id: string): void;
}): ReactElement {
  const [task, setTask] = useState("");
  const [folder, setFolder] = useState("");
  const [place, setPlace] = useState<HubChatPlace>("worktree");
  const [subchats, setSubchats] = useState<HubChatSubchats>("agent");
  const [model, setModel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = task.trim() !== "" && folder.trim() !== "" && !busy;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    const body: NewChatRequest = {
      task: task.trim(),
      folder: folder.trim(),
      place,
      subchats,
      ...(model ? { model } : {}),
    };
    const r = await send<ChatActionResponse>("/hub/api/chats", body);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setTask("");
    onMade(r.data.id);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => o || onClose()}>
      <DialogContent className="ch-new-dialog">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>New chat</DialogTitle>
            <DialogDescription>
              Starts Claude Code on this computer. Whatever it would ask permission for comes to you
              as a card.
            </DialogDescription>
          </DialogHeader>
          <label className="ch-field">
            <span>What to do</span>
            <Textarea
              autoFocus
              rows={4}
              value={task}
              maxLength={20000}
              onChange={(e) => setTask(e.target.value)}
              placeholder="Fix the failing test in the search module"
            />
          </label>
          <label className="ch-field">
            <span>Folder</span>
            <Input
              value={folder}
              list="ch-folders"
              onChange={(e) => setFolder(e.target.value)}
              placeholder="C:\work\shop or /home/me/shop"
              spellCheck={false}
            />
            <datalist id="ch-folders">
              {folders.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </label>
          <Choice<HubChatPlace>
            name="place"
            legend="Where it works"
            value={place}
            options={PLACES}
            onPick={setPlace}
          />
          <Choice<HubChatSubchats>
            name="subchats"
            legend="Subchats"
            value={subchats}
            options={SUBCHATS}
            onPick={setSubchats}
          />
          <label className="ch-field">
            <span>Claude Code model</span>
            <select value={model} onChange={(e) => setModel(e.target.value)} className="ch-select">
              {MODELS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          {error ? (
            <p role="alert" className="ch-error">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready}>
              {busy ? "Starting…" : "Start chat"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Choice<T extends string>({
  name,
  legend,
  value,
  options,
  onPick,
}: {
  name: string;
  legend: string;
  value: T;
  options: { value: T; label: string; hint: string }[];
  onPick(v: T): void;
}): ReactElement {
  return (
    <fieldset className="ch-choice">
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.value}>
          <input
            type="radio"
            name={name}
            value={o.value}
            checked={value === o.value}
            onChange={() => onPick(o.value)}
          />
          <span>
            {o.label} <small>{o.hint}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** The words box under a hub chat: Enter sends, Shift+Enter breaks the line, Stop ends the running turn. */
export function Composer({ id, working }: { id: string; working: boolean }): ReactElement {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const post = async (verb: "send" | "stop", body: object) => {
    const r = await send<ChatActionResponse>(
      `/hub/api/chats/${encodeURIComponent(id)}/${verb}`,
      body,
    );
    setError(r.ok ? null : r.error);
    return r.ok;
  };
  const submit = async () => {
    const words = text.trim();
    if (!words || sending) return;
    setSending(true);
    // The box is emptied at once, so whatever is typed while the send is out is a new draft; a refused send puts
    // the words back in front of it.
    setText("");
    const ok = await post("send", { text: words });
    setSending(false);
    if (!ok) setText((now) => (now ? `${text}\n${now}` : text));
    area.current?.focus();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };
  return (
    <form
      className="ch-composer"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {error ? (
        <p role="alert" className="ch-error">
          {error}
        </p>
      ) : null}
      <Textarea
        ref={area}
        aria-label="Message to Claude"
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={key}
        placeholder={
          working ? "Claude is working. Words you send go in after this turn." : "Message Claude"
        }
      />
      <div className="ch-composer-buttons">
        {working ? (
          <Button type="button" size="sm" variant="outline" onClick={() => void post("stop", {})}>
            <Square aria-hidden="true" /> Stop
          </Button>
        ) : null}
        <Button type="submit" size="sm" disabled={!text.trim() || sending}>
          <Send aria-hidden="true" /> Send
        </Button>
      </div>
    </form>
  );
}

/** What the agent is saying and doing now: asked while the turn runs, so thinking shows before the record has it. */
export function useLive(id: string | null, working: boolean): ChatLiveResponse | null {
  const [live, setLive] = useState<{ id: string; data: ChatLiveResponse } | null>(null);
  useEffect(() => {
    if (!id || !working) return;
    let stopped = false;
    const ask = () =>
      get<ChatLiveResponse>(`/hub/api/chats/${encodeURIComponent(id)}/live`)
        .then((data) => !stopped && setLive({ id, data }))
        .catch(() => {});
    void ask();
    const timer = setInterval(ask, 700);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [id, working]);
  return working && live?.id === id ? live.data : null;
}

/** The tail of a long text: thinking is shown as it comes, and only its end matters. */
const tail = (s: string, n = 600) => (s.length > n ? `…${s.slice(-n)}` : s);

export function LiveLine({ live }: { live: ChatLiveResponse }): ReactElement | null {
  if (!live.thinking && !live.text && !live.tool) return null;
  return (
    <div className="ch-live" role="status" aria-live="off">
      {live.thinking ? (
        <p className="ch-live-thinking">
          <span>Thinking</span> {tail(live.thinking)}
        </p>
      ) : null}
      {live.text ? <p className="ch-live-text">{tail(live.text, 1200)}</p> : null}
      {live.tool ? (
        <p className="ch-live-tool">
          <span>Tool</span> {live.tool}
        </p>
      ) : null}
    </div>
  );
}

/** What a subchat is to do: it works in a worktree of its own and reports back to this chat as a card. */
export function SubchatDialog({
  parent,
  onClose,
  onMade,
}: {
  parent: string | null;
  onClose(): void;
  onMade(id: string): void;
}): ReactElement {
  const [task, setTask] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!parent || !task.trim() || busy) return;
    setBusy(true);
    setError(null);
    const r = await send<ChatActionResponse>(
      `/hub/api/chats/${encodeURIComponent(parent)}/subchat`,
      { task: task.trim() },
    );
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setTask("");
    onMade(r.data.id);
  };
  return (
    <Dialog open={!!parent} onOpenChange={(o) => o || onClose()}>
      <DialogContent>
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>New subchat</DialogTitle>
            <DialogDescription>
              A chat of its own in a new worktree of this chat's folder. You can talk to it, and it
              reports back here as a card when its turn ends.
            </DialogDescription>
          </DialogHeader>
          <label className="ch-field">
            <span>What to do</span>
            <Textarea
              autoFocus
              rows={4}
              value={task}
              maxLength={20000}
              onChange={(e) => setTask(e.target.value)}
            />
          </label>
          {error ? (
            <p role="alert" className="ch-error">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!task.trim() || busy}>
              {busy ? "Starting…" : "Start subchat"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
