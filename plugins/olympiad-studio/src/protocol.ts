import type { GraphCoverageByTrack } from "./coverage.ts";
import type {
	OlympiadSettings,
	SyllabiByTrack,
	TierDefinition,
	TierId,
	TrackId,
	TrackProfile,
} from "./domain.ts";

export interface StudioState {
	tracks: readonly TrackProfile[];
	tiers: readonly TierDefinition[];
	settings: OlympiadSettings;
	syllabi: SyllabiByTrack;
	coverage: GraphCoverageByTrack;
	ledgers: {
		tasksCount: number;
		attemptsCount: number;
	};
	revisions: {
		syllabus: number;
		settings: number;
	};
	recoveryNotices: string[];
}

export interface AddNodeInput {
	trackId: TrackId;
	parentId: string | null;
	title: string;
	tier: TierId;
	soloMinutes?: number;
	notes?: string;
	keywords?: string[];
	expectedRevision: number;
}

export interface AddNodeOutput {
	state: StudioState;
	nodeId: string;
}

export interface RenameNodeInput {
	trackId: TrackId;
	nodeId: string;
	title: string;
	expectedRevision: number;
}

export interface ReorderNodeInput {
	trackId: TrackId;
	nodeId: string;
	direction: -1 | 1;
	expectedRevision: number;
}

export interface AnnotateNodeInput {
	trackId: TrackId;
	nodeId: string;
	notes: string;
	tier?: TierId;
	soloMinutes?: number;
	keywords?: string[];
	expectedRevision: number;
}

export interface SaveSettingsInput {
	defaultTrack?: TrackId;
	tierSoloMinutes?: Partial<Record<TierId, number>>;
	expectedRevision: number;
}

export interface StateMutationOutput {
	state: StudioState;
}

export interface StudioChangedNotification {
	kind: "syllabus" | "settings";
	trackId?: TrackId;
}
