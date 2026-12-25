/**
 * Tracking that is genuinely missing for Overvoid's reporting from Legiit's existing Matomo, with the exact steps a
 * developer can follow and how Overvoid will see that it is fixed (owner instruction, 2026-12-25: "Provide developer
 * instructions for genuinely missing tracking events").
 *
 * Everything here is read from what Overvoid already recorded: the last connection check (ov.integration_checks) and
 * what the last read learned (the facts in the read's cursor), plus the visit ledger. Nothing is asked of Matomo, and
 * nothing is guessed: with no check and no read there is no gap to name. Every fix is made in the Matomo that
 * already exists, or with the Matomo tracking code that is already on Legiit's pages.
 *
 * Sources for the steps (read 2026-12-25):
 * - enabling ecommerce for an existing website: https://matomo.org/faq/reports/set-up-ecommerce-tracking-in-matomo/
 * - the tracker's order calls and setCustomUrl: https://developer.matomo.org/api-reference/tracking-javascript
 * - how a segment is processed: https://matomo.org/faq/reporting-tools/build-custom-segments-in-matomo/
 * - the segment names: https://developer.matomo.org/api-reference/reporting-api-segmentation
 * - excluded URL query parameters, and that a change applies going forward: https://matomo.org/faq/how-to/faq_81/
 * - creating a goal: https://matomo.org/faq/reports/create-a-goal-in-matomo/
 * - where the Entry pages report is ("clicking on Behaviour > Entry pages"): https://matomo.org/faq/how-to/faq_160/
 */
import type pg from "pg";
import { all, one } from "../db/pool";
import { factsOf, OP_VISITS, readCheck, type CheckFacts, type MatomoFacts } from "../providers/matomo/adapter";

export interface MatomoGap {
  code: string;
  title: string;
  why: string;
  instructions: string[];
  verify: string;
}

export interface MatomoState {
  connected: boolean;
  /** Accounts whose Matomo site Overvoid may read (bound, and their connection not removed). */
  accounts: Array<{ id: string; siteId: string }>;
  /** What the last read learned; null before the first read. */
  facts: MatomoFacts | null;
  /** The last connection check. `said` is what its sentence states, null when it did not pass. */
  check: { outcome: string; at: string; said: CheckFacts | null } | null;
}

/** What Overvoid has recorded about Matomo: whether it is connected, the last check and the last read. Read only. */
export async function matomoState(c: pg.PoolClient): Promise<MatomoState> {
  const accounts = await all<{ id: string; external_id: string }>(
    c,
    `select a.id, a.external_id from ov.accounts a left join ov.connections k on k.id = a.connection_id where a.provider = 'matomo' and (k.id is null or k.status <> 'revoked') order by a.id`,
  );
  const key = !!(await one(c, `select 1 from ov.connections where provider = 'matomo' and status <> 'revoked' limit 1`));
  if (!accounts.length && !key) return { connected: false, accounts: [], facts: null, check: null };
  let facts: MatomoFacts | null = null;
  for (const a of accounts) {
    const f = factsOf((await one<{ value: unknown }>(c, `select value from ov.settings where key = $1`, [`visits.cursor.${a.id}.${OP_VISITS}`]))?.value);
    if (f && (!facts || f.readAt > facts.readAt)) facts = f;
  }
  const k = await one<{ outcome: string; detail: string; checked_at: Date }>(c, `select outcome, detail, checked_at from ov.integration_checks where integration = 'matomo'`);
  const check = k ? { outcome: k.outcome, at: new Date(k.checked_at).toISOString(), said: k.outcome === "passed" ? readCheck(k.detail) : null } : null;
  return { connected: true, accounts: accounts.map((a) => ({ id: a.id, siteId: a.external_id })), facts, check };
}

const MARKER = "ov_c=";
const RECHECK = "Then press Check now on the Matomo card in Accounts.";

/**
 * A delivered piece of Overvoid's work whose content carries its own tracked link (ov_c=<its work order id>), as a
 * condition on ov.actions a. Only such a piece can ever bring a visit that is attributed to Overvoid.
 */
export const TRACKED_LINK = `a.state in ('verified', 'delivered_not_public') and a.work_order_id is not null and a.payload::text like '%ov_c=' || a.work_order_id::text || '%'`;

const STRIPPED = "Matomo removes ov_c from page addresses, so it cannot tell which visits came through Overvoid's links.";

/**
 * Why the last read of Matomo stored no visits at all, the site's own total included; null when it stored them, and
 * before the first read. Matomo's total for a day cannot be split into Overvoid's visits and the rest while it cannot
 * see the marker, and a visit once stored is never taken back, so nothing is stored until it can.
 */
export function matomoStoresNothing(st: MatomoState): string | null {
  const f = st.facts;
  if (!st.connected || !f) return null;
  if (f.excludesMarker) return STRIPPED;
  if (f.marker.state === "unknown") return `Matomo did not answer the report Overvoid uses to find visits through its links (${f.marker.why}).`;
  if (f.engaged.state === "unknown") return `Matomo did not answer the report that says how long visits through Overvoid's links lasted (${f.engaged.why}).`;
  if (f.marker.visits === 0 && (f.sourceVisits ?? 0) > 0) return "Matomo recorded visits whose campaign source is overvoid, but none of their landing addresses kept ov_c, so it cannot tell which piece of work a visit came through.";
  if (!f.host) return "Matomo did not report the address of the website, so its visits cannot be placed on one of Legiit's sites.";
  return null;
}

/** Why Matomo cannot say which visits came through Overvoid's links, in words; null when it can (or is not connected). */
export function matomoCannotAttribute(st: MatomoState): string | null {
  if (!st.connected) return null;
  const f = st.facts;
  if (!f) return st.check?.said?.excludesMarker ? STRIPPED : "Matomo is connected but has not been read yet.";
  const nothing = matomoStoresNothing(st);
  if (nothing) return nothing;
  if (!f.markerSeen) return "Matomo has not yet recorded a visit through one of Overvoid's links, so it is not yet known whether it can see them.";
  return null;
}

export async function matomoGaps(c: pg.PoolClient): Promise<MatomoGap[]> {
  const st = await matomoState(c);
  if (!st.connected) return [];
  const { facts, check } = st;
  const said = check?.said ?? null;
  if (!facts && !said) return [];
  // The newer of the two speaks for what both can see; a fix confirmed by a fresh check is not reported again.
  const checkNewer = !!said && (!facts || check!.at > facts.readAt);
  const ecommerce = checkNewer ? said!.ecommerce : (facts?.ecommerce ?? said?.ecommerce ?? null);
  const goals = checkNewer && said!.goals !== null ? said!.goals : (facts?.goals ? facts.goals.length : (said?.goals ?? null));
  const excluded = checkNewer ? said!.excludesMarker : (facts?.excludesMarker ?? said?.excludesMarker ?? false);
  const segmentError = checkNewer
    ? said!.segmentError
    : facts
      ? facts.marker.state === "unknown" ? facts.marker.why : facts.engaged.state === "unknown" ? facts.engaged.why : null
      : (said?.segmentError ?? null);

  const gaps: MatomoGap[] = [];

  if (excluded) {
    gaps.push({
      code: "marker_excluded",
      title: "Matomo removes Overvoid's link marker from page addresses",
      why: `Matomo's excluded URL query parameters include ov_c, the part of a link that says which piece of Overvoid's work a visitor came through. Matomo drops it before it records the page, so visits through Overvoid's links cannot be told apart from Legiit's other traffic. Until this is fixed nothing from Matomo is counted, and the other tracking sources keep counting.`,
      instructions: [
        "In Matomo, open Administration, then Websites, then Manage, and edit the Legiit website. Take ov_c (or the pattern that matches it) out of its Excluded Parameters list and save.",
        "As a super user, open Administration, then Websites, then Settings, and take it out of the global list of query URL parameters to exclude as well. That list applies to every website.",
        "The change applies to visits from then on. Earlier visits stay recorded without the marker.",
        "Change nothing else. Nothing needs to change on Legiit's own pages.",
      ],
      verify: `${RECHECK} The check then says Overvoid's link marker can be read.`,
    });
  } else if (segmentError !== null) {
    gaps.push({
      code: "segments_not_processed",
      title: "Matomo does not answer the report Overvoid uses to find visits through its links",
      why: `Overvoid asks Matomo for the landing pages whose address contains ${MARKER} (a segment). Matomo did not process it on request and answered: "${segmentError}". Until it does, visits through Overvoid's links and the orders that followed them read as unknown, nothing from Matomo is counted, and the other tracking sources keep counting.`,
      instructions: [
        "Sign in to Matomo as a super user: only a super user chooses how a segment is processed.",
        `Open the segment list above any report and add a segment named "Overvoid links" with one condition: Entry Page URL contains ${MARKER}`,
        `Add a second segment named "Overvoid links, longer than 10 seconds" with two conditions that must both hold: Entry Page URL contains ${MARKER}, and Visit Duration (in seconds) is greater than 10.`,
        `For new and returning visitors, add a third named "Overvoid links, new visitors": Entry Page URL contains ${MARKER}, and Visit type is new.`,
        `On each one choose "Segmented reports are pre-processed (faster, requires cron)", keep it visible to all users, and save.`,
        "For reference, the three definitions Overvoid sends are: entryPageUrl=@ov_c%3D then entryPageUrl=@ov_c%3D;visitDuration>10 then entryPageUrl=@ov_c%3D;visitorType==new",
        "Matomo fills the segments when its scheduled archiving next runs.",
      ],
      verify: `${RECHECK} The check then says Overvoid's link marker can be read, and the next read brings in the visits.`,
    });
  }

  // Did the marker survive on the way into Matomo? Only a read can tell, and only where the marker report answered.
  if (facts && !excluded && segmentError === null && facts.marker.state === "ok" && !facts.markerSeen) {
    const window = facts.window;
    const elsewhere = window
      ? await one<{ n: number; sources: string[] | null }>(
          c,
          `select count(*)::int as n, array_agg(distinct e.source order by e.source) as sources from ov.visits v join ov.events_raw e on e.event_id = v.event_id
            where v.campaign_id is not null and v.filter_reason is null and e.source <> $1 and v.occurred_at >= $2::date and v.occurred_at < ($3::date + 2)`,
          [OP_VISITS, window[0], window[1]],
        )
      : null;
    const links = await one<{ n: number }>(c, `select count(*)::int as n from ov.actions a where ${TRACKED_LINK}`);
    const lost = (facts.sourceVisits ?? 0) > 0 || (elsewhere?.n ?? 0) > 0;
    const steps = [
      "Follow the link in one of Overvoid's published pieces in a private browser window (Activity lists each delivered piece), stay on the page for a few seconds, then close it.",
      "In Matomo, open the Entry pages report (under Behaviour) and search for ov_c. The address you opened should be listed with its ov_c= part. Matomo refreshes today's reports on a schedule, so it can take a while to appear.",
      "If the page is listed without ov_c=, look at the Matomo tracking code that is already on Legiit's pages: a call to setCustomUrl, or code that rewrites the address before trackPageView, must keep the ov_c parameter.",
      "Check that the landing page does not redirect to an address without its query string before the page loads.",
      "Check that ov_c is not in the Excluded Parameters list of the Legiit website (Administration, Websites, Manage) or in the global list (Administration, Websites, Settings).",
    ];
    if (lost && window) {
      const names: Record<string, string> = { tag: "Legiit's tracking tag", "ga4.sessions.read": "Google Analytics", "clicky.visitors.read": "Clicky" };
      const seen = (facts.sourceVisits ?? 0) > 0
        ? `Matomo itself recorded ${facts.sourceVisits} visit${facts.sourceVisits === 1 ? "" : "s"} whose campaign source is overvoid`
        : `${(elsewhere!.sources ?? []).map((x) => names[x] ?? x).join(" and ")} recorded ${elsewhere!.n} visit${elsewhere!.n === 1 ? "" : "s"} through Overvoid's links`;
      gaps.push({
        code: "marker_lost",
        title: "Visits through Overvoid's links reach Matomo without the link marker",
        why: `Between ${window[0]} and ${window[1]}, ${seen}, but Matomo recorded no landing address containing ${MARKER}. The marker is being dropped before Matomo records the page, so Matomo cannot say which piece of work brought a visit. Until it can, Matomo is not used as the counted source and the other tracking sources keep counting.`,
        instructions: steps,
        verify: "Overvoid's next read of Matomo finds a landing address with ov_c= and starts counting from Matomo. The Results screen then shows the visit under the piece that brought it.",
      });
    } else if ((links?.n ?? 0) > 0) {
      gaps.push({
        code: "marker_unverified",
        title: "Matomo has not yet recorded a visit through one of Overvoid's links",
        why: `${links!.n} published piece${links!.n === 1 ? " carries" : "s carry"} a tracked link, and Matomo's report of landing addresses containing ${MARKER} is still empty. Either nobody has followed a link yet, or the marker is dropped before Matomo records the page: the two cannot be told apart from here. Until one such visit is recorded, Matomo is not used as the counted source, so a visit another source attributes to a piece of work is never replaced by one Matomo cannot attribute.`,
        instructions: steps,
        verify: "Overvoid's next read of Matomo finds a landing address with ov_c= and starts counting from Matomo. No setting needs to be changed in Overvoid.",
      });
    }
  }

  if (ecommerce === false) {
    gaps.push({
      code: "ecommerce_off",
      title: "Orders and revenue are not tracked in Matomo",
      why: "Ecommerce is switched off for the Legiit website in Matomo, so Matomo records no orders and no revenue. Overvoid shows both as unknown, for the whole site and for its own work.",
      instructions: [
        "In Matomo, open Administration, then Websites, and edit the Legiit website (this needs Write permission).",
        "Scroll to the Ecommerce dropdown, choose Ecommerce enabled, choose the currency, and save.",
        "On the page a buyer sees after a completed order, report the order with the Matomo tracking code that is already on Legiit: for each item call _paq.push(['addEcommerceItem', productSKU, productName, productCategory, price, quantity]); then once call _paq.push(['trackEcommerceOrder', orderId, grandTotal, subTotal, tax, shipping, discount]);",
        "orderId and grandTotal are required. Send each order once, with Legiit's own order number, so a reloaded page does not count it twice.",
        "Report completed purchases only. Seller sign-ups and new service listings are never counted as results by Overvoid, whatever they are tracked as.",
      ],
      verify: `${RECHECK} The check then says "ecommerce on". After the next order, the Results screen shows orders and revenue from Matomo.`,
    });
    if (goals === 0) {
      gaps.push({
        code: "no_goals",
        title: "No goals are defined in Matomo",
        why: "With ecommerce off and no goal defined, Matomo records nothing that could be reported as a conversion. Conversions read as unknown.",
        instructions: [
          "Ecommerce tracking (above) is the complete answer for orders and revenue. If it cannot be done yet, a goal is a smaller step.",
          "In Matomo, open Goals, then Manage Goals, and add a new goal (this needs Write permission). Make it a goal that is reached when a buyer completes an order, for example when the order confirmation page is shown.",
          `Name it for what it is, for example "Order completed". Overvoid counts a goal as a result only when its name says it is a completed order or purchase.`,
          "Goals for sign-ups can be added too. Overvoid stores them and shows them as not counted: a sign-up does not say whether the person is a buyer.",
        ],
        verify: "Overvoid's next read of Matomo lists the goal, and the Results screen shows it under conversions.",
      });
    }
  }

  if (facts && !excluded && segmentError === null && facts.marker.state === "ok" && facts.newReturning.state === "unknown") {
    gaps.push({
      code: "new_returning_not_processed",
      title: "New and returning cannot be read for visits through Overvoid's links",
      why: `Matomo did not process the report that splits those visits into new and returning visitors and answered: "${facts.newReturning.why}". The visits are counted; whether each visitor was new reads as unknown.`,
      instructions: [
        "Sign in to Matomo as a super user.",
        `Add a segment named "Overvoid links, new visitors" with two conditions that must both hold: Entry Page URL contains ${MARKER}, and Visit type is new.`,
        `Choose "Segmented reports are pre-processed (faster, requires cron)", keep it visible to all users, and save. Its definition is: entryPageUrl=@ov_c%3D;visitorType==new`,
      ],
      verify: "After Matomo's next scheduled archiving, Overvoid's next read reports new and returning for those visits.",
    });
  }
  return gaps;
}
