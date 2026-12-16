// A link names one local record. Never navigate to a URL supplied by another app.
function moduleIdFromArgs(args) {
	for (const arg of args) {
		const match = typeof arg === "string" && /^learnharness:\/\/modules\/([A-Za-z0-9_-]+)$/.exec(arg);
		if (match) return match[1];
	}
}

function moduleLinks() {
	let pending;
	let ready;
	function flush() {
		if (pending && ready && !ready.isDestroyed()) {
			ready.send("lh:module-link", pending);
			pending = undefined;
		}
	}
	return {
		receive(args) {
			const id = moduleIdFromArgs(args);
			if (!id) return false;
			pending = id;
			flush();
			return true;
		},
		attach(sender) { ready = sender; flush(); },
		detach(sender) { if (ready === sender) ready = undefined; },
	};
}

module.exports = { moduleIdFromArgs, moduleLinks };
