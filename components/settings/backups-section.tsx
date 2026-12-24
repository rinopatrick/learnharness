"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangleIcon, CheckIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BrailleSpinner } from "@/components/braille-spinner";
import type { ProfileBackupSummary, ProfileBackupsSnapshot } from "@/src/core";
import { SettingsGroup, SettingsRow } from "./controls.tsx";

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimestamp(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	return date.toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	});
}

export function BackupsSection({
	initialSnapshot,
}: {
	initialSnapshot?: ProfileBackupsSnapshot | null;
}) {
	const [snapshot, setSnapshot] = useState<ProfileBackupsSnapshot | null>(initialSnapshot ?? null);
	const [loading, setLoading] = useState(initialSnapshot === undefined);
	const [creating, setCreating] = useState(false);
	const [deletingId, setDeletingId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		if (initialSnapshot !== undefined) return;
		setLoading(true);
		try {
			const res = await fetch("/api/storage/backups");
			if (!res.ok) {
				setError("Couldn’t load backup snapshots.");
				return;
			}
			const data = (await res.json()) as ProfileBackupsSnapshot;
			setSnapshot(data);
			setError(null);
		} catch {
			setError("Couldn’t load backup snapshots.");
		} finally {
			setLoading(false);
		}
	}, [initialSnapshot]);

	useEffect(() => {
		void load();
	}, [load]);

	const handleCreate = useCallback(async () => {
		if (creating) return;
		setCreating(true);
		setError(null);
		try {
			const res = await fetch("/api/storage/backups", { method: "POST" });
			const body = (await res.json().catch(() => null)) as (ProfileBackupsSnapshot & { error?: string }) | null;
			if (!res.ok || !body || !Array.isArray(body.backups)) {
				setError(body?.error ?? "Couldn’t create backup snapshot.");
				return;
			}
			setSnapshot({
				backups: body.backups,
				retentionLimit: body.retentionLimit,
				backupSubdirectory: body.backupSubdirectory,
			});
		} catch {
			setError("Couldn’t create backup snapshot.");
		} finally {
			setCreating(false);
		}
	}, [creating]);

	const handleDelete = useCallback(async (backup: ProfileBackupSummary) => {
		if (deletingId) return;
		setDeletingId(backup.id);
		setError(null);
		try {
			const res = await fetch(`/api/storage/backups/${encodeURIComponent(backup.id)}`, { method: "DELETE" });
			const body = (await res.json().catch(() => null)) as (ProfileBackupsSnapshot & { error?: string }) | null;
			if (!res.ok || !body || !Array.isArray(body.backups)) {
				setError(body?.error ?? "Couldn’t delete backup snapshot.");
				return;
			}
			setSnapshot(body);
		} catch {
			setError("Couldn’t delete backup snapshot.");
		} finally {
			setDeletingId(null);
		}
	}, [deletingId]);

	const backups = snapshot?.backups ?? [];
	const retention = snapshot?.retentionLimit ?? 5;
	const subdir = snapshot?.backupSubdirectory ?? "backups";

	return (
		<SettingsGroup label="Backups" testid="group-backups">
			<SettingsRow
				label="Profile snapshots"
				testid="row-profile-backups"
				hint={`Automatic daily snapshots of sessions, knowledge graph, settings, and plugin data in data/${subdir}. Keeps the last ${retention}. API keys and credentials are never copied.`}
			>
				<Button
					type="button"
					size="xs"
					variant="outline"
					className="cursor-pointer disabled:cursor-not-allowed"
					data-testid="backup-create"
					disabled={creating || deletingId !== null}
					aria-busy={creating}
					onClick={() => { void handleCreate(); }}
				>
					{creating && <BrailleSpinner label="Creating backup snapshot" />}
					Back up now
				</Button>
			</SettingsRow>
			{error && (
				<p role="alert" data-testid="backup-error" className="text-xs text-destructive">
					{error}
				</p>
			)}
			{loading ? (
				<p className="text-xs text-muted-foreground/70" data-testid="backups-loading">
					Loading backups…
				</p>
			) : backups.length === 0 ? (
				<p className="text-xs text-muted-foreground/70" data-testid="backups-empty">
					No snapshots yet.
				</p>
			) : (
				<ul data-testid="backups-list" className="divide-y divide-border/50 rounded-md border border-border/60 bg-muted/20">
					{backups.map((backup) => {
						const busy = deletingId === backup.id;
						return (
							<li
								key={backup.id}
								data-testid={`backup-item-${backup.id}`}
								className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
							>
								<div className="min-w-0">
									<div className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
										<span>{formatTimestamp(backup.createdAt)}</span>
										<span className="rounded bg-muted px-1.5 py-0.5 font-ui text-[10px] uppercase tracking-wider text-muted-foreground">
											{backup.trigger === "auto" ? "Auto" : "Manual"}
										</span>
										{backup.verified ? (
											<span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground" title="SHA-256 verified">
												<CheckIcon className="size-3" aria-hidden />
												Verified
											</span>
										) : (
											<span className="inline-flex items-center gap-0.5 text-[11px] text-warning">
												<AlertTriangleIcon className="size-3" aria-hidden />
												Unverified
											</span>
										)}
									</div>
									<div className="mt-0.5 text-muted-foreground/80">
										{backup.fileCount} {backup.fileCount === 1 ? "file" : "files"} · {formatBytes(backup.totalBytes)}
										{backup.includesPluginData ? " · includes plugin data" : ""}
									</div>
								</div>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									className="shrink-0 cursor-pointer text-muted-foreground hover:text-destructive disabled:cursor-not-allowed"
									data-testid={`backup-delete-${backup.id}`}
									aria-label={`Delete backup ${backup.id}`}
									disabled={creating || deletingId !== null}
									aria-busy={busy}
									onClick={() => { void handleDelete(backup); }}
								>
									{busy ? <BrailleSpinner label="Deleting backup" /> : <Trash2Icon className="size-3.5" aria-hidden />}
									Delete
								</Button>
							</li>
						);
					})}
				</ul>
			)}
		</SettingsGroup>
	);
}
