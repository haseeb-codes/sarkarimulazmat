/**
 * Disk-full recovery + Option B cleanup (no temp tables).
 * 1) Override read-only  2) Drop secondary indexes  3) Direct batched deletes  4) VACUUM FULL
 */
import 'dotenv/config';
import pg from 'pg';

const BOT_UA_SQL = String.raw`bot|crawler|spider|crawling|slurp|wget|curl|python-requests|python-urllib|httpclient|httpx|aiohttp|libwww|scrapy|headless|phantomjs|selenium|puppeteer|playwright|chatgpt|gptbot|claudebot|anthropic|bytespider|petalbot|yandexbot|baiduspider|duckduckbot|bingpreview|facebookexternalhit|facebot|twitterbot|linkedinbot|embedly|quora link preview|showyoubot|outbrain|pinterest\/|redditbot|applebot|semrush|ahrefs|mj12bot|dotbot|rogerbot|screaming frog|ia_archiver|archive\.org_bot|wayback|pingdom|uptimerobot|statuscake|newrelic|datadog|siteauditbot|zoominfobot|dataforseo|serpstat|seokicks|sogou|exabot|lighthouse|pagespeed|gtmetrix`;

const BATCH = 2000;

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
	console.log(`[${label}] ${res.rowCount ?? res.rows?.length ?? 0} (${Date.now() - started}ms)`);
	if (res.rows?.length && res.rows.length <= 40) console.table(res.rows);
	return res;
}

async function enableWrites() {
	await client.query(`SET session characteristics AS TRANSACTION READ WRITE`);
	await client.query(`SET default_transaction_read_only = 'off'`);
}

async function deleteBatches(label, sql, params = []) {
	let total = 0;
	for (let i = 0; i < 1000; i++) {
		await enableWrites();
		const started = Date.now();
		let res;
		try {
			res = await client.query(sql, params);
		} catch (e) {
			console.error(`[${label}] STOPPED at ${total}:`, e.message);
			return total;
		}
		const n = res.rowCount ?? 0;
		total += n;
		if (n === 0) break;
		console.log(`[${label}] +${n} total=${total} (${Date.now() - started}ms)`);
		if (total % (BATCH * 10) === 0) {
			try {
				await enableWrites();
				await client.query('VACUUM search_logs');
				await client.query('VACUUM page_views');
				await q('size', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);
			} catch (e) {
				console.warn('vacuum warn:', e.message);
			}
		}
	}
	return total;
}

try {
	await client.connect();
	await client.query('SET statement_timeout = 0');
	await enableWrites();

	await q('size', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);
	await q('readonly', `SHOW transaction_read_only`);

	// Drop leftover work table (may fail if missing)
	try {
		await enableWrites();
		await client.query('DROP TABLE IF EXISTS tmp_bot_visitors');
		console.log('dropped tmp_bot_visitors');
	} catch (e) {
		console.warn('drop tmp:', e.message);
	}

	// Drop secondary indexes to free disk immediately (recreate at end)
	await q(
		'indexes before',
		`
		SELECT schemaname, indexname, pg_size_pretty(pg_relation_size(indexname::text)) AS size
		FROM pg_indexes
		WHERE schemaname = 'public'
		  AND tablename IN ('search_logs', 'page_views', 'visitors')
		ORDER BY pg_relation_size(indexname::text) DESC
		`
	);

	const indexDropList = await client.query(`
		SELECT indexname
		FROM pg_indexes
		WHERE schemaname = 'public'
		  AND tablename IN ('search_logs', 'page_views', 'visitors')
		  AND indexname NOT LIKE '%_pkey'
	`);

	for (const { indexname } of indexDropList.rows) {
		try {
			await enableWrites();
			await client.query(`DROP INDEX IF EXISTS "${indexname}"`);
			console.log('dropped index', indexname);
		} catch (e) {
			console.warn('drop index', indexname, e.message);
		}
	}

	await q('size after index drops', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);

	// Phase 1: delete bot search_logs directly (biggest win)
	const sl = await deleteBatches(
		'bot search_logs',
		`
		DELETE FROM search_logs
		WHERE ctid IN (
		  SELECT ctid FROM search_logs
		  WHERE user_agent IS NULL
		     OR btrim(user_agent) = ''
		     OR user_agent ~* $1
		  LIMIT ${BATCH}
		)
		`,
		[BOT_UA_SQL]
	);
	console.log('search_logs deleted:', sl);

	await enableWrites();
	try {
		await client.query('VACUUM FULL search_logs');
		console.log('VACUUM FULL search_logs ok');
	} catch (e) {
		console.warn('VACUUM FULL search_logs:', e.message);
		await client.query('VACUUM (ANALYZE) search_logs');
	}
	await q('size', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);

	// Phase 2: page_views for visitors that still have (or had) only bot footprint —
	// visitors with no user_id that currently have zero human search_logs
	const pv = await deleteBatches(
		'anon page_views without human searches',
		`
		DELETE FROM page_views
		WHERE ctid IN (
		  SELECT pv.ctid
		  FROM page_views pv
		  JOIN visitors v ON v.id = pv.visitor_id
		  WHERE v.user_id IS NULL
		    AND NOT EXISTS (
		      SELECT 1 FROM search_logs sl
		      WHERE sl.visitor_id = v.id
		        AND sl.user_agent IS NOT NULL
		        AND btrim(sl.user_agent) <> ''
		        AND sl.user_agent !~* $1
		    )
		  LIMIT ${BATCH}
		)
		`,
		[BOT_UA_SQL]
	);
	console.log('page_views deleted:', pv);

	await enableWrites();
	try {
		await client.query('VACUUM FULL page_views');
		console.log('VACUUM FULL page_views ok');
	} catch (e) {
		console.warn('VACUUM FULL page_views:', e.message);
		await client.query('VACUUM (ANALYZE) page_views');
	}

	// Phase 3: orphan anonymous visitors with no remaining activity
	const vis = await deleteBatches(
		'orphan visitors',
		`
		DELETE FROM visitors
		WHERE ctid IN (
		  SELECT v.ctid FROM visitors v
		  WHERE v.user_id IS NULL
		    AND NOT EXISTS (SELECT 1 FROM page_views pv WHERE pv.visitor_id = v.id)
		    AND NOT EXISTS (SELECT 1 FROM search_logs sl WHERE sl.visitor_id = v.id)
		    AND NOT EXISTS (SELECT 1 FROM saved_searches ss WHERE ss.visitor_id = v.id)
		  LIMIT ${BATCH}
		)
		`
	);
	console.log('visitors deleted:', vis);

	await enableWrites();
	try {
		await client.query('VACUUM FULL visitors');
		console.log('VACUUM FULL visitors ok');
	} catch (e) {
		console.warn('VACUUM FULL visitors:', e.message);
		await client.query('VACUUM (ANALYZE) visitors');
	}

	// Recreate indexes matching the JobPostings / analytics schema
	await enableWrites();
	const recreate = [
		`CREATE INDEX IF NOT EXISTS search_logs_created_at_idx ON search_logs (created_at)`,
		`CREATE INDEX IF NOT EXISTS search_logs_visitor_id_idx ON search_logs (visitor_id)`,
		`CREATE INDEX IF NOT EXISTS search_logs_ip_address_idx ON search_logs (ip_address)`,
		`CREATE INDEX IF NOT EXISTS page_views_created_at_idx ON page_views (created_at)`,
		`CREATE INDEX IF NOT EXISTS page_views_ip_address_idx ON page_views (ip_address)`,
		`CREATE INDEX IF NOT EXISTS page_views_visitor_id_idx ON page_views (visitor_id)`,
		`CREATE INDEX IF NOT EXISTS page_views_path_idx ON page_views (path)`,
		`CREATE INDEX IF NOT EXISTS visitors_ip_address_idx ON visitors (ip_address)`
	];
	for (const sql of recreate) {
		try {
			await enableWrites();
			await client.query(sql);
			console.log('recreated:', sql.slice(0, 60));
		} catch (e) {
			console.warn('recreate index:', e.message);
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

	// Remaining bot-like search logs (should be ~0)
	await q(
		'remaining bot search_logs',
		`
		SELECT COUNT(*)::bigint AS bot_like FROM search_logs
		WHERE user_agent IS NULL OR btrim(user_agent) = '' OR user_agent ~* $1
		`,
		[BOT_UA_SQL]
	);

	console.log('Done.');
} catch (err) {
	console.error('FAILED:', err.message);
	process.exit(1);
} finally {
	await client.end().catch(() => {});
}
