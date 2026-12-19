export { activecampaignAdapter, ACTIVECAMPAIGN_OPERATIONS, SOURCES as ACTIVECAMPAIGN_SOURCES } from "./adapter";
/**
 * hostKey -> production base URL (documented). Tests use https://<hostKey>.emulator.local.
 * The ActiveCampaign base URL is specific to each account: use the API URL shown in the account's Settings,
 * "Developer" tab (for example https://<account>.api-us1.com; the reference warns that api-us1.com is not guaranteed
 * for every account). The adapter appends /api/3.
 */
export const HOSTS: Record<string, string> = { activecampaign: "https://{youraccountname}.api-us1.com" };
