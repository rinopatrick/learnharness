"use client";

import Link from "next/link";
import { useRef } from "react";
import { usePathname } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary } from "./plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { PluginMountPoint, usePlugins } from "@/components/plugins";
import { SettingsIcon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { PluginTopBarActions } from "@/components/plugin-chrome";
import { usePluginShortcutPage } from "@/components/plugin-shortcuts";
import { Hint } from "@/components/ui/hint";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Button } from "@/components/ui/button";
import { useDesktopModules } from "./desktop-modules";

export function PluginViewScreen({ pluginId, viewId, launcher = false, moduleId }: {
	pluginId: string; viewId: string; launcher?: boolean; moduleId?: string;
}) {
	const desktop = useDesktopModules();
	const modules = pluginId === "interactive-learning";
	const { snapshot } = usePlugins();
	const { open } = useSettingsDialog();
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLElement>(null);
	const viewPath = launcher ? "/modules" : `/plugins/${encodeURIComponent(pluginId)}/${encodeURIComponent(viewId)}`;
	const plugin = snapshot.plugins.find(item => item.info.id === pluginId);
	const view = plugin?.views.find(item => item.id === viewId);
	const loading = snapshot.loading || plugin?.phase === "loading";
	const invalidModule = modules && !launcher && (!moduleId || viewId !== "explore");
	const available = !loading && !!view && !!plugin?.info.enabled &&
		(!modules || (desktop && plugin.info.origin === "core" && !invalidModule));
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === viewPath, viewKey: viewPath, bodyRef, frameRef, panelRef,
		panelView: ["plugin-view", pluginId, viewId], panelAvailable: available });
	usePluginShortcutPage(viewPath, () => available && pathname === viewPath
		? { surface: "plugin-view", pluginId, viewId } : undefined);
	const unavailable = !plugin ? "Plugin is not installed." : !plugin.info.enabled ? "This plugin is disabled." : "This plugin view is not available.";
	return <div ref={frameRef} data-page-frame="" className="flex h-dvh min-w-0">
		<div className="flex min-w-0 flex-1 flex-col">
		<TopBar companionReveal={<RightPanelRevealButton target={surfaceTarget} />}>
			<h1 data-plugin-chrome-title className="min-w-0 truncate font-title text-3xl tracking-tight">{launcher ? "Modules" : view?.name ?? plugin?.info.manifest?.name ?? "Plugin"}</h1>
			<div className="min-w-4 flex-1" aria-hidden="true" />
			<PluginTopBarActions context={{ placement: "top-bar", surface: "plugin-view", pluginId, viewId }}
				surfaceTarget={available ? surfaceTarget : undefined} />
			<Hint label="Plugin settings" side="bottom">
				<Button variant="ghost" size="icon" aria-label="Plugin settings" title="Plugin settings" className="shrink-0" onClick={() => open(`plugin:${pluginId}`)}><SettingsIcon className="size-4" /></Button>
			</Hint>
		</TopBar>
		<div ref={bodyRef} data-page-main-body="" className="relative flex min-h-0 min-w-0 flex-1">
			<div data-plugin-view-scroll="" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
				{snapshot.error && <p role="alert" className="px-5 py-3 text-xs text-destructive">{snapshot.error}</p>}
				{plugin?.error && <p role="alert" className="px-5 py-3 text-xs text-destructive">{plugin.error}</p>}
				{modules && !desktop ? <p className="p-5">Modules are available in the LearnHarness desktop app.</p>
					: loading ? <p role="status" className="px-5 py-4 text-xs text-muted-foreground">Loading plugin…</p>
					: invalidModule ? <div className="p-5">Invalid module link. <Link href="/modules" className="underline">Back to Modules</Link></div>
					: modules && plugin?.info.origin === "core" && !plugin.info.enabled ?
						<div className="m-auto max-w-lg space-y-4 px-6 py-12">
							<h2 className="font-title text-3xl">Interactive Learning</h2>
							<p>Explore 3D experiments, compare results and create modules from your imported notes. Enable Interactive Learning in Settings → Core plugins.</p>
							<Button onClick={() => open("core-plugins")}>Open Core plugins</Button>
						</div>
					: available && plugin && view ? <PluginMountPoint key={`${viewPath}/${moduleId ?? ""}/${plugin.info.revision}`} pluginId={pluginId} mount={view.mount} label={view.name} />
						: <div className="px-5 py-4 text-sm text-muted-foreground"><p>{unavailable}</p><Link href="/" className="mt-3 inline-block underline">Back to home</Link></div>}
			</div>
			<SurfaceRegion target={surfaceTarget} />
		</div>
		</div>
		<RightPanelRegion regionRef={panelRef} />
	</div>;
}
