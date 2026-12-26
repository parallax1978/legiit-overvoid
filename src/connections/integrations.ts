/**
 * Every integration Overvoid supports, as the Integrations Center shows it: what it is for, what it needs, where
 * each value comes from, and what the provider charges or restricts. The setup steps were read in each provider's own
 * documentation on 2026-12-23; a step that could not be confirmed there says so. Statuses are never written here:
 * they come from the live state (src/web/dashboard/integrations.ts).
 *
 * Tests hold this list to the connection catalog, the adapters and the managed settings: a sign-in, key, setting or
 * adapter without a card fails.
 */
import type { SignInId } from "./catalog";

export const GROUPS = [
  { id: "social", title: "Social media", what: "Publish posts, listen for buyers and answer people who write to you." },
  { id: "email", title: "Email marketing", what: "Newsletters and return campaigns to people who agreed to receive email." },
  { id: "outreach", title: "Outreach", what: "Individual emails to sites, podcasts and partners." },
  { id: "analytics", title: "Analytics and tracking", what: "See which work brings visitors to Legiit." },
  { id: "search", title: "Search engines", what: "What people search for, and how Legiit's pages do in results." },
  { id: "advertising", title: "Advertising", what: "Read results and prepare campaigns. Every campaign still needs your approval of the exact spend." },
  { id: "ai", title: "AI providers and models", what: "The models that write, check and decide, and the answer engines Overvoid watches." },
  { id: "legiit", title: "Legiit websites and internal services", what: "Legiit's own blog, catalog, on-site messages and marketing pages." },
  { id: "alerts", title: "Notifications and alerts", what: "Where Overvoid tells you that something stopped." },
  { id: "other", title: "Other sources", what: "Public sources that need no account." },
] as const;
export type GroupId = (typeof GROUPS)[number]["id"];

export interface SetupStep {
  id: string;
  title: string;
  /** Short instructions in order; `**bold**` marks words that appear on the provider's screen. */
  body: string[];
  links?: Array<{ label: string; url: string }>;
  /** Non-secret values to copy into the provider's page. */
  copy?: Array<"callback" | "origin" | "data_deletion" | "deauthorize">;
  /** Show the exact permissions this card's sign-in asks for, as a copyable list (from the connection catalog). */
  scopes?: true;
  /** This step is a form in Overvoid. */
  form?: "app" | "key" | "settings" | "app_key";
  /** The provider's refusal that reopens this step, whatever was ticked: the failure class its checks report. */
  reopenedBy?: "credits_exhausted";
}

export interface Integration {
  id: string;
  title: string;
  group: GroupId;
  /** Adapter ids whose operations this integration carries; [] for the ones that run no operation themselves. */
  adapters: string[];
  /** One sentence: what connecting it lets Overvoid do. */
  enables: string;
  /** The first-party app and sign-in, with the products this card asks for. */
  signIn?: SignInId;
  products?: string[];
  /** The provider in API_KEY_PROVIDERS. */
  keyProvider?: string;
  keyLabels?: { secret: string; account: string; accountHelp: string; accountPlaceholder?: string; secretHelp: string };
  /** Managed settings of its own (not the OAuth app). `required` ones hold the status back. */
  settings?: Array<{ name: string; required: boolean }>;
  /** Application keys: what each adds. */
  appKeys?: Array<{ key: string; label: string; required: boolean; why: string }>;
  steps: SetupStep[];
  charges: string;
  restrictions: string[];
  /** The provider must approve the app or account before some or all of it works. */
  approval?: string;
  /** Legiit's developers must build or deploy something first. */
  developer?: string;
  /** Works without any setup. */
  builtIn?: string;
  /** No connection can be offered: the reason, in plain words. */
  unavailable?: string;
  /** Preselected as a sensible first choice for its capability. */
  suggested?: boolean;
  /** Other places on the dashboard that finish this integration. */
  alsoSee?: Array<{ label: string; href: string }>;
}

const appForm = (body: string[]): SetupStep => ({ id: "enter_app", title: "Enter the app details here", body, form: "app" });

// --- Google ------------------------------------------------------------------------------------------------------

const GOOGLE_API: Record<string, string[]> = {
  youtube: ["YouTube Data API v3", "YouTube Analytics API"],
  gsc: ["Google Search Console API"],
  ga4: ["Google Analytics Data API", "Google Analytics Admin API"],
  gmail: ["Gmail API"],
  googleads: ["Google Ads API"],
};

function googleSteps(product: string, extra: SetupStep[] = []): SetupStep[] {
  return [
    {
      id: "google_project", title: "Turn on the Google service",
      body: [
        "Sign in to Google Cloud with the Google account you use for Legiit, and create a project named Overvoid if you do not have one.",
        `Search for ${GOOGLE_API[product]!.map((a) => `**${a}**`).join(" and ")}, open each one and press **Enable**.`,
      ],
      links: [{ label: "Open the Google API Library", url: "https://console.cloud.google.com/apis/library" }],
    },
    {
      id: "google_consent", title: "Choose who can sign in",
      body: [
        "Open Google Auth Platform and press **Get started**. The app name can be Legiit Overvoid.",
        "Easiest: choose **Personal** mode if you will always connect with this same Google account. It never expires and shows no warning, but it cannot be changed later.",
        "Otherwise choose **External** under **Audience**, then press **Publish app**. If you leave it in Testing, Google disconnects Overvoid every 7 days. Google shows a warning that the app is not verified; that is expected for your own app.",
      ],
      links: [{ label: "Open Google Auth Platform", url: "https://console.developers.google.com/auth/overview" }, { label: "About Personal mode", url: "https://console.cloud.google.com/auth/overview/personal" }],
    },
    {
      id: "google_scopes", title: "Allow the permissions",
      body: ["Under **Data access**, press **Add or remove scopes**, paste the list below, then press **Update** and save."],
      scopes: true, links: [{ label: "Open Data access", url: "https://console.developers.google.com/auth/scopes" }],
    },
    {
      id: "google_client", title: "Create the client",
      body: [
        "Under **Clients**, press **Create client** and choose **Web application**.",
        "Under **Authorized redirect URIs**, add the callback address below exactly as it is, then press **Create**.",
        "Copy the client ID and the client secret. Google shows the secret only once.",
      ],
      copy: ["callback"], links: [{ label: "Open Clients", url: "https://console.developers.google.com/auth/clients" }],
    },
    appForm(["One Google app serves YouTube, Search Console, Analytics, Gmail and Google Ads, so you enter it once."]),
    ...extra,
  ];
}

const GOOGLE_LIMIT = "Google can take from five minutes to a few hours to accept a new callback address.";

// --- Meta --------------------------------------------------------------------------------------------------------

function metaSteps(): SetupStep[] {
  return [
    {
      id: "meta_app", title: "Create the Meta app",
      body: [
        "Sign in to Meta for Developers with the Facebook account that manages Legiit's Page, and press **Create app**.",
        "Pick the use case **Manage everything on your Page**, choose Legiit's business, and finish to reach the app's dashboard.",
      ],
      links: [{ label: "Create a Meta app", url: "https://developers.facebook.com/apps/creation/" }],
    },
    {
      id: "meta_callback", title: "Add the callback address",
      body: [
        "In the app, open the settings of **Facebook Login for Business** and add the address below to its list of allowed OAuth redirect addresses, then save.",
        "Meta moves this screen from time to time. If you do not see it, search the app's left menu for Facebook Login for Business.",
      ],
      copy: ["callback"], links: [{ label: "Open your Meta apps", url: "https://developers.facebook.com/apps/" }],
    },
    {
      id: "meta_config", title: "Create the login configuration",
      body: [
        "In **Facebook Login for Business**, open **Configurations** and press **Create configuration**.",
        "Give it a name, choose **System-user access token** so it does not expire, and choose the Page, Instagram account or ad account as assets.",
        "Select the permissions below. If one is not offered to your app, continue without it: Overvoid shows afterwards what is missing.",
        "Press **Create** and copy the configuration ID.",
      ],
      scopes: true,
    },
    appForm(["The App ID and App secret are in the app's basic settings. One Meta app serves Facebook, Instagram and Meta Ads."]),
  ];
}

// --- The list ----------------------------------------------------------------------------------------------------

export const INTEGRATIONS: Integration[] = [
  {
    id: "x", title: "X", group: "social", adapters: ["x"], signIn: "x", products: ["x"], suggested: true,
    enables: "Publish original posts, find people asking for help, and draft replies for you to approve.",
    appKeys: [{ key: "app:x", label: "Bearer token", required: true, why: "Lets Overvoid confirm that each post is really public. Without it a post stays marked as not verified." }],
    steps: [
      {
        id: "x_app", title: "Create the X app",
        body: [
          "Sign in to the X developer console with the account Legiit posts from, and press **Create App**. Describe it as Legiit's own marketing posts.",
          "Choose **Web App** or **Automated App** as the type, with read and write access.",
          "Add the callback address below exactly as it is.",
        ],
        copy: ["callback"], links: [{ label: "Open the X developer console", url: "https://console.x.com" }],
      },
      { id: "x_credits", title: "Add credit at X", body: ["X charges for each post and each read, from credit you buy in the same console. Without credit X refuses every request."], links: [{ label: "Open the X developer console", url: "https://console.x.com" }], reopenedBy: "credits_exhausted" },
      appForm(["Under **Keys and Tokens**, copy the OAuth 2.0 Client ID and Client Secret. X shows the secret only once."]),
      { id: "x_bearer", title: "Enter the Bearer token", body: ["In the same **Keys and Tokens** page, generate the **Bearer Token** and paste it here."], form: "app_key" },
    ],
    charges: "X bills by use: $0.015 for a post, $0.20 for a post with a link, $0.005 for each post read and $0.001 for each of your own posts read.",
    restrictions: ["X allows automated replies only to people who wrote to the account first.", "X asks automated accounts to carry the Automated label: in X, Settings, Your account, Automation."],
  },
  {
    id: "forum", title: "Legiit forum", group: "social", adapters: ["discourse"], keyProvider: "discourse", suggested: true,
    enables: "Start helpful topics and draft answers for you to approve, from an account you choose.",
    keyLabels: { secret: "Forum API key", account: "Posting username", accountHelp: "The forum account Overvoid posts from.", accountPlaceholder: "Enter username", secretHelp: "Use a key limited to the posting account." },
    settings: [{ name: "OV_HOST_DISCOURSE", required: false }],
    steps: [
      {
        id: "forum_key", title: "Create a key on the forum",
        body: [
          "Sign in to the forum as an administrator. Open **Admin**, **Advanced**, **API Keys** and press **Add API key**.",
          "For **User level** choose **Single User** and pick the account that should post.",
          "For **Scope** choose **Global**, or **Granular** with reading and creating topics and posts. Save, then copy the key: it is shown once.",
        ],
        links: [{ label: "Open the forum's API keys", url: "https://forum.legiit.com/admin/api/keys" }],
      },
      { id: "enter_key", title: "Connect securely", body: [], form: "key" },
    ],
    charges: "No charge.",
    restrictions: ["The forum switches off a key that is not used for 180 days."],
  },
  {
    id: "facebook", title: "Facebook and Instagram", group: "social", adapters: ["facebook", "instagram"], signIn: "meta", products: ["facebook", "instagram"], suggested: true,
    enables: "Publish to Legiit's Page and Instagram professional account, and draft answers to comments.",
    settings: [],
    steps: metaSteps(),
    charges: "No charge for posting.",
    restrictions: ["Until the Meta app is switched to Live, posts it makes are visible only to people with a role on the app. A post like that is never counted as delivered.", "Instagram captions cannot carry a clickable link."],
    approval: "Switching the app to Live can need Meta's business verification or App Review. Everyone who connects needs a role on the app until then.",
  },
  {
    id: "threads", title: "Threads", group: "social", adapters: ["threads"], signIn: "threads", products: ["threads"],
    enables: "Publish original Threads posts and draft replies for you to approve.",
    steps: [
      {
        id: "threads_app", title: "Create an app for Threads",
        body: ["Create a Meta app and pick the use case **Access the Threads API**.", "Under **Use cases**, **Customize**, press **Add** beside each permission below."],
        scopes: true,
        links: [{ label: "Create a Meta app", url: "https://developers.facebook.com/apps/creation/" }],
      },
      {
        id: "threads_callback", title: "Add the addresses Meta asks for",
        body: ["In the Threads use case, open **Settings**. Paste the callback address into **Valid OAuth redirect URIs**. Paste the dashboard address into the deauthorize and data deletion boxes, then save."],
        copy: ["callback", "origin"],
      },
      {
        id: "threads_tester", title: "Allow your Threads account",
        body: ["Under **App roles**, **Roles**, press **Add People**, choose **Threads Tester** and add Legiit's Threads account.", "In Threads, open Settings, Account, Website permissions and accept the invitation."],
        links: [{ label: "Open your Meta apps", url: "https://developers.facebook.com/apps/" }],
      },
      appForm(["Use the **Threads app ID** and **Threads app secret** from the use case's Settings. They are different from the main app's ID and secret."]),
    ],
    charges: "No charge.",
    restrictions: ["Threads access lasts 60 days. Overvoid renews it by itself while it is in use."],
  },
  {
    id: "linkedin", title: "LinkedIn", group: "social", adapters: ["linkedin"], signIn: "linkedin", products: ["linkedin"],
    enables: "Publish to Legiit's company page and draft answers to comments.",
    steps: [
      { id: "linkedin_app", title: "Create the LinkedIn app", body: ["Create an app and link it to Legiit's company page. An administrator of the page must confirm the link.", "Use a new app for this: LinkedIn grants the page product only to an app that has no other products."], links: [{ label: "Create a LinkedIn app", url: "https://www.linkedin.com/developers/apps/new" }] },
      { id: "linkedin_access", title: "Request page access", body: ["On the **Products** tab, request the **Community Management API** and fill in LinkedIn's form. LinkedIn reviews it, and asks for a screen recording for full access."], links: [{ label: "Open your LinkedIn apps", url: "https://www.linkedin.com/developers/apps" }] },
      { id: "linkedin_callback", title: "Add the callback address", body: ["On the **Auth** tab, add the address below under the redirect URLs."], copy: ["callback"] },
      appForm(["The Client ID and Client Secret are on the **Auth** tab."]),
    ],
    charges: "No charge for the API.",
    restrictions: ["A LinkedIn connection lasts 60 days. LinkedIn renews it automatically only for apps it has allowed to; otherwise Overvoid asks you to reconnect."],
    approval: "LinkedIn must approve the app for the Community Management API before Overvoid can post to a page.",
  },
  {
    id: "youtube", title: "YouTube", group: "social", adapters: ["youtube"], signIn: "google", products: ["youtube"],
    enables: "Upload original videos, study what holds viewers, and prepare better titles and thumbnails for your approval.",
    appKeys: [{ key: "app:youtube", label: "YouTube API key", required: true, why: "Lets Overvoid confirm that a video is public, and find videos on buyer topics without using your account." }],
    steps: googleSteps("youtube", [
      { id: "youtube_key", title: "Create and enter an API key", body: ["In **Credentials**, press **Create credentials**, **API key**. Press **Restrict key** and allow only YouTube Data API v3.", "Paste the key here."], links: [{ label: "Open Credentials", url: "https://console.cloud.google.com/apis/credentials" }], form: "app_key" },
    ]),
    charges: "No charge within YouTube's daily allowance.",
    restrictions: ["YouTube allows 100 uploads and 100 searches a day per project.", GOOGLE_LIMIT],
  },
  {
    id: "tiktok", title: "TikTok", group: "social", adapters: ["tiktok"], signIn: "tiktok", products: ["tiktok"],
    enables: "Read how the account's videos do.",
    steps: [
      { id: "tiktok_app", title: "Create the TikTok app", body: ["Register as a developer, open **Manage apps** and press **Connect an app**.", "Add the product **Login Kit**, and under it add the callback address below.", "Add the scopes shown below."], copy: ["callback"], scopes: true, links: [{ label: "Sign up at TikTok for Developers", url: "https://developers.tiktok.com/signup" }, { label: "Open Manage apps", url: "https://developers.tiktok.com/apps" }] },
      appForm(["Copy the **Client key** and **Client secret** from **Credentials**."]),
    ],
    charges: "No charge.",
    restrictions: ["TikTok does not allow this kind of app to publish automatically, so Overvoid does not post videos here."],
    approval: "TikTok reviews the app before other people can use it.",
  },
  {
    id: "pinterest", title: "Pinterest", group: "social", adapters: ["pinterest"], signIn: "pinterest", products: ["pinterest"],
    enables: "Read how your Pins do.",
    steps: [
      { id: "pinterest_app", title: "Create the Pinterest app", body: ["With a Pinterest business account, open your apps and press **Connect app**. Pinterest reviews the request and answers by email.", "Then press **Manage**, open **Configure**, and add the callback address below under **Redirect URIs**."], copy: ["callback"], links: [{ label: "Open Pinterest apps", url: "https://developers.pinterest.com/apps/" }] },
      appForm(["Copy the App ID and App secret key from **My apps**."]),
    ],
    charges: "No charge.",
    restrictions: ["Pinterest wants a person to choose each Pin, so Overvoid does not publish Pins by itself."],
    approval: "Pinterest must approve the app. With trial access, Pins made through it are visible only to you.",
  },
  {
    id: "bluesky", title: "Bluesky", group: "social", adapters: ["bluesky"], keyProvider: "bluesky",
    enables: "Publish original posts and draft replies, if Legiit ever has a Bluesky account.",
    keyLabels: { secret: "App password", account: "Handle", accountHelp: "The account's full name on Bluesky.", accountPlaceholder: "name.bsky.social", secretHelp: "An app password from Bluesky's settings, not the account's own password." },
    steps: [{ id: "enter_key", title: "Connect securely", body: ["In Bluesky, create an app password in the account's settings, then enter it here."], form: "key" }],
    charges: "No charge.", restrictions: ["Optional. Nothing in Overvoid depends on it."],
  },
  {
    id: "reddit", title: "Reddit", group: "social", adapters: ["reddit"], enables: "Read and answer discussions through Reddit's own interface.", steps: [],
    charges: "Not known.", restrictions: ["Public Reddit discussions can still be found through web search."],
    unavailable: "Reddit's current rules and sign-in instructions could not be confirmed, so Overvoid offers no connection. A developer has to confirm and add it.",
  },
  {
    id: "getresponse", title: "GetResponse", group: "email", adapters: ["getresponse"], keyProvider: "getresponse", suggested: true,
    enables: "Send newsletters and return campaigns to your lists, and stop emailing people who opt out.",
    keyLabels: { secret: "API key", account: "Name for this account", accountHelp: "Any name that helps you recognise it.", accountPlaceholder: "Legiit newsletter", secretHelp: "GetResponse shows a key once, and removes keys unused for 90 days." },
    settings: [{ name: "OV_HOST_GETRESPONSE", required: false }],
    steps: [
      { id: "getresponse_key", title: "Create a key in GetResponse", body: ["Open **Tools**, **Integrations and API**, **API** and press **Generate API key**. Name it Overvoid and copy it."], links: [{ label: "Open GetResponse API keys", url: "https://app.getresponse.com/api" }] },
      { id: "enter_key", title: "Connect securely", body: ["Only fill in the MAX domain if you are a GetResponse MAX customer: it is the domain alone, for example example.com."], form: "key" },
    ],
    charges: "Included in your GetResponse plan. Overvoid refuses an import that would move you to a more expensive plan.",
    restrictions: ["Only people who agreed to receive email are contacted."],
    alsoSee: [{ label: "Sender name and address", href: "/settings/brand" }],
  },
  {
    id: "activecampaign", title: "ActiveCampaign", group: "email", adapters: ["activecampaign"], keyProvider: "activecampaign",
    enables: "Send newsletters and return campaigns to your lists.",
    keyLabels: { secret: "API key", account: "Name for this account", accountHelp: "Any name that helps you recognise it.", accountPlaceholder: "Legiit newsletter", secretHelp: "The key beside the API URL on the Developer page." },
    settings: [{ name: "OV_HOST_ACTIVECAMPAIGN", required: true }],
    steps: [
      { id: "activecampaign_key", title: "Find the address and the key", body: ["In ActiveCampaign, open **Settings**, then **Developer**. The page shows your API URL and your key."], links: [{ label: "Sign in to ActiveCampaign", url: "https://www.activecampaign.com/login" }] },
      { id: "enter_settings", title: "Enter the API URL", body: [], form: "settings" },
      { id: "enter_key", title: "Connect securely", body: [], form: "key" },
    ],
    charges: "Included in your ActiveCampaign plan.", restrictions: ["Only people who agreed to receive email are contacted."],
  },
  {
    id: "gmail", title: "Gmail", group: "outreach", adapters: ["gmail"], signIn: "google", products: ["gmail"], suggested: true,
    enables: "Send individual outreach emails from a mailbox you choose, stop when someone answers, and draft the reply for you.",
    steps: googleSteps("gmail"),
    charges: "No charge.", restrictions: ["Gmail limits how many messages a mailbox may send in a day.", GOOGLE_LIMIT],
    approval: "Google treats reading a mailbox as sensitive. Your own account works in Personal mode or with the warning screen; letting others connect needs Google's review.",
    alsoSee: [{ label: "Sender name and address", href: "/settings/brand" }],
  },
  {
    id: "matomo", title: "Matomo", group: "analytics", adapters: ["matomo"], keyProvider: "matomo", suggested: true,
    enables: "Count visits to Legiit from the Matomo you already run, see which of Overvoid's work brought them, and read the goals and orders Matomo records.",
    keyLabels: { secret: "Auth token", account: "Site ID", accountHelp: "The number after idSite= in the address bar when Legiit's dashboard is open in Matomo.", accountPlaceholder: "1", secretHelp: "Matomo shows a token once. It is stored encrypted and only ever sent to analytics.legiit.com." },
    settings: [{ name: "OV_HOST_MATOMO", required: false }],
    steps: [
      {
        id: "matomo_user", title: "Pick a Matomo user who can only view Legiit",
        body: [
          "This uses the Matomo Legiit already has at analytics.legiit.com. Nothing new is installed: no second analytics account, no new website in Matomo and no new tracking code on Legiit.",
          "In Matomo, create or pick a user whose only permission is **View** on the Legiit website. A Matomo administrator manages users.",
          "A token can do whatever its user can do, so do not use a super user or an administrator for this.",
        ],
        links: [{ label: "Open Legiit's Matomo", url: "https://analytics.legiit.com" }],
      },
      {
        id: "matomo_token", title: "Create the token",
        body: [
          "Sign in to Matomo as that user. Open **Administration** (the gear), then **Personal**, **Security**, and under **Auth tokens** press **Create new token**.",
          "Name it Overvoid and leave **Only allow secure requests** ticked. Matomo shows the token once: copy it.",
        ],
      },
      {
        id: "matomo_site", title: "Find the site ID",
        body: [
          "Open Legiit's dashboard in Matomo and look at the address bar: the site ID is the number after **idSite=**.",
          "It is also listed under **Administration**, **Websites**, **Manage**.",
        ],
      },
      { id: "enter_settings", title: "Check the Matomo address", body: ["It is already set to https://analytics.legiit.com, Legiit's own Matomo. You can leave it as it is. No other address is accepted, so the token cannot be sent anywhere else."], form: "settings" },
      {
        id: "enter_key", title: "Connect securely",
        body: [
          "Overvoid checks the token at once: it reads Matomo's version, the site, its time zone and currency, whether ecommerce is on and which goals exist. It reads reports only and changes nothing in Matomo.",
          "This connection was built from Matomo's documentation and tested against a stand-in for Matomo, not against your installation. The check you run here is the first time it talks to your real Matomo, so read what it reports.",
        ],
        form: "key",
      },
    ],
    charges: "No charge. It is your own Matomo.",
    restrictions: [
      "Read only: Overvoid reads Matomo's reports and never changes Matomo or the website's tracking.",
      "Only totals are read. Overvoid never asks Matomo for individual visitors, IP addresses or visitor IDs.",
      "A visit is credited to Overvoid only when its landing address carries Overvoid's own link marker.",
      "Connecting starts nothing by itself: you then choose the site and what Overvoid may read.",
    ],
    alsoSee: [{ label: "What the numbers mean", href: "/results" }],
  },
  {
    id: "ga4", title: "Google Analytics", group: "analytics", adapters: ["ga4"], signIn: "google", products: ["ga4"], suggested: true,
    enables: "Count visits to Legiit, tell new visitors from returning ones, and see which work brought them.",
    steps: googleSteps("ga4"),
    charges: "No charge.", restrictions: ["The Google account you connect needs access to Legiit's Analytics property.", GOOGLE_LIMIT],
  },
  {
    id: "clicky", title: "Clicky", group: "analytics", adapters: ["clicky"], keyProvider: "clicky", suggested: true,
    enables: "Count visits to Legiit and see which work brought them. This is the quickest tracking to set up.",
    keyLabels: { secret: "Site key", account: "Site ID", accountHelp: "The number of the site in Clicky.", accountPlaceholder: "123456", secretHelp: "The sitekey, not the admin sitekey." },
    steps: [
      { id: "clicky_key", title: "Find the site ID and site key", body: ["In Clicky, open Legiit's site, then **Preferences**. The page lists the **site ID** and the **sitekey**."], links: [{ label: "Open Clicky preferences", url: "https://clicky.com/user/preferences/site" }] },
      { id: "enter_key", title: "Connect securely", body: [], form: "key" },
    ],
    charges: "Included in your Clicky plan. Clicky's own plan decides whether its API is available.", restrictions: [],
  },
  {
    id: "tag", title: "Legiit tracking tag", group: "analytics", adapters: [],
    enables: "Record visits that came from Overvoid's work directly, with each visitor's consent choice.",
    settings: [{ name: "OV_EVENT_ORIGINS", required: true }],
    steps: [
      { id: "enter_settings", title: "Say which websites may send visits", body: [], form: "settings" },
      { id: "tag_install", title: "Ask your developers to add the tag", body: ["The tag and its instructions are in the developer handoff, ticket for the event tag. It goes on Legiit's pages through Tag Manager and sends visits to the address below."], copy: ["origin"] },
    ],
    charges: "No charge.", restrictions: ["Visits are recorded only for people who allow measurement."],
    developer: "Legiit's developers add the tag to the website.",
    alsoSee: [{ label: "Developer requests", href: "/settings/developers" }],
  },
  {
    id: "links", title: "Short links", group: "analytics", adapters: [], builtIn: "Links and QR codes already work on the dashboard's own address.",
    enables: "Count clicks on links and QR codes, and use a Legiit address in them.",
    settings: [{ name: "OV_SHORT_LINK_BASE", required: false }],
    steps: [{ id: "enter_settings", title: "Use your own address", body: ["Optional. Your developers first point the address at Overvoid; then enter it here."], form: "settings" }],
    charges: "No charge.", restrictions: [],
  },
  {
    id: "gsc", title: "Google Search Console", group: "search", adapters: ["gsc"], signIn: "google", products: ["gsc"], suggested: true,
    enables: "See what people search for before reaching Legiit, and spot pages losing clicks.",
    steps: googleSteps("gsc"),
    charges: "No charge.", restrictions: ["The Google account you connect needs access to Legiit's property in Search Console.", GOOGLE_LIMIT],
  },
  {
    id: "bing", title: "Bing Webmaster Tools", group: "search", adapters: ["bing"], keyProvider: "bing",
    enables: "See which searches on Bing lead to Legiit.",
    keyLabels: { secret: "API key", account: "Website address", accountHelp: "Exactly as it is listed in Bing Webmaster Tools.", accountPlaceholder: "https://legiit.com/", secretHelp: "One key covers every site on your Bing account." },
    steps: [
      { id: "bing_key", title: "Create a key in Bing", body: ["Legiit must be a verified site in your account. Open **Settings**, **API Access**, **API Key** and press **Generate API Key**."], links: [{ label: "Open Bing Webmaster Tools", url: "https://www.bing.com/webmasters" }] },
      { id: "enter_key", title: "Connect securely", body: [], form: "key" },
    ],
    charges: "No charge.", restrictions: [],
  },
  {
    id: "googleads", title: "Google Ads", group: "advertising", adapters: ["googleads"], signIn: "google", products: ["googleads"],
    enables: "Read campaign results and prepare campaigns for your approval.",
    appKeys: [{ key: "app:googleads", label: "Developer token", required: false, why: "Not needed any more: Google stopped using developer tokens on September 9, 2026." }],
    steps: googleSteps("googleads", [
      { id: "googleads_access", title: "Check the project's access level", body: ["Google Ads gives access to the Google Cloud project itself. Open the page below and check that access is no longer **Test**. The first level is usually given automatically."], links: [{ label: "Open Google Ads API access", url: "https://console.cloud.google.com/google/ads-apis/overview" }] },
    ]),
    charges: "No charge for the connection. Ads cost only what you approve, campaign by campaign.", restrictions: [GOOGLE_LIMIT],
    approval: "Google raises the access level of the project in steps; the higher levels need brand verification.",
  },
  {
    id: "metaads", title: "Meta Ads", group: "advertising", adapters: ["metaads"], signIn: "meta", products: ["metaads"],
    enables: "Read results of Facebook and Instagram ads and prepare campaigns for your approval.",
    steps: metaSteps(),
    charges: "No charge for the connection. Ads cost only what you approve, campaign by campaign.", restrictions: [],
    approval: "Meta can ask for App Review before the app may manage ads.",
  },
  {
    id: "microsoftads", title: "Microsoft Advertising", group: "advertising", adapters: ["microsoftads"], signIn: "microsoft", products: ["microsoftads"],
    enables: "Read results of Bing and Microsoft ads.",
    appKeys: [{ key: "app:microsoftads", label: "Developer token", required: true, why: "Microsoft asks for it with every request." }],
    steps: [
      { id: "microsoft_app", title: "Register the app", body: ["Open App registrations with a work or school account and press **New registration**.", "Under supported accounts choose **Any Entra ID Tenant + Personal Microsoft accounts**.", "Add the callback address below as a **Web** redirect URI, then press **Register**."], copy: ["callback"], links: [{ label: "Open App registrations", url: "https://go.microsoft.com/fwlink/?linkid=2083908" }] },
      { id: "microsoft_secret", title: "Create a client secret", body: ["Open **Certificates & secrets**, press **New client secret**, and copy its **Value** before you leave the page."] },
      appForm(["The **Application (client) ID** is on the app's Overview page."]),
      { id: "microsoft_token", title: "Request and enter the developer token", body: ["Sign in as the ad account's Super Admin, press **Request Token**, and paste the token here."], links: [{ label: "Open the Microsoft Advertising developer page", url: "https://developers.ads.microsoft.com/Account" }], form: "app_key" },
    ],
    charges: "No charge for the connection.", restrictions: ["Reading only. Overvoid cannot launch Microsoft campaigns, because a total spending limit could not be confirmed there."],
  },
  {
    id: "linkedinads", title: "LinkedIn Ads", group: "advertising", adapters: ["linkedinads"], signIn: "linkedin", products: ["linkedinads"],
    enables: "Read results of LinkedIn ads.",
    steps: [
      { id: "linkedinads_app", title: "Create the LinkedIn app and request access", body: ["Create an app linked to Legiit's company page. On **Products**, request the **Advertising API**.", "On the **Auth** tab, add the callback address below."], copy: ["callback"], links: [{ label: "Create a LinkedIn app", url: "https://www.linkedin.com/developers/apps/new" }] },
      appForm(["The Client ID and Client Secret are on the **Auth** tab. Overvoid holds one LinkedIn app: use the one whose access LinkedIn approved."]),
    ],
    charges: "No charge for the connection.", restrictions: ["Reading only."], approval: "LinkedIn must approve the app for the Advertising API.",
  },
  {
    id: "xads", title: "X Ads", group: "advertising", adapters: ["xads"], signIn: "x", products: ["xads"],
    enables: "Read results of X ads.",
    steps: [
      { id: "xads_access", title: "Ask X for ads access", body: ["Set up the X app first (see X under Social media). Then submit X's Ads API access form for that app and wait for approval."], links: [{ label: "Open the X developer console", url: "https://console.x.com" }], copy: ["callback"] },
      appForm(["The same X app serves posts and ads."]),
    ],
    charges: "No charge for the connection.", restrictions: ["Reading only."], approval: "X must approve the app for the Ads API.",
  },
  {
    id: "pinterestads", title: "Pinterest Ads", group: "advertising", adapters: ["pinterestads"], signIn: "pinterest", products: ["pinterestads"],
    enables: "Read results of Pinterest ads.",
    steps: [
      { id: "pinterest_app", title: "Create the Pinterest app", body: ["With a Pinterest business account, open your apps and press **Connect app**. Pinterest reviews the request and answers by email.", "Then press **Manage**, open **Configure**, and add the callback address below under **Redirect URIs**."], copy: ["callback"], links: [{ label: "Open Pinterest apps", url: "https://developers.pinterest.com/apps/" }] },
      appForm(["Copy the App ID and App secret key from **My apps**."]),
    ],
    charges: "No charge for the connection.", restrictions: ["Reading only."], approval: "Pinterest must approve the app.",
  },
  {
    id: "tiktokads", title: "TikTok Ads", group: "advertising", adapters: ["tiktokads"], enables: "Read results of TikTok ads.", steps: [], charges: "Not known.", restrictions: [],
    unavailable: "TikTok's instructions for authorizing an ad account could not be confirmed, so Overvoid offers no connection. A developer has to confirm and add it.",
  },
  {
    id: "redditads", title: "Reddit Ads", group: "advertising", adapters: ["redditads"], enables: "Read results of Reddit ads.", steps: [], charges: "Not known.", restrictions: [],
    unavailable: "Reddit's instructions for authorizing an ad account could not be confirmed, so Overvoid offers no connection. A developer has to confirm and add it.",
  },
  {
    id: "gateway", title: "Vercel AI Gateway", group: "ai", adapters: [], enables: "Runs every model Overvoid uses to write, check and decide, and its web search.",
    builtIn: "The app signs in to AI Gateway by itself. No key is needed.",
    settings: [{ name: "AI_GATEWAY_API_KEY", required: false }, { name: "OV_CMO_MODEL", required: false }],
    steps: [], charges: "Each request is billed to your AI Gateway credit at the model's own price.", restrictions: [],
    alsoSee: [{ label: "AI providers and models", href: "/accounts/ai" }],
  },
  {
    id: "openai", title: "OpenAI answers", group: "ai", adapters: ["ai_answers"], appKeys: [{ key: "ai:openai", label: "OpenAI API key", required: true, why: "Asks ChatGPT's model what it says about Legiit and its services." }],
    enables: "See how OpenAI's models describe Legiit, and find the pages they cite.",
    steps: [
      { id: "openai_key", title: "Create a key at OpenAI", body: ["Open API keys and create a new secret key named Overvoid. It is shown once."], links: [{ label: "Open OpenAI API keys", url: "https://platform.openai.com/settings/organization/api-keys" }] },
      { id: "enter_app_key", title: "Enter the key", body: [], form: "app_key" },
      { id: "panel_model", title: "Choose the model to ask", body: ["Under AI providers and models, name an OpenAI model that can search the web. Until then no question is asked."], links: [{ label: "Choose the model", url: "/accounts/ai#panel" }] },
    ],
    charges: "OpenAI bills each question to your OpenAI account.", restrictions: ["Answers are observations through the API, not what every ChatGPT user sees."],
  },
  {
    id: "anthropic", title: "Anthropic answers", group: "ai", adapters: ["ai_answers"], appKeys: [{ key: "ai:anthropic", label: "Anthropic API key", required: true, why: "Asks Claude what it says about Legiit and its services." }],
    enables: "See how Claude describes Legiit, and find the pages it cites.",
    steps: [
      { id: "anthropic_key", title: "Create a key at Anthropic", body: ["Open API keys and press **Create key**. It is shown once."], links: [{ label: "Open Claude API keys", url: "https://platform.claude.com/keys/api-keys" }] },
      { id: "enter_app_key", title: "Enter the key", body: [], form: "app_key" },
      { id: "panel_model", title: "Choose the model to ask", body: ["Under AI providers and models, name a Claude model that can search the web. Until then no question is asked."], links: [{ label: "Choose the model", url: "/accounts/ai#panel" }] },
    ],
    charges: "Anthropic bills each question to your Anthropic account.", restrictions: ["Answers are observations through the API, not what every Claude user sees."],
  },
  {
    id: "perplexity", title: "Perplexity answers", group: "ai", adapters: ["ai_answers"], appKeys: [{ key: "ai:perplexity", label: "Perplexity API key", required: true, why: "Asks Perplexity what it says about Legiit and its services." }],
    enables: "See how Perplexity describes Legiit, and find the pages it cites.",
    steps: [
      { id: "perplexity_key", title: "Create a key at Perplexity", body: ["Open the API console, create a key named Overvoid and copy it."], links: [{ label: "Open the Perplexity console", url: "https://console.perplexity.ai" }] },
      { id: "enter_app_key", title: "Enter the key", body: [], form: "app_key" },
      { id: "panel_model", title: "Choose the model to ask", body: ["Under AI providers and models, name the Perplexity model to ask. Until then no question is asked."], links: [{ label: "Choose the model", url: "/accounts/ai#panel" }] },
    ],
    charges: "Perplexity bills each question to your Perplexity account.", restrictions: ["Answers are observations through the API."],
  },
  {
    id: "blog", title: "Legiit blog", group: "legiit", adapters: ["blog"], keyProvider: "blog",
    enables: "Publish new articles, and prepare updates to existing ones for your approval.",
    keyLabels: { secret: "Access token", account: "Name for this blog", accountHelp: "Any name that helps you recognise it.", accountPlaceholder: "Legiit blog", secretHelp: "Your developers create it with the interface." },
    settings: [{ name: "OV_HOST_BLOG", required: true }],
    steps: [
      { id: "blog_build", title: "Your developers build the interface", body: ["The blog has no publishing interface today. The developer handoff describes exactly what to build. Until then, articles are prepared as files you can download."], links: [{ label: "Open developer requests", url: "/settings/developers" }] },
      { id: "enter_settings", title: "Enter the address they give you", body: [], form: "settings" },
      { id: "enter_key", title: "Connect securely", body: [], form: "key" },
    ],
    charges: "No charge.", restrictions: ["Every change to a published article waits for your approval."],
    developer: "Legiit's developers build a publishing interface for the blog.",
  },
  {
    id: "catalog", title: "Legiit catalog", group: "legiit", adapters: ["catalog"], keyProvider: "catalog",
    enables: "Know which services are in stock, and recognise existing sellers so seller messages go only to them.",
    keyLabels: { secret: "Access token", account: "Name for this feed", accountHelp: "Any name that helps you recognise it.", accountPlaceholder: "Legiit catalog", secretHelp: "Your developers create it with the feed." },
    settings: [{ name: "OV_HOST_CATALOG", required: true }],
    steps: [
      { id: "catalog_build", title: "Your developers build the feed", body: ["There is no catalog feed today. The developer handoff describes it. Until then Overvoid reads Legiit's public pages."], links: [{ label: "Open developer requests", url: "/settings/developers" }] },
      { id: "enter_settings", title: "Enter the address they give you", body: [], form: "settings" },
      { id: "enter_key", title: "Connect securely", body: [], form: "key" },
    ],
    charges: "No charge.", restrictions: [], developer: "Legiit's developers build a read-only catalog feed.",
  },
  {
    id: "placements", title: "Push and on-site messages", group: "legiit", adapters: ["placements"], keyProvider: "placements",
    enables: "Show messages on Legiit and send push notifications to people who allowed them.",
    keyLabels: { secret: "Access token", account: "Name for this interface", accountHelp: "Any name that helps you recognise it.", accountPlaceholder: "Legiit messages", secretHelp: "Your developers create it with the interface." },
    settings: [{ name: "OV_HOST_PLACEMENTS", required: true }],
    steps: [
      { id: "placements_build", title: "Your developers build the interface", body: ["Legiit has no interface for this today. The developer handoff describes it."], links: [{ label: "Open developer requests", url: "/settings/developers" }] },
      { id: "enter_settings", title: "Enter the address they give you", body: [], form: "settings" },
      { id: "enter_key", title: "Connect securely", body: [], form: "key" },
    ],
    charges: "No charge.", restrictions: [], developer: "Legiit's developers build the push and on-site interface.",
  },
  {
    id: "site", title: "Marketing pages and tools", group: "legiit", adapters: ["site"], keyProvider: "site",
    enables: "Publish free tools and landing pages on a Legiit address of their own.",
    keyLabels: { secret: "Site key", account: "Name for this site", accountHelp: "Any name that helps you recognise it.", accountPlaceholder: "Legiit tools", secretHelp: "Overvoid creates this key for you." },
    settings: [{ name: "OV_SITE_ORIGIN", required: true }],
    steps: [
      { id: "site_dns", title: "Your developers prepare the address", body: ["They add one DNS record, for example tools.legiit.com, and attach that address to the Overvoid app where it is hosted. This is the one step here that cannot be done on this dashboard."], links: [{ label: "Open developer requests", url: "/settings/developers" }] },
      { id: "enter_settings", title: "Enter the address", body: [], form: "settings" },
      { id: "enter_key", title: "Create the key", body: ["The key protects the page interface. Overvoid can create it for you."], form: "key" },
    ],
    charges: "No charge.", restrictions: ["Changes to a page that is already public wait for your approval."],
    developer: "Legiit's developers add one DNS record and attach the address to the app.",
  },
  {
    id: "alerts", title: "Alerts", group: "alerts", adapters: [], suggested: true,
    enables: "Get one message when something stops, and one when it works again, even if the dashboard itself is down.",
    settings: [{ name: "OV_ALERT_URL", required: true }],
    steps: [
      {
        id: "alerts_webhook", title: "Create a webhook in Slack",
        body: [
          "Open Slack apps, press **Create New App** and choose your workspace.",
          "Open **Incoming Webhooks** and switch on **Activate Incoming Webhooks**.",
          "Press **Add New Webhook to Workspace**, choose the channel, press **Allow** and copy the webhook URL.",
          "Not on Slack? A Discord webhook, a Microsoft Teams workflow that receives a webhook, or any service that accepts an https message works too.",
        ],
        links: [{ label: "Open Slack apps", url: "https://api.slack.com/apps" }],
      },
      { id: "enter_settings", title: "Paste the address and send a test", body: ["Saving sends one test message, so you can see that it arrives."], form: "settings" },
    ],
    charges: "No charge.", restrictions: [],
  },
  { id: "web", title: "Web search and public pages", group: "other", adapters: ["web"], enables: "Finds people asking for help and pages worth contacting.", builtIn: "Works through AI Gateway. No account is needed.", steps: [], charges: "Searches are billed to your AI Gateway credit.", restrictions: ["Overvoid follows each website's rules for automated readers."] },
  { id: "feeds", title: "News and podcast feeds", group: "other", adapters: ["rss"], enables: "Follows public feeds for topics, events and shows.", builtIn: "Public feeds need no account.", steps: [], charges: "No charge.", restrictions: [], alsoSee: [{ label: "Lists you can edit", href: "/settings/lists" }] },
  { id: "legiitpages", title: "Legiit.com public pages", group: "other", adapters: ["legiit"], enables: "Checks that every link leads to a working page, and notices new categories and services.", builtIn: "Reads public pages only. No account is needed.", steps: [], charges: "No charge.", restrictions: [] },
];

export const integration = (id: string): Integration | undefined => INTEGRATIONS.find((i) => i.id === id);

/** The integration that carries a sign-in product, a pasted-key provider or an application key: where to send a person. */
export function integrationFor(x: { provider?: string; signIn?: string; appKey?: string; setting?: string }): Integration | undefined {
  return INTEGRATIONS.find((i) =>
    (x.provider && (i.adapters.includes(x.provider) || i.keyProvider === x.provider || i.products?.includes(x.provider))) ||
    (x.appKey && i.appKeys?.some((k) => k.key === x.appKey)) ||
    (x.setting && i.settings?.some((s) => s.name === x.setting)) ||
    (x.signIn && i.signIn === x.signIn));
}
