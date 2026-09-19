import type { DefaultSession } from '@auth/sveltekit';
import type { UserProfileRecord } from '$lib/server/user-profile';
import type {
	CacheStorage,
	ExecutionContext,
	Fetcher,
	Hyperdrive,
	IncomingRequestCfProperties
} from '@cloudflare/workers-types';

declare module '@auth/sveltekit' {
	interface Session {
		user: {
			id: string;
			googleSub: string;
		} & DefaultSession['user'];
	}
}

declare global {
	namespace App {
		interface Locals {
			visitorId?: string;
			clientIp?: string;
			userId?: string;
			userAgent?: string;
			browser?: string;
			browserVersion?: string;
			os?: string;
			deviceType?: string;
			adminAuthenticated?: boolean;
		}
		interface PageData {
			session?: import('@auth/sveltekit').Session | null;
			profile?: UserProfileRecord | null;
			profileComplete?: boolean;
		}
		interface Platform {
			env: {
				DATABASE_URL?: string;
				AUTH_SECRET?: string;
				AUTH_GOOGLE_ID?: string;
				AUTH_GOOGLE_SECRET?: string;
				ADMIN_PASSWORD?: string;
				HYPERDRIVE?: Hyperdrive;
				ASSETS: Fetcher;
			};
			cf?: IncomingRequestCfProperties;
			ctx: ExecutionContext;
			caches: CacheStorage;
		}
	}
}

export {};
