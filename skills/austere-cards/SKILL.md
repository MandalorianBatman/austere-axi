---
name: austere-cards
description: "Use when you need the owner to decide something, approve a plan, merge a pull request, or do a step only they can do, and austere-axi shows them cards (a firstmate crewmate, or any agent with the `austere-axi` command or its card_post tool). How to write the card's body in OpenUI Lang, one example per kind, and how to post it and read the answer. Not for a long report or a review page; that is the `austere` skill."
license: MIT
---

# austere-cards

A card is one thing you need from the owner. They see it in a grid with every other agent's cards, often on a phone, and answer it in seconds. Write it for that.

## Post it

```sh
austere-axi card post --task "$FM_TASK_ID" --title "<one line>" --body card.txt [--action "<button>"]... [--no "<refusal>"] [--kind plan|merge] [--url <PR>] [--picture <file>]... [--file <path>]...
```

- A firstmate crewmate: `--task "$FM_TASK_ID"` makes it your task's card (firstmate gives you `FM_TASK_ID` and `FM_HOME`). Post it, then write your status line as your brief says.
- Anyone else: `--project <name> --task <your own key>`; a later post with the same two replaces the card.
- `--picture` adds a screenshot (PNG, JPEG or WebP; at most 8 of 8 MB each). The body draws it by file name: `Image("The page after", "after.png")`. A name the post was not given is refused. The owner opens any of them large, so give each an alt that says what it shows: it is the caption there.
- `--file` attaches something to keep or read, such as a report, log or recording (any kind; at most 8 of 8 MB each). The owner saves it from the card, or views a PDF, picture, video or text file. The body does not name it; say in the body what it is for.
- `--action` adds a button (at most four). Put the one you recommend first: it waits until the required questions are answered. The body's form fields (TradeoffChart, PlanStrip ticks) come back too.
- `--no "Not now"` adds your own refusal (one of the four). Without one, a decision gets the hub's Decline, which answers "none of these".
- No shell: the MCP tool `card_post` takes the same things, with `body` as text, the screenshots as `pictures` and the attachments as `files`.

**A long card: draft, then patch.** For a card with three or more sections or pictures, post it before the sections exist, so the owner watches it fill in:

```sh
austere-axi card post --draft --task "$FM_TASK_ID" --title "<one line>" --body card.txt   # card.txt: root = Stack([why, plan, more])
austere-axi card patch --task "$FM_TASK_ID" --body -   # one section, with every statement it uses, on stdin
```

- The draft's `root` names each section; the card shows "Not written yet" for each. Patch them top down; the output's `next:` says which is next.
- `card patch <id>` works too; anyone else passes the same `--project` and `--task` as the post. `--picture` goes with the patch that names it.
- While anything is pending the card says Writing and takes no answer. The last patch lands it as a new card; then write your status line. A draft not patched for 30 minutes says it stopped.
- MCP: `card_post` with `draft`, then `card_patch`.
- A short card is one plain post.

**The check step.** `card post` checks the body. A body with errors is not posted: the errors name each statement; fix those and post again. Warnings come back with the card: fix them in the next post. At most 64 KB.

**The answer.** `austere-axi card answer <id> --wait 30m` (MCP: `card_answer`) returns the button, one line per question (`- database: "SQLite", changed`; also `as proposed`, `skipped`, `written in`), the form values, the owner's reply and their notes on parts of the body (`fact 2`, `step 1`, `part 3`, `Blast radius`). A firstmate crewmate does not wait: it posts, writes its status line and ends its turn, and the answer reaches it as a steering message (see The thread); waiting as well would give it the answer twice.

**The thread.** Their answers, whether you or the Mothership (firstmate's first mate) took them, and the replies show under the card. When a firstmate crewmate posted the card, the owner's answer (a button, form values, a reply, notes) arrives in your steering inbox, not through the Mothership: read the message, do the work, and answer once in the thread. To add your own words (what you did with their answer), `austere-axi card reply --task "$FM_TASK_ID" --body -` with the words on stdin (MCP: `card_reply`). It never changes the card.

## Copy rules

- One fact per sentence. Plain words, no internal names the owner has to look up.
- The first line says what you need. Then only what they need to decide.
- Every question has a default: your pick. Name it as `defaultValue` (or `defaultChecked`); the owner sees it tagged Recommended and picks. Never preset a `value`: the post is refused.
- For a question they may skip, pass `{required: false}` as its rules argument (arguments are by position), as in `RadioGroup("colour", [k1, k2], "teal", {required: false})`: your pick is then selected, and is what a skip sends.
- Every choice question already ends with "Something else"; do not add your own.
- Say what each choice costs. Never a bare question.
- No headings, no "Summary": the card's kind and title already say what it is. A merge card is the exception: its four headings are below.
- Open: the answer, the figures and the questions. Folded, under a title that names what is inside: reasons, evidence, a builder's spec, file paths. `Accordion(items, "closed")` keeps every item shut until the owner opens it, several at once. Without `"closed"` an Accordion opens its last item.

## One example per kind

Components: `austere-axi components show TradeoffChart` (and PlanStrip, RiskRadar, CheckedFacts, WordingChange, YourSteps, YourStep, PictureGroup, BeforeAfter) prints the signature.

**Decision**: a TradeoffChart naming your default. Two qualities draw a 3x3 grid. Three or more (`more`, after `rules`) draw a radar per option, the outer ring high. Name each quality so high is better. Each option gives a level per quality (x, y, then `more`) and a few words per quality; `true` last tags the option that is what the project does now (As built).

```
root = Stack([why, pick])
why = TextContent("The orders table needs a database before checkout work starts. Postgres runs the monthly report as it is. SQLite keeps the app in one file.")
pick = TradeoffChart("database", "Easy to run", "Reports keep working", [postgres, sqlite], "Postgres", {required: true}, ["Low cost"])
postgres = TradeoffOption("Postgres", 1, 3, [2], ["a server to run", "the monthly report as it is", "a small hosted plan"])
sqlite = TradeoffOption("SQLite", 3, 1, [3], ["one file", "the report is rewritten", "free"], true)
```

`--title "Postgres or SQLite for orders?" --action "Go with it"`

**Plan**: a PlanStrip; tick `careful` on a part that needs a second look. A part of kind `"answer"` finds something out and ships nothing (no tick); `"question=value"` files a part only when that answer holds the value; give a goal, and a `steps` list for what only the owner can do. The first button approves (`--action Approve` first, then `--action "Change it"`): pressing it lists the parts so the Mothership files them as tasks. The reasons and the builder's spec fold.

```
root = Stack([why, plan, more])
why = TextContent("Two parts, each its own pull request, and one question for Sam. Part 2 touches sign-in, so a second crewmate checks it.")
plan = PlanStrip([p1, p2, p3])
p1 = PlanPart("The budgets table", [], false)
p2 = PlanPart("Invite Sam with their own sign-in", [1], true, "It touches sign-in.", 1, "change", null, null, "Sam signs in by email link.")
p3 = PlanPart("Find out if Sam wants bills split", [], null, null, 1, "answer", null, null, "A yes or no from Sam.")
more = Accordion([reasons, spec], "closed")
reasons = AccordionItem("reasons", "Why the table comes first", [first])
first = TextContent("The invite reads a budget, so it waits for its table. The question to Sam needs nothing.")
spec = AccordionItem("spec", "The builder's spec and files", [files])
files = MarkDownRenderer("- `db/budgets.sql`: one row per budget and month.\n- `src/auth/invite.ts`: Sam signs in by email link.")
```

`--kind plan --title "Plan: shared budgets" --action Approve --action "Change it"`

**Merge**: four headings, in this order: Why, What changed, Before, After. Before and After hold one sentence each and, when the change shows on a screen, a picture of the view (`--picture`). Under After, RiskRadar, CheckedFacts, and WordingChange when instructions, prompts or help text changed. Post it with the pull request's link (`--url`): the hub draws the checks, the review, the link and the lines added and removed under the card, so the body never repeats them.

```
root = Stack([why, whyText, what, whatText, before, beforeText, beforeShot, after, afterText, afterShot, risk, facts, help])
why = TextContent("### Why")
whyText = TextContent("You asked to get your spending out of the app.")
what = TextContent("### What changed")
whatText = TextContent("The Spending page has an Export CSV button.")
before = TextContent("### Before")
beforeText = TextContent("The rows could only be read on the page.")
beforeShot = Image("The Spending page with no export button", "before.png")
after = TextContent("### After")
afterText = TextContent("One press saves the rows as a file.")
afterShot = Image("The Spending page with the Export CSV button above the table", "after.png")
risk = RiskRadar(["Blast radius: low - one new button on one page", "Behavior: low - nothing that worked before changes", "Undo: low - reverting removes the button", "Evidence: low - ran on real November data", "Sensitivity: medium - the file holds your spending", "Novelty: low - uses the app's download helper", "Dependencies: low - no new libraries"])
facts = CheckedFacts(["The file opens in Numbers and Excel.", "November gives 214 rows, the same as the page."], "Exported November from the dev database.\n\nRan `npm test`: 412 pass.", ["No custom date range yet."])
help = WordingChange("Export your spending.", "Export your spending as a CSV file.", "Spending page tooltip")
```

`--kind merge --url <PR> --title "Ready: Export CSV" --picture before.png --picture after.png --action "Merge it" --action "Hold off"`

- A change nobody can see takes no picture: say so in one sentence under After.
- One view side by side instead of under two headings: `BeforeAfter(Image("...", "before.png"), Image("...", "after.png"), "Spending page")`. A view with no Before is `BeforeAfter(null, Image("...", "new.png"))`, which marks it New.
- Several pictures of one thing: `PictureGroup([Image("...", "a.png"), Image("...", "b.png")], "one caption")`.

**Stuck**: YourSteps, only the steps the owner must do: what you cannot do yourself, such as entering a password, signing in or approving a payment. A YourStep adds, in order, the command (shown with a Copy button), why only they can do it, where (which computer) and when it counts as done. In the command, write a quote as `\"` and every backslash as `\\` (a Windows path too). On the owner's own computer the step also has Run in Terminal: an exit status of 0 on every step answers the card Done by itself, so give only commands that are safe to run as written, with no placeholder to fill in. It runs on the computer austere-axi runs on: when a command is meant for another one, say which in `where`.

```
root = Stack([why, steps])
why = TextContent("The video export needs ffmpeg, and installing it asks for your password.")
steps = YourSteps([install], "Only you can unstick this")
install = YourStep("Install ffmpeg", "sudo apt install ffmpeg", "It asks for your password.", "The computer running the export", "`ffmpeg -version` prints a version.")
```

`--title "Stuck: installing ffmpeg needs your password" --action Done --action "It failed" --no "Not now"`

A firstmate card turns red (attention) when your status line says `blocked:` with nothing to answer; firstmate's status lines set every card's kind and state.
