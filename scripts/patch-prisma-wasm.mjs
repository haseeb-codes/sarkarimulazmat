/**
 * Prisma's workerd/cloudflare client imports `*.wasm?module` so bundlers can
 * emit a native WebAssembly.Module (required by Cloudflare Workers).
 *
 * Do NOT strip `?module` — without it, unwasm falls back to ESM instantiate
 * bindings and Prisma's `new WebAssembly.Instance(module, …)` breaks; or worse,
 * base64 + `new WebAssembly.Module(bytes)` which CF forbids.
 *
 * This script only verifies the expected import shape after `prisma generate`.
 */
import fs from 'node:fs';
import path from 'node:path';

const target = path.join(
	process.cwd(),
	'src/lib/server/generated/prisma/internal/class.ts'
);

if (!fs.existsSync(target)) {
	console.warn('[patch-prisma-wasm] skip: generated client missing');
	process.exit(0);
}

const src = fs.readFileSync(target, 'utf8');

if (!src.includes('.wasm?module')) {
	console.warn(
		'[patch-prisma-wasm] warning: expected `.wasm?module` import not found — Cloudflare Wasm may break'
	);
	process.exit(0);
}

console.log('[patch-prisma-wasm] ok: `.wasm?module` import present for native Wasm modules');
