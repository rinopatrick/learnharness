import type { PluginFrontendContext } from "learnharness-plugin-api";
import { pilot, type Card, type Topic } from "./catalog.ts";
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
		try { await experiment(ctx, root, signal, id); }
		catch (error) { if (!signal.aborted) root.append(el("p", errorText(error))); }
	} });
}

function launcher(ctx: PluginFrontendContext, root: HTMLElement, signal: AbortSignal) {
	const search = el("input", "", "il-search");
	search.type = "search";
	search.placeholder = "Search modules or ask a question";
	search.setAttribute("aria-label", search.placeholder);
	const results = el("div", "", "il-sections");
	const review = el("section", "", "il-review");
	review.hidden = true;
	root.append(search, results, review);
	let sequence = 0, reviewing = 0, pending = "", opening = false;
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
	function shelf(name: string, cards: Card[]) {
		const grid = el("div", "", "il-shelf");
		for (const c of cards) {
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
			card.append(art, el("strong", c.title), el("small", c.moduleId === pilot.moduleId ? "Built-in" :
				c.collected ? "Collection" : "Draft · " + c.moduleId.slice(0, 8)));
			slot.append(card);
			grid.append(slot);
		}
		if (!cards.length) grid.append(el("p", name === "Collection" ? "Modules you add will appear here." : "No matching modules."));
		results.append(el("h2", name), grid);
	}
	function showTopics(parent: HTMLElement, topics: Topic[], isSearch = false) {
		for (const t of topics) {
			const item = el("article");
			const copy = el("div");
			copy.append(el("strong", t.question));
			if (t.reason) copy.append(el("p", t.reason));
			if (t.unavailable) copy.append(el("p", t.unavailable));
			const actions = row();
			if (!isSearch && t.match) {
				const match = t.match;
				actions.append(button("Open " + match.title, () => open(match.moduleId)));
			}
			actions.append(t.unavailable ? teach(t.question) : button("Create module", () => void request(t.question), "il-primary"));
			item.append(copy, actions);
			parent.append(item);
		}
	}
	async function request(question?: string) {
		close();
		const current = reviewing;
		review.hidden = false;
		review.append(el("h2", question ?? "Additional suggestions"));
		review.scrollIntoView({ block: "nearest" });
		try {
			const data = await ctx.call<{ id: string; titles: string[]; checked: boolean }>("review", { question });
			if (current !== reviewing) { void ctx.call("cancel", data.id).catch(() => {}); return; }
			pending = data.id;
			review.append(el("p", "Review the Session titles to include. A title may contain your opening message. This request uses your strong model and may incur costs."));
			const boxes = data.titles.map(title => {
				const label = el("label"), box = el("input");
				box.type = "checkbox";
				box.checked = data.checked;
				label.append(box, document.createTextNode(title));
				review.append(label);
				return box;
			});
			const cancel = button("Cancel", close);
			const submit = button(question ? "Create module" : "Get suggestions", async () => {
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
		const id = ++sequence;
		const query = search.value;
		results.replaceChildren();
		try {
			const { cards, topics } = await ctx.call<{ cards: Card[]; topics: Topic[] }>("search", query);
			if (signal.aborted || sequence !== id) return;
			if (query.trim()) {
				shelf("Search results", cards);
				showTopics(results, topics, true);
			} else {
				shelf("Built-in modules", cards.filter(c => c.moduleId === pilot.moduleId));
				shelf("Collection", cards.filter(c => c.collected));
				results.append(row(el("h2", "Recommended"), button("Additional suggestions", () => void request())));
				showTopics(results, topics);
			}
		} catch (e) {
			if (!signal.aborted && sequence === id) results.append(el("p", errorText(e)), button("Retry", refresh));
		}
	}
	search.oninput = refresh;
	void refresh();
}
