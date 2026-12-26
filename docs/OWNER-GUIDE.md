# Legiit Overvoid: owner guide

This guide is for Chris and for staff he gives a role. It needs no code and no terminal. Everything here is done on the one private dashboard, https://legiit-overvoid.vercel.app, from a computer or a phone.

Overvoid runs whether or not anyone opens the dashboard. The dashboard is where you see what it did, answer the decisions that are yours, and change direction.

## What runs on its own, and what waits for a person

**Runs on its own** once an account is granted and its checks pass:

- research and listening on every source it has access to;
- original posts, articles, videos, newsletters, return campaigns, cold outreach, and follow-ups to people who have not replied;
- delivery checks, measurement, reports and learning from verified real results.

**Waits for a person**, each item listed once under **Needs attention** and holding only itself:

| What | Who decides | Can it be switched off? |
|---|---|---|
| **Review replies** (review A): every outgoing reply and every requested item (email, direct message, social or forum reply, a requested article, quote or partner kit, even a neutral acknowledgement of a fee) | A reviewer, or Chris | Only by Chris. Starts on. |
| **Review changes to published content** (review B): every change to something already published, including a rollback (blog and SEO refreshes, landing pages, live variants, redirects, YouTube titles, thumbnails, descriptions and metadata) | A reviewer, or Chris | Only by Chris, separately from A. Starts on. |
| **Speaking pitches** (rule C): any message that proposes Chris for a podcast, a talk or a guest appearance, including a reply | Chris only | No |
| **Purchases**: every ad campaign, paid promotion or other financial commitment | A purchase approver, or Chris, after the second sign-in step | No |

When one action needs several of these, it waits for each. A staff approval never stands in for Chris's approval under rule C or for a purchase approval.

**Never done, by anyone, through any setting:**

- recruiting new freelancers or sellers for Legiit (no campaign, message, link or redirect invites anyone to sell);
- changing a provider plan, billing setting or credit balance: those are Chris's alone, at the provider, outside Overvoid;
- connecting or mentioning Superstar SEO;
- inventing results, statements or endorsements for Chris.

## Your first day

Discovery and private drafts already run, with no account connected. Nothing is published until you connect an account and choose what Overvoid may do with it.

1. **Sign in.** Open https://legiit-overvoid.vercel.app, enter your address and follow the emailed link.
2. **Read a draft.** On **Overview**, open **Latest draft**. You see the whole text, where it would go, the source and its date, why Overvoid chose it and why it has not been sent. A private preview has no way to be sent.
3. **Connect one account.** Open **Accounts** and choose an integration. The **Full briefing**, one press from the Overview, names the account that would let the most prepared work go ahead. Follow its numbered steps. Every ID, key and secret is entered there; the screen shows the callback address with a copy button and links to the provider's own page. You can leave at any step and come back: finished steps stay finished.
   - A wrong key or secret is refused with the reason, and never replaces one that works.
   - If you press Cancel at the provider, nothing changes. Press the connect button again when you are ready.
4. **Choose the account, then what it may do.** These are two separate decisions. Until you choose permissions the status reads **Connected**, and Overvoid can do nothing with the account. After you do, each permission is checked within minutes and eligible work starts by itself.
5. **Set an alert.** **Accounts → Alerts**: paste a Slack or Discord webhook. Overvoid sends one test message, so its arrival is the proof.
6. **Connect tracking.** **Accounts → Clicky** or **Google Analytics**, so **Results** can show which work brings people to Legiit. Until then visits read as unknown, never as zero.
7. **Know the brake.** **Pause** is at the top of every screen. It stops everything Overvoid does; ads already running at an ad platform keep running, and the screen says so.

Nothing on this list has to be done before the rest works, and nothing needs Vercel, Supabase, GitHub, a terminal or a redeploy. **What Overvoid can do today**, on the Accounts screen, shows, for each thing Overvoid can do, whether it works, what it waits for and a button to the exact screen.

**What some channels also need:**

- **X:** the app-only Bearer token (a step on the X screen). It is the signed-out check that a post is public; without it each X post stays *not verified*, with that reason under **Activity**.
- **Images and videos in Legiit's look:** **Settings → Brand and sender**. Until the brand kit is saved, images are drawn in neutral greys; text posts are not affected.
- **Outreach emails:** the sender's name, postal address and reply address under **Settings → Brand and sender**, and pages to pitch. An answer engine finds pages nobody listed: connect one under **Accounts → OpenAI answers** (or Anthropic, Perplexity) and choose its model under **Accounts → AI providers and models**. Or staff list pages under **Settings → Discovery lists**.

**When something is missing**, **Needs attention** names it, says what waits because of it and takes you to the screen that fixes it. Only that work waits, and the item closes by itself once the setting is saved.

Connected is not the same as proven. **Settings → Diagnostics** shows the stages separately: installed, activated (a permission, a passing check on that same account and a tested model), unattended operation verified (two separate scheduled cycles that did work, plus a recovered missed run or a confirmed alert), real delivery, measurement, and improvement. Each stage says whether its evidence is simulated, sandbox or live. Improvement is claimed only from a measured comparison, with its metric, baseline, direction and size.

## Signing in

- Enter your address on the sign-in screen and follow the emailed link. Only addresses invited in Overvoid are sent a link.
- Approving a purchase also needs the **second sign-in step** (an authenticator app). The approve button takes you there first when it is missing.
- **Settings → People** (owner only) is where Chris invites staff and gives or removes roles:

| Role | Can |
|---|---|
| Reviewer | Decide replies and changes to published content |
| Instruction editor | Record directions, shared instructions, the lists discovery reads, facts and events |
| Purchase approver | State values for paid proposals, approve or reject purchases, revoke a purchase approval |
| Operator | Connect accounts, choose accounts and permissions, and remove them; tick off setup steps; record the sender identity and brand kit; pause and resume; release an isolated kind of job; run a failed job again |
| Viewer | See everything the role allows, change nothing |

Only the owner enters, replaces or removes an app's IDs and secrets, application keys, the alert webhook and provider addresses; changes the models; switches the two reviews; decides speaking pitches; edits priorities and operating choices; and connects or allows Chris's personal accounts.

## Where everything is

The menu is on the left on a computer and behind the menu button on a phone. The state of Overvoid, **Pause** and **Ask Overvoid** are at the top of every screen.

| Screen | What it shows |
|---|---|
| **Overview** | One screen: whether Overvoid is working, what it is doing now, what it did, what that brought, and what needs you in person. **Full briefing** opens the long form: what it did since your last visit, what it plans next, its strategy and recommendations, what is blocked and why, and the state of every marketing activity |
| **Needs attention** | First, what needs you in person (the same items as on the Overview; the number beside the menu entry counts exactly these). Then decisions waiting, with the exact text, recipients, attachments, target and (for published content) before and after. Under **Problems and setup**, on demand: problems, each once, with what was tried and the smallest fix, and setup that would unlock more |
| **Strategy** | The current marketing strategy with the evidence behind it and what it changed in the work, its earlier versions, and every campaign with its plan, its pieces and your decision |
| **Team tasks** | Ready-to-use assignments for developers, marketers, writers and designers, grouped by who should do each, with a button that copies one for Slack |
| **Opportunities** | What people asked for, in their words, where and when, why it matters, what Overvoid decided and what happens next; the sources it reads and whether each works |
| **Content** | Private previews, work in progress and finished pieces, each shown as its channel would show it |
| **Activity** | Everything done, waiting, failed or missed, with filters and a download |
| **Results** | Visits by destination and channel over 24 hours, 7 days or 30 days; new, returning and unknown visitors; qualified visits with coverage; awareness kept apart from visits; tracking outages |
| **Learning** | Lessons, what changed because of them, trials, playbook versions, and every operating choice with its basis |
| **Spending** | Operating cost by provider, AI usage, ad spend apart from both, approved purchases and running campaigns |
| **Accounts** | The Integrations Center: every service Overvoid can use, grouped by purpose, with its status, what is missing and one next step; readiness by capability; **AI providers and models** |
| **Ask Overvoid** | A chat over the same records. It can record a direction or pause, but cannot approve, release, buy, advertise or switch a review |
| **Settings** | Direction and shared instructions, priorities, facts and events, discovery lists, reviews and pauses, brand and sender, people, developer tickets, diagnostics |

Old bookmarks and links keep working and open the right screen.

## Read the Overview

The Overview fits one screen and is written from the current records each time you open it. It answers five things:

- **Is it working.** One state in words: **Working**, **Waiting for AI credit**, **Waiting for a model test**, **Paused**, **Stopped** or **Problem found**, with the time of its last check.
- **What it is doing now.** Five stages, each a link: **Find**, **Plan**, **Create**, **Publish**, **Measure**. A green dot runs, an amber dot waits, a grey dot is off.
- **What it did** and **what that brought**, for the period chosen at the top right: source checks, opportunities and drafts ready; pieces published, visits that arrived through Overvoid's own links, and money spent. A figure nobody measures reads **—**, never zero.
- **Needs you.** Only what you alone can do and that holds work back now: credit at a provider, a model test, a decision nobody on your team may make, a campaign when nobody on your team reviews. **Nothing needs you** means exactly that.
- **Your team.** How much open work your staff has, by group. The assignments themselves are under **Team tasks**.

**Latest draft** opens the newest finished piece. **Full briefing** opens the long form, which answers these questions in this order:

1. **Since your last visit.** What Overvoid found, prepared, sent and learned since you last opened the Overview. A new visit begins when you have not opened it for 30 minutes; until then the briefing keeps counting from the visit before. On your first visit it covers the period chosen at the top right instead, and says so.
2. **Working on now**, and 3. **Planned next.** What it is reading, writing and confirming, what is scheduled, and when the strategy is reviewed next.
4. **Current strategy.** Its first sentences and main themes. **Open the strategy** shows the whole of it.
5. **Most valuable recommendations.** First what would let the most valuable prepared work go ahead, counting each waiting piece by the score Overvoid recorded for it and by your product priorities. Then campaigns that wait for your decision, then the first job for each group of staff. Each says what it rests on, in numbers from the records, and has one link.
6. **Blocked, and why.** Everything that cannot go ahead, grouped by the one thing it waits for. Open a group to read what Overvoid wants to do, what is missing, why it matters, who can resolve it, how, what that unlocks and what Overvoid does in the meantime. **See everything that is blocked** lists every group and every piece behind it. Resolving a blocker releases nothing by itself: each waiting piece is checked again for relevance, quality and permission, and the reviews still apply.
7. **What it needs from you**, and 8. **What it needs from your team.** Decisions, permissions and campaigns that only you can settle are on the left. Work for staff is on the right, with the developer hand-over at the top when there is one.
9. **Results.** Two figures that are never mixed: visits to Legiit's site from every source, and visits that arrived through a link Overvoid placed. A figure with no source reads **Not measured**, never zero.
10. **Every marketing activity.** Each of the 22 activities is in one of five states, with one line of why: **Operating** (its work reaches people), **Awaiting approval**, **Blocked**, **Preparing work**, or **Intentionally off** (a person paused it). **How these states are decided** on the screen gives the exact rule for each.

**When AI credit runs out.** Work that needs a model waits; it is not lost and it does not fail. What was already written or read for a piece is kept, so nothing is paid for twice. Add credit at the provider (Vercel, AI Gateway, Credits): only you can, and Overvoid never buys anything. Within about five minutes of the balance being positive again, the waiting work goes on by itself, where it stopped. Work that needs no model continues throughout.

**Testing models.** A model does a kind of work only after it has passed a private test on Legiit's own cases, and every test already passed stays valid. Tests are paid from your AI credit, so Overvoid starts none by itself: after you choose another model, press **Test the models now** under **Accounts → AI providers and models**. Private drafts do not wait for the writer's test. The strategy is refreshed at its weekly review, when you change its directions or channels, or when you ask for it; new research alone does not start a new one.

**Matomo.** Until Legiit's Matomo is connected, the briefing's **What it needs from you** asks for it by name. It needs the site ID and a view-only token; the steps are under **Accounts → Matomo**.

**Technical details**, at the bottom of the briefing, holds the discovery figures and the chart. Diagnostics stay under **Settings → Diagnostics**.

Overvoid never recommends connecting Bluesky, Facebook, Instagram or Threads. An account of those that is already connected keeps working.

## Team tasks

When something needs a person, Overvoid writes an assignment you can hand straight to them. It contacts nobody: you copy the assignment and send it yourself.

- **What is listed.** The blog publishing interface for Legiit's developers, with the full requirements. One task for each kind of problem Overvoid found on Legiit's pages, however many pages show it. A short list of editorial briefs for the blog articles that get the most searches, never the whole backlog at once. Permissions only you can give. Once Matomo is connected, one task for a developer for each thing Legiit's Matomo does not record yet (for example orders and revenue), with the exact steps in the Matomo you already have.
- **What an assignment contains.** The problem, what Overvoid saw, why it matters, what to do, links and files, who should do it, the expected outcome, and when it counts as done.
- **Copy for Slack** puts the assignment on your clipboard as plain text. Nothing is posted or sent.
- **Hand over** records who has it: a name from **People**, or any name you type.
- **Mark done** moves it to **Finished**. Where Overvoid can check the result itself, it does so on its next hourly run and shows **Checked by Overvoid** with what it found. If the problem is still there, the task comes back to **To do** and says which page still shows it.
- **Dismiss** removes a task you do not want; **Reopen** brings one back.

A reviewer, an operator, an instruction editor, a purchase approver or the owner can change a task. A viewer can read and copy.

**What is blocked** (linked from the full briefing and from Team tasks) explains every blocker in full and links each one to its task.

## Manage integrations

- **Everything is on the integration's own screen** under **Accounts**: connect, enter or replace a key, check it again, choose the account, choose permissions, disconnect, remove the saved details. docs/OWNER-CONNECTIONS.md is a printed copy of the same steps.
- **Secrets go to the database vault.** They are never shown again, to anyone. The screen says that one is saved, when and by whom; you can replace or remove it.
- **A change is in use within seconds**, by the sign-in, scheduled jobs, publishing, measurement and alerts alike. There is no redeploy.
- **Removing stays removed.** If an older copy of a removed setting is still on the host, it is not used again.
- **One app serves several integrations.** The Google app details entered for YouTube also serve Search Console, Analytics, Gmail and Google Ads; the Meta app serves Facebook, Instagram and Meta Ads. Connecting one more product keeps the ones already allowed.
- **AI providers and models** (Accounts) shows which models are used, for what, what each passed, fallbacks, cost, failures and, where the provider shows it, the balance. The app signs in to AI Gateway by itself; the key box there is optional. Changing the list of models is the owner's; a new model does no work until it passes its private tests.
- **Hosting, the database and the scheduler** are not integrations. They were set by the deploy (README → Deploy) and are never shown on the dashboard.

**Statuses:** *Not connected* (nothing set up; not an error), *Setup required* (started, something is missing), *Awaiting authorization* (the app is set up; press the connect button), *Connected* (it may do nothing yet), *Active*, *Limited access* (works in part; the screen says which part does not), *Reconnection required*, *Provider approval required*, *Developer integration required*.

## Allow or stop publishing

- **Allow:** Accounts → the integration → **Permissions**. Tick what Overvoid may do; each line says whether it waits for your review. Optional: things to leave out, and an end date. At the next pulse each permission is checked, and eligible work starts with no further approval.
- **Change:** open the same place and save again. No redeploy.
- **Stop:** the same place → **Remove permission**. Queued work for that account stops at once. Work already published stays published.
- **Disconnect** also deletes the stored access. Connecting again brings the same account back.
- Legiit's accounts and each of Chris's personal accounts are separate. Only Chris allows or stops his personal accounts.

## Decide what waits

Under **Needs attention**:

- **Approve** or **Reject** each item. A line under the item names every approval it needs; a requirement you have no authority for stays open in the same entry, with no second request.
- **Speaking pitches:** Chris can tick several pitches and **Approve selected pitches**. Each is shown whole, with its subject line, the account it is sent from and each named recipient, and he approves each exact pitch with those recipients. A follow-up to an approved recipient is written from a short fixed reminder (such as "Just checking whether my note below reached you.") above the unchanged pitch, quoted, with the sender's recorded details, and goes on its own. His approval covers only that: the same pitch, subject (a reply prefix such as "Re:" aside), recipients, account and attachments. Any other wording anywhere in the message or its subject (a different offer, format, frequency, topic or commitment), a changed pitch or an added recipient comes back for a fresh approval, also at a retry, and the entry shows exactly what changed. Nothing ever commits him to attend.
- **Requested items:** when someone asks for an article, quote or kit, the reviewer sees the item itself, exactly as it will be sent. A reply that says the item is attached while the item is missing is never sent and never counts as delivered.
- **An approval covers exactly what was shown.** If the text, an attachment, a recipient, the live page or the approver's role changes before sending, the approval is void and the item returns once with the current version.
- An item nobody decides expires after the recorded period and is not requested again. Nothing else waits for it.

## Strategy and campaigns

**Strategy** (in the menu) is the marketing strategy Overvoid works from, written as a document you can read in two minutes.

- **What it holds.** The summary; what changed since the last version and why; the positioning for each product; who it is for, with their problem, what they want and what makes them hesitate; the themes, each marked *Pursue*, *Watch* or *Drop* with the reason and the kinds of response chosen; what it is researching next; what it needs from people and what that would unlock; the campaigns; and when it was written, by which model and at what cost.
- **Evidence is one click away.** Under each audience and theme, *The evidence* opens the exact words, who said them, what kind of statement it is, the link and the date. Under each positioning, *The facts it rests on* opens each verified fact with the page it was checked against. A search figure cited as evidence is shown as a figure, and one that was not measured says "not measured". If something cited was not stored with that version, the page says so.
- **It is rewritten when what it reads changes:** new evidence, a changed direction, a change in what an account may do, or its weekly review. Earlier versions stay at the bottom of the page with what each changed.
- **Refresh the strategy now** (Chris only) asks for a fresh version from the current records. The page says it was asked for until a newer version exists. If Overvoid looks and nothing it reads has changed enough, it writes no new version and the page gives that reason.
- **Before the first strategy** the page says what Overvoid needs: verified facts about a product, something prospective customers said, and a model that has passed its private test for strategy work. It never writes a strategy from nothing.
- **A campaign** is a plan prepared from one theme. Its page sets out eleven things in order: the market research, the commercial opportunity, the intended customer, their problem and motivation, the strategic reasoning, the competitive positioning (each alternative with its weakness, the evidence for it, Legiit's answer and the facts behind the answer), the creative concept, the recommended channels and each one's job, the finished pieces, the proposed measurement, and the permissions and help from people it needs.
- **While a campaign is a proposal its pieces are private drafts.** Each piece is written once, in its own form, so the campaign can be read whole. A private draft can never be sent. Each piece shows its text, how it stands, the editor's verdict in a line and a link to the piece itself; a piece that is not written says why.
- **Approve this campaign** or **Decline this campaign** (a reviewer or Chris), with an optional note. **Approving a campaign publishes nothing.** It lets Overvoid prepare the pieces for publishing where an account is allowed to publish them, and every piece still needs every approval that applies before it goes out. Declining stops the campaign: nothing more is written for it and none of its pieces is sent; drafts already written are kept on record. A decision is kept with the name of the person who made it, and this page does not change it afterwards.

## Paid campaigns and purchases

1. Overvoid drafts proposals from proven organic angles. A proposal without evidence for its amount appears under **Paid proposals that need values**: a purchase approver states the amount, currency, locations and run length, and a fixed version is built.
2. The version appears under **Needs attention** with every term it binds: the fixed version, ad account, every creative variant, destination, targeting, placements, bidding, start and end dates, currency, the platform cap, the reserve and the maximum total including charges. Approve it after the second sign-in step. The approval names the exact terms you were shown, so any edit makes a new version and needs a fresh approval.
   - **Charges billed on top.** Ad platforms can add tax or fees on top of the spend they cap. Before the first purchase on an ad account, record that account's share of charges on top (`paid.charges_on_top` for `account:<id>`, with the billing evidence it comes from: an invoice or the platform's billing settings). Without it Overvoid cannot guarantee the maximum, so the proposal waits unexecuted and says why. With it, the platform cap is set so that the cap plus the worst-case charges fit inside the approved maximum, and this is checked again at launch and at every retry.
3. On approval it launches once, paused, with a platform-enforced total and end date, and is enabled after the settings are read back. It then appears under **Spending → Ads and purchases** with its approved maximum, platform cap and spend.
4. Overvoid may only pause or reduce campaigns it manages. A restart, extension, increase or reallocation needs a new proposal and a fresh approval.

### Revoke a purchase approval

**Spending → Ads and purchases**:

- **Revoke approval** on a launch not yet sent: it is never sent.
- **Revoke approval and stop** on a running campaign: Overvoid pauses it at the platform, shows it as *pausing* until the platform confirms, then as *paused by system*. Spend reported so far stays shown.

A purchase approver or Chris can revoke, with no second sign-in step, because it only reduces spend. A revocation goes through even while everything is paused. A revoked campaign stays stopped until a new proposal is approved.

## Switch the two reviews (Chris only)

**Settings → Reviews and pauses** → **Turn off** or **Turn on**, each on its own. Changing the review of replies leaves the review of published content as it is, and the reverse.

- **Turning one off** applies to work created afterwards. Items already waiting stay waiting for approval, rejection or expiry; none is released or requested again.
- **Turning one back on** holds every affected unsent action at once, including scheduled sends and retries.
- Speaking pitches and purchase approvals have no switch.

## Change direction

- **Direction** (instruction editors and Chris): **Settings → Direction** → **Give a direction**, for example "Focus on Command Center buyers in the UK this month." It steers selection inside the owner decisions and can be withdrawn.
- **Shared instructions** steer writing and selection for named families, roles or channels; the section shows which playbooks each one affects.
- **Lists discovery reads** (communities, prospects and similar) are edited under **Settings → Discovery lists** and take effect at the next pulse. They are optional direction: discovery also finds new prospect, podcast and speaking pages by itself from the sources already connected (for example pages an answer engine cites for a buyer question, and pages that invite guests or speakers), de-duplicates them and reads a bounded number per run. Where a source needs a connection, docs/OWNER-CONNECTIONS.md says which.
- **Priorities** (Chris only): **Settings → Priorities** → change a product's class, the cut-offs or the weights, give the reason → **Save as a new version**. The marketplace and Command Center are primary and Legiit Leads a distant third unless Chris changes it. Learning never changes priorities.
- **Operating choices** (Chris only): **Learning → Operating values**. Every frequency, volume, cooldown, timing, threshold and period the senders and schedulers read has a recorded source, date, rationale and change trigger; a value with no recorded basis is refused. Starting values with no first-party data say so: they are marked as labelled assumptions or limited trials. The learning loop's own comparison windows (7 days), trial length (14 days) and horizon (30 days) are still fixed in code.
- **Facts and events** (**Settings → Facts and events**): **Record a claim** with its source so it can be used in copy; **Record an event** so invitations and reminders can go out. Overvoid never invents either.

## Teaching Overvoid

Open any piece from **Content**. Under the piece itself, its page shows:

- **Why it was written this way:** who it is for, their problem, the idea, the approach, the proof it used, what it asks the reader to do and the campaign it belongs to.
- **What the editor thought:** the verdict in words, six scores out of ten and what it asked to change. The editor judges quality only.
- **Checks:** the factual review, the seller rule and the rules checked in code, kept apart from the editor. A good verdict from the editor never overrules a check.
- **From 26 December 2026 no model reviews a piece.** A piece is written once, saved and shown. A new piece carries no editor's verdict and no factual review, and nothing is sent back to be rewritten. The rules checked in code still run, and what they find is shown with the draft without hiding it. The seller rule still blocks. Pieces written before then keep what was recorded for them.
- **Versions:** every version, newest first, with what changed it (a person's request, a person's own wording, or Overvoid writing it again) and the text before and after side by side.

**Answer a private draft** (a reviewer or Chris). A private draft is never sent, whatever you answer:

- **I like this as written** records your answer with the draft. Leave the box ticked to keep the draft as an example of good work: the example is what the writer reads. Without it, the writer is told nothing.
- **Ask for a rewrite** (say what should change) and **Try another angle** (say which, or leave it to Overvoid) have the draft written again. The page says "Asked for, being prepared" until the new version is there, usually within a few minutes. The old version stays under Versions.
- **Edit the text** replaces Overvoid's wording with yours. Your wording is checked for facts, policy and the seller rule. It is not rewritten, and the editor does not judge it.
- **Reject** (a reason is required) sets the draft aside. Asking for a rewrite later opens it again.
- While a new version is being prepared, the draft takes no other answer. A draft ended by the seller rule, or replaced by a newer one, is never opened again.
- A piece that is going out is still decided under **Needs attention**. On its own page you can only keep it as an example, which changes nothing about what was approved.

**Examples and preferences** (Chris, or a person who may write shared instructions):

- **Save as an example of good work** or **Save as an example of what to avoid** on any piece's page. One piece is one example: saving it the other way replaces the first. A long piece is kept up to its first 800 characters.
- **Learning → What you taught Overvoid** lists your preferences, the examples and what people said about pieces. Add a preference in a sentence, for example "Never open with a question." **Switch off** stops one being read; it stays in the list with who added it and when, and can be switched back on.
- Each time it writes, Overvoid is given the 12 newest preferences and instructions that apply, and up to 3 examples of good work and 3 of what to avoid, starting with examples of the same kind of piece.
- **Preferences are what you like; lessons are what results showed.** Lessons stay on their own tab and come only from verified real results. Nothing taught here lifts a review, an approval or the seller rule, and a preference or example that reads as recruiting sellers is refused.

**On the Content list:** a line at the top says whether **Approve before publishing** is on, with a link to the setting. **Turned down by the editor** lists the pieces the editor rejected, each with its reason.

## Stop activity

| To stop | Do this | Effect |
|---|---|---|
| Everything | **Pause** at the top of any screen → **Pause everything** (operator or Chris) | All queued work, discovery and sends stop at once. Stops of ad spend (a revocation, a cap breach) still go through. **Resume everything** continues with the work still due; schedules catch up one run at a time, and every delayed send is checked again (facts, links, approvals) before it goes |
| One campaign, account, channel, family or spend category | **Settings → Reviews and pauses** → choose what to pause | Only that scope waits; everything else runs |
| One account's publishing | Accounts → the integration → **Remove permission** | Its queued work stops; starting again needs your permission again |
| One purchase | Spending → **Revoke approval** or **Revoke approval and stop** | As described above |
| One job class isolated for unusual usage | It isolates itself and sends one exception; Settings → Diagnostics → Held for unusual usage → **Release** when it is understood | Other classes keep running |

A pause never undoes something already published, and recovery never lifts a deliberate pause. **A pause does not stop ads already running.** An approved campaign that has not been revoked keeps spending inside its approved total and end date while Overvoid is paused. The pause window says so and lists the running campaigns; to stop one, use **Revoke approval and stop** under Spending.

## Models: what you choose and what Overvoid decides

You choose the provider and the models; Overvoid decides, task by task, which of them to use. Nothing here needs an approval or a budget.

- **Your list is the limit.** **Accounts → AI providers and models** holds the models Overvoid may use: one per line for every task, or `task = model, model` for one task. A model not on it is never called. One provider is enough. Adding a model means adding it to the list and letting the private check run; nothing is rewritten. Its price goes in `config/cost-rates.json` (`models`); without a price its cost reads unknown and it ranks after priced models, never as free.
- **Each task is sized in code before any call.** Routine work (a short post on verified facts, plain extraction, an analysis on clean data) and demanding work (a sales letter or newsletter, anything near seller recruitment, money, fees or a guest or speaking proposal, a long or non-English input, an analysis with conflicting or thin data) are told apart from the task itself, without asking a model. When it is unclear and a mistake matters, the task is demanding.
- **A model works only within what it passed.** The private check has routine and demanding cases for each capability. Passing the routine cases never qualifies a model for demanding work. New cases, a new model or changed instructions need a new pass.
- **Quality first for strategy and creative work.** For the strategy, campaign plans, creative briefs, copy, reply drafts and editorial judgement, the first model on your list for that work does it once it has passed its private check. A cheaper model that also passed does not take its place. Another model on your list steps in only while the first cannot be reached, and the screen says when that happened and why.
- **The cheapest model that does the job, for routine work.** For reading, sorting, the safety check, the final review and learning from results, Overvoid picks, among the models qualified for the task, the one with the lowest expected cost per usable answer, from its recorded price, its measured tokens and its measured success on real work (the private check until there is enough real work). A cheaper model that often needs a second attempt can lose to a stronger one that gets it right once.
- **Switching is automatic.** If a model times out, is rate-limited, is not served or is answered by a different model, the task moves to another qualified model, each tried once. An answer in the wrong shape goes once to a stronger qualified model. If the provider itself refuses or cannot be reached, model work waits and retries under the usual rules while everything else continues; surviving an outage of the provider itself would need a second provider of your choosing, which is not required.
- **A verdict is never shopped around.** A recruitment block, a failed review, a policy block or a missing approval stays as it is: no other model is asked for a different answer. When no qualified model can take a task, that item waits with its reason under **Needs attention**, nothing is downgraded, and other work continues.
- **A promised destination is reachable.** When work plans a destination and the copy leaves it out, the link is added to the text on networks that make links clickable from the text (Bluesky, X, LinkedIn, Facebook, Threads, the forum, email), or set in the provider's link field where it has one (Pinterest); the final request is checked for it. Copy that invites people to read an article must lead to a Legiit blog article, and Instagram and TikTok copy never points to a link it cannot carry (D-049).
- **Checks follow the exact message.** The seller-rule check and the review are tied to the exact text the provider will receive (subject, captions, buttons, the provider's request) and to the models that ran them. If the text changes, or a model's qualification is withdrawn, both checks run again before anything is sent.
- **Recruitment escapes disqualify.** `pnpm eval:recruitment` runs Legiit's recruitment test sets through the classifier and reviewer you configured. If a recruitment message gets through, that classifier and reviewer setup is disqualified for good and the dashboard says so; a changed model or instructions get a fresh test.
- **Private checks prove eligibility only.** They decide which model may do which work; they are not evidence of traffic or business results.

## Which model does what

**Accounts → AI providers and models** has one table with a row for each kind of work (reading, the safety check, strategy and campaigns, writing, the final review, editorial judgement, learning from results) and a row for **Ask Overvoid**.

- **Preferred model.** For the strategy, campaign plans, creative briefs, copy, reply drafts and editorial judgement: your first choice on the list. For everything else: the cheapest qualified model, meaning the one expected to cost least per usable answer. The chat uses the one model you name for it.
- **Did the work.** The model that gave the latest usable answer, and how the live answers of the last 7 days divide between models. When it was not your first choice, the reason is written beside it. When no model has passed its private test for the work as it is written now, this says **Being qualified**: nothing does that work until one passes, and the model that answered last is shown only as history.
- **Qualified or waiting.** Each model on your list, in your order: qualified for this work, qualified for routine tasks only, qualified for part of it, or being qualified (its private test has not passed yet, so it does none of this work).
- **Fallbacks, last 30 days.** How many times another model did the work, when last, and why: your first choice had not passed its private test, was qualified for routine work only, did not answer, or gave an answer that could not be used.
- **Cost of live work.** What the provider reported for each model over the last 7 and 30 days. A call that reported no cost is counted and named as such; it is never shown as zero. What the private tests cost is shown apart and is never added to live work.
- **Spending → AI cost by model** lists every model with its live work and its private tests on separate lines, with the same rule for calls that reported no cost.
- **Strategy** and each campaign name the model that wrote them and what that call cost. "Fallback for a model because …" there means another model than your first choice wrote it, and why.

## Monitor usage and costs

**Spending** shows cost by provider. A provider's own usage report is used where one exists; otherwise the line is labelled an estimate from Overvoid's counters, and an unknown amount is shown as unknown, never zero. AI calls are counted as they are made, from the charge each call reports, so the figures include today; background jobs are added once a day. The Overview's operating costs are what the chosen period's own calls were charged, with the private tests of the models shown apart. Ad spend is a separate line. There is no operating budget and no per-call approval: usage far outside a job class's own range isolates that class and sends one exception, and an "out of credits" answer defers the affected jobs and sends one exception. Where a provider shows a prepaid balance (AI Gateway credits, X API credits), Overvoid reads it at each cost collection and sends one warning while there is still time to top up: what is left, the measured burn per day and the hours remaining. It clears itself after a top-up. Top-ups and plan changes are yours, at the provider. docs/OPERATING-COSTS.md explains the rates and the arithmetic.

## Inspect results

- **Activity** lists what was found, chosen, declined, delivered and verified, with links. Only verified counts as delivered: a public post after a signed-out view confirms it, a private send from the provider's own records. Anything unconfirmed stays *unverified*.
- **Results** keeps three things apart: visits to Legiit.com, Legiit Leads and other destinations; new, returning and unknown visitors, each classed from that visit's own evidence and never from the campaign that brought it; link-free awareness, which is never counted as visits. *Unknown* means the measurement is not connected or does not cover it. Each day's visits come from the highest-ranked source that is shown to have worked that whole day: Matomo once it is connected and verified (see **Matomo** below), the tag when it received events from the site that day, GA4 or Clicky for the period each read says it covered. If the tag failed, a source that did cover the day is used instead; if none did, that time reads unknown with the reason, is left out of learning and costs, and a paid campaign's waste check waits rather than pausing on it. A spell of no visits is never taken as proof of an outage or of health. When you know a source failed for part of a day, for example the tag stopped loading after a site release, record it under **Results → Tracking outages**: the source, the site (or leave it blank for every site), the start and end in UTC and the reason. Those hours are then counted from another source that covered them, or read unknown. Staff with the operator role can do the same.
- **Learning** shows each lesson with its evidence, the playbook version it produced, the share of new work it applies to, its rollback trigger, and the later action that used it. Lessons in force come first, then earlier ones, each with its last re-evaluation and its full history (D-047):
  - A lesson does not lapse with time. Each daily learning pass re-reads it against current results and records one finding: *confirmed*, *not contradicted*, *inconclusive* (enough results, no clear difference either way, but consistent with what it was learned from), *insufficient* (too few results to judge) or *no recent evidence*. The last says plainly that no evidence is not evidence that it stopped working. None of these changes the lesson.
  - Only adequate evidence changes one (D-050): *contradicted* when later results show a difference significantly smaller than the one it was learned from, or another approach now wins (a reversal or replacement); *invalidated* when the results it was learned from, read again, no longer show it (for example visits later found to be bots); a rollback on its recorded trigger; or a cleared audience fit. Each change is kept with its figures and reason, and a replaced lesson stays readable with what replaced it.
  - So an approach set aside can come back: a lesson in force leaves part of new work to the alternative it set aside (the recorded exploration share), until the next review has enough usable fresh results on it, and again as those results age (D-048). Work that ended without a usable result (failed, unverified, or never measured on the lesson's metric) does not count toward that; work still on its way does, so nothing is overproduced (D-050).
  - Lessons live in the database, so changing models or providers, restarting or redeploying keeps them. Simulated, test and real lessons stay apart; production learns only from real verified results. Offers, approvals, grants, credentials and facts keep their own expiry.
- **Exports:** **Activity** has a download of every action of the chosen period as a CSV for a spreadsheet, with the state and the evidence class in separate columns. On a piece of work's own page, each article has a **CMS export (JSON)**: title, slug, body, image alt text, tags, links, each claim with its sources and a publication checklist, for a person to publish in Legiit's CMS while the blog has no publishing interface. An export is never counted as a delivery. Cells that a spreadsheet would run as a formula are made inert.
- **Reports:** a daily summary goes to the alert destination only when something material changed, and a weekly strategy review is stored every week and sent the same way when something material changed. **Results** covers the same last 24 hours and 7 days on the dashboard.

## Matomo

Legiit's website traffic is read from the Matomo that Legiit already runs at https://analytics.legiit.com. Overvoid reads its reports and changes nothing: no second analytics account, no new website in Matomo and no new tracking code on Legiit.

- **Connect it** under **Accounts → Matomo**. The steps there say which Matomo user to use (one whose only permission is View on the Legiit website), where to create the token and where to find the site ID. You enter two things: **Site ID** and **Auth token**. The address is fixed to https://analytics.legiit.com and no other address is accepted, so the token cannot be sent anywhere else. The token is stored in the vault and never shown again. Overvoid checks it at once and shows what Matomo reports: its version, the site, the time zone and currency, whether ecommerce is on and how many goals exist. Then press **Use this account** and allow the one read. This connection was built from Matomo's documentation and tested against a stand-in, so that first check is the first time it talks to your real Matomo: read what it reports.
- **When Matomo becomes the counted source.** Each visit is counted once, from one source per day, and Matomo ranks first. It is used for a day once it is shown to tell Overvoid's visits apart: its reports answer, its settings keep the marker Overvoid puts in its links, and it has recorded at least one visit through an Overvoid link. Until then the other connected sources keep counting; if Matomo is the only one, its totals are shown as Legiit's traffic and, once something with a link is published, Overvoid's share reads *not known* with the reason. Google Analytics and Clicky stay connected. Their totals are shown beside Matomo's for comparison and are never added to it.
- **Results shows four things, in this order:**
  1. **All visits to Legiit**: everything the site gets, from the counted source. None of it is credited to Overvoid.
  2. **Visits Overvoid brought**: only visits that arrived through a link Overvoid published, by kind of work, channel, product and piece. Nothing else is ever attributed to Overvoid.
  3. **Conversions and revenue**: the goals and orders Matomo records, for all of Legiit beside those that came through Overvoid's links. Seller sign-ups, first service listings and registrations of unclear type are listed apart and never counted as results.
  4. **Not known or not available**: each measurement that is missing, with its reason. Unknown is never shown as zero. Where tracking itself is missing, for example ecommerce is switched off in Matomo, this part lists the steps for a developer and how to tell that the fix worked. Every step is in the Matomo and the tracking code Legiit already has.
- **The period.** Matomo reports whole days in the site's own time zone, so where visits are counted from Matomo the periods are whole calendar days in that zone: "Last 24 hours" covers yesterday and today so far, and 7 or 30 days include today. The screen names the period it shows. Today's figures keep growing during the day, and a finished day can still change for an hour or two after it ends.
- **If Matomo refuses the token**, Overvoid stops using it and does not send it again by itself, because Matomo counts refused tokens towards a lockout. **Needs attention** shows one item. Create a new token in Matomo and replace it on the Matomo card: the new token is checked right away and reading resumes with the next scheduled read. If the old token should still work, press **Check now** on the card; once that check passes, reading resumes at the next scheduled check. Meanwhile visits are counted from another connected source where one covered the time, and otherwise read *not known*.

## If nobody does anything for a month

Overvoid keeps discovering, publishing original work on the ready channels, sending eligible newsletters, return campaigns, cold outreach and follow-ups, verifying, measuring and learning. Replies, changes to published content, speaking pitches and paid proposals wait, each requested once; a draft whose conversation or page has moved on is replaced in the same entry or closed as expired. Waiting items raise no outage alert. A token that expires marks its channel degraded and sends one exception with the smallest fix; other channels continue. On return, **Overview**, **Activity**, **Results**, **Learning** and **Spending** show what happened, including what was declined and why. Nothing is promised about traffic.

## When something goes wrong

- **Needs attention** lists each exception once with the smallest fix. Most fixes are a reconnection under Accounts, one press away from the item.
- **Settings → Diagnostics → Stopped jobs** shows jobs that ran out of attempts with their last error; an operator can **Run again** after fixing the cause.
- If the scheduler stops, the independent monitor recovers it or posts one alert to the alert destination, even with the dashboard closed.
- README → Operating it covers rollback, backups, key rotation and incident response for whoever looks after the deployment.
