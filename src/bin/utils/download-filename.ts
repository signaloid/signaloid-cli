import path from "path";

/**
 * Picks the filename for a download, preferring what the Signaloid Cloud Compute Engine says.
 * Falls back to the caller's name, then to the object key in the URL, which can be opaque,
 * then to `download.bin`.
 */
export function resolveDownloadFilename(
	headers: Headers | undefined,
	url: string | undefined,
	fallback: string | null,
): string {
	return (
		filenameFromHeaders(headers) ?? fallback ?? (url === undefined ? null : filenameFromUrl(url)) ?? "download.bin"
	);
}

function filenameFromHeaders(headers: Headers | undefined): string | null {
	const header = headers?.get("content-disposition");
	if (!header) {
		return null;
	}

	const extended = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(header);
	if (extended) {
		return safeBasename(decodeURIComponentSafe(extended[1].trim()));
	}

	const quoted = /filename\s*=\s*"([^"]*)"/i.exec(header);
	if (quoted) {
		return safeBasename(quoted[1]);
	}

	const bare = /filename\s*=\s*([^;]+)/i.exec(header);
	if (bare) {
		return safeBasename(bare[1].trim());
	}

	return null;
}

function filenameFromUrl(url: string): string | null {
	try {
		return safeBasename(decodeURIComponentSafe(new URL(url).pathname));
	} catch {
		return null;
	}
}

/** Strips any directory part so a server value cannot escape the output directory. */
export function safeBasename(value: string): string | null {
	const base = path.basename(value.replace(/\\/g, "/").trim());
	if (base === "" || base === "." || base === "..") {
		return null;
	}
	return base;
}

function decodeURIComponentSafe(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}
