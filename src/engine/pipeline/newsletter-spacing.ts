/**
 * Where an account's newsletter spacing is recorded (OD-20). The whole list ("all") is that account's own list, so its
 * spacing is the account's own record (`account:<id>`), never a record shared by every account that sends to a list
 * of its own. A named segment is an audience of one account (audience ids are unique), so its own record comes first,
 * then the account's. The same scopes are read when work is selected, produced and learned from.
 */
export function spacingScopes(accountId: string, segment: string | null | undefined): string[] {
  const seg = segment ?? "all";
  return seg === "all" ? [`account:${accountId}`] : [`segment:${seg}`, `account:${accountId}`];
}

/** The scope a spacing for this account and segment is written at. */
export function spacingScope(accountId: string, segment: string | null | undefined): string {
  return spacingScopes(accountId, segment)[0]!;
}
