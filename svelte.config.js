// svelte.config.js
import 'dotenv/config';
import adapter from '@sveltejs/adapter-cloudflare';

// Wrangler refuses to emulate Hyperdrive without a local Postgres URL.
if (
	process.env.DIRECT_URL &&
	!process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
) {
	process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = process.env.DIRECT_URL;
}

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		adapter: adapter()
	}
};

export default config;
