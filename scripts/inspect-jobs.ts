import 'dotenv/config';
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

try {
	const total = await pool.query<{ count: number }>(
		`SELECT COUNT(*)::int AS count FROM "JobPostings"`
	);
	const sample = await pool.query(
		`SELECT row_id, title, degree_area, degrees, education_level, qualification_level,
		        grade, min_age, max_age, place_of_posting, domicile, active,
		        last_date_to_apply, file_creation_date, department
		 FROM "JobPostings"
		 ORDER BY file_creation_date DESC NULLS LAST
		 LIMIT 10`
	);
	const distinctEdu = await pool.query(
		`SELECT DISTINCT education_level
		 FROM "JobPostings"
		 WHERE education_level IS NOT NULL
		 LIMIT 50`
	);
	const distinctGrade = await pool.query(
		`SELECT DISTINCT grade
		 FROM "JobPostings"
		 WHERE grade IS NOT NULL
		 LIMIT 50`
	);

	console.log('total', total.rows[0]?.count);
	console.log('sample', sample.rows);
	console.log(
		'education_levels',
		distinctEdu.rows.map((r) => r.education_level)
	);
	console.log(
		'grades',
		distinctGrade.rows.map((r) => r.grade)
	);
} finally {
	await pool.end();
}
