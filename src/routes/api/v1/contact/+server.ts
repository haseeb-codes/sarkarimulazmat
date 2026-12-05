import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { execute } from '$lib/server/db';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME = 120;
const MAX_EMAIL = 254;
const MAX_CONTACT = 40;
const MAX_MESSAGE = 5000;

export const POST: RequestHandler = async ({ request }) => {
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return json({ error: 'Invalid JSON request body.' }, { status: 400 });
	}

	const name = String(body.name ?? '').trim();
	const email = String(body.email ?? '').trim();
	const contact = String(body.contact ?? '').trim();
	const message = String(body.message ?? '').trim();

	if (!name || !contact || !message) {
		return json(
			{ error: 'Please fill in your name, contact number, and message.' },
			{ status: 400 }
		);
	}

	if (
		name.length > MAX_NAME ||
		email.length > MAX_EMAIL ||
		contact.length > MAX_CONTACT ||
		message.length > MAX_MESSAGE
	) {
		return json(
			{ error: 'One or more fields are too long. Please shorten your message.' },
			{ status: 400 }
		);
	}

	if (email && !EMAIL_RE.test(email)) {
		return json(
			{ error: 'Please enter a valid email address, or leave it blank.' },
			{ status: 400 }
		);
	}

	try {
		await execute(
			`INSERT INTO emails (id, name, email, contact, message, created_at)
			 VALUES ($1, $2, $3, $4, $5, NOW())`,
			[crypto.randomUUID(), name, email || null, contact, message]
		);
		return json({ ok: true }, { status: 201 });
	} catch (err) {
		console.error('POST /api/v1/contact failed', err);
		return json(
			{ error: 'We could not send your message right now. Please try again shortly.' },
			{ status: 500 }
		);
	}
};
