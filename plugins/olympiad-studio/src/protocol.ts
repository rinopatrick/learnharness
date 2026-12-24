import type { IoiDraft } from "./ioi.ts";
import type { GraphCoverageByTrack } from "./coverage.ts";
import type {
	OlympiadModelOverrides,
	OlympiadModelRole,
	OlympiadSettings,
	OlympiadThinkingLevel,
	SyllabiByTrack,
	TierDefinition,
	TierId,
	TrackId,
	TrackProfile,
} from "./domain.ts";
import type { HostModelSlotName, ModelResolutionResult } from "./model-routing.ts";
import type { PublicParserDraftView } from "./parser-worker.ts";
import type {
	AttemptAttachment,
	AttemptAttachmentKind,
	AttemptObservation,
	AttemptRecord,
	AttemptTimerSnapshot,
	ObservationKind,
	SubpartAnswerPatch,
} from "./attempts.ts";
import type { AttemptCritiqueRecord } from "./critique.ts";
import type { AttemptHintRecord, HintGateState, HintRung } from "./hints.ts";
import type { DiagramMimeType } from "./media.ts";
import type {
	AttemptPostmortemRecord,
	ErrorTaxonomyTag,
	ScheduledReattemptView,
} from "./postmortem.ts";
import type {
	PlacementDisplayByTrack,
	PlacementsByTrack,
	PublicAwaitingPlacementRun,
	PublicPlacementRun,
} from "./placement.ts";
import type { ReadinessByTrack } from "./readiness.ts";
import type {
	PublicTaskView,
	RevealedSpoilerPayload,
	TaskDiagramAttachment,
	TaskFilterCriteria,
	TaskOriginFormat,
	TaskSourceKind,
	TaskSpoilerVault,
	TaskSubpart,
	TaskWorkspaceLinks,
} from "./tasks.ts";
import type { LocalVerifierSettings } from "./local-verifier.ts";
import type { PendingLocalVerification } from "./verification-gate.ts";

export interface StudioState {
	tracks: readonly TrackProfile[];
	tiers: readonly TierDefinition[];
	settings: OlympiadSettings;
	syllabi: SyllabiByTrack;
	coverage: GraphCoverageByTrack;
	readiness: ReadinessByTrack;
	tasks: PublicTaskView[];
	attempts: AttemptRecord[];
	drafts: PublicParserDraftView[];
	reattempts: ScheduledReattemptView[];
	placements: PlacementsByTrack;
	placementDisplay: PlacementDisplayByTrack;
	activePlacementRuns: Partial<Record<TrackId, PublicAwaitingPlacementRun>>;
	pendingLocalVerification: PendingLocalVerification | null;
	activeWarmupGenerationId: string | null;
	ledgers: {
		tasksCount: number;
		attemptsCount: number;
	};
	revisions: {
		syllabus: number;
		settings: number;
		tasks: number;
		attempts: number;
		drafts: number;
		reattempts: number;
		placement: number;
	};
	recoveryNotices: string[];
	serverNow: string;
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
	modelOverrides?: Partial<OlympiadModelOverrides>;
	localVerifier?: Partial<LocalVerifierSettings>;
	expectedRevision: number;
}

export interface StateMutationOutput {
	state: StudioState;
}

export interface ContestOutput extends StateMutationOutput {
	contestId: string;
}

export interface ModelRoutingCatalogModel {
	readonly id: string;
	readonly name: string;
	readonly provider: string;
	readonly reasoning: boolean;
	readonly input: readonly ("text" | "image")[];
	readonly supportedLevels: readonly OlympiadThinkingLevel[];
}

export interface ModelRoutingProviderStatus {
	readonly id: string;
	readonly envVar: string;
	readonly keyPresent: boolean;
}

export interface ModelRoutingSlotSummary {
	readonly provider: string;
	readonly id: string;
	readonly thinkingLevel?: OlympiadThinkingLevel;
}

export interface ModelRoutingStateOutput {
	readonly slots: Record<HostModelSlotName, ModelRoutingSlotSummary | null>;
	readonly overrides: OlympiadModelOverrides;
	readonly resolved: Record<OlympiadModelRole, ModelResolutionResult>;
	readonly models: readonly ModelRoutingCatalogModel[];
	readonly providers: readonly ModelRoutingProviderStatus[];
}

export interface CreateTaskInput {
	trackId: TrackId;
	tier: TierId;
	title: string;
	statement: string;
	subparts?: TaskSubpart[];
	syllabusNodeIds?: string[];
	diagrams?: TaskDiagramAttachment[];
	workspaceLinks?: TaskWorkspaceLinks;
	sourceKind: TaskSourceKind;
	originFormat: TaskOriginFormat;
	sourceCitation?: string;
	importedFileName?: string;
	soloMinutes?: number;
	spoilerVault?: TaskSpoilerVault;
	expectedRevision: number;
}

export interface CreateTaskOutput {
	state: StudioState;
	task: PublicTaskView;
}

export interface UpdateTaskInput {
	taskId: string;
	trackId?: TrackId;
	tier?: TierId;
	title?: string;
	statement?: string;
	subparts?: TaskSubpart[];
	syllabusNodeIds?: string[];
	diagrams?: TaskDiagramAttachment[];
	workspaceLinks?: TaskWorkspaceLinks | null;
	sourceKind?: TaskSourceKind;
	originFormat?: TaskOriginFormat;
	sourceCitation?: string | null;
	importedFileName?: string | null;
	soloMinutes?: number;
	spoilerVault?: TaskSpoilerVault | null;
	expectedRevision: number;
}

export interface UpdateTaskOutput {
	state: StudioState;
	task: PublicTaskView;
}

export interface DeleteTaskInput {
	taskId: string;
	expectedTasksRevision: number;
	expectedAttemptsRevision?: number;
}

export interface ListTasksInput {
	filter?: TaskFilterCriteria;
}

export interface ListTasksOutput {
	tasks: PublicTaskView[];
}

export interface GetTaskInput {
	taskId: string;
}

export interface GetTaskOutput {
	task: PublicTaskView;
	attempts: AttemptRecord[];
	tasksRevision: number;
	attemptsRevision: number;
}

export interface RequestTaskSpoilerUnlockInput {
	taskId: string;
	expectedRevision: number;
}

export interface RequestTaskSpoilerUnlockOutput {
	taskId: string;
	unlockToken: string;
	expiresAt: string;
	expectedRevision: number;
	warning: string;
	hasReferenceSolution: boolean;
	hasMarkingScheme: boolean;
}

export interface ConfirmTaskSpoilerUnlockInput {
	taskId: string;
	unlockToken: string;
	acknowledged: true;
	expectedRevision: number;
}

export interface ConfirmTaskSpoilerUnlockOutput {
	state: StudioState;
	task: PublicTaskView;
	solutionViewedAt: string;
}

export interface ReadTaskSpoilerInput {
	taskId: string;
}

export interface ReadTaskSpoilerOutput {
	spoiler: RevealedSpoilerPayload;
}

export interface AttemptMutationOutput {
	state: StudioState;
	attempt: AttemptRecord;
	task: PublicTaskView;
	timerSnapshot: AttemptTimerSnapshot;
	serverNow: string;
}

export interface StartAttemptInput {
	taskId: string;
	notes?: string;
	strictTimed?: boolean;
	budgetMinutes?: number;
	expectedRevision: number;
}

export type StartAttemptOutput = AttemptMutationOutput;
export type RunIaioEvaluationOutput = AttemptMutationOutput | { cancelled: true };

export interface CompleteAttemptInput {
	attemptId: string;
	outcome: "solved" | "partial" | "abandoned";
	hintsUsed?: number;
	ioiDraft?: IoiDraft;
	scratchpad?: string;
	notes?: string;
	subpartAnswers?: SubpartAnswerPatch[];
	expectedRevision: number;
}

export type CompleteAttemptOutput = AttemptMutationOutput;

export interface GetAttemptInput {
	attemptId: string;
}

export interface GetAttemptOutput {
	attempt: AttemptRecord;
	task: PublicTaskView;
	timerSnapshot: AttemptTimerSnapshot;
	serverNow: string;
	attemptsRevision: number;
}

export interface PauseAttemptInput {
	attemptId: string;
	expectedRevision: number;
}

export interface ResumeAttemptInput {
	attemptId: string;
	expectedRevision: number;
}

export interface SaveAttemptDraftInput {
	attemptId: string;
	ioiDraft?: IoiDraft;
	scratchpad?: string;
	notes?: string;
	subpartAnswers?: SubpartAnswerPatch[];
	expectedRevision: number;
}

export interface AddAttemptObservationInput {
	attemptId: string;
	kind: ObservationKind;
	text: string;
	subpartId?: string;
	expectedRevision: number;
}

export interface AddAttemptObservationOutput extends AttemptMutationOutput {
	observation: AttemptObservation;
}

export interface RemoveAttemptObservationInput {
	attemptId: string;
	observationId: string;
	expectedRevision: number;
}

export interface AddAttemptAttachmentInput {
	attemptId: string;
	kind: AttemptAttachmentKind;
	src: string;
	mimeType: DiagramMimeType;
	caption?: string;
	subpartId?: string;
	expectedRevision: number;
}

export interface AddAttemptAttachmentOutput extends AttemptMutationOutput {
	attachment: AttemptAttachment;
}

export interface RemoveAttemptAttachmentInput {
	attemptId: string;
	attachmentId: string;
	expectedRevision: number;
}

export interface RequestStagedHintInput {
	attemptId: string;
	expectedRevision: number;
	rung?: HintRung;
	subpartId?: string;
	requestId?: string;
}

export interface RequestStagedHintOutput extends AttemptMutationOutput {
	hint: AttemptHintRecord;
	hintGate: HintGateState;
	presolveGenerated: boolean;
}

export interface CancelStagedHintInput {
	attemptId: string;
}

export interface CancelStagedHintOutput {
	cancelled: boolean;
}

export interface SubmitAttemptCritiqueInput {
	attemptId: string;
	expectedRevision: number;
	ioiDraft?: IoiDraft;
	scratchpad?: string;
	notes?: string;
	subpartAnswers?: SubpartAnswerPatch[];
	requestId?: string;
}

export interface SubmitAttemptCritiqueOutput extends AttemptMutationOutput {
	critique: AttemptCritiqueRecord;
	presolveGenerated: boolean;
}

export interface CancelAttemptCritiqueInput {
	attemptId: string;
}

export interface CancelAttemptCritiqueOutput {
	cancelled: boolean;
}

export interface SaveAttemptPostmortemInput {
	attemptId: string;
	errorTags: ErrorTaxonomyTag[];
	reflection?: string;
	keyGapSummary?: string | null;
	outcome?: "solved" | "partial";
	finalize?: boolean;
	scheduleReattempt?: { dueDate: string; reason?: string } | null;
	expectedAttemptsRevision: number;
	expectedReattemptsRevision?: number;
}

export interface SaveAttemptPostmortemOutput extends AttemptMutationOutput {
	postmortem: AttemptPostmortemRecord;
	reattempt: ScheduledReattemptView | null;
}

export interface ScheduleReattemptInput {
	taskId: string;
	dueDate: string;
	reason?: string;
	errorTags?: ErrorTaxonomyTag[];
	sourceAttemptId?: string;
	expectedRevision: number;
}

export interface ScheduleReattemptOutput {
	state: StudioState;
	reattempt: ScheduledReattemptView;
}

export interface DismissReattemptInput {
	reattemptId: string;
	expectedRevision: number;
}

export interface CarrySpoilerFlags {
	referenceSolution?: boolean;
	markingScheme?: boolean;
}

export interface StartParserDraftInput {
	preferredTrackId: TrackId;
	sourceKind: TaskSourceKind;
	originFormat: TaskOriginFormat;
	importedFileName?: string;
	preferredTier?: TierId;
	rawStatementMarkdown: string;
	diagrams?: TaskDiagramAttachment[];
	workspaceLinks?: TaskWorkspaceLinks;
	sourceCitation?: string;
	spoilerVault?: TaskSpoilerVault;
	sourceDraftId?: string;
	carrySpoiler?: CarrySpoilerFlags;
	requestId?: string;
	expectedRevision: number;
}

export interface StartParserDraftOutput {
	state: StudioState;
	draft: PublicParserDraftView;
}

export interface GetParserDraftInput {
	draftId: string;
}

export interface GetParserDraftOutput {
	draft: PublicParserDraftView;
}

export interface CancelParserDraftInput {
	draftId: string;
	expectedRevision: number;
}

export interface DiscardParserDraftInput {
	draftId: string;
	expectedRevision: number;
}

export interface CommitParserDraftInput {
	draftId: string;
	trackId: TrackId;
	tier: TierId;
	title: string;
	statement: string;
	subparts?: TaskSubpart[];
	syllabusNodeIds?: string[];
	diagrams?: TaskDiagramAttachment[];
	workspaceLinks?: TaskWorkspaceLinks | null;
	sourceKind?: TaskSourceKind;
	sourceCitation?: string | null;
	soloMinutes?: number;
	spoilerVault?: TaskSpoilerVault | null;
	carrySpoiler?: CarrySpoilerFlags;
	expectedDraftsRevision: number;
	expectedTasksRevision: number;
}

export interface CommitParserDraftOutput {
	state: StudioState;
	task: PublicTaskView;
	draft: PublicParserDraftView;
}

export interface StartPlacementInput {
	trackId: TrackId;
	branchNodeId: string;
	expectedRevision: number;
}

export interface StartPlacementOutput {
	state: StudioState;
	run: PublicPlacementRun;
}

export interface SubmitPlacementAnswerInput {
	runId: string;
	checkId: string;
	answer: string;
	expectedRevision: number;
}

export interface SubmitPlacementAnswerOutput {
	state: StudioState;
	run: PublicPlacementRun;
}

export interface CancelPlacementInput {
	runId: string;
	expectedRevision: number;
}

export interface CancelPlacementOutput {
	state: StudioState;
}

export interface GenerateWarmupTaskInput {
	trackId: TrackId;
	tier: TierId;
	syllabusNodeId: string;
	focus?: string;
	expectedRevision: number;
}

export interface GenerateWarmupTaskOutput {
	state: StudioState;
	task: PublicTaskView;
}

export interface CancelWarmupGenerationInput {
	generationId: string;
}

export interface CancelWarmupGenerationOutput {
	cancelled: boolean;
}

export interface ApproveLocalVerificationInput {
	approvalId: string;
}

export interface DenyLocalVerificationInput {
	approvalId: string;
}

export interface LocalVerificationDecisionOutput {
	pending: null;
}

export interface StudioChangedNotification {
	kind: "syllabus" | "settings" | "tasks" | "attempts" | "drafts" | "reattempts" | "placement" | "verification";
	trackId?: TrackId;
	taskId?: string;
	attemptId?: string;
	draftId?: string;
	reattemptId?: string;
	branchNodeId?: string;
	runId?: string;
}
