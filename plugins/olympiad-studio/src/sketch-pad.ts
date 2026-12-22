import type { PluginFrontendContext } from "learnharness-plugin-api";
import { isValidCspImageSrc } from "./media.ts";
import type { TaskSubpart } from "./tasks.ts";
import { el, mountButton, openStudioDialog, wrapField } from "./ui-helpers.ts";

export interface SketchPoint {
	readonly x: number;
	readonly y: number;
}

export interface SketchStroke {
	readonly color: string;
	readonly width: number;
	readonly points: readonly SketchPoint[];
}

export interface SketchState {
	readonly strokes: readonly SketchStroke[];
	readonly activeStroke: SketchStroke | null;
}

export interface SketchPadSavePayload {
	readonly dataUrl: string;
	readonly mimeType: "image/png";
	readonly caption: string;
	readonly subpartId?: string;
}

export interface SketchPadDialogDeps {
	ctx: PluginFrontendContext;
	parentSignal: AbortSignal;
	subparts: readonly TaskSubpart[];
	initialCaption?: string;
	initialSubpartId?: string;
	onSave: (payload: SketchPadSavePayload) => Promise<void>;
}

const SKETCH_WIDTH = 720;
const SKETCH_HEIGHT = 440;
const MOUSE_FALLBACK_SUPPRESS_MS = 500;

const SKETCH_COLORS = [
	{ hex: "#111827", label: "Black", className: "os-sketch-swatch-black" },
	{ hex: "#1d4ed8", label: "Blue", className: "os-sketch-swatch-blue" },
	{ hex: "#dc2626", label: "Red", className: "os-sketch-swatch-red" },
] as const;

const SKETCH_WIDTHS = [2, 4, 6] as const;

export function createSketchState(): SketchState {
	return { strokes: [], activeStroke: null };
}

export function beginSketchStroke(
	state: SketchState,
	point: SketchPoint,
	color: string,
	width: number,
): SketchState {
	const committed = state.activeStroke ? [...state.strokes, state.activeStroke] : state.strokes;
	return {
		strokes: committed,
		activeStroke: {
			color,
			width,
			points: [{ x: point.x, y: point.y }],
		},
	};
}

export function extendSketchStroke(state: SketchState, point: SketchPoint): SketchState {
	if (!state.activeStroke) return state;
	return {
		strokes: state.strokes,
		activeStroke: {
			color: state.activeStroke.color,
			width: state.activeStroke.width,
			points: [...state.activeStroke.points, { x: point.x, y: point.y }],
		},
	};
}

export function finishSketchStroke(state: SketchState): SketchState {
	if (!state.activeStroke) return state;
	return {
		strokes: [...state.strokes, state.activeStroke],
		activeStroke: null,
	};
}

export function undoSketchStroke(state: SketchState): SketchState {
	if (state.activeStroke) {
		return { strokes: state.strokes, activeStroke: null };
	}
	if (state.strokes.length === 0) return state;
	return {
		strokes: state.strokes.slice(0, -1),
		activeStroke: null,
	};
}

export function clearSketchState(): SketchState {
	return createSketchState();
}

export function hasSketchInk(state: SketchState): boolean {
	if (state.activeStroke && state.activeStroke.points.length > 0) return true;
	return state.strokes.some((stroke) => stroke.points.length > 0);
}

function pointFromEvent(canvas: HTMLCanvasElement, event: Event): SketchPoint {
	const e = event as Partial<MouseEvent>;
	const rawX = typeof e.clientX === "number" && Number.isFinite(e.clientX) ? e.clientX : 0;
	const rawY = typeof e.clientY === "number" && Number.isFinite(e.clientY) ? e.clientY : 0;
	const rect =
		typeof canvas.getBoundingClientRect === "function" ? canvas.getBoundingClientRect() : null;
	if (rect && rect.width > 0 && rect.height > 0) {
		return {
			x: Math.max(0, Math.min(SKETCH_WIDTH, ((rawX - rect.left) / rect.width) * SKETCH_WIDTH)),
			y: Math.max(0, Math.min(SKETCH_HEIGHT, ((rawY - rect.top) / rect.height) * SKETCH_HEIGHT)),
		};
	}
	return {
		x: Math.max(0, Math.min(SKETCH_WIDTH, rawX)),
		y: Math.max(0, Math.min(SKETCH_HEIGHT, rawY)),
	};
}

function renderSketchToCanvas(
	context2d: CanvasRenderingContext2D | null,
	state: SketchState,
): void {
	if (!context2d) return;
	context2d.fillStyle = "#ffffff";
	context2d.fillRect(0, 0, SKETCH_WIDTH, SKETCH_HEIGHT);

	const allStrokes = state.activeStroke ? [...state.strokes, state.activeStroke] : state.strokes;
	for (const stroke of allStrokes) {
		const first = stroke.points[0];
		if (!first) continue;
		context2d.strokeStyle = stroke.color;
		context2d.fillStyle = stroke.color;
		context2d.lineWidth = stroke.width;
		context2d.lineCap = "round";
		context2d.lineJoin = "round";

		if (stroke.points.length === 1) {
			context2d.beginPath();
			context2d.arc(first.x, first.y, stroke.width / 2, 0, Math.PI * 2);
			context2d.fill();
			continue;
		}

		context2d.beginPath();
		context2d.moveTo(first.x, first.y);
		for (let i = 1; i < stroke.points.length; i++) {
			const pt = stroke.points[i];
			if (pt) context2d.lineTo(pt.x, pt.y);
		}
		context2d.stroke();
	}
}

export function openSketchPadDialog(deps: SketchPadDialogDeps): void {
	const { ctx, parentSignal, subparts, initialCaption, initialSubpartId, onSave } = deps;
	if (parentSignal.aborted || ctx.signal.aborted) return;

	openStudioDialog(
		ctx.ui,
		ctx.signal,
		"Capture sketch",
		parentSignal,
		({ body, actions, signal: dialogSignal, run, setError, close }) => {
			let state = createSketchState();
			let activeColor: string = SKETCH_COLORS[0].hex;
			let activeWidth: number = SKETCH_WIDTHS[0];
			let activeInputMode: "pointer" | "mouse" | null = null;
			let activePointerId: number | null = null;
			let lastPointerAt = 0;

			const toolbar = el("div", "os-sketch-toolbar");
			const swatchesGroup = el("div", "os-sketch-swatches");
			swatchesGroup.setAttribute("role", "group");
			swatchesGroup.setAttribute("aria-label", "Ink color");

			const swatchButtons: HTMLButtonElement[] = [];
			const syncSwatchSelection = (): void => {
				for (const btn of swatchButtons) {
					const selected = btn.dataset.sketchColor === activeColor;
					btn.setAttribute("aria-pressed", selected ? "true" : "false");
					btn.dataset.selected = selected ? "true" : "false";
				}
			};

			for (const swatch of SKETCH_COLORS) {
				const btn = el("button", `os-sketch-swatch ${swatch.className}`, swatch.label);
				btn.type = "button";
				btn.dataset.sketchColor = swatch.hex;
				btn.addEventListener(
					"click",
					() => {
						activeColor = swatch.hex;
						syncSwatchSelection();
					},
					{ signal: dialogSignal },
				);
				swatchButtons.push(btn);
				swatchesGroup.append(btn);
			}
			syncSwatchSelection();

			const widthSelect = el("select", "os-input os-sketch-width");
			widthSelect.name = "sketchWidth";
			widthSelect.setAttribute("aria-label", "Stroke width");
			for (const width of SKETCH_WIDTHS) {
				const option = el("option", undefined, `${width} px`);
				option.value = String(width);
				if (width === activeWidth) option.selected = true;
				widthSelect.append(option);
			}
			widthSelect.addEventListener(
				"change",
				() => {
					const parsed = Number(widthSelect.value);
					if ((SKETCH_WIDTHS as readonly number[]).includes(parsed)) {
						activeWidth = parsed;
					}
				},
				{ signal: dialogSignal },
			);

			const toolbarActions = el("div", "os-actions");
			toolbar.append(swatchesGroup, widthSelect, toolbarActions);

			const canvas = el("canvas", "os-sketch-canvas");
			canvas.width = SKETCH_WIDTH;
			canvas.height = SKETCH_HEIGHT;
			canvas.setAttribute("width", String(SKETCH_WIDTH));
			canvas.setAttribute("height", String(SKETCH_HEIGHT));
			canvas.setAttribute("aria-label", "Sketch canvas");

			const context2d =
				typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;

			const statusLine = el("p", "os-muted os-sketch-status");

			const redrawAndSync = (): void => {
				renderSketchToCanvas(context2d, state);
				const count = state.strokes.length + (state.activeStroke ? 1 : 0);
				canvas.dataset.osStrokeCount = String(count);
				statusLine.textContent =
					count === 0
						? "Draw on the canvas using mouse, pen, or touch."
						: count === 1
							? "1 stroke"
							: `${count} strokes`;
				const hasInk = hasSketchInk(state);
				undoBtn.update({ disabled: !hasInk });
				clearBtn.update({ disabled: !hasInk });
			};

			const undoBtn = mountButton(
				ctx.ui,
				toolbarActions,
				"Undo",
				() => {
					state = undoSketchStroke(state);
					activeInputMode = null;
					activePointerId = null;
					redrawAndSync();
				},
				dialogSignal,
				{ variant: "outline", disabled: true },
			);

			const clearBtn = mountButton(
				ctx.ui,
				toolbarActions,
				"Clear",
				() => {
					state = clearSketchState();
					activeInputMode = null;
					activePointerId = null;
					redrawAndSync();
				},
				dialogSignal,
				{ variant: "outline", disabled: true },
			);

			const finishPointerGesture = (event: Event): void => {
				if (activeInputMode !== "pointer") return;
				const pe = event as Partial<PointerEvent>;
				if (
					activePointerId !== null &&
					typeof pe.pointerId === "number" &&
					pe.pointerId !== activePointerId
				) {
					return;
				}
				lastPointerAt = Date.now();
				state = finishSketchStroke(state);
				activeInputMode = null;
				activePointerId = null;
				redrawAndSync();
			};

			const finishMouseGesture = (): void => {
				if (activeInputMode !== "mouse") return;
				state = finishSketchStroke(state);
				activeInputMode = null;
				redrawAndSync();
			};

			canvas.addEventListener(
				"pointerdown",
				(event) => {
					const pe = event as Partial<PointerEvent>;
					if (typeof pe.button === "number" && pe.button !== 0) return;
					if (activeInputMode !== null) return;
					activeInputMode = "pointer";
					activePointerId = typeof pe.pointerId === "number" ? pe.pointerId : null;
					lastPointerAt = Date.now();
					if (activePointerId !== null && typeof canvas.setPointerCapture === "function") {
						try {
							canvas.setPointerCapture(activePointerId);
						} catch {
						}
					}
					setError("");
					state = beginSketchStroke(state, pointFromEvent(canvas, event), activeColor, activeWidth);
					redrawAndSync();
				},
				{ signal: dialogSignal },
			);

			canvas.addEventListener(
				"pointermove",
				(event) => {
					if (activeInputMode !== "pointer") return;
					const pe = event as Partial<PointerEvent>;
					if (
						activePointerId !== null &&
						typeof pe.pointerId === "number" &&
						pe.pointerId !== activePointerId
					) {
						return;
					}
					state = extendSketchStroke(state, pointFromEvent(canvas, event));
					redrawAndSync();
				},
				{ signal: dialogSignal },
			);

			canvas.addEventListener("pointerup", finishPointerGesture, { signal: dialogSignal });
			canvas.addEventListener("pointercancel", finishPointerGesture, { signal: dialogSignal });

			canvas.addEventListener(
				"mousedown",
				(event) => {
					const pe = event as Partial<MouseEvent>;
					if (typeof pe.button === "number" && pe.button !== 0) return;
					if (activeInputMode !== null) return;
					// Ignore synthetic mouse events emitted after a pointerdown/pointerup gesture.
					if (Date.now() - lastPointerAt < MOUSE_FALLBACK_SUPPRESS_MS) return;
					activeInputMode = "mouse";
					setError("");
					state = beginSketchStroke(state, pointFromEvent(canvas, event), activeColor, activeWidth);
					redrawAndSync();
				},
				{ signal: dialogSignal },
			);

			canvas.addEventListener(
				"mousemove",
				(event) => {
					if (activeInputMode !== "mouse") return;
					state = extendSketchStroke(state, pointFromEvent(canvas, event));
					redrawAndSync();
				},
				{ signal: dialogSignal },
			);

			canvas.addEventListener("mouseup", finishMouseGesture, { signal: dialogSignal });
			canvas.ownerDocument?.addEventListener("pointerup", finishPointerGesture, {
				signal: dialogSignal,
			});
			canvas.ownerDocument?.addEventListener("mouseup", finishMouseGesture, {
				signal: dialogSignal,
			});

			const captionInput = el("input", "os-input");
			captionInput.type = "text";
			captionInput.name = "sketchCaption";
			captionInput.placeholder = "Optional caption (e.g. Auxiliary circle construction)";
			captionInput.value = initialCaption ?? "";

			let subpartSelect: HTMLSelectElement | null = null;
			if (subparts.length > 0) {
				subpartSelect = el("select", "os-input");
				subpartSelect.name = "sketchSubpartId";
				const wholeOption = el("option", undefined, "Whole task");
				wholeOption.value = "";
				subpartSelect.append(wholeOption);
				for (const part of subparts) {
					const opt = el("option", undefined, part.label);
					opt.value = part.id;
					if (initialSubpartId && part.id === initialSubpartId) {
						opt.selected = true;
					}
					subpartSelect.append(opt);
				}
			}

			body.append(toolbar, canvas, statusLine);
			wrapField(body, "Caption", captionInput);
			if (subpartSelect) {
				wrapField(body, "Sub-part", subpartSelect);
			}

			redrawAndSync();

			mountButton(
				ctx.ui,
				actions,
				"Save sketch",
				run(async () => {
					if (state.activeStroke) {
						state = finishSketchStroke(state);
						activeInputMode = null;
						activePointerId = null;
						redrawAndSync();
					}
					if (!hasSketchInk(state)) {
						setError("Draw at least one stroke before saving.");
						return;
					}
					if (typeof canvas.toDataURL !== "function") {
						throw new Error("Canvas PNG export is unavailable in this environment.");
					}
					const dataUrl = canvas.toDataURL("image/png");
					if (!isValidCspImageSrc(dataUrl, "image/png")) {
						throw new Error(
							"Captured sketch failed CSP PNG validation. Expected a base64 data:image/png URL up to 2 MiB.",
						);
					}
					const caption = captionInput.value.trim();
					const subpartId = subpartSelect && subpartSelect.value ? subpartSelect.value : undefined;
					await onSave({
						dataUrl,
						mimeType: "image/png",
						caption,
						...(subpartId ? { subpartId } : {}),
					});
					if (!dialogSignal.aborted) {
						close();
					}
				}),
				dialogSignal,
				{ variant: "default" },
			);
		},
		{ dialogClassName: "os-sketch-dialog" },
	);
}
