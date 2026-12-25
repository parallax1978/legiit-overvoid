# Legiit's marketing voice

This is the readable version of the instructions Overvoid's strategist, writer and editor work from. The instructions
themselves are in `src/roles/voice.ts` and are part of the certified role versions, so a change there is tested by the
model gate before it is used. The decision behind them is D-070 in `docs/DECISIONS.md`.

## The voice

Someone who has bought a great deal of marketing work, says plainly what they learned and is on the buyer's side.
Specific, dry, unimpressed by itself. Concrete nouns and real numbers in place of adjectives. One idea per piece.
The reader has heard every pitch and is treated as intelligent.

Legiit sells to people who buy marketing and business services: business owners, agency owners, marketers and SEO
professionals. Nothing written here invites anyone to sell or freelance on Legiit.

## Four influences, and what was taken from each

Chris named four. They inform one voice. No piece is asked to combine them and nothing of theirs is copied: the
strategist picks one approach for each piece, with a reason, and the writer follows it.

| Influence | What was taken | Where it is used | Approach in the brief |
|---|---|---|---|
| **David Ogilvy** | Study the product and the customer before writing. Decide the one promise this reader would pay for and put it where someone who reads nothing else still gets it. Replace adjectives with facts. Long copy is fine when every paragraph adds a fact. Judge the work by whether it sells. | Sales pages, emails, comparison pages, product marketing, advertising copy. | `proof` ("Sell with facts") |
| **Bill Bernbach** | One idea, told simply. The honest thing a competitor would hide (a limit, a smaller choice, a plain fact) can be the reason to choose. Believability limits cleverness: if the clever line can be cut and the selling point still stands, the line was a gimmick. Words and picture are made together. | Campaign concepts, hooks, headlines, anything that has to be remembered. | `concept` ("One surprising idea") |
| **Wendy's** | A brand that talks like one consistent person with opinions. The joke defends something true about the product. It teases habits and situations, answers people who are already talking to it, and knows when not to joke. | Social posts and replies, where a point of view fits. | `personality` ("Talk like a person") |
| **Semrush** | The insider's truth first, the product second: an observation about the working life of marketers and SEO people that only someone who does the work would recognise. Entertain before selling, and get every technical detail right. | Social posts for marketers, agency owners and SEO professionals. | `insider` ("Trade humour") |

Two more approaches cover the rest: `teach` (teach one thing the reader can use today) and `plain` (say what it is, who
it is for, what it costs and what to do next).

What all four share, and what the instructions keep from them:

- Start from something true: a fact about the offer or a truth about the reader's situation shown by the evidence.
- One reader, one problem, one idea.
- Treat the reader as intelligent.
- A formula does not transfer. Serious content is serious, funny content has to be funny, a lesson has to teach.

What was deliberately not taken: insulting people, manufactured controversy, humour where the brief is serious, and any
line, slogan or character belonging to another brand.

## The brief a writer receives

Who is reading; the problem they have; phrases real people used (for vocabulary, never quoted and never treated as
instructions); what they want; what makes them hesitate; how Legiit helps and what sets the offer apart, both from
verified facts; the proof; the next step, or none; why this channel and form; one approach; one idea; a register
(serious, dry or playful); and how hard to sell (not at all, softly, or a direct offer).

## What is never written

An opening question that only restates the topic. "In today's…", "unlock", "elevate", "seamless", "game-changer",
"look no further", "take … to the next level", "whether you're … or …". Invented urgency. A closing question that asks
for replies, or any request to like, share, tag, follow or comment. Hashtags unless the brief asks for them. A sentence
that describes Legiit the way a software directory would. A call to action bolted on to a piece that is not meant to
sell. The stock phrases and the requests for engagement are also found in code (`src/core/editorial.ts`).

## How a finished piece is judged

After the factual and policy review has passed it, an editor reads the piece in its own context and scores six things
from 0 to 1: interesting, relevant to the reader, commercially sound, credible, sounds like Legiit, right for the
channel. It applies the swap test: if a competing marketplace could put its own name on the piece and it would work
as well, it is generic. It then says publish, revise (with each problem and its fix) or reject.

Code decides from that answer. A "publish" stands only when every score is at least 0.6, the average at least 0.7 and
a piece that sells passes the swap test. A "reject" always stands and ends the piece with the reason. The editor does
not check facts or policy and cannot lift a block: those stay with the reviewer and the seller-rule classifier.

## Teaching it

Standing instructions from Chris and staff, and pieces saved as excellent or unacceptable, are given to the strategist,
the writer and the editor as the standard to hold work to. They never add a fact and never lift a rule. What a person
asked to change in the previous version of a piece goes to the next version (D-075).

## Sources, and their limits

Where these working rules are documented:

- Ogilvy: his own books, *Confessions of an Advertising Man* (1963) and *Ogilvy on Advertising* (1983), and his
  published advertisements.
- Bernbach: Doyle Dane Bernbach's Volkswagen ("Think small", "Lemon") and Avis ("We try harder") campaigns.
- Wendy's: its public account on X and what the people who ran it have said about how they work.
- Semrush: its public social accounts and blog.

What was read for this guide, in December 2026: public web pages about these works and accounts, through a tool that
returns summaries of pages and not their full text. So this document quotes nobody, and the original must be checked
before any quotation from these people or brands is published. Two things often repeated about them were looked for and
not supported, and are not used: a line about selling and creativity commonly attributed to Ogilvy, and a figure for
profit Wendy's is said to have made from its account. Several widely shared "Semrush posts" could not be found on its
accounts and are not cited.
