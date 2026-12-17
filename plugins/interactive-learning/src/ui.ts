export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
	const node = document.createElement(tag);
	if (text) node.textContent = text;
	if (className) node.className = className;
	return node;
}

export function button(text: string, action: () => void, className = "") {
	const node = el("button", text, className);
	node.type = "button";
	node.onclick = action;
	return node;
}

export function row(...children: HTMLElement[]) {
	const node = el("div", "", "il-row");
	node.append(...children);
	return node;
}

export function errorText(e: unknown) {
	return e instanceof Error ? e.message : "Something went wrong. Please try again.";
}
