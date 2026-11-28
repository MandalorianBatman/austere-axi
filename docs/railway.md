# Railway

austere in [cloud mode](cloud-mode.md) as one Railway service with one volume, beside the services of an existing project. The image is `deploy/railway/Dockerfile`; nothing else is added to the project.

## The service

| Setting | Value | Why |
|---|---|---|
| Builder | Dockerfile, `RAILWAY_DOCKERFILE_PATH=deploy/railway/Dockerfile` | the repository root is the build context |
| Start | the image's: `server --persist --cloud --verbose` | `--verbose` copies the server log to the deploy log (Multica tokens cut to their last 4 characters; no setup token or session secret is ever logged) |
| Volume | mounted at `/state` | `hub.db` (pages, notes, passkeys, sessions), `owner.key`, `server.log`. Railway allocates the plan's default size and bills the space used |
| Replicas | 1 | SQLite on a volume; Railway allows no more with a volume |
| Health check | path `/cloud/health` | Railway ignores the Dockerfile's `HEALTHCHECK`, and `/api/health` is loopback only. It checks at deploy time, on `$PORT`, with Host `healthcheck.railway.app` |
| Public domain | generated once the image is deployed and checked | then set `AUSTERE_AXI_LINK_URL` to it |

Set the health check with the CLI, against the service's id, from a directory linked to that project:

```sh
railway status --json            # check project, environment and service first
railway environment edit --service-config <service-id> deploy.healthcheckPath /cloud/health
```

## Variables

| Variable | Value | Set by |
|---|---|---|
| `PORT` | `8080` | the cloud listener and Railway's health check |
| `AUSTERE_AXI_LINK_URL` | `https://<domain>` once the public domain exists | operator |
| `AUSTERE_AXI_CLOUD_SETUP_TOKEN` | `openssl rand -base64 32`, only until the first passkey is enrolled | the owner, by hand |
| `MULTICA_PAT` | a Multica personal access token (`mul_…`), 90-day expiry | the owner, by hand |
| `MULTICA_PAT_EXPIRES_AT` | its expiry, `YYYY-MM-DD` (the CLI cannot read it) | the owner, with the token |
| `MULTICA_SERVER_URL` | `http://backend.railway.internal:8080`, Multica's backend over the private network | operator |

Never paste a token or the setup token anywhere but the service's variables: not in an issue, a comment, a chat or a page.

## What the entrypoint does

`deploy/railway/entrypoint.sh` starts as root and then runs everything as `node`:

1. **Mount guard:** stops unless `/state` is a mount point. With a wrong mount path the hub would write to the container's own disk, and the next deploy would erase it.
2. **Volume owner:** Railway mounts the volume as root; it is given to `node` only when its owner is wrong. Never set `RAILWAY_RUN_UID=0`: every child process would run as root.
3. **Multica login:** copies `MULTICA_PAT` into a shell variable, unsets it, and pipes it to `multica login --token` on stdin (never on a command line), only when `MULTICA_SERVER_URL` is exactly the private backend URL; the CLI's default server is outside. The login is saved in `/tmp/.multica` (mode 0600, the container's own disk). Every boot logs in again, so a new token takes effect on the next deploy. The CLI's output is not logged: `multica auth status` prints part of the token.
4. Runs the server as `node`. Neither the server nor anything it starts has `MULTICA_PAT` in its environment, and the server drops the setup token from its own at start.

No Multica daemon runs in this container, ever: agent code would run next to the token, `hub.db` and the passkeys.

## First deploy, in order

1. Deploy the image without a public domain. The deploy log shows `listening [::]:8080 (cloud, no AUSTERE_AXI_LINK_URL: health only)`, and the deploy turns healthy on `/cloud/health`.
2. Generate the public domain. Set `AUSTERE_AXI_LINK_URL=https://<domain>` (this redeploys).
3. **The owner:** on a Mac, run `openssl rand -base64 32`; set the result as `AUSTERE_AXI_CLOUD_SETUP_TOKEN` on the service (the variable change redeploys).
4. **The owner:** open `https://<domain>`, choose *Set up a passkey with a setup token*, paste the token, name the passkey ("Mac") and make it.
5. **The owner:** signed in, open Settings → Sign-in → *Passkeys and sessions* → *Add a passkey*, and make the phone's.
6. **The owner:** delete `AUSTERE_AXI_CLOUD_SETUP_TOKEN` from the service. It is spent anyway; this keeps it out of the environment.
7. Check that a spoofed client address does not reach the sign-in log: `curl -X POST https://<domain>/cloud/enroll/options -H 'origin: https://<domain>' -H 'content-type: application/json' -H 'X-Real-IP: 1.2.3.4' -H 'X-Forwarded-For: 1.2.3.4' -d '{"token":"wrong"}'`. Under *Passkeys and sessions*, that `setup-refused` must show your own address, not `1.2.3.4`. If it shows `1.2.3.4`, the edge passes the header through: the rate limit then counts per claimed address, and the log's addresses are what clients say.

## Rotating the Multica token

Every 90 days (the hub shows a banner from day 76), or at once when a token was exposed:

1. In Multica, Settings → API Token: create a token, expiry 90 days. Note its expiry date.
2. On the `austere` service, set `MULTICA_PAT` to the new token and `MULTICA_PAT_EXPIRES_AT` to its date, in one change (one redeploy).
3. Wait for the deploy; its log shows `multica login: ok (token ending <last 4>)` with the new token's last 4 characters.
4. In Multica, revoke the old token.

The token acts as the account that made it, in every workspace it belongs to. A dedicated bot member's token (a `member` of one workspace) limits what a leaked token can do; see the security review the deployment came from.

## Recovery

- **Every passkey lost:** set a new `AUSTERE_AXI_CLOUD_SETUP_TOKEN`, enroll with it, remove the lost passkeys under *Passkeys and sessions*, delete the variable.
- **A session or device stolen:** revoke it under *Passkeys and sessions*; remove its passkey. A stolen session ends 30 days after its sign-in at the latest.
- **The volume lost:** pages, notes, passkeys and sessions are gone; enroll again with a new setup token.

## Downtime

A deploy or restart stops the old container before the new one serves: 4 to 19 s without the hub (measured: about 6 s for a deploy, 13 to 19 s for a restart). Nothing is lost: notes are on the volume before they are acknowledged, and open pages reconnect. Variable changes redeploy too.
