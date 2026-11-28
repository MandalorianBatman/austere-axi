// The cloud listener's sign-in page (`/` signed out) and its passkeys and sessions page (`/cloud/account`)
// (src/cli/cloud-listener.ts, docs/cloud-mode.md). Plain DOM: text goes in with textContent, never as markup.
// The server sends WebAuthn options with binary fields as base64url; this turns them into bytes for
// navigator.credentials and the answer back into base64url.

type Json = Record<string, unknown>;

interface Options {
  challengeId: string;
  publicKey: Json;
}

interface AccountView {
  sessions: {
    id: string;
    current: boolean;
    created_at: number;
    expires_at: number;
    last_seen_at: number;
    ip: string | null;
    user_agent: string | null;
    passkey: string | null;
  }[];
  passkeys: { id: string; name: string; created_at: number; last_used_at: number | null }[];
  audit: AuditEntry[];
  failed: AuditEntry[];
  notice: { level: "warn" | "error"; text: string } | null;
}

interface AuditEntry {
  at: number;
  event: string;
  ip: string | null;
  user_agent: string | null;
  detail: string | null;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function bytes(b64url: unknown): ArrayBuffer {
  const s = String(b64url).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function b64url(buf: ArrayBuffer | null): string | null {
  if (!buf) return null;
  let bin = "";
  for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function status(text: string, level: "info" | "error" = "info"): void {
  const el = $("status");
  el.dataset.level = level;
  el.textContent = text;
}

async function post<T = Json>(path: string, body: Json = {}): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok) throw new Error(String(data.error || `${res.status} ${res.statusText}`));
  return data as T;
}

/** navigator.credentials.get() with the server's options; the answer as the server reads it. */
async function getPasskey(o: Options): Promise<Json> {
  const pk = o.publicKey;
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: bytes(pk.challenge),
      rpId: String(pk.rpId),
      timeout: Number(pk.timeout),
      userVerification: "required",
      allowCredentials: ((pk.allowCredentials as { id: string }[]) || []).map((c) => ({
        type: "public-key" as const,
        id: bytes(c.id),
      })),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("no passkey was chosen");
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    rawId: b64url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: b64url(r.clientDataJSON),
      authenticatorData: b64url(r.authenticatorData),
      signature: b64url(r.signature),
      userHandle: b64url(r.userHandle),
    },
  };
}

/** navigator.credentials.create() with the server's options. */
async function createPasskey(o: Options): Promise<Json> {
  const pk = o.publicKey;
  const rp = pk.rp as { id: string; name: string };
  const user = pk.user as { id: string; name: string; displayName: string };
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: bytes(pk.challenge),
      rp,
      user: { id: bytes(user.id), name: user.name, displayName: user.displayName },
      pubKeyCredParams: pk.pubKeyCredParams as PublicKeyCredentialParameters[],
      authenticatorSelection: pk.authenticatorSelection as AuthenticatorSelectionCriteria,
      attestation: "none",
      timeout: Number(pk.timeout),
      excludeCredentials: ((pk.excludeCredentials as { id: string }[]) || []).map((c) => ({
        type: "public-key" as const,
        id: bytes(c.id),
      })),
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("no passkey was made");
  const r = cred.response as AuthenticatorAttestationResponse;
  return {
    id: cred.id,
    rawId: b64url(cred.rawId),
    type: cred.type,
    response: {
      clientDataJSON: b64url(r.clientDataJSON),
      attestationObject: b64url(r.attestationObject),
    },
  };
}

function failed(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  // The browser's own cancel or timeout reads as NotAllowedError.
  status(
    err instanceof DOMException && err.name === "NotAllowedError"
      ? "The passkey prompt was closed or timed out. Try again."
      : message,
    "error",
  );
}

function busy(button: HTMLButtonElement, on: boolean): void {
  button.disabled = on;
}

// ── sign-in ──

function signInPage(): void {
  const button = $<HTMLButtonElement>("signin");
  if (!window.PublicKeyCredential) {
    status("This browser has no passkey support.", "error");
    button.disabled = true;
  }
  button.addEventListener("click", async () => {
    busy(button, true);
    status("Waiting for your passkey…");
    try {
      const o = await post<Options>("/cloud/signin/options");
      await post("/cloud/signin", { challengeId: o.challengeId, credential: await getPasskey(o) });
      location.replace("/");
    } catch (err) {
      failed(err);
    } finally {
      busy(button, false);
    }
  });
  const form = $<HTMLFormElement>("enroll");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submit = form.querySelector("button") as HTMLButtonElement;
    busy(submit, true);
    status("Checking the setup token…");
    try {
      const o = await post<Options>("/cloud/enroll/options", {
        token: $<HTMLInputElement>("token").value,
      });
      status("Make a passkey for this site in the browser's prompt…");
      const credential = await createPasskey(o);
      await post("/cloud/enroll", {
        challengeId: o.challengeId,
        credential,
        name: $<HTMLInputElement>("name").value,
      });
      $<HTMLInputElement>("token").value = "";
      location.replace("/");
    } catch (err) {
      failed(err);
    } finally {
      busy(submit, false);
    }
  });
}

// ── passkeys and sessions ──

const when = (ms: number | null): string => (ms ? new Date(ms).toLocaleString() : "never");

function item(
  main: string,
  sub: string,
  action?: { label: string; run: () => Promise<void> },
): HTMLLIElement {
  const li = document.createElement("li");
  const text = document.createElement("div");
  const strong = document.createElement("strong");
  strong.textContent = main;
  const small = document.createElement("span");
  small.textContent = sub;
  text.append(strong, document.createElement("br"), small);
  li.append(text);
  if (action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = action.label;
    b.addEventListener("click", async () => {
      busy(b, true);
      try {
        await action.run();
      } catch (err) {
        failed(err);
      } finally {
        busy(b, false);
      }
    });
    li.append(b);
  }
  return li;
}

/** A passkey check in this session, which adding or removing a passkey needs (within 5 minutes). */
async function recheck(): Promise<void> {
  status("Check your passkey first…");
  const o = await post<Options>("/cloud/recheck/options");
  await post("/cloud/recheck", { challengeId: o.challengeId, credential: await getPasskey(o) });
}

async function needsRecheck<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (!(err instanceof Error) || !/again first/.test(err.message)) throw err;
    await recheck();
    return run();
  }
}

async function loadAccount(): Promise<void> {
  const res = await fetch("/cloud/api/account", { credentials: "same-origin" });
  if (res.status === 401) return location.replace("/");
  const view = (await res.json()) as AccountView;
  const notice = $("notice");
  notice.replaceChildren();
  if (view.notice) {
    const p = document.createElement("p");
    p.className = "notice";
    p.dataset.level = view.notice.level;
    p.textContent = view.notice.text;
    notice.append(p);
  }
  $("passkeys").replaceChildren(
    ...view.passkeys.map((p) =>
      item(p.name, `added ${when(p.created_at)} · last used ${when(p.last_used_at)}`, {
        label: "Remove",
        run: async () => {
          if (!confirm(`Remove the passkey ${p.name}? It can no longer sign in.`)) return;
          const done = await needsRecheck(() =>
            post<{ signedOut?: boolean }>(`/cloud/passkeys/${p.id}/remove`),
          );
          // This browser signed in with that passkey: its session ended with it.
          if (done.signedOut) return location.replace("/");
          status(`Removed ${p.name}; the browsers it signed in are signed out.`);
          await loadAccount();
        },
      }),
    ),
  );
  $("sessions").replaceChildren(
    ...view.sessions.map((s) =>
      item(
        `${s.current ? "This browser" : s.user_agent || "Unknown browser"}`,
        `signed in ${when(s.created_at)}${s.passkey ? ` with ${s.passkey}` : ""} · seen ${when(s.last_seen_at)}${s.ip ? ` · ${s.ip}` : ""} · ends ${when(s.expires_at)}`,
        {
          label: s.current ? "Sign out" : "Revoke",
          run: async () => {
            await post(`/cloud/sessions/${s.id}/revoke`);
            if (s.current) return location.replace("/");
            status("Revoked. That browser is signed out on its next request.");
            await loadAccount();
          },
        },
      ),
    ),
  );
  const entry = (a: AuditEntry) =>
    item(`${a.event} · ${when(a.at)}`, [a.ip, a.detail, a.user_agent].filter(Boolean).join(" · "));
  $("audit").replaceChildren(...view.audit.map(entry));
  $("failed").replaceChildren(...view.failed.map(entry));
}

function accountPage(): void {
  const add = $<HTMLButtonElement>("add");
  add.addEventListener("click", async () => {
    busy(add, true);
    try {
      const o = await needsRecheck(() => post<Options>("/cloud/passkeys/options"));
      status("Make the new passkey in the browser's prompt (on this device, or a phone nearby)…");
      const credential = await createPasskey(o);
      await post("/cloud/passkeys", {
        challengeId: o.challengeId,
        credential,
        name: $<HTMLInputElement>("name").value,
      });
      $<HTMLInputElement>("name").value = "";
      status("Passkey added.");
      await loadAccount();
    } catch (err) {
      failed(err);
    } finally {
      busy(add, false);
    }
  });
  $<HTMLButtonElement>("signout").addEventListener("click", async () => {
    try {
      await post("/cloud/signout");
      location.replace("/");
    } catch (err) {
      failed(err);
    }
  });
  loadAccount().catch(failed);
}

if (document.body.dataset.page === "signin") signInPage();
else if (document.body.dataset.page === "account") accountPage();
