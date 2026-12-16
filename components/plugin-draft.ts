type Draft = { mode: "teach" | "practice"; text: string };

// Window-local, single use. Only a correlation ID travels through the router.
let pending: (Draft & { id: string }) | undefined;

export function preparePluginDraft({ mode, text }: Draft) {
	if ((mode !== "teach" && mode !== "practice") || typeof text !== "string" || !text.trim()) {
		throw new Error("Invalid composer draft");
	}
	const id = crypto.randomUUID();
	pending = { id, mode, text };
	return `/chat/new?${mode === "practice" ? "mode=practice&" : ""}draft=${id}`;
}

export function takePluginDraft(id: string, mode: Draft["mode"]) {
	if (!pending || pending.id !== id || pending.mode !== mode) return;
	const { text } = pending;
	pending = undefined;
	return text;
}
