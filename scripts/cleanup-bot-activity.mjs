/**
 * Option B: remove bot-like analytics; keep signed-in users + human anonymous visitors.
 * Usage: node --import dotenv/config scripts/cleanup-bot-activity.mjs [--dry-run]
 */
import 'dotenv/config';
import pg from 'pg';

const dryRun = process.argv.includes('--dry-run');

/** Same spirit as src/lib/server/request-context.ts BOT_UA_RE */
const BOT_UA_SQL = String.raw`bot|crawler|spider|crawling|slurp|wget|curl|python-requests|python-urllib|httpclient|httpx|aiohttp|libwww|scrapy|headless|phantomjs|selenium|puppeteer|playwright|chatgpt|gptbot|claudebot|anthropic|bytespider|petalbot|yandexbot|baiduspider|duckduckbot|bingpreview|facebookexternalhit|facebot|twitterbot|linkedinbot|embedly|quora link preview|showyoubot|outbrain|pinterest\/|redditbot|applebot|semrush|ahrefs|mj12bot|dotbot|rogerbot|screaming frog|ia_archiver|archive\.org_bot|wayback|pingdom|uptimerobot|statuscake|newrelic|datadog|siteauditbot|zoominfobot|dataforseo|serpstat|seokicks|sogou|exabot|lighthouse|pagespeed|gtmetrix`;

const connectionString =
	process.env.DIRECT_URL ||
	process.env.DATABASE_URL ||
	process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;

if (!connectionString) {
	console.error('No DATABASE_URL / DIRECT_URL found');
	process.exit(1);
}

const client = new pg.Client({
	connectionString,
	connectionTimeoutMillis: 30000,
	ssl: { rejectUnauthorized: false }
});

async function q(label, sql, params = []) {
	const started = Date.now();
	const res = await client.query(sql, params);
	console.log(`[${label}] ${res.rowCount ?? res.rows?.length ?? 0} rows (${Date.now() - started}ms)`);
	if (res.rows?.length && res.rows.length <= 30) console.table(res.rows);
	return res;
}

async function deleteInBatches(label, sql, params = [], batchHint = 25000) {
	let total = 0;
	for (;;) {
		const started = Date.now();
		const res = await client.query(sql, params);
		const n = res.rowCount ?? 0;
		total += n;
		console.log(`[${label}] batch ${n} (total ${total}, ${Date.now() - started}ms)`);
		if (n < batchHint) break;
	}
	return total;
}

try {
	await client.connect();
	await client.query('SET statement_timeout = 0');
	await client.query('SET lock_timeout = 0');
	console.log(dryRun ? '=== DRY RUN ===' : '=== LIVE CLEANUP (Option B) ===');

	await q(
		'db size',
		`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`
	);

	await q(
		'table sizes',
		`
		SELECT c.relname AS table_name,
		       pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public' AND c.relkind = 'r'
		ORDER BY pg_total_relation_size(c.oid) DESC
		`
	);

	await q(
		'bot vs human search_logs',
		`
		SELECT
		  COUNT(*) FILTER (
		    WHERE user_agent IS NULL
		       OR btrim(user_agent) = ''
		       OR user_agent ~* $1
		  ) AS bot_like,
		  COUNT(*) FILTER (
		    WHERE user_agent IS NOT NULL
		      AND btrim(user_agent) <> ''
		      AND user_agent !~* $1
		  ) AS human_like,
		  COUNT(*) AS total
		FROM search_logs
		`,
		[BOT_UA_SQL]
	);

	if (dryRun) {
		console.log('Dry run complete — re-run without --dry-run to apply deletes.');
		process.exit(0);
	}

	// Persistent work table for this session
	await client.query('DROP TABLE IF EXISTS tmp_bot_visitors');
	await q(
		'build bot visitor set',
		`
		CREATE UNLOGGED TABLE tmp_bot_visitors AS
		SELECT DISTINCT sl.visitor_id AS id
		FROM search_logs sl
		JOIN visitors v ON v.id = sl.visitor_id
		WHERE v.user_id IS NULL
		  AND sl.visitor_id IS NOT NULL
		  AND (
		    sl.user_agent IS NULL
		    OR btrim(sl.user_agent) = ''
		    OR sl.user_agent ~* $1
		  )
		`,
		[BOT_UA_SQL]
	);
	await client.query('CREATE INDEX ON tmp_bot_visitors (id)');
	await q('bot visitors count', `SELECT COUNT(*)::bigint AS n FROM tmp_bot_visitors`);

	const pageViewsDeleted = await deleteInBatches(
		'delete page_views for bot visitors',
		`
		DELETE FROM page_views
		WHERE ctid IN (
		  SELECT pv.ctid
		  FROM page_views pv
		  WHERE pv.visitor_id IN (SELECT id FROM tmp_bot_visitors)
		  LIMIT 25000
		)
		`,
		[],
		25000
	);

	const searchLogsDeleted = await deleteInBatches(
		'delete bot search_logs',
		`
		DELETE FROM search_logs
		WHERE ctid IN (
		  SELECT sl.ctid
		  FROM search_logs sl
		  WHERE sl.user_agent IS NULL
		     OR btrim(sl.user_agent) = ''
		     OR sl.user_agent ~* $1
		  LIMIT 25000
		)
		`,
		[BOT_UA_SQL],
		25000
	);

	const savedDeleted = await q(
		'delete saved_searches for bot visitors',
		`
		DELETE FROM saved_searches
		WHERE visitor_id IN (SELECT id FROM tmp_bot_visitors)
		  AND user_id IS NULL
		`
	);

	const visitorsDeleted = await deleteInBatches(
		'delete orphan bot visitors',
		`
		DELETE FROM visitors
		WHERE ctid IN (
		  SELECT v.ctid
		  FROM visitors v
		  WHERE v.id IN (SELECT id FROM tmp_bot_visitors)
		    AND v.user_id IS NULL
		    AND NOT EXISTS (SELECT 1 FROM page_views pv WHERE pv.visitor_id = v.id)
		    AND NOT EXISTS (SELECT 1 FROM search_logs sl WHERE sl.visitor_id = v.id)
		    AND NOT EXISTS (SELECT 1 FROM saved_searches ss WHERE ss.visitor_id = v.id)
		  LIMIT 25000
		)
		`,
		[],
		25000
	);

	await client.query('DROP TABLE IF EXISTS tmp_bot_visitors');

	console.log('Deletes finished:', {
		page_views_deleted: pageViewsDeleted,
		search_logs_deleted: searchLogsDeleted,
		saved_searches_deleted: savedDeleted.rowCount,
		visitors_deleted: visitorsDeleted
	});

	console.log('VACUUM ANALYZE...');
	await client.query('VACUUM (ANALYZE) page_views');
	await client.query('VACUUM (ANALYZE) search_logs');
	await client.query('VACUUM (ANALYZE) visitors');
	await client.query('VACUUM (ANALYZE) saved_searches');

	await q(
		'db size after VACUUM',
		`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`
	);

	console.log('Attempting VACUUM FULL on analytics tables (may take a while)...');
	try {
		await client.query('VACUUM FULL page_views');
		console.log('VACUUM FULL page_views done');
		await client.query('VACUUM FULL search_logs');
		console.log('VACUUM FULL search_logs done');
		await client.query('VACUUM FULL visitors');
		console.log('VACUUM FULL visitors done');
	} catch (e) {
		console.warn('VACUUM FULL skipped/failed:', e.message);
	}

	await q(
		'db size after VACUUM FULL',
		`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`
	);

	await q(
		'table sizes after',
		`
		SELECT c.relname AS table_name,
		       pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size
		FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'public' AND c.relkind = 'r'
		ORDER BY pg_total_relation_size(c.oid) DESC
		`
	);

	await q(
		'row counts after',
		`
		SELECT 'page_views' AS t, COUNT(*)::bigint AS n FROM page_views
		UNION ALL SELECT 'search_logs', COUNT(*)::bigint FROM search_logs
		UNION ALL SELECT 'visitors', COUNT(*)::bigint FROM visitors
		UNION ALL SELECT 'visitors_linked', COUNT(*)::bigint FROM visitors WHERE user_id IS NOT NULL
		`
	);

	console.log('Done.');
} catch (err) {
	console.error('FAILED:', err.message);
	process.exit(1);
} finally {
	await client.end().catch(() => {});
}
