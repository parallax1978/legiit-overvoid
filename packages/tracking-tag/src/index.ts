/**
 * @overvoid/tracking-tag: the first-party event contract v1 and the browser tag that sends it.
 * The app imports the contract types; Legiit's site loads release/overvoid-tag.min.js (see README.md).
 */
export * from "./contract";
export { installTag, readConsent, campaignOf, cleanPageUrl, cleanReferrer, isInternalHost, TAG_VERSION, type TagConfig, type TagWindow, type OvervoidTagApi } from "./tag";
