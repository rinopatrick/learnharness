import { PluginViewScreen } from "@/components/plugin-view";

export default async function PluginPage({ params, searchParams }: {
	params: Promise<{ pluginId: string; viewId: string }>;
	searchParams: Promise<{ moduleId?: string | string[] }>;
}) {
	const { pluginId, viewId } = await params;
	const id = pluginId === "interactive-learning" ? (await searchParams).moduleId : undefined;
	return <PluginViewScreen pluginId={pluginId} viewId={viewId}
		moduleId={typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id) ? id : undefined} />;
}
