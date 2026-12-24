export type StorageStoreName =
	| "sources"
	| "chats"
	| "settings"
	| "auth"
	| "study-schedule"
	| "source-organization"
	| "graph-ledger"
	| "plugins-state"
	| "plugin-agents"
	| "plugin-tasks";

export type StorageIncidentKind =
	| "restored_from_backup"
	| "quarantined"
	| "unreadable"
	| "corrupt_lines"
	| "directory_error";

export interface StorageHealthIncident {
	id: string;
	store: StorageStoreName;
	fileName: string;
	kind: StorageIncidentKind;
	quarantineFile?: string;
	corruptLineCount?: number;
	message: string;
	recordedAt: string;
}

export interface StorageHealthSnapshot {
	incidents: StorageHealthIncident[];
	lockHeld: boolean;
}

export type ProfileBackupTrigger = "auto" | "manual";

export interface ProfileBackupSummary {
	id: string;
	createdAt: string;
	trigger: ProfileBackupTrigger;
	appVersion: string;
	fileCount: number;
	totalBytes: number;
	includesPluginData: boolean;
	verified: boolean;
}

export interface ProfileBackupsSnapshot {
	backups: ProfileBackupSummary[];
	retentionLimit: number;
	backupSubdirectory: string;
}
