import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { unwasm } from 'unwasm/plugin';
import { defineConfig, type Plugin } from 'vite';

/**
 * Vite/Rollup can fail resolving `*.wasm?module` as a real path on Windows.
 * Resolve the bare `.wasm` file, then re-attach `?module` so unwasm emits a
 * native WebAssembly.Module binding (required by Prisma + Cloudflare).
 */
function resolveWasmModuleQuery(): Plugin {
	return {
		name: 'resolve-wasm-module-query',
		enforce: 'pre',
		async resolveId(source, importer, options) {
			if (!source.includes('.wasm?module')) return null;
			const bare = source.replace(/\?module\b/, '');
			const resolved = await this.resolve(bare, importer, { ...options, skipSelf: true });
			if (!resolved?.id) return null;
			return { ...resolved, id: `${resolved.id.split('?')[0]}?module` };
		}
	};
}

export default defineConfig(({ command }) => ({
	plugins: [
		resolveWasmModuleQuery(),
		// Dev (Node SSR): base64 → WebAssembly.Module — Node allows compile-from-buffer.
		// Build (Cloudflare): esmImport emits native `.wasm` assets — CF forbids compile-from-buffer.
		// esmImport in `vite dev` creates `\0unwasm:external:…wasm` IDs that Vite 8's
		// built-in wasm plugin then tries to readFile (null-byte path → crash).
		unwasm({ esmImport: command === 'build' }),
		tailwindcss(),
		sveltekit()
	]
}));
