/**
 * Removes anything that looks like a credential before a message is stored, shown or logged: provider failure
 * messages, job errors and structured log lines. A token in an error never reaches the database, the dashboard or the
 * host's logs.
 */
export function redact(s: string): string {
  return s
    .replace(/(bearer|token|key|secret|password|authorization)(["'\s:=]+)[A-Za-z0-9._\-~+/]{8,}=*/gi, "$1$2[redacted]")
    .replace(/\b(ya29\.|EAA|xox[abp]-|sk-|AKIA)[A-Za-z0-9._-]{6,}/g, "[redacted]");
}
