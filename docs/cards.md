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

## Answers

An answer is the button the owner pressed, the values of the forms in the card's body, a reply, and notes on parts of the body; any of them may be empty, but not all. Sending one moves the card to Sent.

Each note carries the owner's words, the words it quotes, and the part it is on: the part they clicked inside a statement, as its component names it (`step 1`, `fact 2`, `part 3`, `your step 1`, `Blast radius`), else the statement's name. A part named by long words, such as a long passage `WordingChange` strikes out, is cut to 200 characters.

A sent card shows its body's form as it was sent, open and in the grid, in any browser: the hub keeps the form with the answer (`form` in `CardAnswer`; one over 16,000 characters is not kept, and the answer still goes). The agent and firstmate get the values and the lines below, never the form.

Each [choice question](#questions) the body asks also gets a line of its own, with the picked label, its value and how it stands against the author's default:

```
- invite: "Anyone with the link" (link), changed
- tell: "A budget goes over" (over), "A bill is split" (split), as proposed
- currency: "Swiss franc", written in
- colour: skipped, default "Teal" (teal), as proposed
```

`card answer` prints them under `answers`, and a firstmate note carries them. A required question the owner left alone has no line. A reply sent without a button carries them under "Current settings (context, not permission):": they inform the reply and approve nothing. Decline is `declined: none of these`.

Where an answer goes depends on where the card came from:

- **A posted card** keeps it. The agent reads it with `austere-axi card answer <id>`, or waits for it with `--wait` (a duration such as `30m`): the command returns as soon as the answer is there. Posting the card again (same project and task) clears the answer, so a new question waits for a new one.
- **A firstmate card** hands it to firstmate through firstmate's own commands; see [firstmate](#firstmate).
- **A GitHub merge card's Merge button** merges the PR; see [GitHub](#github). Any other answer on a GitHub or no-mistakes card is kept on the card only: nothing is sent anywhere.

## Posting a card

Any agent can post one:

```sh
austere-axi card post --title "Pick a database for orders" --project shop --task orders-db \
  --detail "Postgres handles the reporting queries; SQLite keeps it one file." \
  --action Postgres --action SQLite
```

`--body <file>` (or `-` for stdin) gives the card an OpenUI Lang program instead of the plain title and detail, at most 64 KB. It is checked like a page (`austere-axi check`): a body with errors is refused with them and nothing is posted; a body with only warnings is posted, and the warnings are printed with it. With `--task`, a later post for the same project and task replaces the card and makes it new again.

Agents without a shell post with the MCP tools `card_post`, `card_patch`, `card_answer` and `card_reply` (`austere-axi mcp`), which run the same commands with the same checks (`card_post` takes them as `pictures` and `files`). The `austere-cards` skill (`skills/austere-cards`) shows an agent how to write a body: one example per kind, the copy rules, and the check step.

### Drafts: a card that fills in

A long card can show before it is written, as [`open --draft` and `patch`](cli.md) do for pages.

```sh
austere-axi card post --draft --title "Plan: shared budgets" --project shop --task budgets --action Approve --body card.txt   # card.txt: root = Stack([why, plan, more])
austere-axi card patch --project shop --task budgets --body why.txt     # or: card patch <id> --body -
```

`--draft` accepts a body whose root names sections not written yet: they are pending, not errors, and the card shows loading lines for each. The output prints `check: ok so far`, `pending:` and `next:`. `card patch` merges statements into the body (a statement with the same name replaces it, `name = null` deletes one), checks the result, refuses one with errors or over 64 KB, and prints what is still pending. `--picture` adds pictures to the card's, replacing one of the same name; a picture the patched body stops naming is dropped. It takes `--task` with `--project` or `--firstmate` as the post did, or the card's id. Each patch shows in an open hub without reloading the card.

While anything is pending the card is being written:

- it says Writing, its buttons, reply and Send are off, and an answer is refused; `card answer --wait` keeps waiting;
- it does not count as waiting on you, and keeps the group it was in (a new card is Quiet);
- it makes no version until it is finished.

The patch that writes the last pending name lands the card as a normal post: new, any earlier answer cleared, in its group. A draft not patched for 30 minutes says it stopped, and Done puts it away, where it stays until the last name is written. A firstmate task's card takes drafts and patches the same way; firstmate's status lines still set its kind and state, and one that stops the task (needs-decision, blocked, failed, stale) drops the unfinished body so the card shows the task's own buttons.

Use it for a card with three or more sections or pictures; a short card is one post.

### Questions

`card post` refuses a choice question inside `Tabs` or `Accordion`, which a reader can leave closed.

A card draws its choice questions (RadioGroup, CheckBoxGroup, Select, OptionCards and TradeoffChart) its own way; a review page does not.

- A question is **required** unless its rules argument is `{required: false}`, passed by position as in `RadioGroup("colour", [k1, k2], "teal", {required: false})`. It arrives unpicked, and your `defaultValue` (or `defaultChecked`) shows as a **Recommended** tag.
- An **optional** question keeps its default picked, tagged **Default**: skipped, it sends that. Press a picked radio again to clear it.
- Every one ends with a **Something else** row. Picking it opens a text field, and the words typed there are the answer.
- A **TradeoffChart** compares options on named qualities. Two qualities draw a 3x3 grid. Three or more (`more`, the last argument, after `rules`) draw a small radar per option with its outer ring high; each option's `more` levels follow its x and y. Each option's `words` gives a few words per quality beside its level, in the chart and in "The tradeoff as a table". `current: true` (the last argument of `TradeoffOption`) tags the option that is what the project does now, **As built**. Pressing an option's radar picks it. On a narrow card the radars wrap to one column.
- `card post` refuses a required question whose `value` already holds a pick, and warns about Chips, which has no Something else row.
- The first `--action` is the card's default button. It waits for the required answers: pressed early, it goes to the first empty question. Other buttons and a reply in words do not wait.
- A decision that is still waiting ends with an answer, so it has no Done. Give it your own no with `--no "Not now"`; without one the hub adds **Decline**, which answers "none of these". `--no` counts among the four buttons.
- Posting the card again keeps the owner's picks for questions whose name and options are still there. It does not send them: the button, the reply and the notes start over.
- The hub keeps every version of a card that is posted again (`card post` with the same `--task`, or a worker's post on its task); a firstmate status line or retitle is not a version. The card's thread gets a line such as "Version 2 · Changed the text and the choices", with a link to each statement that changed (up to six; a link outlines it in the body, opens the fold around it and scrolls to it). If you had looked at the card before it changed, the statements that differ from what you saw are outlined in the body, by the same comparison a review page's "what changed" outline uses. A card you have not looked at yet outlines nothing.

### Pictures

A card can carry screenshots. `--picture <file>`, repeated for more, gives the card a PNG, JPEG or WebP file, and the body draws it by its file name:

```sh
austere-axi card post --title "Ship the new layout?" --action "Ship it" \
  --picture shots/before.png --picture shots/after.png --body card.txt
```

```
root = Stack([a, b])
a = Image("The page before", "before.png")
b = Image("The page after", "after.png")
```

- At most 8 pictures a card, 8 MB each. The type is read from the file's bytes, not its name. A name may not start with a dot, start or end with a space, or hold `\ # ? % :`, and two files may not share one.
- A body naming a picture it was not given is refused; a picture the body never names is a warning. Addresses with a scheme (`https:`, `data:`) are left to the browser. `--picture` needs a `--body`.
- austere-axi keeps a copy in `hub.db`, on this machine only, so the files may be deleted after posting. Cards are never published.
- Pictures go when the body goes: each post replaces them (post again without `--picture` and they are gone), and firstmate ending the question clears a task card's ([When the body goes](#cards-from-workers)).
- A picture is drawn as wide as the card's body, and at most 560 px tall.

Two components lay pictures out, each from `Image` elements:

```
shots = PictureGroup([Image("The export button", "button.png"), Image("The saved file", "file.png")], "The export, step by step")
spending = BeforeAfter(Image("The page before", "before.png"), Image("The page after", "after.png"), "Spending page")
added = BeforeAfter(null, Image("The new budgets page", "budgets.png"))
```

- `PictureGroup` draws the first picture large, up to five more as thumbnails, a `+N` tile for the rest, and one caption. If one of them cannot open (`data:` or `https:`), every picture shows whole instead.
- `BeforeAfter` draws one view side by side, labelled Before and After (stacked in a narrow card). With `null` for before, the picture is marked New.

### The picture viewer

In the focused card, a click on a picture, or Enter on it, opens it large over the whole window.

- It pages every picture of the card (the arrow keys, Home and End), and shows where each one is: `2 / 4 · After`. The place is Before, After or New in a `BeforeAfter`, else the heading above the picture. The caption is the picture's alt.
- A large picture opens fitted to the window. A click on it, `Z`, `Enter` or `Space` draws it 1:1, where you drag or scroll to move; paging to a picture of the same size keeps the zoom and place.
- `Esc` closes it and goes back to the picture you opened.
- Only pictures given with `--picture` open. A `data:` or `https:` picture stays in the card.
- While you are annotating, a click on a picture notes it instead.

### Files

A card can also carry files to read or keep, such as a report, a log or a recording. `--file <path>`, repeated for more, attaches one:

```sh
austere-axi card post --title "Ship the release?" --action "Ship it" \
  --file report.pdf --file test-run.log
```

The focused card lists each file under its body with its name and size. **Save** downloads it. **View** opens it in a new tab, and is offered for a PDF, a PNG, JPEG, WebP or GIF picture, an MP4 or WebM video, and any UTF-8 text such as a log (HTML and SVG show as their source). The body does not name files, and `--file` needs no `--body`.

- At most 8 files a card, 8 MB each. Any kind of file; what it is comes from its bytes, not its name. Two files on one card may not share a name.
- A file that cannot be read, or is too big, refuses the whole post.
- The card keeps its own copy in `hub.db`, on this machine only, so editing or deleting the source changes nothing on the card. The same content is kept once, however many cards hold it.
- Only the owner can open one ([Security](security.md#card-files)). The body's frame cannot.
- Where the cards on one pull request show as one, it lists one card's files: its own, else those of the first card behind it that has any.
- Files go when the body goes, like pictures: each post replaces them, and firstmate ending the question clears a task card's ([When the body goes](#cards-from-workers)).

## firstmate

austere-axi can read a [firstmate](https://github.com/kunchenguid/firstmate) home (MIT, by Kun Chen); it writes in the home only through firstmate's own commands, to send an answer or a message, and, when you ask it with `--brief`, its own marked section of one config file:

```sh
touch ~/fm/config/fleet-ledger     # in firstmate: turn its fleet ledger on
austere-axi card firstmate ~/fm    # read it now; while the server runs, each new line within half a second
```

In austere-axi, firstmate's first mate (the agent you talk to, which manages the crewmates) is called the **Mothership**: the hub's [Mothership](#the-mothership) view, the card threads and the CLI's output use that name. firstmate, its commands and austere-axi's `card firstmate` command keep their names.

Each task gets one card. The ledger's status lines (`state/fleet-ledger.jsonl`) set it: `needs-decision` makes a decision, `blocked` a decision when it carries a key and attention when not, `failed` and `stale` attention, `task.pr_ready` a merge card, `done` and `task.merged` a note. The server looks at the ledger's size twice a second and reads it when it changed, so a status line changes its card within about half a second (an open hub shows it at its next read, a few seconds later); it also reads it every 15 s. Lines can arrive twice: a line with the same task, state, key and text as that task's last one is applied once. About once a minute the server also runs the home's `bin/fm-fleet-snapshot.sh --json` (its summary cache moved to austere-axi's state dir, so nothing is written in the home) and reconciles: a captain hold becomes a decision, a task other tasks are blocked by counts as holding up work, the backlog's priority orders the cards, and a decision the ledger has not caught up with (or one already answered) is set right. A task whose ledger line arrives while the snapshot is being taken is left to the next one. A card's project is the project's folder name, from the task's `task.dispatched` line, or from the snapshot's project path for a task dispatched before the ledger was on, so each project is one chip in the [dashboard's filter](#the-dashboard).

Answers go back through firstmate's own commands, run in the home (firstmate is never changed):

- A **captain hold** (the decision a hold makes, a plan card among them) with `bin/fm-captain-hold.sh answer <task> --decision-file <file>`: it records the owner's words on the task and closes the hold.
- **A card the crewmate raised** goes straight to that crewmate, as in Infinitary: its question (`needs-decision`, or `blocked` with a key), its plan (`--kind plan`) or its working note, with the button, the form values, the reply and the notes, and words alone on its merge card. austere runs `FM_HOME=<home> bin/fm-send.sh <task> [--resolve-key <key>] <text>`: the text is the card's title, your answer, a line asking the crewmate to do the work and answer once in the thread with `card reply`, and an `austere request <id>` line. `--resolve-key` (the key the ledger gave the decision, or firstmate's `default` for one written without a key; kept on the card until a send closes it) makes fm-send close the decision in firstmate's own record as it writes the steering record, `state/<task>.inbox/NNN.msg`; the crewmate took the answer when it moves that record into `handled/`. Before a send, and after a send that exited nonzero, austere looks for its request line in the inbox and `handled/`: found means it was sent, so a retry never sends twice. A key already closed is sent again without `--resolve-key`, saying so, and your words stand. Any other refusal (no such task, a lease) sends the answer to the Mothership as below, and the thread says why. Merge it, Hold off, stuck tasks, captain holds, and a task that is done or merged stay with the Mothership. The Mothership is not woken by the answer: its next note from austere opens with up to 8 lines of crewmate-card thread activity from the last 6 hours (an answer note, or a message from the Mothership view). One exception: when the owner presses a plan's approving button (its first, unless that one declines) and the answer carries the plan's worded parts, the parts go to the Mothership as an inbox note of their own, which wakes it, because a crewmate cannot start tasks; Change it, a decline and words alone send none.
- **Anything else** (a stuck task, a merge button, a finished task, or an answer fm-send refused) as an inbox note, `bin/fm-inbox.sh note --request-id <id> --json -` with the words on stdin: firstmate reads it at its next turn and acts on it. The request id is the card's version and the words, so a retried send lands once. Exit 0 is saved and the Mothership woken; exit 3 is saved but not woken (the card still counts as sent, and a later pass runs `announce <note id>`); exit 1 saved nothing, so the answer stays a draft. The note ends with one line asking the Mothership to publish its answer with `bin/fm-inbox.sh reply <note id> -`. The hub also refuses an answer written for an older version of a card (posted again since, or already answered).

firstmate sends no buttons, so its cards get their kind's: **Merge it** and **Hold off** on a merge, **Nudge it**, **Back to the backlog** and **Drop it** on a stuck task; a decision is answered in words. If the command fails, nothing is sent: the card stays where it was and the answer stays as a draft. A card answered through `fm-captain-hold.sh` leaves Sent at the first snapshot that shows the hold gone, as an open hold's card does: done when its task was closed, working when the hold was lifted and the work goes on. Any other card in Sent stays there while firstmate's snapshot still shows the question; firstmate's next status line moves it.

### The thread

Each firstmate card has a thread, kept in the hub's database (`card_messages`): your answers, whether the Mothership took each, and what the Mothership and the card's crewmate said back. Every 15 s while the server runs, austere runs the home's `bin/fm-inbox.sh receipts --after <cursor> --all-pending --all-replies` and `bin/fm-inbox.sh ready`, and writes only what changed, so a quiet pass leaves the hub's pulse still.

- **Taken:** a note in `handled`, or gone from the whole pending list, was taken by the Mothership. An answer sent to the crewmate was taken when its steering record is in the task's `handled/`, or the crewmate replied in the thread; the line says "Taken by the crewmate". A note saved without a wake shows "Saved, the Mothership is not woken yet" until `announce` wakes it.
- **Replies:** the Mothership publishes its answer with `bin/fm-inbox.sh reply <note id> -`. A reply is matched to its card by the note id the hub recorded, else by the request id prefix `austere-<card id>-`; a reply to anything else is ignored. It never changes the card's `updated_at` and never moves the card between groups. A reply that came after you last saw the card shows the unread dot, and a grid card shows the reply's first line.
- **The focused card** lists the thread between the notes and the reply field, in place of the one "Sent" line, and, under the title, where your last answer stands: "Waiting for the Mothership", "The Mothership took it", "Waiting for the crewmate", "The crewmate took it", or "The Mothership is offline; its inbox keeps your answer". The Mothership's and the crewmate's lines are rendered as markdown, and the thread only counts as waiting while the card is Sent. A captain hold goes back through `fm-captain-hold.sh`, not the inbox, so its line says "Recorded on the task" and the card never waits for a reply. A card answered another way (GitHub, a card an agent posted outside firstmate) keeps the one "Sent" line.
- **Run in Terminal** adds the run's exit status and last lines ([Run in Terminal](#run-in-terminal)). Any card has these lines, not only firstmate's.
- **The crewmate** that wrote the card speaks in the thread with `austere-axi card reply --task "$FM_TASK_ID" --body -` (the words on stdin; MCP: `card_reply`). It adds a line and nothing else.
- Whether the Mothership replies to each note is its own call; the plumbing is austere's, firstmate is never changed.

### Plans

A plan card's PlanStrip draws each part as a row with a bar on a time line. Beyond a title, what it waits on (`after`), a careful-review tick, a note and a size, a `PlanPart` takes:

- **kind:** `"change"` (the default) ships a pull request; `"answer"` finds something out, ships nothing and has no careful tick. An answer part is tagged "Finds out, ships nothing".
- **onlyIf:** `"question=value"`, such as `"terminal=run"`: the part is filed only when that question's answer holds the value. On a card the row gives the option's own words, `Only if you choose "Run in Terminal"`; where the question is not drawn (a review page) it says "Only if: terminal is run". It adds "(not answered yet)" until the owner answers; a part the answer rules out is drawn faded.
- **waitsFor:** an outside event it also waits for, drawn on its row ("Also waits for: ...").
- **goal:** one line on what done looks like.

PlanStrip's `steps` lists what only the owner can do, as strings or `YourStep`s (a `YourStep` takes `after`, the parts that must merge first). They are rows in the same time line, tagged "Only you can do this".

A plan that uses kind, onlyIf, waitsFor or goal also sends the worded parts with the answer, as the form value `<name>_plan` (`careful_plan` by default): each part with its title, kind, goal, what it needs, its only-if outcome (filed, not filed, or waiting for the answer), its outside event and its careful tick, under a line telling the Mothership to file each part as a task when the owner approved. austere-axi changes nothing in firstmate: the line reaches the Mothership through the same inbox note as any answer. On a card a crewmate wrote, the answer goes to the crewmate and, when the owner pressed the approving button, the parts go to the Mothership in an inbox note of their own, since a crewmate cannot start tasks.

### Cards from workers

The crewmate doing the work writes the task's card: a decision with a TradeoffChart and its default, a plan with a PlanStrip, a merge with RiskRadar, CheckedFacts and WordingChange, a stuck task with YourSteps.

A step only you can do can carry its command (a mono block with a Copy button), why only you can do it, which computer it is for and when it counts as done.

- **Matching.** A `card post --task <key>` belongs to firstmate task `<key>` of the home named by `--firstmate <home>`, or else by `FM_HOME` (firstmate gives each crewmate `FM_HOME` and `FM_TASK_ID`). That home must be one austere-axi reads. With no home, a `--project` in which exactly one read home has a card for that task matches it. Anything else is an agent's own card, as before.
- **One card.** The post becomes that task's card (made now when firstmate's ledger has not named the task yet), never a second one.
- **Who owns what.** The crewmate owns the body and the buttons, and posting clears an earlier answer. Its title, detail and link stand until firstmate's next status line writes its own. firstmate's ledger and snapshot own the kind, the state, the group and done (a card being written [keeps its group](#drafts-a-card-that-fills-in) until it is finished). Only one exception goes the other way: `--kind plan` keeps the card a plan (violet) while firstmate calls it a decision.
- **When the body goes.** The body answers one question. The body, its pictures, the files and the buttons go, and the card shows its plain default until the next post, when firstmate ends that question: the task is back at work after an open or answered card, or it is done or merged. They also go when an answered card is asked a new question with no new post; that answer goes with them. A [half-written body](#drafts-a-card-that-fills-in) goes, with its buttons and files, when a line stops the task. A ledger line older than the crewmate's last post never removes it (austere-axi reads the ledger after it is written, much later once the server was down). A snapshot reconcile that changes nothing else keeps them. At most four buttons; `--priority`, `--project` and `--kind merge` are firstmate's on its cards and are ignored, and the output says so.
- **The answer** goes straight to the crewmate that posted the card (its steering inbox, through `fm-send.sh`), as [the answers](#answers) describe. A crewmate does not wait for it with `card answer <id> --wait`: it ends its turn and the answer arrives as a message, so waiting as well would give it the answer twice. `--wait` stays for agents outside firstmate.

#### Run in Terminal

In a browser on the computer austere-axi runs on, a card's step with a command also has **Run in Terminal**. It opens a terminal there, prints the exact command and waits: the command runs only after you press Return, and anything else you type, or closing the window, cancels it. You type in that window, so a command can ask for a password.

- **Where it shows:** only to the owner, at `localhost`, `127.0.0.1` or `[::1]`, not through a proxy. Other devices, reviewers and grid cards have Copy only. A browser that reaches the server through an SSH port forward looks local; the terminal then opens on the server.
- **Which terminal:** on Linux `$TERMINAL`, else `x-terminal-emulator`, else `gnome-terminal`, with the environment the server has (a server started without a display has no button unless `$TERMINAL` is set); on macOS a `.command` file opened in Terminal; on Windows, Windows Terminal (no button without it).
- **What runs:** on Linux and macOS your `$SHELL` when it is `sh`, `bash`, `zsh`, `dash` or `ksh`, else `/bin/sh`; on Windows PowerShell. It starts in your home directory and stops at the first line that fails, a pipe with a failing part included (`set -o pipefail`; a shell without it is swapped for `bash`, and with neither nothing runs). On Windows a script with a `param`, `begin`, `process`, `dynamicparam` or `clean` block is refused, not run in part.
- **What comes back:** the exit status and the last 200 lines of output, as a line of the card's thread. The line stays on this computer's hub; `card answer` does not return it. On Windows the output passes through a pipe, so a program that insists on a real console may not prompt.
- **Done:** an exit status of 0 answers the card **Done** once every step on it has run that way. A card with a step to do by hand, two steps with the same command, something else to answer (a form, a choice or a button) or no **Done** button is left for you to answer, and so is a card posted again since you pressed the button. A failure answers nothing. A reply, notes or picks you had not sent stay with the card, ready to send.

### Telling firstmate to post cards

`austere-axi card firstmate <home> --brief` tells both the crewmates and the Mothership, without changing firstmate; `--brief --off` takes both back. `card firstmate` and `card firstmate <home>` report each as `current`, `outdated` (an older austere-axi's wording) or `missing`, and the Mothership view says so in one line while its home's Mothership is not told. Run `--brief` again after an update: the section is refreshed, and a new note goes only when the Mothership's wording changed.

**Crewmates.** It writes a marked section into the home's `config/brief-include.md`. That file is firstmate's own extension point: its `bin/fm-brief.sh` adds it, verbatim, as the last section ("Home brief additions") of every ship and scout brief it scaffolds, below every other section, and never to a secondmate's charter. Run it again after an update to refresh the section. `--brief --off` takes the section out (and the file, when nothing else is in it). Nothing outside the marked lines is touched. The section:

```markdown
## Cards for the captain

The captain answers you on austere-axi's card dashboard. When you need a decision, when your PR is ready to merge, or when you are stuck, post a card for your task first, then write your status line as this brief says:

    austere-axi card post --task "$FM_TASK_ID" --title "<one line>" --body <file> [--picture <file>]... [--action "<choice>"]... [--no "<refusal>"] [--kind plan]

The body is OpenUI Lang (the austere-cards skill, or `austere-axi components show <Name>`). Per kind:
- Decision: TradeoffChart, with your default named. A third quality draws a radar per option; give each option a few words per quality, and tag what the project does now (As built).
- Plan to approve (`--kind plan`): PlanStrip. A PlanPart may be kind "answer" (finds something out, ships nothing, no careful tick), carry an only-if ("question=value"), a waits-for event and a goal; the owner's own steps go in its steps list. Post it with `--action Approve` first, then `--action "Change it"`: the first button approves, and only it sends the parts to the first mate, which files them as tasks in a note of its own, so you start none yourself.
- PR ready: the headings Why, What changed, Before, After; RiskRadar, CheckedFacts, and WordingChange for changed instructions or prompts. When the PR changes a screen, add Before and After pictures; BeforeAfter shows one view both ways. The hub shows the PR's checks, review, link and size: leave them out.
- Stuck on something only the captain can do: YourSteps, with a YourStep(step, command, why only them, where, done when) per step. Buttons: --action Done, --action "It failed" and --no "Not now". On the captain's own computer a step's command also has Run in Terminal, and exit status 0 on every step answers Done for them: give only commands that are safe to run as written, with no placeholder to fill in, and name another computer in where.

A card with three or more sections or pictures: post it early with `--draft`, its root naming the sections (`root = Stack([why, plan, more])`), then write one at a time with `austere-axi card patch --task "$FM_TASK_ID" --body -`, each with every statement it uses (and its `--picture`). The captain watches it fill in and can answer once nothing is pending, so write your status line after the last patch.
Each screenshot goes in with `--picture <file>`, and the body draws it by its file name: `Image("<alt>", "after.png")`.
To give the captain a report, log or recording to open or keep, add `--file <path>` (repeatable); the files go when the question ends or the task is done.

Keep the answer, figures and questions open. Fold reasons, evidence, a builder's spec and paths under titles that name them: `Accordion([why, checks], "closed")`, `why = AccordionItem("why", "Why this one", [text])`.

Plain words, one fact per sentence, a default for every question. The captain sees your default tagged Recommended and picks; pass {required: false} as the rules argument of a question they may skip. Put the choice you recommend first: it waits for their answers. A body with errors is refused with them; fix it and post again. Do not wait for the answer with `card answer --wait`: write your status line and end your turn. The captain's answer on your card (a button, form values, a reply, notes) arrives in your steering inbox, as a message that names your card and ends with an `austere request` line: read it, do the work, and answer once in the card's thread with `austere-axi card reply --task "$FM_TASK_ID" --body -` and your words on stdin. It never changes the card.
```

**The Mothership.** It reads no brief, so `--brief` hands it one inbox note, `bin/fm-inbox.sh note`, asking it to keep the instructions as a captain preference in the home's `data/captain.md`, which firstmate prints each time the Mothership's session starts. austere-axi never writes that file: the Mothership does, when it reads the note, and whether it then posts cards is its own call. So `current` means the note with this wording was sent, not that the Mothership kept it. `--brief --off` sends a second note asking it to drop the section. A note saved without a wake is woken by the server's next pass over a home it reads, or by running the command that sent it again (`--brief`, or `--brief --off` for the removal note). The note, with `<home>` standing for the home's own path:

````markdown
austere-axi, for the captain: please keep this as a captain preference. Put the section below in data/captain.md, in place of any earlier one with the same heading, then acknowledge this note.

## Decisions on austere-axi cards

The captain reads your decisions as cards on austere-axi's dashboard. Before you hold a decision for the captain (`bin/fm-captain-hold.sh hold <id>`), post that task's card:

    austere-axi card post --firstmate <home> --task <id> --title "<one line>" --body <file> [--picture <file>]... [--action "<choice>"]... [--no "<refusal>"]

The body is OpenUI Lang (the austere-cards skill, or `austere-axi components show <Name>`):
- A choice: TradeoffChart, with your default named. A third quality draws a radar per option; give each option a few words per quality, and tag what the project does now (As built).
- How something works: Drawing, Flowchart or Architecture.
- Changed wording: WordingChange.
- A screen: give each screenshot with --picture and draw it with `Image("<alt>", "<file name>")`.

Keep the answer, figures and questions open. Fold reasons, evidence and paths under titles that name them: `Accordion([why], "closed")`.

A body with errors is refused with them; fix it and post again. Then hold the task, and in your chat reply name the card in one line.
````

A card the Mothership posts before the hold exists becomes the hold's decision card at the next snapshot, with its body and buttons; `card post` tells it to hold the task, not to write a status line. A `--kind plan` card on a hold is answered through `fm-captain-hold.sh` like any hold, and leaves with it.

`austere-axi card firstmate` lists the homes read; `--off` stops reading one (its cards stay). `card sync` reads every source (firstmate, no-mistakes, GitHub) once now.

The server is the daemon that reads: while a home is added it does not idle out, but something has to start it (any review, `austere-axi server`); `austere-axi server install` keeps one running.

## no-mistakes

austere-axi can read the runs [no-mistakes](https://github.com/kunchenguid/no-mistakes) (MIT, by Kun Chen) records: each run's steps (intent, rebase, review, tests, docs, lint, your own command gates, push, PR, CI), their status and error, the run's status, and its PR link and last seen PR state. They are in the no-mistakes home's `state.sqlite` (`NM_HOME`, else `~/.no-mistakes`). austere-axi opens it read-only, as no-mistakes' own `axi status` and `export` do: it never creates, migrates or writes it, and never asks the daemon.

```sh
austere-axi card no-mistakes        # read ~/.no-mistakes (or NM_HOME, or a home you name) now, and every minute
```

Each branch's newest run (changed in the last 14 days) is one card:

- A **failed** run is attention, titled with the step that failed (`fix-login: Tests failed`). Its body is CheckedFacts: the steps that passed, and the ones that failed (with the first line of the error), were skipped or never ran.
- A run parked at a **gate nobody has answered for 10 minutes** is attention: the agent driving it has gone. A shorter wait is the agent's, not yours.
- A run whose CI monitor stopped (the daemon restarted) is attention: the PR is open and nobody watches it.
- A run whose **PR passed its checks** (`checks_passed`, handed off, or finished with the PR open) is a merge card with the same CheckedFacts and the PR's link.
- A merged, closed or cancelled run is a note, done. A run still going is a working note.

no-mistakes cards have no buttons: the link opens the PR, and its fixes stay no-mistakes' (`no-mistakes axi status --run <id>`, named in the card). A card you put away stays away until the run changes. `--off` stops reading (the cards stay).

## GitHub

austere-axi reads the pull requests of the repositories you name, with your own `gh` login (`gh auth login`); it keeps no token.

```sh
austere-axi card github acme/shop acme/site   # read them now, and every 3 minutes
austere-axi card github acme/site --off       # stop reading one
```

Each pass is one GraphQL query per repository (`gh api graphql`, 1 point of the 5,000 GitHub gives an hour). After a failure, a rate limit among them, that repository waits twice as long each time, up to an hour. Of each repository's 50 most recently changed open PRs and 20 most recently ended ones:

- A PR that **asks for your review** is a decision (blue), linked to the PR.
- **Yours or a bot's** PR is a merge card when its checks are green and it merges cleanly; attention when a check fails or it conflicts with its base; a working note while it is a draft or its checks run. Its body says who asked or why it stopped, and names the head commit: the [status line](#the-pull-requests-status-line) says the checks and the review.
- A PR merged or closed is a note, done: only when it had a card, or is yours or a bot's and ended after you added the repository.
- Anyone else's PR makes no card. A PR that stops making one (you gave the review) puts its card away.

A GitHub merge card has one button, **Merge (squash)** (or merge, or rebase: the first the repository allows, in that order). Pressing it, and only that, runs `gh pr merge <url> --squash --match-head-commit <sha>`, with the commit the card showed: a commit pushed since makes GitHub refuse, nothing is merged unseen, and the card stays open with the error. Merged, the card goes to Sent, and the next pass makes it a done note. Its other answers (a reply, notes) stay on the card.

## One card per pull request

firstmate's `task.pr_ready`, a no-mistakes run and a GitHub PR with the same PR link (in any spelling GitHub uses) show as one card. Which one shows:

1. **firstmate's**, whenever it has one: its ledger keeps the kind, state, title and buttons of its tasks (Merge it sends firstmate a note; firstmate merges).
2. Else **GitHub's merged or closed** note: GitHub is live.
3. Else one still open (not put away), then the most urgent: attention, then decision, then merge, then a note.
4. On a tie, **GitHub's** (its Merge button merges).

The card shown keeps its own title, kind, state and buttons. When its body is the plain default (firstmate's merge card with no crewmate body), it shows the body of the next card on that PR in that order that has one instead; a GitHub card's only when it has a detail line (who asked, or why it stopped). Putting the card away (Done) puts every card on that PR away; each comes back when its source has news.

## The pull request's status line

A card that names a pull request on github.com shows a line the hub draws under its body, whichever source posted it: a firstmate, agent, no-mistakes or GitHub card.

- **Checks:** passed, failed (naming the failed checks, the first three) or running.
- **Review:** needed, approved or changes requested; nothing when the repository asks for none.
- **PR #N**, a link to it, and the lines added and removed.

A merged or closed pull request says so in place of its checks and review. A body need not repeat any of this.

austere-axi reads it with your own `gh` login: one GraphQL query per pull request (`gh api graphql`), at most every 3 minutes, for cards changed in the last 14 days, until the pull request is merged. A pull request in a repository added with `card github` is read with that repository. When a read fails (no `gh`, no access), the line keeps the link alone and the read waits twice as long each time, up to an hour; `card sync` reads now and lists what failed. `AUSTERE_AXI_NO_PR_STATUS=1` stops these reads.

## The dashboard

The hub opens on **Cards** (then on the last view you used): every card as a grid, in reading order, each card as tall as its body. Its body is drawn by the runtime from the card's OpenUI Lang (the worker's, or the plain title and text), shrunk to fit a card; a tall body fades out at the foot. Under it is the [pull request's status line](#the-pull-requests-status-line). A card that needs you (the first four groups, an unread note too) is in full colour, red for attention, blue for a decision, violet for a plan, green for a merge, grey for a note; one in Sent or Quiet is dimmed. Each card shows its kind, task, project, how long ago it changed and a dot until you open it; a task name too long for the card ends in an ellipsis.

- **Sort:** Attention (the groups as headers with their counts, an empty group left out), Project, Type, or Manual: drag a card where you want it, or Alt+arrow keys on a focused card. The sort and your manual order are kept in this browser (local storage); a card new to the manual order comes first.
- **Filter:** the chips under the header narrow to a project or a kind; the pill counts the cards that need you and the ones being worked on. **Search cards** finds words in the title or text.
- **Open a card** (click it, or Enter on it) to answer it; it counts as seen. **Done** (on the card, or open) puts it away; a waiting decision has [Decline or your own no](#questions) instead. See [The focused card](#the-focused-card).
- **Live:** a card posted by any command shows within about a second: the grid reads the cards again when the hub's pulse moves. A new card shows once its body is drawn, whole and with no animation, not as an empty box that then shrinks. A card under the pointer, focused, or open never moves: what changed waits ("2 new") until you look away.
  A card posted again shows its new body in the frames already on screen, in place: the page is not loaded again, so a fold you opened stays open and the statements that changed are outlined for a moment. A frame loads again only when something it loads by address changed: the card's pictures (and, on a phone, the focused card's density). A choice you picked stays picked, and a field you did not touch takes the new body's default; a button, reply or notes you had not sent go with the old version.
- **Tasks** and **Activity**, beside the grid (under it on a narrow screen, folded on a phone): see [The crew](#the-crew).

### The crew

Two panels show the Mothership and the crewmates it manages, from the files and commands firstmate already has.

**Tasks** is the cards as tasks: waiting on you, working and done. A search or a project filter narrows it as it does the cards.

- Under its header, the Mothership of the first home added: `ready`, `away` or `offline` (from `bin/fm-inbox.sh ready`) and, while it is busy and not offline, the tool call it is on. Nothing when that is unknown.
- **Working** lists every crewmate not yet cleaned up, except those whose card waits on you: the task's backlog title, and under it what it is doing now and how long ago, led by its state when that is not `working` (`idle`, `parked`, `failed`, `gone` once its terminal is). Other cards an agent is on follow.
- Rest the pointer on a crewmate's row, or focus it, for its summary: state, task, project, what it is doing now, its last report, what firstmate says it is doing (when that says more than the report), agent (harness and model), pull request and its checks, and how long ago it started. The checks are what a GitHub or no-mistakes card says of the same pull request, so they show for [repositories](#github) and [homes](#no-mistakes) austere reads. A click opens the task's card.

**Activity** is one line for each thing that happened, the newest at the bottom (the newest 200, from every home added): a crewmate started, what it reported, a question, a block or failure, a pull request ready or merged, a cleanup, and from the card threads your answers, when the Mothership took them, and the Mothership's and crewmates' replies. A status line that repeats the task's last one shows once. The panel stays at the newest line until you scroll up. A line shows whole under the pointer or on focus, its task key opens the card, and the project filter narrows it (messages of the Mothership view, which have no task, stay); a search does not.

A crewmate of Claude Code says more than its last report: austere reads the session file Claude Code keeps for it, in Claude Code's projects folder named after the crewmate's worktree path (the last 256 KB of it), with the same parser the Mothership's conversation uses. Its newest tool call is the crewmate's **Now** line when that is newer than the last report; a running turn reads `working` and a finished one `idle`, in place of the snapshot's plain `working` (firstmate's own states, `parked` or `failed`, stay); and the model its last reply names replaces the one the ledger asked for. A crewmate of another agent tool keeps its report line. The read happens when the panel asks and writes nothing.

States come from the snapshot austere takes once a minute, so they can be that old (a Claude Code crewmate's own session is fresher). Activity and a crewmate's row show a new ledger line within a few seconds, at the hub's next read, and a crewmate's own tool call after the next pulse, which follows the session file's size. The model and a pull request's checks are shown when known. firstmate is only read.

### The focused card

An open card fills the middle of the screen over the grid: its kind, task and project, its body at full size (the runtime's page at normal density), the status line of its pull request, a reply field, and its buttons (the card's actions, at most four). Under it the pager says where it is in the grid's current sort and filter ("4 / 8") and how many cards are new.

- **Folds:** a body's `Accordion(items, "closed")` shows each item's title, all closed. Open as many as you like; they stay open when the card is posted again (its body is drawn in place) or your answer is sent, until you leave the card. A choice you picked stays picked too. A card drawn but not open shows them closed; open it to unfold one.
- **Forms in the body** (a TradeoffChart, tick boxes, a PlanStrip) are answered in place; the footer counts them: "1 to answer · 2 of 3 picked · 2 defaults · 1 changed", and its arrows step from one [question](#questions) to the next. The answer sends every value, an untouched default included; a required question left empty sends nothing.
- **Notes:** select text in the body and press **Annotate** under it, or turn on the **Annotate** tool (Ctrl/Cmd+I) and click a part. Notes are listed under the body and go with the answer.
- **Drafts:** pressing a button picks it (and moves on to the next card); the pick, the form values, the reply and the notes are kept in this browser as a draft while you move between cards, and come back when you return to the card.
- **Sending:** **Send now** (Ctrl/Cmd+Enter) sends this card's answer. The bar at the foot ("3 answers ready", over the grid too) sends every ready answer at once. A sent card moves to Sent; one that could not be sent keeps its draft and says why.

| Key | Does |
|---|---|
| J or → / K or ← | The next / previous card |
| Ctrl/Cmd+1 to 4, or Alt/Option+1 to 4 | Press the footer's buttons (also while typing). A browser tab keeps Ctrl/Cmd+1 to 4 for its tabs; Alt/Option works there |
| Ctrl/Cmd+Enter | Send this card now |
| R | The reply field |
| Ctrl/Cmd+I | The Annotate tool |
| Esc | Out of the reply field; then out of Annotate; then back to the grid, at the card you were on |

The keys work with the focus in the body too (the page hands them to the hub), except while typing in one of its fields. Browsers keep some Ctrl/Cmd+number shortcuts for switching tabs; Alt/Option+1 to 4, the installed app, or clicking the buttons always works.

Design credit: the card dashboard follows Kun Chen's Infinitary (MIT) in layout and behaviour, in austere's own theme.

<a id="the-first-mate"></a>

## The Mothership

**Mothership**, the tab after Cards, is your conversation with the Mothership as one page, so you can read it and talk to it without its terminal:

- Your turns and the Mothership's, by day. The Mothership's words are drawn as markdown; its tool calls fold into one line ("3 tool calls · Bash ×2, Read"), which opens to list them. Its thinking, the tools' results and side conversations (subagents) are not shown.
- The cards firstmate raised during a turn show under it as one-line links; one opens the focused card, and its pager walks the conversation's cards.
- A "working" line, with the tool call it is on, while the Mothership is busy; none while firstmate's session lock is free. The summary line says whether the Mothership is `ready` (a session is there and can be woken), `away` or `offline`, from `bin/fm-inbox.sh ready`; nothing when that is unknown.
- Your hub-sent turns say "taken" once the Mothership has the note, and "saved, not woken yet" while it is saved without a wake. What the Mothership publishes against such a note (`fm-inbox.sh reply`) shows as its turn.
- While the home's Mothership is not told to post its decisions as cards (or has older wording), one line says so, with the command ([Telling firstmate](#telling-firstmate-to-post-cards)).
- The box at the foot: Enter sends, Shift+Enter starts a new line. Select words in a turn and press **Quote in reply**, or turn on **Annotate** and click a turn, to quote it above your words; Esc drops the quote.
- It follows the pulse. A new turn scrolls into view while you read the end; while you read further up the page stays put and shows "N new".

Where it comes from, without changing firstmate:

- **Reading.** The Mothership is a Claude Code session started in the firstmate home, and Claude Code keeps every session as a file of its own: `~/.claude/projects/<the home's path, each character other than a letter or digit a dash>/<session>.jsonl` (under `CLAUDE_CONFIG_DIR` when that is set). austere reads the newest file there, only its last 4 MB. A Mothership in another harness (Codex, Pi, ...) is not read yet.
- **Sending.** Your words go in as a firstmate inbox note, `bin/fm-inbox.sh note --request-id austere-chat-<id> --json -` with your words on stdin: firstmate saves it and wakes the Mothership, which reads it at its next turn. A retry of the same message lands once. Nothing types into a terminal. The hub keeps its own copy of what you sent, so your turn shows at once (the Mothership sees the note through its inbox, not as a typed turn).

With several firstmate homes added, the page shows the first one's.

## The dashboard's API

The owner's hub reads cards from the server, with the owner's cookie like every `/hub/api` route (types in `austere-axi/hub-api`: `CardsResponse`, `HubCard` with its `thread` (`CardMessage`: `to` is `crewmate` for an answer sent straight to the crewmate, `fallback` says why one that belonged to it went to the Mothership), `answers_next` (`firstmate`, `crewmate` or null), `unread_reply` and `mate` (`ready`, `away`, `offline` or `unknown`; read from the home's `ready`, so `unknown` on a card that is not firstmate's), and `pr` (`CardPr`: the URL, the number and `PrFacts`, null until read; null on a card that names no pull request), `CardAnswer`, `CardAnswersResult`):

| Route | What it does |
|---|---|
| `GET /hub/api/cards` | Every group in order with its cards, most urgent first. Filters: `group`, `kind`, `project`, `source`, `q` (words in the title or text); `sort=attention` (default), `newest` or `oldest` |
| `GET /hub/api/activity` | The newest 200 lines of every firstmate home, oldest first (`ActivityResponse`): when, kind, words, task, project and card |
| `GET /hub/api/crew` | The Mothership (`mate`, `working`) and every live crewmate (`CrewResponse`, `CrewMember`): state, what it is doing now (`now`: the line, when, and whether it came from its own session), last report, agent, pull request and checks, since when |
| `POST /hub/api/cards/seen` | `{"ids": [...]}` or `{"all": true}`: mark cards seen |
| `POST /hub/api/cards/<id>/done` | Put a card away |
| `POST /hub/api/cards/answers` | `{"answers": [{"id", "version", "answer": {action, values, reply, notes, questions?, declined?}}]}`: send one or several answers, in order (`version` is the card's `updated_at` the answer was written for; another version is refused); each result says `sent` and `via`, or the `error` (the card is left as it was) |
| `POST /hub/api/cards/<id>/terminal` | `{"version", "command"}`: [run a step's command](#run-in-terminal) in a terminal on this computer. Only the owner on loopback, with an `Origin`; `command` must be one the card of that `version` shows |
| `GET /hub/api/chat` | The conversation with the Mothership (`ChatResponse`): its turns (`ChatTurn`: who, when, text, folded tool calls, the cards raised; for a turn sent from the hub, `taken_at` and `unwoken`; the Mothership's published replies as turns with `via: "reply"`), whether it is working (never while its lock is free), `mate` (`ready`, `away`, `offline` or `unknown`, from `ready`), `told` (`current`, `outdated` or `missing`: whether the Mothership was told to post cards), and whether older turns were left out |
| `POST /hub/api/chat` | `{"id", "text"}`: send the Mothership your words through firstmate's inbox (`id` is the message's own, the same on a retry) |
| `GET /hub/card/<id>` | The card's body as a page (the worker's program, or the plain title and text), with the runtime: for a sandboxed frame, like an artifact. Add `#austere-density=card` to fit a card; the page posts its height (`size`). A card with pictures redirects to `/hub/card/<id>/a/<token>/`, where the page and its pictures (`<token>/<name>`) load without the cookie ([Security](security.md#card-pictures)) |
| `GET /hub/card/<id>/file/<name>` | A file attached to the card (the cards list them as `files`), by a redirect to its own token address. Shown in the browser when it can be, downloaded with `?save` or when it cannot; byte ranges are answered ([Security](security.md#card-files)) |

For live updates the dashboard follows the hub's pulse, pushed by `GET /hub/api/events` as a server-sent `pulse` event (once on connect, then on each change) and answered by `GET /hub/api/pulse` while there is no stream ([While you are not looking](hub.md#while-you-are-not-looking)). Its `tick` moves whenever a card is written, by the server or by a `card` command, and the dashboard reads the cards again. Its `chat` moves when the Mothership's session file grows, and the Mothership view and the Tasks panel read again. Its `fleet` moves when a firstmate home's ledger grows, and when a crewmate's own session file grows, and the Tasks and Activity panels read again.
