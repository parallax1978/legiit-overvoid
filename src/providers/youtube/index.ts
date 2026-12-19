export { youtubeAdapter, YOUTUBE_OPERATIONS, SOURCES as YOUTUBE_SOURCES, SCOPES as YOUTUBE_SCOPES, NOT_AVAILABLE as YOUTUBE_NOT_AVAILABLE, youtubeStateHash, snippetState } from "./adapter";
/**
 * hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local.
 * - youtube: the v3 method reference pages name https://youtube.googleapis.com for /youtube/v3/... and for media
 *   uploads under /upload/youtube/v3/... (the resumable-upload guide shows the same paths on www.googleapis.com).
 * - youtubeAnalytics: reports.query is GET https://youtubeanalytics.googleapis.com/v2/reports.
 */
export const HOSTS: Record<string, string> = {
  youtube: "https://youtube.googleapis.com",
  youtubeAnalytics: "https://youtubeanalytics.googleapis.com",
};
