# Legiit Overvoid: owner guide

This guide is for Chris and for staff he gives a role. It needs no code and no terminal. Everything here is done on the one private dashboard at the address the deploy reports (`OV_PUBLIC_URL`).

Overvoid runs whether or not anyone opens the dashboard. The dashboard is where you see what it did, answer the decisions that are yours, and change direction.

## What runs on its own, and what waits for a person

**Runs on its own** once an account is granted and its checks pass:

- research and listening on every source it has access to;
- original posts, articles, videos, newsletters, return campaigns, cold outreach, and follow-ups to people who have not replied;
- delivery checks, measurement, reports and learning from verified real results.

**Waits for a person**, each item listed once under **Decisions waiting** and holding only itself:

| What | Who decides | Can it be switched off? |
|---|---|---|
| **Review A**: every outgoing reply and every requested item (email, direct message, social or forum reply, a requested article, quote or partner kit, even a neutral acknowledgement of a fee) | A reviewer, or Chris | Only by Chris. Starts on. |
| **Review B**: every change to something already published, including a rollback (blog and SEO refreshes, landing pages, live variants, redirects, YouTube titles, thumbnails, descriptions and metadata) | A reviewer, or Chris | Only by Chris, separately from A. Starts on. |
| **Rule C**: any message that proposes Chris for a podcast, a talk or a guest appearance, including a reply | Chris only | No |
| **Purchases**: every ad campaign, paid promotion or other financial commitment | A purchase approver, or Chris, after the second sign-in step | No |

When one action needs several of these, it waits for each. A staff approval never stands in for Chris's approval under rule C or for a purchase approval.

**Never done, by anyone, through any setting:**

- recruiting new freelancers or sellers for Legiit (no campaign, message, link or redirect invites anyone to sell);
- changing a provider plan, billing setting or credit balance: those are Chris's alone, at the provider, outside Overvoid;
- connecting or mentioning Superstar SEO;
- inventing results, statements or endorsements for Chris.

## Shortest first activation

Follow **docs/OWNER-CONNECTIONS.md → Minimum launch set**. In short:

1. Deploy to the one target Chris authorized and sign in as the owner (`OV_OWNER_EMAIL`).
2. Configure one model provider, with the models the check may certify in `OV_MODEL_CANDIDATES`. The private model check runs by itself; a capability is used live only once a model has passed it. To see what your models do before going live, run the three evaluations on isolated local Postgres (README, "Evaluations on isolated local Postgres"). The provider account must be able to use the models you list: a Vercel AI Gateway account on the free tier refuses them, every check then has no verdict, and nothing is certified (D-045). Adding credit or changing the plan is your decision and happens at the provider, never in Overvoid. The results on your four models, with their cost and the monthly estimate, are in docs/DECISIONS.md, D-046.
3. Set one alert destination, so an outage is reported even when the dashboard is closed.
4. Connect one account that can publish, bind it and grant it.

**What the first channel also needs, only when it is that channel:**

- **X:** the **X app-only bearer token** (**Paste a key**). It is the signed-out check that a post is public; without it each X post ends unverified, with that reason under **Activity → Not delivered**.
- **Images and videos in Legiit's look:** **Accounts, permissions and connections → Setup settings → Legiit brand kit**. The form starts with the colours legiit.com uses; check them, add the logo and save. Until then images are drawn in neutral greys, and text posts are not affected.
- **Cold outreach from a mailbox:** **Accounts, permissions and connections → Setup settings → Outreach sender identity** (name, postal address, reply address), and pages to pitch. An AI answer engine finds pages nobody listed: paste its key with the surface name (openai, anthropic or perplexity) as the account, bind and grant it, then name its search-capable model under **Setup settings → Answer-panel models** (`openai = <model id>`). Or staff list pages under **Watched pages**.

**Staging first, if you want it:** outside production every provider host is an emulator. In the shell that runs the deploy, set `OV_HOST_<KEY>` to each emulator's https URL you use (for example `OV_HOST_X`, `OV_HOST_GMAIL`, `OV_HOST_GA4`; the deploy report lists every key still unset). Real provider and Legiit hosts are refused there, and a host left unset holds only its own operations, listed in the deploy report. Before its first write the deploy checks that it reaches the authorized database, by reading the database's system identifier, OID and name, and every later request is refused unless it reaches that same database. If it cannot, the deploy changes nothing and says so.

**Optional, any time:** every other account, answer engines when outreach is not the first channel, and the staff lists. Discovery starts with none of them, from Legiit's public sitemap.

After that nothing else is needed. The first eligible work goes out on that account at a time its own data supports, and **Status → Stages** shows each stage as it is reached.

**When something is missing**, **Needs attention** names the setting and exactly where to set it (for example "Setup settings → Answer-panel models: add the line "openai = <model id>"", or "the deploy setting OV_MODEL_CANDIDATES"), **Setup settings** marks it as waiting, and only the work that needs it waits; everything else runs. The item closes by itself once the setting is saved, and the waiting work continues from the next pulse.

A successful install is not activation. **Status → Stages** shows *Installed* separately from *Activated*, which needs a grant, a passing check of a granted operation on that same account, and a model certified for that activity. *Unattended operation verified* needs two separate scheduled cycles that did work, plus a recovered missed run or a confirmed alert; the deploy command's own manual pulse does not count. Each stage shows whether its evidence is simulated, sandbox or live, and the current health of the scheduler and monitor is shown apart from this history. Improvement is claimed only from a measured comparison, with its metric, baseline, direction and size.

## Signing in

- Open `<OV_PUBLIC_URL>/sign-in`, enter your address and follow the emailed link. Only addresses invited in Overvoid are sent a link.
- Approving a purchase also needs the **second sign-in step** (an authenticator app). The link is at the top of the dashboard; the approve button sends you there first when it is missing.
- **People and roles** (owner only) is where Chris invites staff and gives or removes roles:

| Role | Can |
|---|---|
| Reviewer | Decide review A and review B items |
| Instruction editor | Record directions, shared instructions, the lists discovery reads, facts and events |
| Purchase approver | State values for paid proposals, approve or reject purchases, revoke a purchase approval |
| Operator | Connect, bind and grant accounts; revoke grants; record the setup settings (outreach sender identity, answer-panel models, Legiit brand kit); pause and resume; release an isolated job class; replay a dead job |
| Viewer | See everything, change nothing |

Only the owner switches reviews A and B, decides rule C, edits priorities and operating choices, and grants or connects Chris's personal accounts.

## The dashboard, top to bottom

| Section | What it shows |
|---|---|
| **Status** | Running or paused, the last pulse and monitor check, the stages from deployed to improvement measured, job classes isolated for unusual usage, the dead-letter list, and **Pause everything** |
| **Decisions waiting** | Every item that needs a person, with the exact text, recipients, attachments and target; changes to published content show the exact before and after |
| **Needs attention** | Exceptions, each sent once, with what was tried, the smallest fix and what happens if nobody answers |
| **Activity, last 7 days** | Delivered and verified, pending checks, not delivered, missed opportunities, upcoming, being considered, declined with reasons |
| **Results** | Last 24 hours and last 7 days: visits by destination (Legiit.com, Legiit Leads, other), new, returning and unknown visitors, qualified visits with measurement coverage, link-free awareness apart from visits |
| **What it learned and what it will do next** | Lessons, playbook versions, trials, next actions, and every operating choice with its basis |
| **Models, last 30 days** | Per model: what it is certified for (routine or demanding work) and any disqualification, calls and usable answers by capability, the model the provider says it served, cost (an estimate at the recorded rate, or unknown) and cost per usable answer with failed calls counted, how often it took over from another model or received escalated work, why demanding work went to it, and tasks where switching did not help |
| **Usage and costs, last 30 days** | Cost by provider (provider report or labelled estimate), ad spend apart, approved purchases and managed campaigns, and how much the month needed people |
| **Accounts, permissions and connections** | Setup settings (outreach sender identity, answer-panel models, Legiit brand kit), connections, accounts found and not yet bound, grants, and the status of every granted operation with its fix |
| **For Legiit's developers** | Tickets for Legiit-side work (page fixes, SEO defects), URL by URL |
| **Controls** | Reviews A and B, scoped pauses, Chris's priorities |
| **Direction and shared instructions** | Directions, shared instructions and the lists discovery reads |
| **Facts and events** | Verified claims Overvoid may use, and real events it may promote |
| **Ask the CMO** | Optional chat over the same records. It can record a direction or pause, but cannot approve, release, buy, advertise or switch a review |

## Connect APIs and hosting

- **Hosting, database and settings:** README → Deploy. The deploy command reaches Vercel and Supabase through connections that are already authorized, generates the app's own credentials and installs them as sensitive settings on Vercel and in the database vault; nothing is stored in GitHub, and nobody pastes a secret into the dashboard, a chat or a file.
- **Accounts:** docs/OWNER-CONNECTIONS.md, one step per provider. Each step names the console to visit, the redirect address to register, the settings to add, and the operations to grant.
- **Connecting grants nothing.** After **Connect**, the account appears under **Found, not yet bound**. **Bind** it to Legiit or to Chris personal, then grant it.

## Grant or revoke publishing rights

- **Grant:** Accounts → the account → enter the operations it may run (the form lists the real operations for that channel), optional exclusions and an optional expiry → **Grant**. At the next pulse each operation is checked; **Per-operation status** shows the result and any fix. Eligible work then starts with no further approval.
- **Widen:** grant again with more operations. No redeploy.
- **Revoke:** Accounts → the account → **Revoke**. Queued work for that account stops at once. Work already published stays published.
- Legiit's accounts and each of Chris's personal accounts are separate grants. Only Chris grants or revokes his personal accounts.

## Decide what waits

Under **Decisions waiting**:

- **Approve** or **Reject** each item. The buttons name the requirements you can decide (for example "Approve review A"); a requirement you have no authority for stays open in the same entry, with no second request.
- **Rule C:** Chris can tick several pitches and **Approve selected pitches**. Each is shown whole, with its subject line, the account it is sent from and each named recipient, and he approves each exact pitch with those recipients. A follow-up to an approved recipient is written from a short fixed reminder (such as "Just checking whether my note below reached you.") above the unchanged pitch, quoted, with the sender's recorded details, and goes on its own. His approval covers only that: the same pitch, subject (a reply prefix such as "Re:" aside), recipients, account and attachments. Any other wording anywhere in the message or its subject (a different offer, format, frequency, topic or commitment), a changed pitch or an added recipient comes back for a fresh approval, also at a retry, and the entry shows exactly what changed. Nothing ever commits him to attend.
- **Requested items:** when someone asks for an article, quote or kit, the reviewer sees the item itself, exactly as it will be sent. A reply that says the item is attached while the item is missing is never sent and never counts as delivered.
- **An approval covers exactly what was shown.** If the text, an attachment, a recipient, the live page or the approver's role changes before sending, the approval is void and the item returns once with the current version.
- An item nobody decides expires after the recorded period and is not requested again. Nothing else waits for it.

## Paid campaigns and purchases

1. Overvoid drafts proposals from proven organic angles. A proposal without evidence for its amount appears under **Paid proposals that need values**: a purchase approver states the amount, currency, locations and run length, and a fixed version is built.
2. The version appears under **Decisions waiting** with every term it binds: the fixed version, ad account, every creative variant, destination, targeting, placements, bidding, start and end dates, currency, the platform cap, the reserve and the maximum total including charges. Approve it after the second sign-in step. The approval names the exact terms you were shown, so any edit makes a new version and needs a fresh approval.
   - **Charges billed on top.** Ad platforms can add tax or fees on top of the spend they cap. Before the first purchase on an ad account, record that account's share of charges on top (`paid.charges_on_top` for `account:<id>`, with the billing evidence it comes from: an invoice or the platform's billing settings). Without it Overvoid cannot guarantee the maximum, so the proposal waits unexecuted and says why. With it, the platform cap is set so that the cap plus the worst-case charges fit inside the approved maximum, and this is checked again at launch and at every retry.
3. On approval it launches once, paused, with a platform-enforced total and end date, and is enabled after the settings are read back. It then appears under **Costs → Approved purchases and managed campaigns** with its approved maximum, platform cap and spend.
4. Overvoid may only pause or reduce campaigns it manages. A restart, extension, increase or reallocation needs a new proposal and a fresh approval.

### Revoke a purchase approval

Costs → **Approved purchases and managed campaigns**:

- **Revoke approval** on a launch not yet sent: it is never sent.
- **Revoke approval and stop** on a running campaign: Overvoid pauses it at the platform, shows it as *pausing* until the platform confirms, then as *paused by system*. Spend reported so far stays shown.

A purchase approver or Chris can revoke, with no second sign-in step, because it only reduces spend. A revocation goes through even while everything is paused. A revoked campaign stays stopped until a new proposal is approved.

## Switch reviews A and B (Chris only)

Controls → **Reviews** → **Turn off** or **Turn on**, each on its own.

- **Turning one off** applies to work created afterwards. Items already waiting stay waiting for approval, rejection or expiry; none is released or requested again.
- **Turning one back on** holds every affected unsent action at once, including scheduled sends and retries.
- Rule C and purchase approvals have no switch.

## Change direction

- **Direction** (instruction editors and Chris): Direction and shared instructions → **Record direction**, for example "Focus on Command Center buyers in the UK this month." It steers selection inside the owner decisions and can be withdrawn.
- **Shared instructions** steer writing and selection for named families, roles or channels; the section shows which playbooks each one affects.
- **Lists discovery reads** (communities, prospects and similar) are edited in the same section and take effect at the next pulse. They are optional direction: discovery also finds new prospect, podcast and speaking pages by itself from the sources already connected (for example pages an answer engine cites for a buyer question, and pages that invite guests or speakers), de-duplicates them and reads a bounded number per run. Where a source needs a connection, docs/OWNER-CONNECTIONS.md says which.
- **Priorities** (Chris only): Controls → **Priorities** → change a product's class, the cut-offs or the weights, give the reason → **Save as a new version**. The marketplace and Command Center are primary and Legiit Leads a distant third unless Chris changes it. Learning never changes priorities.
- **Operating choices** (Chris only): What it learned → **Operating choices and their basis**. Every frequency, volume, cooldown, timing, threshold and period the senders and schedulers read has a recorded source, date, rationale and change trigger; a value with no recorded basis is refused. Starting values with no first-party data say so: they are marked as labelled assumptions or limited trials. The learning loop's own comparison windows (7 days), trial length (14 days) and horizon (30 days) are still fixed in code.
- **Facts and events:** **Record a claim** with its source so it can be used in copy; **Record an event** so invitations and reminders can go out. Overvoid never invents either.

## Stop activity

| To stop | Do this | Effect |
|---|---|---|
| Everything | Status → **Pause everything** (operator or Chris) | All queued work, discovery and sends stop at once. Stops of ad spend (a revocation, a cap breach) still go through. **Resume everything** continues with the work still due; schedules catch up one run at a time, and every delayed send is checked again (facts, links, approvals) before it goes |
| One campaign, account, channel, family or spend category | Controls → **Pause** with the scope and its id (for example channel `x` or family `09`) | Only that scope waits; everything else runs |
| One account's publishing | Accounts → **Revoke** the grant | Its queued work stops; reconnecting needs a new grant |
| One purchase | Costs → **Revoke approval** or **Revoke approval and stop** | As described above |
| One job class isolated for unusual usage | It isolates itself and sends one exception; Status → **Release** when it is understood | Other classes keep running |

A pause never undoes something already published, and recovery never lifts a deliberate pause. **A pause does not stop ads already running.** An approved campaign that has not been revoked keeps spending inside its approved total and end date while Overvoid is paused. The **Pause everything** control and **Status** both say so and list the running campaigns; to stop one, use **Revoke approval and stop** under Costs.

## Models: what you choose and what Overvoid decides

You choose the provider and the models; Overvoid decides, task by task, which of them to use. Nothing here needs an approval or a budget.

- **Your list is the limit.** `OV_MODEL_CANDIDATES` names the models Overvoid may use, as one list or one list per capability (`{"default": [...], "write": [...]}`). A model not on it is never called. One provider is enough. Adding a model means adding it to the list and letting the private check run; nothing is rewritten. Its price goes in `config/cost-rates.json` (`models`); without a price its cost reads unknown and it ranks after priced models, never as free.
- **Each task is sized in code before any call.** Routine work (a short post on verified facts, plain extraction, an analysis on clean data) and demanding work (a sales letter or newsletter, anything near seller recruitment, money, fees or a guest or speaking proposal, a long or non-English input, an analysis with conflicting or thin data) are told apart from the task itself, without asking a model. When it is unclear and a mistake matters, the task is demanding.
- **A model works only within what it passed.** The private check has routine and demanding cases for each capability. Passing the routine cases never qualifies a model for demanding work. New cases, a new model or changed instructions need a new pass.
- **The cheapest model that does the job.** Among the models qualified for a task, Overvoid picks the one with the lowest expected cost per usable answer, from its recorded price, its measured tokens and its measured success on real work (the private check until there is enough real work). A cheaper model that often needs a second attempt can lose to a stronger one that gets it right once.
- **Switching is automatic.** If a model times out, is rate-limited, is not served or is answered by a different model, the task moves to another qualified model, each tried once. An answer in the wrong shape goes once to a stronger qualified model. If the provider itself refuses or cannot be reached, model work waits and retries under the usual rules while everything else continues; surviving an outage of the provider itself would need a second provider of your choosing, which is not required.
- **A verdict is never shopped around.** A recruitment block, a failed review, a policy block or a missing approval stays as it is: no other model is asked for a different answer. When no qualified model can take a task, that item waits with its reason under **Needs attention**, nothing is downgraded, and other work continues.
- **A promised destination is reachable.** When work plans a destination and the copy leaves it out, the link is added to the text on networks that make links clickable from the text (Bluesky, X, LinkedIn, Facebook, Threads, the forum, email), or set in the provider's link field where it has one (Pinterest); the final request is checked for it. Copy that invites people to read an article must lead to a Legiit blog article, and Instagram and TikTok copy never points to a link it cannot carry (D-049).
- **Checks follow the exact message.** The seller-rule check and the review are tied to the exact text the provider will receive (subject, captions, buttons, the provider's request) and to the models that ran them. If the text changes, or a model's qualification is withdrawn, both checks run again before anything is sent.
- **Recruitment escapes disqualify.** `pnpm eval:recruitment` runs Legiit's recruitment test sets through the classifier and reviewer you configured. If a recruitment message gets through, that classifier and reviewer setup is disqualified for good and the dashboard says so; a changed model or instructions get a fresh test.
- **Private checks prove eligibility only.** They decide which model may do which work; they are not evidence of traffic or business results.

## Monitor usage and costs

**Usage and costs, last 30 days** shows cost by provider. A provider's own usage report is used where one exists; otherwise the line is labelled an estimate from Overvoid's counters, and an unknown amount is shown as unknown, never zero. Ad spend is a separate line. There is no operating budget and no per-call approval: usage far outside a job class's own range isolates that class and sends one exception, and an "out of credits" answer defers the affected jobs and sends one exception. Where a provider shows a prepaid balance (AI Gateway credits, X API credits), Overvoid reads it at each cost collection and sends one warning while there is still time to top up: what is left, the measured burn per day and the hours remaining. It clears itself after a top-up. Top-ups and plan changes are yours, at the provider. docs/OPERATING-COSTS.md explains the rates and the arithmetic.

## Inspect results

- **Activity** lists what was found, chosen, declined, delivered and verified, with links. Only verified counts as delivered: a public post after a signed-out view confirms it, a private send from the provider's own records. Anything unconfirmed stays *unverified*.
- **Results** keeps three things apart: visits to Legiit.com, Legiit Leads and other destinations; new, returning and unknown visitors, each classed from that visit's own evidence and never from the campaign that brought it; link-free awareness, which is never counted as visits. *Unknown* means the measurement is not connected or does not cover it. Each day's visits come from the highest-ranked source that is shown to have worked that whole day: the tag when it received events from the site that day, GA4 or Clicky for the period each read says it covered. If the tag failed, a source that did cover the day is used instead; if none did, that time reads unknown with the reason, is left out of learning and costs, and a paid campaign's waste check waits rather than pausing on it. A spell of no visits is never taken as proof of an outage or of health. When you know a source failed for part of a day, for example the tag stopped loading after a site release, record it under Results → Tracking outages: the source, the site (or leave it blank for every site), the start and end in UTC and the reason. Those hours are then counted from another source that covered them, or read unknown. Staff with the operator role can do the same.
- **What it learned** shows each lesson with its evidence, the playbook version it produced, the share of new work it applies to, its rollback trigger, and the later action that used it. Lessons in force come first, then earlier ones, each with its last re-evaluation and its full history (D-047):
  - A lesson does not lapse with time. Each daily learning pass re-reads it against current results and records one finding: *confirmed*, *not contradicted*, *inconclusive* (enough results, no clear difference either way, but consistent with what it was learned from), *insufficient* (too few results to judge) or *no recent evidence*. The last says plainly that no evidence is not evidence that it stopped working. None of these changes the lesson.
  - Only adequate evidence changes one (D-050): *contradicted* when later results show a difference significantly smaller than the one it was learned from, or another approach now wins (a reversal or replacement); *invalidated* when the results it was learned from, read again, no longer show it (for example visits later found to be bots); a rollback on its recorded trigger; or a cleared audience fit. Each change is kept with its figures and reason, and a replaced lesson stays readable with what replaced it.
  - So an approach set aside can come back: a lesson in force leaves part of new work to the alternative it set aside (the recorded exploration share), until the next review has enough usable fresh results on it, and again as those results age (D-048). Work that ended without a usable result (failed, unverified, or never measured on the lesson's metric) does not count toward that; work still on its way does, so nothing is overproduced (D-050).
  - Lessons live in the database, so changing models or providers, restarting or redeploying keeps them. Simulated, test and real lessons stay apart; production learns only from real verified results. Offers, approvals, grants, credentials and facts keep their own expiry.
- **Exports:** **Activity** has a download of every action of the last 7 days as a CSV for a spreadsheet, with the state and the evidence class in separate columns. On a campaign's page (*inspect*), each article has a **CMS export (JSON)**: title, slug, body, image alt text, tags, links, each claim with its sources and a publication checklist, for a person to publish in Legiit's CMS while the blog has no publishing interface. An export is never counted as a delivery. Cells that a spreadsheet would run as a formula are made inert.
- **Reports:** a daily summary goes to the alert destination only when something material changed, and a weekly strategy review is stored every week and sent the same way when something material changed. **Results** covers the same last 24 hours and 7 days on the dashboard.

## If nobody does anything for a month

Overvoid keeps discovering, publishing original work on the ready channels, sending eligible newsletters, return campaigns, cold outreach and follow-ups, verifying, measuring and learning. Replies, changes to published content, speaking pitches and paid proposals wait, each requested once; a draft whose conversation or page has moved on is replaced in the same entry or closed as expired. Waiting items raise no outage alert. A token that expires marks its channel degraded and sends one exception with the smallest fix; other channels continue. On return, **Status**, **Activity**, **Results**, **What it learned** and **Costs** show what happened, including what was declined and why. Nothing is promised about traffic.

## When something goes wrong

- **Needs attention** lists each exception once with the smallest fix. Most fixes are a reconnection on the Accounts section.
- **Status → Dead-letter list** shows jobs that ran out of attempts with their last error; an operator can **Replay** one after fixing the cause.
- If the scheduler stops, the independent monitor recovers it or posts one alert to the alert destination, even with the dashboard closed.
- README → Operating it covers rollback, backups, key rotation and incident response for whoever looks after the deployment.
