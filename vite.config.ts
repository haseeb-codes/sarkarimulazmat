import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs/promises';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Prisma's workerd client imports `*.wasm?module`. Vite on Windows cannot open
 * paths that contain `?`, and Cloudflare Workers need a WebAssembly.Module.
 * Inline the bytes as a Module so both local builds and Workers succeed.
 */
function prismaWasmModule(): Plugin {
	const prefix = '\0prisma-wasm:';

	return {
		name: 'prisma-wasm-module',
		enforce: 'pre',
		async resolveId(source, importer) {
			if (!source.includes('.wasm?module')) return null;
			const bare = source.replace(/\?module$/, '');
			const resolved = path.isAbsolute(bare)
				? bare
				: path.resolve(importer ? path.dirname(importer) : process.cwd(), bare);
			return prefix + resolved.replace(/\\/g, '/');
		},
		async load(id) {
			if (!id.startsWith(prefix)) return null;
			const file = id.slice(prefix.length);
			const bytes = await fs.readFile(file);
			const base64 = bytes.toString('base64');
			return `
				const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0));
				export default new WebAssembly.Module(bytes);
			`;
		}
	};
}

export default defineConfig({
	plugins: [prismaWasmModule(), tailwindcss(), sveltekit()]
});
