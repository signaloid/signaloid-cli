import { Command } from "commander";
import { createSpinner } from "../../utils/spinner";
import fs from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "../../utils/config";
import { makeClient } from "../../utils/sdk";
import { toBuffer } from "../../utils/binary";
import { fileExistsError, isDirectory, pathExists, webReadableToBuffer, writeFileInto } from "../../utils/fsx";
import { resolveDownloadFilename, safeBasename } from "../../utils/download-filename";
import {
	OutputFormat,
	createCustomTable,
	parseColumns,
	showAvailableColumns,
	finishListingSpinner,
	fetchWithPagination,
	printListing,
	printListingTable,
	addPaginationOptions,
	limitHelp,
	formatOption,
} from "../../utils/output";
import { FileItem } from "@signaloid/scce-sdk";
import { handleCliError } from "../../utils/error-handler";
import { useGhStyleHelp, addLearnMore } from "../../utils/help-formatter";
import { printData } from "../../utils/verbosity";
import { usageError } from "../../utils/exit-codes";

/**
 * Registers the 'files' command and subcommands for managing files in cloud storage.
 *
 * This command provides comprehensive file management functionality including
 * listing directories, viewing file metadata, uploading, downloading, and deleting files.
 *
 * Available subcommands:
 * - list (alias: ls): List files in a directory with optional pagination
 * - get (alias: stat): Get file metadata without downloading the file
 * - upload: Upload a local file to cloud storage
 * - download: Download a file from cloud storage to local filesystem
 * - mkdir: Create a directory (virtual folder)
 * - delete (alias: rm): Delete a file or directory from cloud storage
 *
 * @param program - The Commander program instance to register commands with
 *
 * @example
 * ```
 * signaloid-cli files list --path datasets/
 * signaloid-cli files get --path datasets/myfile.csv
 * signaloid-cli files upload --path datasets/data.csv --from ./data.csv
 * signaloid-cli files download --path datasets/data.csv
 * signaloid-cli files download --path datasets/data.csv --out ./local.csv
 * signaloid-cli files mkdir --path datasets/newfolder/
 * signaloid-cli files delete --path datasets/old-file.csv
 * ```
 */
export default function files(program: Command) {
	const cmd = program.command("files").description("Upload, download, and manage files in cloud storage");
	useGhStyleHelp(cmd);
	addLearnMore(cmd, "https://docs.signaloid.io/docs/api/signaloid-cli/intro");

	addPaginationOptions(cmd.command("list"), { limitHelp: limitHelp(100) })
		.alias("ls")
		.description("List files (optionally under a path)")
		.option("--path <p>", "Directory path (e.g., 'datasets/' )")
		.addOption(formatOption())
		.option("--columns <cols>", "Columns to display (comma-separated) or 'help' to see available columns")
		.action(async (opts) => {
			// Show column help if requested
			if (opts.columns === "help") {
				showAvailableColumns("files");
				return;
			}

			const spinner = createSpinner("Listing files...");
			try {
				const client = makeClient(await loadConfig());

				const result = await fetchWithPagination(
					(query) => client.files.list({ path: opts.path, ...query }),
					"Files",
					opts,
				);

				finishListingSpinner(spinner, result);

				const format = (opts.format || "json") as OutputFormat;
				if (format === "json") {
					printListing("Files", result);
				} else {
					const selectedColumns = parseColumns(opts.columns);
					printListingTable("files", result, selectedColumns);
				}
			} catch (e: any) {
				spinner.fail("Failed to list files");
				await handleCliError(e);
			}
		});

	cmd.command("get")
		.alias("stat")
		.description("Get file metadata (no download)")
		.requiredOption("--path <path>", "Path")
		.action(async (opts) => {
			const p = String(opts.path);
			const spinner = createSpinner("Fetching metadata...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.files.get(p, false); // FileItem
				spinner.succeed();
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to stat file");
				await handleCliError(e);
			}
		});

	cmd.command("download")
		.description("Download a file by path")
		.requiredOption("--path <path>", "Remote file path")
		.option(
			"--out <path>",
			"Local destination: an existing directory, or a file path whose directory exists (default: current directory)",
		)
		.option("--name <filename>", "Save as filename inside the destination directory (defaults to last segment)")
		.option("--force", "Replace an existing file even when its name was not given with --out or --name")
		.action(async (opts) => {
			const p = String(opts.path);

			// Resolve the destination before downloading, like cp: never create directories.
			let target: DownloadTarget;
			try {
				target = await resolveDownloadTarget(opts.out, opts.name);
			} catch (e: any) {
				return usageError(e.message);
			}

			const spinner = createSpinner("Downloading...");
			try {
				const client = makeClient(await loadConfig());

				const raw = await client.files.get(p, true);
				const resp = JSON.parse(String(raw)) as FileItem;
				// A name the user gave replaces an existing file, as cp does. One the user did not give does not.
				const overwrite = target.file !== undefined || Boolean(opts.force);

				const url =
					resp && typeof resp === "object" && typeof resp.DownloadURL === "string"
						? resp.DownloadURL
						: undefined;
				const r = url === undefined ? undefined : await fetch(url, { method: "GET" });
				if (r && (!r.ok || !r.body)) {
					throw new Error(`Fetch failed with status ${r.status} ${r.statusText}`);
				}

				const fileName = target.file ?? resolveDownloadFilename(r?.headers, url, safeBasename(p));
				const dest = path.join(target.dir, fileName);
				// Checked before the body is read, so a download that cannot be saved is not fetched in full.
				const refusal = (await isDirectory(dest))
					? new Error(`Cannot save over the directory ${dest}. Choose another name with --name or --out.`)
					: !overwrite && (await pathExists(dest))
						? fileExistsError(dest, NAME_FLAGS)
						: undefined;
				if (refusal) {
					await r?.body?.cancel();
					throw refusal;
				}

				const fileBuf = r ? await webReadableToBuffer(r.body!) : await toBuffer(resp);
				const savedPath = await writeFileInto(target.dir, fileName, fileBuf, { overwrite }).catch((e) => {
					throw e?.code === "EEXIST" ? fileExistsError(dest, NAME_FLAGS) : e;
				});

				spinner.succeed("Saved 1 file");
				printData(JSON.stringify([savedPath], null, 2));
			} catch (e: any) {
				spinner.fail("Failed to download file");
				await handleCliError(e);
			}
		});

	cmd.command("upload")
		.description("Upload a local file or text to a remote path")
		.requiredOption("--path <remotePath>", "Destination path (e.g., 'datasets/data.csv')")
		.option("--from <localFile>", "Local file to upload")
		.option("--text <string>", "Inline text content to upload")
		.action(async (opts) => {
			if (opts.from !== undefined && opts.text !== undefined) {
				return usageError("Use either --from or --text, not both.");
			}
			if (!opts.from && !opts.text) {
				return usageError("Provide --from <localFile> or --text <string>.");
			}

			const spinner = createSpinner("Uploading...");
			try {
				const client = makeClient(await loadConfig());

				// The SDK takes a Buffer as it is (from @signaloid/scce-sdk 6.3.0).
				const content = opts.text ? String(opts.text) : await fs.readFile(path.resolve(String(opts.from)));

				const res = await client.files.upload(opts.path, content);
				spinner.succeed(res.message || "File uploaded");
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to upload");
				await handleCliError(e);
			}
		});

	cmd.command("mkdir")
		.description("Create a directory at path (virtual folder)")
		.requiredOption("--path <path>", "Path")
		.action(async (opts) => {
			const p = String(opts.path);
			const spinner = createSpinner("Creating directory...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.files.createDirectory(p);
				spinner.succeed(res.message || "Directory created");
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to create directory");
				await handleCliError(e);
			}
		});

	cmd.command("delete")
		.alias("rm")
		.description("Delete a file or directory")
		.requiredOption("--path <path>", "Path")
		.option("--recursive", "Recursively delete directory contents")
		.option("--directory", "Path is directory (not a file)")
		.action(async (opts) => {
			const p = String(opts.path);
			const spinner = createSpinner("Deleting...");
			try {
				// --recursive used to imply --directory, so one flag did a recursive delete.
				if (opts.recursive && !opts.directory) {
					spinner.fail("Failed to delete");
					return usageError("Use --directory with --recursive to delete a directory and its contents.");
				}

				const client = makeClient(await loadConfig());
				const res = await client.files.delete(p, {
					recursive: Boolean(opts.recursive),
					directory: Boolean(opts.directory),
				});
				spinner.succeed(res.message || "Deleted");
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to delete");
				await handleCliError(e);
			}
		});
}

type DownloadTarget = { dir: string; file?: string };

const NAME_FLAGS = "--name or --out";

/**
 * Resolves where `files download` writes, following cp semantics. Directories are never created.
 * - no `--out`: the current working directory
 * - `--out` is an existing directory: write into it
 * - otherwise `--out` is the destination file path, and its parent directory must already exist
 * `file` is the name to save as, when `--out` or `--name` gives one.
 * `dir` is the real path, as the kernel resolves it: `link/..` is the parent of the symlink's
 * target, not the current directory, which normalizing `link/..` as text would give.
 */
async function resolveDownloadTarget(out?: string, name?: string): Promise<DownloadTarget> {
	if (name !== undefined && safeBasename(name) !== name) {
		throw new Error(`--name takes a file name without directories, not '${name}'.`);
	}
	if (out === undefined) {
		return { dir: process.cwd(), file: name };
	}

	// Check the paths as given, not normalized, so that `missing/..` fails as it does in the shell.
	if (await isDirectory(out)) {
		return { dir: await fs.realpath(out), file: name };
	}
	if (/[\\/]$/.test(out)) {
		throw new Error(`Not an existing directory: ${out}`);
	}
	if (name !== undefined) {
		throw new Error(`--name requires --out to be an existing directory; '${out}' is not a directory.`);
	}

	const file = path.basename(out);
	if (safeBasename(file) !== file) {
		throw new Error(`--out needs a file name or an existing directory, not '${out}'.`);
	}
	if (!(await isDirectory(path.dirname(out)))) {
		throw new Error(`Directory does not exist: ${path.dirname(out)}`);
	}
	return { dir: await fs.realpath(path.dirname(out)), file };
}
