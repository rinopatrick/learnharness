import packageJson from "../../package.json" with { type: "json" };
import {
	createProfileBackup,
	deleteProfileBackup,
	listProfileBackups,
	maybeCreateScheduledProfileBackup,
	ProfileBackupError,
} from "../store/profile-backups.ts";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export { ProfileBackupError };

export function runScheduledProfileBackupIfDue(): boolean {
	const created = maybeCreateScheduledProfileBackup({ appVersion: packageJson.version });
	return created !== null;
}

export function profileBackupsGetResponse(): Response {
	return Response.json(listProfileBackups(), { headers: NO_STORE_HEADERS });
}

export function profileBackupsPostResponse(): Response {
	try {
		const backup = createProfileBackup({ trigger: "manual", appVersion: packageJson.version });
		const snapshot = listProfileBackups();
		return Response.json({ backup, ...snapshot }, { status: 201, headers: NO_STORE_HEADERS });
	} catch (error) {
		if (error instanceof ProfileBackupError) {
			return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE_HEADERS });
		}
		return Response.json({ error: "Could not create profile backup." }, { status: 500, headers: NO_STORE_HEADERS });
	}
}

export function profileBackupDeleteResponse(id: string): Response {
	try {
		const deleted = deleteProfileBackup(id);
		if (!deleted) {
			return Response.json({ error: "Backup not found." }, { status: 404, headers: NO_STORE_HEADERS });
		}
		return Response.json(listProfileBackups(), { headers: NO_STORE_HEADERS });
	} catch (error) {
		if (error instanceof ProfileBackupError) {
			return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE_HEADERS });
		}
		return Response.json({ error: "Could not delete profile backup." }, { status: 500, headers: NO_STORE_HEADERS });
	}
}
