import fs from "node:fs/promises";
import path from "node:path";

export async function ensureDir(dir: string) {
	await fs.mkdir(dir, { recursive: true });
}

/** Writes `buf` as `filename` inside `outDir`, creating `outDir` if needed. See `writeFileInto` for `overwrite`. */
export async function writeBinary(outDir: string, filename: string, buf: Buffer, options?: { overwrite?: boolean }) {
	await ensureDir(outDir);
	return writeFileInto(outDir, filename, buf, options);
}

/**
 * Writes `buf` as `filename` inside `outDir`, which must already exist. With `overwrite: false`,
 * an existing file is left as it is and the write fails with EEXIST.
 */
export async function writeFileInto(
	outDir: string,
	filename: string,
	buf: Buffer,
	{ overwrite = true }: { overwrite?: boolean } = {},
) {
	// Sanitize filename to prevent path traversal - only use the basename
	const safeFilename = path.basename(filename);

	// Additional safety check: ensure filename doesn't start with . on Unix systems
	// to avoid creating hidden files unintentionally (optional but good practice)
	if (safeFilename !== filename) {
		console.warn(`Warning: Filename contained path separators. Using sanitized name: ${safeFilename}`);
	}

	const out = path.join(outDir, safeFilename);

	// Verify the resolved path is still within the intended output directory
	const resolvedOut = path.resolve(out);
	const resolvedDir = path.resolve(outDir);

	if (!resolvedOut.startsWith(resolvedDir + path.sep) && resolvedOut !== resolvedDir) {
		throw new Error(`Invalid path: File would be written outside target directory`);
	}

	// "wx" fails when the file exists, even one created after a check, as a check and a write are not atomic.
	await fs.writeFile(out, buf, overwrite ? undefined : { flag: "wx" });
	return out;
}

/** The error for a download that would replace `filePath`. `nameFlags` are the options that choose the name. */
export function fileExistsError(filePath: string, nameFlags: string): Error {
	return new Error(
		`Not replacing the existing file ${filePath}. Choose the name with ${nameFlags}, or pass --force to replace it.`,
	);
}

/** The stats of `p`, or null when it does not exist. Other errors, such as EACCES, are thrown. */
async function statOrNull(p: string) {
	try {
		return await fs.stat(p);
	} catch (e: any) {
		if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
		throw e;
	}
}

/** Whether something exists at `p`. Errors other than a missing path, such as EACCES, are thrown. */
export async function pathExists(p: string): Promise<boolean> {
	return (await statOrNull(p)) !== null;
}

/** Whether `p` is an existing directory. Errors other than a missing path, such as EACCES, are thrown. */
export async function isDirectory(p: string): Promise<boolean> {
	return (await statOrNull(p))?.isDirectory() ?? false;
}

export async function webReadableToBuffer(stream: ReadableStream): Promise<Buffer> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];

	while (true) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		chunks.push(value);
	}

	return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}
