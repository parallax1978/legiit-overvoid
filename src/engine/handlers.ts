import { marketStudyHandler } from "./pipeline/market-study";
import { campaignIdeasHandler } from "./pipeline/campaign-ideas";
import type { Handler } from "./runner";
import { dispatchHandler } from "./dispatch";
import { reconcileHandler } from "./reconcile";
import { discoverHandler } from "./pipeline/discover";
import { selectHandler } from "./pipeline/select";
import { produceHandler } from "./pipeline/produce";
import { measureHandler } from "./pipeline/measure";
import { learnHandler } from "./pipeline/learn";
import { calibrateHandler, healthProbeHandler } from "./pipeline/calibrate";
import { inboundPollHandler } from "./pipeline/inbound";
import { calendarRollHandler, missedWindowScanHandler } from "./pipeline/calendar";
import { sequenceStepHandler } from "./pipeline/sequences";
import { visitsCollectHandler, visitOutageHandler } from "./pipeline/visits";
import { alertDeliverHandler, costCollectHandler, destinationCheckHandler } from "./pipeline/ops";
import { reportDailyHandler, reportWeeklyHandler } from "./pipeline/reports";
import { paidMonitorHandler, paidVersionHandler } from "./pipeline/paid";
import { sourcesSyncHandler } from "./pipeline/sources-sync";
import { tagVisitsHandler } from "./pipeline/tag-visits";
import { contactsImportHandler, contactsSyncHandler } from "./pipeline/contacts-sync";
import { mediaRenderHandler } from "../media/pipeline";
import { connectionWatch } from "../connections/watch";
import { factVerifyHandler } from "./pipeline/facts";
import { schedulerTuneHandler } from "./pipeline/scheduler-tune";
import { modelGateHandler } from "../gate/runner";
import { reviewControlOnHandler } from "./pipeline/review-controls";
import { retentionHandler } from "./pipeline/retention";
import { ruleRecheckHandler } from "./pipeline/rule-recheck";
import { evidenceRecheckHandler } from "./pipeline/evidence-recheck";
import { campaignPlanHandler, strategyHandler } from "./pipeline/strategy";
import { teamTasksHandler } from "./pipeline/team-tasks";
import { reworkHandler } from "./pipeline/rework";

/** Job class → handler. Every job class the engine or a schedule creates has exactly one handler here. */
export const coreHandlers: Record<string, Handler> = {
  dispatch: dispatchHandler,
  scheduler_tune: schedulerTuneHandler,
  model_gate: modelGateHandler,
  reconcile: reconcileHandler,
  discover: discoverHandler,
  select: selectHandler,
  produce: produceHandler,
  measure: measureHandler,
  learn: learnHandler,
  calibrate: calibrateHandler,
  health_probe: healthProbeHandler,
  inbound_poll: inboundPollHandler,
  calendar_roll: calendarRollHandler,
  missed_window_scan: missedWindowScanHandler,
  sequence_step: sequenceStepHandler,
  visits_collect: visitsCollectHandler,
  visit_outage: visitOutageHandler,
  destination_check: destinationCheckHandler,
  cost_collect: costCollectHandler,
  alert_deliver: alertDeliverHandler,
  report_daily: reportDailyHandler,
  report_weekly: reportWeeklyHandler,
  paid_monitor: paidMonitorHandler,
  paid_version: paidVersionHandler,
  sources_sync: sourcesSyncHandler,
  tag_visits: tagVisitsHandler,
  contacts_sync: contactsSyncHandler,
  contacts_import: contactsImportHandler,
  media_render: mediaRenderHandler,
  connection_watch: connectionWatch,
  fact_verify: factVerifyHandler,
  review_control_on: reviewControlOnHandler,
  retention: retentionHandler,
  rule_recheck: ruleRecheckHandler,
  evidence_recheck: evidenceRecheckHandler,
  strategy: strategyHandler,
  campaign_plan: campaignPlanHandler,
  market_study: marketStudyHandler,
  campaign_ideas: campaignIdeasHandler,
  team_tasks: teamTasksHandler,
  rework: reworkHandler,
};

/** Every schedule installed by bootstrap has a handler (checked by tests). */
export const SCHEDULED_CLASSES_HANDLED = (classes: readonly string[]): string[] => classes.filter((c) => !coreHandlers[c]);
