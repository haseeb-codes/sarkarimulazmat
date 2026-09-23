/**
 * Finish Option B after search_logs cleanup: fast page_views + visitors cleanup.
 */
import 'dotenv/config';
import pg from 'pg';

const BATCH = 25000;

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
	if (res.rows?.length && res.rows.length <= 30) console.table(res.rows);
	return res;
}

async function enableWrites() {
	await client.query(`SET session characteristics AS TRANSACTION READ WRITE`);
	await client.query(`SET default_transaction_read_only = 'off'`);
}

async function deleteBatches(label, sql) {
	let total = 0;
	for (let i = 0; i < 200; i++) {
		await enableWrites();
		const started = Date.now();
		const res = await client.query(sql);
		const n = res.rowCount ?? 0;
		total += n;
		console.log(`[${label}] +${n} total=${total} (${Date.now() - started}ms)`);
		if (n < BATCH) break;
	}
	return total;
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
		`
	);

	// Bot/anonymous visitors with no remaining search_logs (bot logs already purged)
	// Keep visitors that still have human search_logs or are linked to a user.
	await enableWrites();
	await client.query('DROP TABLE IF EXISTS tmp_purge_visitors');
	await q(
		'build purge set',
		`
		CREATE UNLOGGED TABLE tmp_purge_visitors AS
		SELECT v.id
		FROM visitors v
		WHERE v.user_id IS NULL
		  AND NOT EXISTS (SELECT 1 FROM search_logs sl WHERE sl.visitor_id = v.id)
		`
	);
	await client.query('CREATE INDEX ON tmp_purge_visitors (id)');
	await q('purge visitors', `SELECT COUNT(*)::bigint AS n FROM tmp_purge_visitors`);

	const pv = await deleteBatches(
		'page_views',
		`
		DELETE FROM page_views
		WHERE ctid IN (
		  SELECT pv.ctid FROM page_views pv
		  WHERE pv.visitor_id IN (SELECT id FROM tmp_purge_visitors)
		  LIMIT ${BATCH}
		)
		`
	);

	await enableWrites();
	await client.query(
		`DELETE FROM saved_searches WHERE visitor_id IN (SELECT id FROM tmp_purge_visitors) AND user_id IS NULL`
	);

	const vis = await deleteBatches(
		'visitors',
		`
		DELETE FROM visitors
		WHERE ctid IN (
		  SELECT v.ctid FROM visitors v
		  WHERE v.id IN (SELECT id FROM tmp_purge_visitors)
		  LIMIT ${BATCH}
		)
		`
	);

	await enableWrites();
	await client.query('DROP TABLE IF EXISTS tmp_purge_visitors');

	console.log('Deleted:', { page_views: pv, visitors: vis });

	for (const t of ['page_views', 'visitors']) {
		try {
			await enableWrites();
			await client.query(`VACUUM FULL ${t}`);
			console.log(`VACUUM FULL ${t} ok`);
			await q('size', `SELECT pg_size_pretty(pg_database_size(current_database())) AS size`);
		} catch (e) {
			console.warn(`VACUUM FULL ${t}:`, e.message);
			await client.query(`VACUUM (ANALYZE) ${t}`);
		}
	}

	// Recreate indexes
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
		await enableWrites();
		await client.query(sql);
		console.log('index ok:', sql.match(/EXISTS (\w+)/)?.[1] ?? sql.slice(0, 40));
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
		'final counts',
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
