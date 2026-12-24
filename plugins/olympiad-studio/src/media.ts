export const ALLOWED_DIAGRAM_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type DiagramMimeType = (typeof ALLOWED_DIAGRAM_MIME_TYPES)[number];

export const MAX_DIAGRAM_CAPTION_LENGTH = 300;
export const MAX_DIAGRAM_BYTES = 2 * 1024 * 1024;
export const MAX_WORKSPACE_PATH_LENGTH = 1024;

const DIAGRAM_MIME_SET: ReadonlySet<string> = new Set(ALLOWED_DIAGRAM_MIME_TYPES);

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const WHITESPACE_PATTERN = /\s/;
const ISO_TIMESTAMP_PATTERN =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const DATA_IMAGE_URI_PATTERN =
	/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const SELF_IMAGE_PATH_PATTERN =
	/^\/(?!\/)(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(png|jpe?g|webp|gif)$/i;

export function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
	const actual = Object.keys(record);
	if (actual.length !== keys.length) return false;
	for (const key of keys) {
		if (!Object.hasOwn(record, key)) return false;
	}
	return true;
}

export function isValidIsoTimestamp(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length <= 64 &&
		ISO_TIMESTAMP_PATTERN.test(value) &&
		Number.isFinite(Date.parse(value))
	);
}

export function isDiagramMimeType(value: unknown): value is DiagramMimeType {
	return typeof value === "string" && DIAGRAM_MIME_SET.has(value);
}

function extensionToMimeType(ext: string): DiagramMimeType | undefined {
	switch (ext.toLowerCase()) {
		case "png":
			return "image/png";
		case "jpg":
		case "jpeg":
			return "image/jpeg";
		case "webp":
			return "image/webp";
		case "gif":
			return "image/gif";
		default:
			return undefined;
	}
}

function decodedBase64Bytes(payload: string): number | null {
	if (!payload || payload.length % 4 !== 0) return null;
	const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
	const decodedBytes = (payload.length / 4) * 3 - padding;
	return decodedBytes > 0 ? decodedBytes : null;
}

export interface ParsedBase64DataImage {
	readonly mimeType: DiagramMimeType;
	readonly data: string;
	readonly decodedBytes: number;
}

export function estimateDataUriBytes(src: string): number | null {
	const dataMatch = DATA_IMAGE_URI_PATTERN.exec(src);
	if (!dataMatch) return null;
	return decodedBase64Bytes(dataMatch[2] ?? "");
}

export function parseBase64DataImageUri(src: unknown): ParsedBase64DataImage | null {
	if (typeof src !== "string" || src.length === 0) return null;
	if (CONTROL_CHAR_PATTERN.test(src) || WHITESPACE_PATTERN.test(src) || src.includes("\\")) {
		return null;
	}
	const dataMatch = DATA_IMAGE_URI_PATTERN.exec(src);
	if (!dataMatch) return null;
	const mimeType = dataMatch[1] as DiagramMimeType;
	const data = dataMatch[2] ?? "";
	const decodedBytes = decodedBase64Bytes(data);
	if (decodedBytes === null || decodedBytes > MAX_DIAGRAM_BYTES) return null;
	return {
		mimeType,
		data,
		decodedBytes,
	};
}

export function isValidCspImageSrc(src: unknown, mimeType?: DiagramMimeType): src is string {
	if (typeof src !== "string" || src.length === 0) return false;
	if (CONTROL_CHAR_PATTERN.test(src) || WHITESPACE_PATTERN.test(src) || src.includes("\\")) {
		return false;
	}

	const parsedData = parseBase64DataImageUri(src);
	if (parsedData !== null) {
		return mimeType === undefined || parsedData.mimeType === mimeType;
	}
	if (src.startsWith("data:")) return false;

	if (src.length > MAX_WORKSPACE_PATH_LENGTH) return false;
	const pathMatch = SELF_IMAGE_PATH_PATTERN.exec(src);
	if (!pathMatch) return false;

	const segments = src.slice(1).split("/");
	if (segments.some((segment) => segment === "." || segment === "..")) {
		return false;
	}

	const ext = pathMatch[1];
	const detectedMime = ext ? extensionToMimeType(ext) : undefined;
	if (!detectedMime) return false;
	if (mimeType !== undefined && detectedMime !== mimeType) return false;
	return true;
}
