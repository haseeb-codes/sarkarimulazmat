// svelte.config.js
import 'dotenv/config';
import adapterNode from '@sveltejs/adapter-node';
import adapterCloudflare from '@sveltejs/adapter-cloudflare';

const useCloudflare = process.env.DEPLOY_TARGET === 'cloudflare';

// Wrangler refuses to emulate Hyperdrive without a local Postgres URL.
if (
	useCloudflare &&
	process.env.DIRECT_URL &&
	!process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
) {
	process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = process.env.DIRECT_URL;
}

/** @type {import('@sveltejs/kit').Config} */
const config = {
	kit: {
		adapter: useCloudflare ? adapterCloudflare() : adapterNode()
	}
};

export default config;
