import type { PluginFrontendContext } from "learnharness-plugin-api";
import { registerBridge } from "./bridge.ts";
import { isBuiltIn, type Card, type Topic } from "./catalog.ts";
import { experiment } from "./experiment.ts";
import { button, el, row, errorText } from "./ui.ts";

export function activate(ctx: PluginFrontendContext) {
	ctx.registerView({ id: "explore", name: "Interactive Learning", async mount(container, signal) {
		const root = el("div", "", "il-root");
		container.append(root);
		if (ctx.app.pathname() === "/modules") return launcher(ctx, root, signal);
		const id = new URLSearchParams(location.search).get("moduleId");
		const back = el("a", "← Modules");
		back.href = "/modules";
		root.append(back);
		try {
			await experiment(ctx, root, signal, id, () => {
				if (location.protocol !== "file:") location.assign("/modules");
				else root.replaceChildren(back, el("h2", "Module deleted."));
			});
		} catch (error) { if (!signal.aborted) root.append(el("p", errorText(error))); }
	} });
	registerBridge(ctx);
}

function launcher(ctx: PluginFrontendContext, root: HTMLElement, signal: AbortSignal) {
	const search = el("input", "", "il-search");
	search.type = "search";
	search.placeholder = "Search modules or ask a question";
	search.setAttribute("aria-label", search.placeholder);
	const notice = el("p");
	notice.role = "alert";
	const results = el("div", "", "il-sections");
	const review = el("section", "", "il-review");
	review.hidden = true;
	root.append(search, notice, results, review);
	let sequence = 0, reviewing = 0, pending = "", opening = false, draftsOpen = false;
	const teach = (text: string) => button("Continue in Teach", () => ctx.app.openDraft({ mode: "teach", text }));
	function close() {
		reviewing++;
		if (pending) void ctx.call("cancel", pending).catch(() => {});
		pending = "";
		review.replaceChildren();
		review.hidden = true;
	}
	signal.addEventListener("abort", close, { once: true });
	function open(moduleId: string) {
		if (signal.aborted || opening) return;
		opening = true;
		ctx.app.openView("explore", { moduleId });
	}
	function buildGrid(name: string, cards: Card[]) {
		const grid = el("div", "", "il-shelf");
		for (const c of cards) {
			const item = el("div", "", "il-card-item");
			const slot = el("div", "", "il-slot");
			const card = button("", () => {
				if (opening) return;
				card.classList.add("il-insert");
				const delay = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 280;
				opening = true;
				setTimeout(() => { opening = false; open(c.moduleId); }, delay);
			}, "il-card");
			const art = el("span", "", "il-art il-" + c.scene);
			art.setAttribute("aria-hidden", "true");
			card.append(art, el("strong", c.title), el("small", isBuiltIn(c.moduleId) ? "Built-in" :
				c.collected ? "Collection" : "Draft · " + c.moduleId.slice(0, 8)));
			slot.append(card);
			item.append(slot);
			if (!isBuiltIn(c.moduleId)) {
				const editor = el("div", "", "il-card-editor");
				editor.hidden = true;
				let mode: "rename" | "delete" | null = null;
				const closeEditor = () => {
					mode = null;
					editor.hidden = true;
					editor.replaceChildren();
				};
				const toggleCol = button(c.collected ? "Remove" : "Add", async () => {
					toggleCol.disabled = true;
					notice.textContent = "";
					try {
						await ctx.call(c.collected ? "removeFromCollection" : "add", c.moduleId);
						void refresh();
					} catch (e) {
						notice.textContent = errorText(e);
						toggleCol.disabled = false;
					}
				});
				const renameBtn = button("Rename", () => {
					if (mode === "rename") { closeEditor(); return; }
					mode = "rename";
					notice.textContent = "";
					const input = el("input", "", "il-inline-input");
					input.type = "text";
					input.maxLength = 100;
					input.value = c.title;
					input.setAttribute("aria-label", "Rename " + c.title);
					const saveBtn = button("Save", async () => {
						saveBtn.disabled = true;
						notice.textContent = "";
						try {
							await ctx.call("rename", { moduleId: c.moduleId, title: input.value });
							void refresh();
						} catch (e) {
							notice.textContent = errorText(e);
							saveBtn.disabled = false;
						}
					}, "il-primary");
					const cancelBtn = button("Cancel", closeEditor);
					input.onkeydown = event => {
						if (event.key === "Enter") { event.preventDefault(); saveBtn.click(); }
						else if (event.key === "Escape") { event.preventDefault(); closeEditor(); }
					};
					editor.replaceChildren(input, row(saveBtn, cancelBtn));
					editor.hidden = false;
					input.focus();
					input.select();
				});
				const deleteBtn = button("Delete", () => {
					if (mode === "delete") { closeEditor(); return; }
					mode = "delete";
					notice.textContent = "";
					const confirmBtn = button("Confirm", async () => {
						confirmBtn.disabled = true;
						notice.textContent = "";
						try {
							await ctx.call("delete", c.moduleId);
							void refresh();
						} catch (e) {
							notice.textContent = errorText(e);
							confirmBtn.disabled = false;
						}
					}, "il-danger");
					const cancelBtn = button("Cancel", closeEditor);
					editor.replaceChildren(el("small", "Delete module and progress?"), row(confirmBtn, cancelBtn));
					editor.hidden = false;
				}, "il-danger");
				const actions = el("div", "", "il-card-actions");
				actions.append(toggleCol, renameBtn, deleteBtn);
				item.append(actions, editor);
			}
			grid.append(item);
		}
		if (!cards.length) grid.append(el("p", name === "Collection" ? "Modules you add will appear here." : "No matching modules."));
		return grid;
	}
	function shelf(name: string, cards: Card[]) {
		results.append(el("h2", name), buildGrid(name, cards));
	}
	function showTopics(parent: HTMLElement, topics: Topic[], isSearch = false) {
		for (const t of topics) {
			const item = el("article");
			const copy = el("div");
			copy.append(el("strong", t.question));
			if (t.reason) copy.append(el("p", t.reason));
			if (t.summary) copy.append(el("p", t.summary, "il-match-summary"));
			if (t.unavailable) copy.append(el("p", t.unavailable));
			const actions = row();
			if (!isSearch && t.match) {
				const match = t.match;
				actions.append(button("Open " + match.title, () => open(match.moduleId)));
			}
			if (t.unavailable) {
				actions.append(teach(t.question));
				if (t.canCheckWithModel) actions.append(button("Check with model", () => void request(t.question, true)));
			} else {
				actions.append(button("Create module", () => void request(t.question), "il-primary"));
			}
			item.append(copy, actions);
			parent.append(item);
		}
	}
	async function request(question?: string, modelCheck = false) {
		close();
		const current = reviewing;
		review.hidden = false;
		review.append(el("h2", question ?? "Additional suggestions"));
		review.scrollIntoView({ block: "nearest" });
		try {
			const payload = modelCheck ? { question, modelCheck: true } : { question };
			const data = await ctx.call<{ id: string; titles: string[]; checked: boolean }>("review", payload);
			if (current !== reviewing) { void ctx.call("cancel", data.id).catch(() => {}); return; }
			pending = data.id;
			review.append(el("p", (modelCheck ?
				"Ask your strong model whether any imported Source and available 3D simulation can demonstrate this question. " : "") +
				"Review the Session titles to include. A title may contain your opening message. This request uses your strong model and may incur costs."));
			const boxes = data.titles.map(title => {
				const label = el("label"), box = el("input");
				box.type = "checkbox";
				box.checked = data.checked;
				label.append(box, document.createTextNode(title));
				review.append(label);
				return box;
			});
			const cancel = button("Cancel", close);
			const submitLabel = modelCheck ? "Check with model" : question ? "Create module" : "Get suggestions";
			const submit = button(submitLabel, async () => {
				if (submit.disabled) return;
				submit.disabled = true;
				submit.textContent = "Working…";
				for (const box of boxes) box.disabled = true;
				try {
					const response = await ctx.call<{ moduleId?: string; topics?: Topic[] }>("submit", {
						id: data.id, selected: boxes.flatMap((b, i) => b.checked ? [i] : []),
					});
					if (current !== reviewing) return;
					close();
					if (response.moduleId) open(response.moduleId);
					else {
						review.hidden = false;
						review.append(el("h2", response.topics?.length ? "Additional suggestions" : "No additional suggestions."));
						showTopics(review, response.topics ?? []);
					}
				} catch (e) { failed(e); }
			}, "il-primary");
			review.append(row(submit, cancel));
			review.scrollIntoView({ block: "nearest" });
			submit.focus({ preventScroll: true });
		} catch (e) { failed(e); }
		function failed(e: unknown) {
			if (current !== reviewing) return;
			close();
			review.hidden = false;
			const error = el("p", errorText(e));
			error.role = "alert";
			review.append(error);
			if (question) review.append(teach(question));
		}
	}
	async function refresh() {
		close();
		notice.textContent = "";
		const id = ++sequence;
		const query = search.value;
		results.replaceChildren();
		try {
			const { cards, drafts = [], topics } = await ctx.call<{ cards: Card[]; drafts?: Card[]; topics: Topic[] }>("search", query);
			if (signal.aborted || sequence !== id) return;
			if (query.trim()) {
				shelf("Search results", cards);
				showTopics(results, topics, true);
			} else {
				shelf("Built-in modules", cards.filter(c => isBuiltIn(c.moduleId)));
				shelf("Collection", cards.filter(c => c.collected));
				if (drafts.length) {
					const details = el("details", "", "il-drafts");
					details.open = draftsOpen;
					details.ontoggle = () => { draftsOpen = details.open; };
					details.append(el("summary", `Saved drafts (${drafts.length})`), buildGrid("Saved drafts", drafts));
					results.append(details);
				}
				results.append(row(el("h2", "Recommended"), button("Additional suggestions", () => void request())));
				showTopics(results, topics);
			}
		} catch (e) {
			if (!signal.aborted && sequence === id) results.append(el("p", errorText(e)), button("Retry", refresh));
		}
	}
	const initialQuery = new URLSearchParams(location.search).get("q")?.trim();
	if (initialQuery) search.value = initialQuery;
	search.oninput = refresh;
	void refresh();
}
