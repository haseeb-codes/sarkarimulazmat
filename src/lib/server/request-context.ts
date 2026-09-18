import { UAParser } from 'ua-parser-js';

const MAX_UA_LENGTH = 512;

/** Common crawlers, scrapers, monitors, and headless clients — used to skip analytics DB writes. */
const BOT_UA_RE =
	/bot|crawler|spider|crawling|slurp|wget|curl|python-requests|python-urllib|httpclient|httpx|aiohttp|libwww|scrapy|headless|phantomjs|selenium|puppeteer|playwright|chatgpt|gptbot|claudebot|anthropic|bytespider|petalbot|yandexbot|baiduspider|duckduckbot|bingpreview|facebookexternalhit|facebot|twitterbot|linkedinbot|embedly|quora link preview|showyoubot|outbrain|pinterest\/|redditbot|applebot|semrush|ahrefs|mj12bot|dotbot|rogerbot|screaming frog|ia_archiver|archive\.org_bot|wayback|pingdom|uptimerobot|statuscake|newrelic|datadog|siteauditbot|zoominfobot|dataforseo|serpstat|seokicks|sogou|exabot|lighthouse|pagespeed|gtmetrix/i;

const SKIP_ANALYTICS_PATH_RE =
	/^\/(api\/|admin(?:\/|$)|health(?:\/|$)|sitemap\.xml$|robots\.txt$|_app\/|favicon\.ico$)/i;

export type ClientDeviceInfo = {
	userAgent?: string;
	browser?: string;
	browserVersion?: string;
	os?: string;
	deviceType?: string;
};

export function parseClientDevice(userAgent: string | null | undefined): ClientDeviceInfo {
	if (!userAgent) return {};

	const parsed = new UAParser(userAgent).getResult();

	return {
		userAgent: userAgent.slice(0, MAX_UA_LENGTH),
		browser: parsed.browser.name ?? undefined,
		browserVersion: parsed.browser.version ?? undefined,
		os: parsed.os.name ?? undefined,
		deviceType: parsed.device.type ?? 'desktop'
	};
}

/** True for empty/missing UA or known automated clients. */
export function isLikelyBot(userAgent: string | null | undefined): boolean {
	if (!userAgent || !userAgent.trim()) return true;
	return BOT_UA_RE.test(userAgent);
}

/**
 * Skip visitor cookies + pageView/visitor DB writes for bots, admin, and non-page paths.
 * Still allow real browsers through for SEO-indexable HTML.
 */
export function shouldSkipVisitorTracking(
	pathname: string,
	userAgent: string | null | undefined
): boolean {
	if (SKIP_ANALYTICS_PATH_RE.test(pathname)) return true;
	return isLikelyBot(userAgent);
}

export type JobQueryTracking = ClientDeviceInfo & {
	visitorId?: string;
	userId?: string;
	ipAddress?: string;
	path: string;
	/** When set, overrides default filtersAreActive() check for logging. */
	log?: boolean;
};

export function jobQueryTrackingFromLocals(
	locals: App.Locals,
	path: string
): JobQueryTracking {
	return {
		visitorId: locals.visitorId,
		userId: locals.userId,
		ipAddress: locals.clientIp,
		path,
		userAgent: locals.userAgent,
		browser: locals.browser,
		browserVersion: locals.browserVersion,
		os: locals.os,
		deviceType: locals.deviceType
	};
}
