import 'dotenv/config';
import pg from 'pg';

const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
const client = new pg.Client({
	connectionString,
	connectionTimeoutMillis: 20000,
	ssl: { rejectUnauthorized: false }
});

try {
	await client.connect();

	for (const sql of [
		`SHOW transaction_read_only`,
		`SHOW default_transaction_read_only`,
		`SELECT pg_is_in_recovery()`,
		`SELECT current_user, session_user`,
		`SELECT pg_size_pretty(pg_database_size(current_database())) AS size`,
		`SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) AS sz
		 FROM pg_class WHERE relname IN ('page_views','search_logs','visitors','tmp_bot_visitors')
		 ORDER BY pg_total_relation_size(oid) DESC`
	]) {
		try {
			const r = await client.query(sql);
			console.log('\n>', sql.split('\n')[0]);
			console.table(r.rows);
		} catch (e) {
			console.log('\n>', sql.split('\n')[0], 'ERR:', e.message);
		}
	}

	for (const sql of [
		`SET default_transaction_read_only = off`,
		`SET transaction_read_only = off`,
		`VACUUM page_views`,
		`DROP TABLE IF EXISTS tmp_bot_visitors`
	]) {
		try {
			await client.query(sql);
			console.log('OK:', sql);
		} catch (e) {
			console.log('FAIL:', sql, '->', e.message);
		}
	}
} finally {
	await client.end();
}
