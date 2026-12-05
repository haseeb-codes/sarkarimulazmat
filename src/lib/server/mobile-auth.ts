import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '$env/dynamic/private';

const MOBILE_TOKEN_TTL_S = 60 * 60 * 24 * 30; // 30 days

type MobileTokenPayload = {
	sub: string;
	iat: number;
	exp: number;
};

type GoogleTokenInfo = {
	sub?: string;
	email?: string;
	email_verified?: string | boolean;
	name?: string;
	picture?: string;
	aud?: string;
};

function getMobileSecret(): string | null {
	const secret = env.AUTH_SECRET?.trim();
	return secret ? `${secret}:mobile-v1` : null;
}

export function createMobileAccessToken(userId: string): string | null {
	const secret = getMobileSecret();
	if (!secret) return null;

	const now = Math.floor(Date.now() / 1000);
	const payload: MobileTokenPayload = {
		sub: userId,
		iat: now,
		exp: now + MOBILE_TOKEN_TTL_S
	};
	const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
	const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
	return `${encoded}.${sig}`;
}

export function verifyMobileAccessToken(token: string): string | null {
	const secret = getMobileSecret();
	if (!secret) return null;

	const dot = token.lastIndexOf('.');
	if (dot <= 0) return null;

	const encoded = token.slice(0, dot);
	const sig = token.slice(dot + 1);
	if (!encoded || !sig) return null;

	const expected = createHmac('sha256', secret).update(encoded).digest('base64url');
	const sigBuf = Buffer.from(sig);
	const expectedBuf = Buffer.from(expected);
	if (sigBuf.length !== expectedBuf.length) return null;
	if (!timingSafeEqual(sigBuf, expectedBuf)) return null;

	try {
		const decoded = JSON.parse(
			Buffer.from(encoded, 'base64url').toString('utf8')
		) as Partial<MobileTokenPayload>;
		if (typeof decoded.sub !== 'string' || !decoded.sub) return null;
		if (typeof decoded.exp !== 'number' || decoded.exp <= Math.floor(Date.now() / 1000)) {
			return null;
		}
		return decoded.sub;
	} catch {
		return null;
	}
}

export function extractBearerToken(request: Request): string | null {
	const authHeader = request.headers.get('authorization');
	if (!authHeader) return null;
	const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
	return match?.[1]?.trim() || null;
}

export async function resolveAuthenticatedUserId(
	request: Request,
	locals: App.Locals
): Promise<string | null> {
	const bearer = extractBearerToken(request);
	if (bearer) {
		return verifyMobileAccessToken(bearer);
	}
	const session = await locals.auth();
	return session?.user?.id ?? null;
}

function allowedGoogleClientIds(): string[] {
	const raw = [env.AUTH_GOOGLE_ID, env.AUTH_GOOGLE_ANDROID_IDS]
		.filter(Boolean)
		.join(',');
	return raw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
}

export async function verifyGoogleIdToken(idToken: string): Promise<
	| {
			ok: true;
			profile: {
				sub: string;
				email: string;
				name: string | null;
				image: string | null;
			};
	  }
	| { ok: false; error: string }
> {
	const trimmed = idToken.trim();
	if (!trimmed) {
		return { ok: false, error: 'Missing Google ID token.' };
	}

	const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(trimmed)}`;
	const response = await fetch(url);
	if (!response.ok) {
		return { ok: false, error: 'Invalid or expired Google ID token.' };
	}

	const info = (await response.json()) as GoogleTokenInfo;
	const verified = info.email_verified === true || info.email_verified === 'true';
	if (!info.sub || !info.email || !verified) {
		return { ok: false, error: 'Google account email is not verified.' };
	}

	const allowedAudiences = allowedGoogleClientIds();
	if (allowedAudiences.length > 0 && (!info.aud || !allowedAudiences.includes(info.aud))) {
		return { ok: false, error: 'Google token audience mismatch.' };
	}

	return {
		ok: true,
		profile: {
			sub: info.sub,
			email: info.email,
			name: info.name?.trim() || null,
			image: info.picture?.trim() || null
		}
	};
}
