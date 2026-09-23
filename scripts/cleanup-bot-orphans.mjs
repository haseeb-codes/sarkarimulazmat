/**
 * Finish deleting orphan bot visitors (no user_id, no search_logs, no page_views).
 */
import 'dotenv/config';
import pg from 'pg';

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

async function q(label, sql) {
	const started = Date.now();
	const res = await client.query(sql);
	console.log(`[${label}] ${res.rowCount ?? res.rows?.length ?? 0} (${Date.now() - started}ms)`);
	if (res.rows?.length && res.rows.length <= 20) console.table(res.rows);
	return res;
}

async function enableWrites() {
	await client.query(`SET session characteristics AS TRANSACTION READ WRITE`);
	await client.query(`SET default_transaction_read_only = 'off'`);
}

try {
	await client.connect();
	await client.query('SET statement_timeout = 0');
	await enableWrites();

	await q('size', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);
	await q(
		'counts',
		`
		SELECT 'page_views' AS t, COUNT(*)::bigint AS n FROM page_views
		UNION ALL SELECT 'search_logs', COUNT(*)::bigint FROM search_logs
		UNION ALL SELECT 'visitors', COUNT(*)::bigint FROM visitors
		UNION ALL SELECT 'visitors_linked', COUNT(*)::bigint FROM visitors WHERE user_id IS NOT NULL
		UNION ALL SELECT 'orphan_visitors', COUNT(*)::bigint FROM visitors v
		  WHERE v.user_id IS NULL
		    AND NOT EXISTS (SELECT 1 FROM search_logs sl WHERE sl.visitor_id = v.id)
		    AND NOT EXISTS (SELECT 1 FROM page_views pv WHERE pv.visitor_id = v.id)
		    AND NOT EXISTS (SELECT 1 FROM saved_searches ss WHERE ss.visitor_id = v.id)
		`
	);

	let total = 0;
	for (let i = 0; i < 500; i++) {
		await enableWrites();
		const started = Date.now();
		const res = await client.query(`
			DELETE FROM visitors
			WHERE ctid IN (
			  SELECT v.ctid FROM visitors v
			  WHERE v.user_id IS NULL
			    AND NOT EXISTS (SELECT 1 FROM search_logs sl WHERE sl.visitor_id = v.id)
			    AND NOT EXISTS (SELECT 1 FROM page_views pv WHERE pv.visitor_id = v.id)
			    AND NOT EXISTS (SELECT 1 FROM saved_searches ss WHERE ss.visitor_id = v.id)
			  LIMIT ${BATCH}
			)
		`);
		const n = res.rowCount ?? 0;
		total += n;
		console.log(`[orphans] +${n} total=${total} (${Date.now() - started}ms)`);
		if (n === 0) break;
	}

	await enableWrites();
	try {
		await client.query('VACUUM FULL visitors');
		console.log('VACUUM FULL visitors ok');
	} catch (e) {
		console.warn(e.message);
		await client.query('VACUUM (ANALYZE) visitors');
	}

	// Ensure indexes exist (ignore duplicates)
	for (const sql of [
		`CREATE INDEX IF NOT EXISTS search_logs_created_at_idx ON search_logs (created_at)`,
		`CREATE INDEX IF NOT EXISTS search_logs_visitor_id_idx ON search_logs (visitor_id)`,
		`CREATE INDEX IF NOT EXISTS search_logs_ip_address_idx ON search_logs (ip_address)`,
		`CREATE INDEX IF NOT EXISTS page_views_created_at_idx ON page_views (created_at)`,
		`CREATE INDEX IF NOT EXISTS page_views_ip_address_idx ON page_views (ip_address)`,
		`CREATE INDEX IF NOT EXISTS page_views_visitor_id_idx ON page_views (visitor_id)`,
		`CREATE INDEX IF NOT EXISTS page_views_path_idx ON page_views (path)`,
		`CREATE INDEX IF NOT EXISTS visitors_ip_address_idx ON visitors (ip_address)`
	]) {
		try {
			await enableWrites();
			await client.query(sql);
		} catch (e) {
			console.warn('index:', e.message);
		}
	}

	await enableWrites();
	await client.query(`SET default_transaction_read_only = 'off'`);
	await client.query('DROP TABLE IF EXISTS tmp_purge_visitors');
	await client.query('DROP TABLE IF EXISTS tmp_bot_visitors');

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
		'final counts',
		`
		SELECT 'page_views' AS t, COUNT(*)::bigint AS n FROM page_views
		UNION ALL SELECT 'search_logs', COUNT(*)::bigint FROM search_logs
		UNION ALL SELECT 'visitors', COUNT(*)::bigint FROM visitors
		UNION ALL SELECT 'visitors_linked', COUNT(*)::bigint FROM visitors WHERE user_id IS NOT NULL
		`
	);
	console.log('Done. Orphans deleted:', total);
} catch (err) {
	console.error('FAILED:', err.message);
	process.exit(1);
} finally {
	await client.end().catch(() => {});
}
