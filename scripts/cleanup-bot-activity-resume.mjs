/**
 * Option B resume: override Supabase read-only, finish bot deletes, vacuum.
 * https://supabase.com/docs/guides/platform/database-size
 */
import 'dotenv/config';
import pg from 'pg';

const BOT_UA_SQL = String.raw`bot|crawler|spider|crawling|slurp|wget|curl|python-requests|python-urllib|httpclient|httpx|aiohttp|libwww|scrapy|headless|phantomjs|selenium|puppeteer|playwright|chatgpt|gptbot|claudebot|anthropic|bytespider|petalbot|yandexbot|baiduspider|duckduckbot|bingpreview|facebookexternalhit|facebot|twitterbot|linkedinbot|embedly|quora link preview|showyoubot|outbrain|pinterest\/|redditbot|applebot|semrush|ahrefs|mj12bot|dotbot|rogerbot|screaming frog|ia_archiver|archive\.org_bot|wayback|pingdom|uptimerobot|statuscake|newrelic|datadog|siteauditbot|zoominfobot|dataforseo|serpstat|seokicks|sogou|exabot|lighthouse|pagespeed|gtmetrix`;

const BATCH = 10000;

const connectionString =
	process.env.DIRECT_URL ||
	process.env.DATABASE_URL ||
	process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;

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

async function enableWrites() {
	// Supabase recovery procedure for over-quota read-only mode
	await client.query(`SET session characteristics AS TRANSACTION READ WRITE`);
	await client.query(`SET default_transaction_read_only = 'off'`);
	const r = await client.query(`SHOW transaction_read_only`);
	console.log('transaction_read_only =', r.rows[0].transaction_read_only);
}

async function deleteBatches(label, sql, params = []) {
	let total = 0;
	for (let i = 0; i < 500; i++) {
		await enableWrites();
		const started = Date.now();
		let res;
		try {
			res = await client.query(sql, params);
		} catch (e) {
			console.error(`[${label}] STOPPED:`, e.message);
			return total;
		}
		const n = res.rowCount ?? 0;
		total += n;
		console.log(`[${label}] batch ${n} (total ${total}, ${Date.now() - started}ms)`);
		if (n < BATCH) break;
		if (total > 0 && total % (BATCH * 5) === 0) {
			try {
				await client.query('VACUUM page_views');
				await client.query('VACUUM search_logs');
				await q('size mid', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);
			} catch (e) {
				console.warn('mid vacuum warn:', e.message);
			}
		}
	}
	return total;
}

try {
	await client.connect();
	await client.query('SET statement_timeout = 0');
	await enableWrites();

	await q('db size', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);

	await enableWrites();
	await client.query('DROP TABLE IF EXISTS tmp_bot_visitors');
	console.log('Dropped tmp_bot_visitors');

	await enableWrites();
	await q(
		'rebuild bot visitors',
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
	await enableWrites();
	await client.query('CREATE INDEX ON tmp_bot_visitors (id)');
	await q('bot visitors', `SELECT COUNT(*)::bigint AS n FROM tmp_bot_visitors`);

	const pv = await deleteBatches(
		'page_views',
		`
		DELETE FROM page_views
		WHERE ctid IN (
		  SELECT pv.ctid FROM page_views pv
		  WHERE pv.visitor_id IN (SELECT id FROM tmp_bot_visitors)
		  LIMIT ${BATCH}
		)
		`
	);

	await enableWrites();
	await client.query('VACUUM (ANALYZE) page_views');

	const sl = await deleteBatches(
		'search_logs',
		`
		DELETE FROM search_logs
		WHERE ctid IN (
		  SELECT sl.ctid FROM search_logs sl
		  WHERE sl.user_agent IS NULL
		     OR btrim(sl.user_agent) = ''
		     OR sl.user_agent ~* $1
		  LIMIT ${BATCH}
		)
		`,
		[BOT_UA_SQL]
	);

	await enableWrites();
	await client.query('VACUUM (ANALYZE) search_logs');

	await enableWrites();
	await q(
		'saved_searches',
		`DELETE FROM saved_searches WHERE visitor_id IN (SELECT id FROM tmp_bot_visitors) AND user_id IS NULL`
	);

	const vis = await deleteBatches(
		'visitors',
		`
		DELETE FROM visitors
		WHERE ctid IN (
		  SELECT v.ctid FROM visitors v
		  WHERE v.id IN (SELECT id FROM tmp_bot_visitors)
		    AND v.user_id IS NULL
		    AND NOT EXISTS (SELECT 1 FROM page_views pv WHERE pv.visitor_id = v.id)
		    AND NOT EXISTS (SELECT 1 FROM search_logs sl WHERE sl.visitor_id = v.id)
		    AND NOT EXISTS (SELECT 1 FROM saved_searches ss WHERE ss.visitor_id = v.id)
		  LIMIT ${BATCH}
		)
		`
	);

	await enableWrites();
	await client.query('DROP TABLE IF EXISTS tmp_bot_visitors');
	await client.query('VACUUM (ANALYZE) visitors');

	console.log('Delete totals:', { page_views: pv, search_logs: sl, visitors: vis });

	console.log('VACUUM FULL (reclaim disk for quota)...');
	for (const t of ['page_views', 'search_logs', 'visitors']) {
		try {
			await enableWrites();
			await client.query(`VACUUM FULL ${t}`);
			console.log(`VACUUM FULL ${t} ok`);
			await q('size', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);
		} catch (e) {
			console.warn(`VACUUM FULL ${t}:`, e.message);
		}
	}

	await enableWrites();
	await client.query(`SET default_transaction_read_only = 'off'`);

	await q('final size', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);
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
		'row counts',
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
