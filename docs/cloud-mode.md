# Cloud mode

`austere-axi server --cloud` runs the hub on a host such as [Railway](railway.md), behind an HTTPS edge, for one owner who signs in with a passkey. It adds one listener; every rule of the local listeners stays as it is ([Security](security.md)).

## What runs

| Listener | Address | Who | What |
|---|---|---|---|
| Loopback | `127.0.0.1:4388` (`AUSTERE_AXI_PORT`) | the CLI in the same container, with `owner.key` | `/api/*`, as on a laptop |
| Cloud | every interface (`[::]`, IPv6 and IPv4) at `$PORT` (`AUSTERE_AXI_CLOUD_PORT`, default 8080) | the owner, signed in with a passkey | the hub, review pages, `/cloud/*` |

The cloud listener treats every connection as coming from the internet, also from sibling services that reach it without the edge.

## Configuration

| Variable | |
|---|---|
| `AUSTERE_AXI_CLOUD` | `1` = cloud mode, as `server --cloud` |
| `AUSTERE_AXI_CLOUD_PORT`, else `PORT` | the cloud listener's port (default 8080); must differ from `AUSTERE_AXI_PORT` |
| `AUSTERE_AXI_LINK_URL` | the HTTPS address, e.g. `https://austere-production.up.railway.app`. Passkeys are bound to its host name. Unset: the cloud listener answers `/cloud/health` and nothing else. `http:` refuses to start |
| `AUSTERE_AXI_CLOUD_SETUP_TOKEN` | enrolls one passkey, once (below). At least 32 characters: `openssl rand -base64 32`. The server removes it from its own environment at start, so child processes never see it |
| `MULTICA_PAT_EXPIRES_AT` | `YYYY-MM-DD`, the Multica token's expiry, set by hand with the token: the hub shows a banner when it is unknown, in the last 14 days, or past |

Cloud mode never idles out (as `--persist`).

## Signing in

- **Passkey only.** No password, no email link, no owner key. A sign-in asks for any passkey of this site with user verification (a fingerprint, face or device PIN); the page sends out no credential id.
- **The first passkey:** open the address, choose *Set up a passkey with a setup token*, paste the value of `AUSTERE_AXI_CLOUD_SETUP_TOKEN`, and make the passkey. The token is then spent: hub.db keeps the hash of every token used, so the same value never enrolls again, even after a restart or set again. Delete the variable afterwards.
- **More passkeys** (a phone): signed in, open Settings → Sign-in → *Passkeys and sessions*, *Add a passkey*. It asks for a passkey check first (within the last 5 minutes). Removing a passkey asks the same, and revokes every session that passkey signed in (this browser's too, when it did); the last passkey cannot be removed.
- **Recovery** (every passkey lost): set a new value for `AUSTERE_AXI_CLOUD_SETUP_TOKEN` and enroll with it. Only people who can change the service's variables can do that. Then remove the lost passkeys.
- **Sessions:** a random 256-bit secret in a `__Host-austere_session` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`); hub.db keeps only its SHA-256. A session ends 30 days after sign-in, however often it is used, or when revoked under *Passkeys and sessions*, which lists each session's passkey. A revoked session gets 401 on its next request, its open event streams close at once (an ended one within a minute), and the review frame links it was given stop working: on the cloud listener a frame's token is derived from the session. *Sign out* revokes this browser's.
- **Challenges** are signed, not stored: starting sign-ins cannot use anything up. One a passkey answered is refused until it expires (5 minutes).
- **Sign-in log:** sign-ins, enrollments, passkey checks, added and removed passkeys and revoked sessions, with the client address and browser, for 90 days. Failed tries, which need no sign-in, are listed apart: at most 10 per address and 60 in all a minute reach the log, and it keeps the newest 10,000.
- **A custom domain later** orphans the passkeys (they are bound to the host name): enroll again with a new setup token.

## What the cloud listener serves

Deny by default; everything else is 404:

| Path | Signed out | Signed in |
|---|---|---|
| `GET /cloud/health` | `{ ok, version }`, any `Host` (Railway's health check sends its own) | same |
| `GET /` | the sign-in page, with nothing of the hub on it | the hub |
| `/cloud/*` | sign-in and enrollment | passkeys and sessions |
| `/hub/*`, `/notes`, `/s/<id>…` | 401 | the hub and review pages |
| `/s/<id>/a/<token>/…` | the review frame's files, the token in the path is their credential (as locally) | same |
| `/__austere/*` | runtime, packs, chrome assets | same |
| `/api/*` | 404 | 404 |

Refused there in v1, signed in or not:

- the local owner credentials: the owner cookie (403, and cleared), `?key=` and `?login=` (403);
- reviewers: share links (`?invite=`, `/join`), access requests (`/request`), People (`/hub/api/people…`); reviewer cookies are dropped. The CLI's `share` answers 409 in cloud mode, and no printed link carries the owner key to the public address;
- Settings → Network and Settings → Cloud (`/hub/api/settings/network`, `/hub/api/settings/cloud`): a container has no local network, and hosted pages would send pages and notes to another service. Cloud mode keeps hosted pages off (`cloud on` answers 409) and the hub hides those sections.

## Requests

- **Host:** only the host of `AUSTERE_AXI_LINK_URL` (404 otherwise), except `/cloud/health`.
- **State-changing requests** need `Origin` equal to `AUSTERE_AXI_LINK_URL` (a missing one is refused); the sign-in routes also need a JSON body. Plus `SameSite=Lax`.
- **Body:** at most 1 MB (`Content-Length`; a chunked body without one is refused); sign-in bodies at most 64 KB.
- **Client address:** from `X-Real-IP`, the header Railway's edge sets, on the cloud listener only; `X-Forwarded-For` is ignored there. It labels sessions and the sign-in log and keys the rate limit; it is never a credential.
- **Rate limit:** the setup token, 5 tries a minute and 20 an hour per client address. A failed passkey never locks the owner out: a passkey cannot be guessed. Per-address limits are only as good as the address: a caller that reaches the listener without the edge (a sibling service), or an edge that passes a client's own `X-Real-IP` through, can claim any address. The setup token (256 bits) does not depend on the limit, and the caps in all keep the sign-in log and the limits' memory bounded either way.

## Headers

Every answer on the cloud listener carries:

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: same-origin
Strict-Transport-Security: max-age=31536000
Cross-Origin-Opener-Policy: same-origin
```

No inline script runs: the hub and review pages get their boot object as a JSON block (`#austere-hub-boot`, `#austere-boot`). `style-src` keeps `'unsafe-inline'` for the inline `style` that Radix and Sonner set, as austere-cloud does. The review frame's files (`/s/<id>/a/…`) keep their own sandbox policy (`Content-Security-Policy: sandbox …`) and `X-Frame-Options: SAMEORIGIN`, so only the review page on this origin frames them.

## Not in v1

Reviewers (they would post notes, from the internet, that an agent then acts on: they come back with notes always held for the owner); hosted pages; the Multica screens and chat (Phase 2 on).
