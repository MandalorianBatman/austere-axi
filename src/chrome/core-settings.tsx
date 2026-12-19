// Settings' First mate section: the switch, the Node check, and once it runs its sign-ins, projects
// and model slots, all through the core's own requests.
import { useState } from "react";
import type { ReactElement } from "react";
import { core, readFirstMate, useCore, useCoreRunning } from "./core-client.ts";
import { errorText, send } from "./hub-http.ts";
import { useHub } from "./hub-store.ts";
import type { AuthPrompt } from "./hub-store.ts";
import { fail } from "./hub-toast.ts";

interface Provider {
  id: string;
  name: string;
  authTypes: ("oauth" | "api_key")[];
  note?: string;
}

interface Account {
  id: string;
  providerId: string;
  label: string;
  connected: boolean;
  needsReauth?: boolean;
}

interface Repo {
  id: string;
  name: string;
  path: string;
  kind: string;
}

interface Slots {
  models: { provider: string; providerLabel: string; id: string; label: string; slots: string[] }[];
}

const SLOTS = ["premium", "high", "medium", "low"] as const;

const STATE = {
  off: "Off",
  starting: "Starting",
  running: "Running",
  stopping: "Stopping",
  failed: "Failed to start",
  unavailable: "Not available",
} as const;

const say = (error: unknown) => fail(errorText(error));

function Question({ prompt }: { prompt: AuthPrompt }): ReactElement {
  const [value, setValue] = useState(prompt.value ?? "");
  const answer = (words: string | null) => {
    useHub.setState({ authPrompt: null });
    core("inf:auth:prompt-reply", prompt.promptId, words).catch(say);
  };
  return (
    <form
      className="core-ask"
      onSubmit={(e) => {
        e.preventDefault();
        answer(value);
      }}
    >
      <label>
        <span>{prompt.message}</span>
        {prompt.kind === "select" ? (
          <select value={value} onChange={(e) => setValue(e.target.value)} required>
            <option value="">Choose</option>
            {prompt.options?.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            type={prompt.kind === "secret" ? "password" : "text"}
            autoComplete="off"
            value={value}
            placeholder={prompt.placeholder}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </label>
      <button type="submit" className="btn sm primary">
        Continue
      </button>
      <button type="button" className="btn sm ghost" onClick={() => answer(null)}>
        Cancel
      </button>
    </form>
  );
}

function SignIns(): ReactElement {
  const providers = useCore<Provider[]>("inf:auth:providers");
  const accounts = useCore<Account[]>("inf:accounts:list");
  const prompt = useHub((s) => s.authPrompt);
  const notice = useHub((s) => s.authNotice);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const signIn = (provider: Provider, type: "oauth" | "api_key") => {
    setSigningIn(provider.id);
    useHub.setState({ authNotice: null });
    core("inf:accounts:add", provider.id, type)
      .then(() => useHub.setState((s) => ({ coreTick: s.coreTick + 1 })), say)
      .finally(() => {
        setSigningIn(null);
        useHub.setState({ authPrompt: null, authNotice: null });
      });
  };
  return (
    <div className="set-part">
      <h3>Sign-ins</h3>
      <p className="summary">The First mate and its crew work on these accounts.</p>
      <ul className="core-list">
        {providers.data?.map((p) => {
          const mine = accounts.data?.filter((a) => a.providerId === p.id) ?? [];
          return (
            <li key={p.id}>
              <span className="name">{p.name}</span>
              <span className="core-meta">
                {mine
                  .map((a) => `${a.label}${a.needsReauth ? " (sign in again)" : ""}`)
                  .join(", ") || (p.authTypes.length ? "Not signed in" : p.note)}
              </span>
              {p.authTypes.map((type) => (
                <button
                  key={type}
                  type="button"
                  className="btn sm"
                  disabled={signingIn !== null}
                  onClick={() => signIn(p, type)}
                >
                  {type === "oauth" ? "Sign in" : "Add key"}
                </button>
              ))}
              {mine.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="btn sm ghost"
                  onClick={() => core("inf:accounts:remove", a.id).catch(say)}
                >
                  Remove {a.label}
                </button>
              ))}
            </li>
          );
        })}
      </ul>
      {signingIn ? (
        <div role="status">
          {notice ? (
            <p>
              {notice.message} {notice.userCode ? <kbd>{notice.userCode}</kbd> : null}{" "}
              {notice.url ? (
                <a href={notice.url} target="_blank" rel="noreferrer">
                  Open the sign-in page
                </a>
              ) : null}
            </p>
          ) : (
            <p>Signing in</p>
          )}
          <button
            type="button"
            className="btn sm"
            onClick={() => core("inf:auth:cancel").catch(say)}
          >
            Cancel sign-in
          </button>
        </div>
      ) : null}
      {prompt ? <Question key={prompt.promptId} prompt={prompt} /> : null}
    </div>
  );
}

function Projects(): ReactElement {
  const repos = useCore<Repo[]>("inf:repos:list");
  const [path, setPath] = useState("");
  return (
    <div className="set-part">
      <h3>Projects</h3>
      <p className="summary">Folders on this computer the crew may work in.</p>
      <ul className="core-list">
        {repos.data
          ?.filter((r) => r.kind === "project")
          .map((r) => (
            <li key={r.id}>
              <span className="name">{r.name}</span>
              <span className="core-meta">{r.path}</span>
              <button
                type="button"
                className="btn sm ghost"
                onClick={() => core("inf:repos:remove", r.id).catch(say)}
              >
                Remove
              </button>
            </li>
          ))}
      </ul>
      <form
        className="core-ask"
        onSubmit={(e) => {
          e.preventDefault();
          core("inf:repos:setup", { kind: "adopt", path: path.trim() }).then(() => {
            setPath("");
            useHub.setState((h) => ({ coreTick: h.coreTick + 1 }));
          }, say);
        }}
      >
        <label>
          <span>Folder</span>
          <input value={path} onChange={(e) => setPath(e.target.value)} />
        </label>
        <button type="submit" className="btn sm" disabled={!path.trim()}>
          Add project
        </button>
      </form>
    </div>
  );
}

function Models(): ReactElement {
  const slots = useCore<Slots>("inf:models:slots");
  return (
    <div className="set-part">
      <h3>Models</h3>
      <p className="summary">Which models serve each level of work.</p>
      <ul className="core-list">
        {slots.data?.models.map((m) => (
          <li key={`${m.provider}/${m.id}`}>
            <span className="name">{m.label}</span>
            <span className="core-meta">{m.providerLabel}</span>
            {SLOTS.map((slot) => (
              <label key={slot} className="core-slot">
                <input
                  type="checkbox"
                  checked={m.slots.includes(slot)}
                  onChange={(e) =>
                    core(
                      "inf:models:slots:set",
                      `${m.provider}/${m.id}`,
                      slot,
                      e.target.checked,
                    ).then(() => useHub.setState((s) => ({ coreTick: s.coreTick + 1 })), say)
                  }
                />
                {slot}
              </label>
            ))}
          </li>
        ))}
      </ul>
      {slots.data && !slots.data.models.length ? (
        <p className="summary">Sign in to see the models.</p>
      ) : null}
    </div>
  );
}

export function FirstMateSettings(): ReactElement | null {
  const status = useHub((s) => s.firstMate);
  const running = useCoreRunning();
  if (!status) return null;
  const flip = async () => {
    const answer = await send("/hub/api/settings/first-mate", { on: !status.on });
    if (!answer.ok) fail(answer.error);
    await readFirstMate();
  };
  return (
    <section id="set-first-mate" className="set" aria-labelledby="set-first-mate-h">
      <div className="set-head">
        <div className="set-head-text">
          <h2 id="set-first-mate-h" tabIndex={-1}>
            First mate
          </h2>
          <p className="summary">
            An agent that takes your requests, files them as tasks and sends crew to build them. It
            runs inside this server, with your rights on this computer.
          </p>
        </div>
      </div>
      <div className="set-block setting">
        <div>
          <span className="set-title">{status.on ? STATE[status.state] : "Off"}</span>
          <p className="summary">
            {status.reason ??
              (status.node.ok
                ? `Node ${status.node.version}.`
                : `Needs Node 24 or newer; this server runs Node ${status.node.version}.`)}
          </p>
        </div>
        <button
          type="button"
          className={`core-switch ${status.on ? "btn sm" : "btn sm primary"}`}
          disabled={!status.on && !status.node.ok}
          onClick={() => void flip()}
        >
          {status.on ? "Turn off" : "Turn on"}
        </button>
      </div>
      {running ? (
        <>
          <SignIns />
          <Projects />
          <Models />
        </>
      ) : null}
    </section>
  );
}
