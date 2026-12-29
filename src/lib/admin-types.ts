/** Shared admin dashboard types — safe for client and server. */
export type AdminOverview = {
	users: number;
	emails: number;
	jobInterests: number;
	categoryPages: number;
	ads: number;
	emailSubscribedUsers: number;
};

export type AdminEmailRow = {
	id: string;
	name: string;
	email: string | null;
	contact: string;
	message: string;
	created_at: Date;
};
