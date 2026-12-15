# Cards

A card is one thing an agent needs from you, or wants you to know: a question, a plan to approve, a pull request to merge, a task that failed, a finished report. Cards live in the hub's database (`hub.db`, on this machine only) and are what the card dashboard shows.

## Kinds

An agent does not declare a card's kind; austere-axi works it out:

| Kind | When |
|---|---|
| attention | A source raised a problem: a task failed, went quiet, or is blocked with nothing to answer |
| decision | A card with actions; a firstmate task that needs a decision, or is blocked on a question |
| plan | Posted with `--kind plan` |
| merge | Posted with `--kind merge`; a firstmate task whose PR is ready |
| note | Anything else: a report, a finished or merged task |

## Groups

Each card is in exactly one group. The first rule that holds places it:

| Group | Rule |
|---|---|
| Stopped on you | Open, and its worker is stopped until you answer |
| Holding up work | Open, not a note, and other tasks wait on its task |
| Waiting on you | Open and not a note |
| New since you looked | An open or finished card that changed since you saw it (unread notes count as needing you) |
| Sent | You answered and the agent has not taken it yet |
| Quiet | Everything else: work in progress, cards you have seen |

Inside a group the most urgent card comes first: an app's attention card (40), a decision, plan or merge (30), an app's note (25), a note (15); then the task's priority (0 urgent to 3 low); then the oldest.

Seeing a card does not answer it: a decision stays in Waiting on you until it is answered or put away (`card done`).

Cards go one way for now: nothing the owner does on a card (a chosen action, an answer) reaches the agent or firstmate yet, so nothing is in Sent. An agent that waits on an answer asks in chat as well.

## Posting a card

Any agent can post one:

```sh
austere-axi card post --title "Pick a database for orders" --project shop --task orders-db \
  --detail "Postgres handles the reporting queries; SQLite keeps it one file." \
  --action Postgres --action SQLite
```

`--body <file>` (or `-` for stdin) gives the card an OpenUI Lang program instead of the plain title and detail. It is checked like a page (`austere-axi check`); a body with errors is refused and nothing is posted. With `--task`, a later post for the same project and task replaces the card and makes it new again.

## firstmate

austere-axi can read a [firstmate](https://github.com/kunchenguid/firstmate) home (MIT, by Kun Chen) without writing in it:

```sh
touch ~/fm/config/fleet-ledger     # in firstmate: turn its fleet ledger on
austere-axi card firstmate ~/fm    # read it now; `card sync` reads every home again
```

Each task gets one card. The ledger's status lines (`state/fleet-ledger.jsonl`) set it: `needs-decision` makes a decision, `blocked` a decision when it carries a key and attention when not, `failed` and `stale` attention, `task.pr_ready` a merge card, `done` and `task.merged` a note. Lines can arrive twice: a line with the same task, state, key and text as that task's last one is applied once. Each read also runs the home's `bin/fm-fleet-snapshot.sh --json` (its summary cache moved to austere-axi's state dir, so nothing is written in the home) and reconciles: a captain hold becomes a decision, a task other tasks are blocked by counts as holding up work, the backlog's priority orders the cards, and a decision the ledger has not caught up with (or one already answered) is set right.

`austere-axi card firstmate` lists the homes read; `--off` stops reading one (its cards stay).
