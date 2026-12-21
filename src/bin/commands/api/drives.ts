import { Command } from "commander";
import { createSpinner } from "../../utils/spinner";
import fs from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "../../utils/config";
import { makeClient } from "../../utils/sdk";
import {
	OutputFormat,
	finishListingSpinner,
	listByIds,
	printListing,
	printListingTable,
	createCustomTable,
	parseColumns,
	showAvailableColumns,
	addPaginationOptions,
	formatOption,
} from "../../utils/output";
import { handleCliError } from "../../utils/error-handler";
import { usageError } from "../../utils/exit-codes";
import { useGhStyleHelp, addLearnMore } from "../../utils/help-formatter";
import { printData } from "../../utils/verbosity";
import type { ResourceType } from "@signaloid/scce-sdk";

// The data source types a drive can mount. The API's Drive type is not mountable in a drive.
type DriveResourceType = Exclude<ResourceType, "Drive">;
const DRIVE_RESOURCE_TYPES = Object.keys({
	Bucket: true,
	SignaloidCloudStorage: true,
} satisfies Record<DriveResourceType, true>) as DriveResourceType[];

type DataSource = {
	Object?: "DataSource";
	ResourceID: string;
	ResourceType: DriveResourceType;
	Location: string;
};

function normalizeDataSource(input: any): DataSource {
	if (!input || typeof input !== "object") {
		throw new Error("Invalid DataSource: must be a JSON object");
	}
	const ds: DataSource = {
		// A missing field stays empty, so the checks below catch it rather than sending "undefined".
		ResourceID: input.ResourceID == null ? "" : String(input.ResourceID),
		ResourceType: input.ResourceType as DataSource["ResourceType"],
		Location: input.Location == null ? "" : String(input.Location),
	};
	(ds as any).Object = "DataSource";

	if (!DRIVE_RESOURCE_TYPES.includes(ds.ResourceType)) {
		throw new Error(
			`Invalid ResourceType '${input.ResourceType}'. Expected one of ${DRIVE_RESOURCE_TYPES.join("|")}.`,
		);
	}
	if (!ds.ResourceID) throw new Error("DataSource.ResourceID is required");
	if (!ds.Location) throw new Error("DataSource.Location is required");
	return ds;
}

async function collectDataSources(opts: {
	ds?: string[]; // collected by Commander as string[]
	dsFile?: string;
}): Promise<DataSource[] | undefined> {
	const out: DataSource[] = [];

	const dsFlags: string[] = Array.isArray(opts.ds) ? opts.ds : [];
	for (const raw of dsFlags) {
		try {
			const parsed = JSON.parse(String(raw));
			out.push(normalizeDataSource(parsed));
		} catch (e: any) {
			throw new Error(`Failed to parse --ds JSON: ${e?.message || String(e)}`);
		}
	}

	if (opts.dsFile) {
		const abs = path.resolve(String(opts.dsFile));
		const txt = await fs.readFile(abs, "utf-8");
		let arr: unknown;
		try {
			arr = JSON.parse(txt);
		} catch (e: any) {
			throw new Error(`Failed to parse --ds-file JSON: ${e?.message || String(e)}`);
		}
		if (!Array.isArray(arr)) {
			throw new Error("--ds-file must contain a JSON array of DataSources");
		}
		for (const item of arr) out.push(normalizeDataSource(item));
	}

	// Undefined only when neither option was given, so `--ds-file` with `[]` clears the data sources.
	return dsFlags.length || opts.dsFile ? out : undefined;
}

/**
 * Registers the 'drives' command and subcommands for managing virtual drives.
 *
 * This command provides functionality for managing virtual drives that connect
 * data sources (such as buckets or cloud storage) to Signaloid applications.
 *
 * Available subcommands:
 * - list: List all drives with optional pagination
 * - get: Get details of a specific drive
 * - create: Create a new drive with data sources
 * - update: Update an existing drive's configuration
 * - delete: Delete a drive
 *
 * @param program - The Commander program instance to register commands with
 *
 * @example
 * ```
 * signaloid-cli drives list
 * signaloid-cli drives get --drive-id drive-123
 * signaloid-cli drives create --name MyDrive --ds '{"ResourceID":"bucket-1","ResourceType":"Bucket","Location":"data"}'
 * signaloid-cli drives update --drive-id drive-123 --name UpdatedDrive
 * ```
 */
export default function drives(program: Command) {
	const cmd = program.command("drives").description("Manage virtual drives and data sources");
	useGhStyleHelp(cmd);
	addLearnMore(cmd, "https://docs.signaloid.io/docs/api/signaloid-cli/intro");

	// signaloid-cli drives list --cursor <cursor> --count 20
	addPaginationOptions(cmd.command("list"))
		.description("List drives")
		.addOption(formatOption())
		.option("--columns <cols>", "Columns to display (comma-separated) or 'help' to see available columns")
		.action(async (opts) => {
			// Show column help if requested
			if (opts.columns === "help") {
				showAvailableColumns("drives");
				return;
			}

			const spinner = createSpinner("Fetching drives...");
			try {
				const client = makeClient(await loadConfig());

				const result = await listByIds(
					(query) => client.drives.list(query),
					"DriveIDs",
					(id) => client.drives.getOne(id),
					opts,
				);

				finishListingSpinner(spinner, result);

				const format = (opts.format || "json") as OutputFormat;
				if (format === "json") {
					printListing("Drives", result);
				} else {
					const selectedColumns = parseColumns(opts.columns);
					printListingTable("drives", result, selectedColumns);
				}
			} catch (e: any) {
				spinner.fail("Failed to list drives");
				await handleCliError(e);
			}
		});

	// signaloid-cli drives get --drive-id --drive-id <id>
	cmd.command("get")
		.description("Get a drive by ID")
		.requiredOption("--drive-id <id>", "Drive ID")
		.action(async (opts) => {
			const id = String(opts.driveId);
			const spinner = createSpinner("Fetching drive...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.drives.getOne(id); // SDK method name
				spinner.succeed();
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to get drive");
				await handleCliError(e);
			}
		});

	// signaloid-cli drives create --name MyDrive --ds '{"ResourceID":"...","ResourceType":"Bucket","Location":"data"}'
	// or: --ds-file ./datasources.json (array of DataSource)
	cmd.command("create")
		.description("Create a drive")
		.requiredOption("--name <str>", "Name")
		.option(
			"--ds <json>",
			"DataSource JSON (repeatable)",
			(val: string, acc: string[]) => {
				if (!acc) acc = [] as string[];
				acc.push(String(val));
				return acc;
			},
			[] as string[],
		)
		.option("--ds-file <path>", "Path to JSON array of DataSources")
		.action(async (opts) => {
			const spinner = createSpinner("Creating drive...");
			try {
				const client = makeClient(await loadConfig());
				const dataSources = await collectDataSources(opts);

				// DriveRequest requires capitalized keys
				const payload: { Name: string; DataSources: DataSource[] } = {
					Name: String(opts.name),
					DataSources: dataSources ?? [],
				};

				const res = await client.drives.create(payload as any);
				spinner.succeed(res.message || "Drive created");
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to create drive");
				await handleCliError(e);
			}
		});

	// signaloid-cli drives update --drive-id <id> [--name ...] [--ds ...] [--ds-file ...]
	cmd.command("update")
		.description("Update a drive")
		.requiredOption("--drive-id <id>", "Drive ID")
		.option("--name <str>", "New name")
		.option(
			"--ds <json>",
			"DataSource JSON (repeatable)",
			(val: string, acc: string[]) => {
				if (!acc) acc = [] as string[];
				acc.push(String(val));
				return acc;
			},
			[] as string[],
		)
		.option("--ds-file <path>", "Path to JSON array of DataSources")
		.action(async (opts) => {
			const id = String(opts.driveId);
			if (typeof opts.name !== "string" && !opts.ds?.length && !opts.dsFile) {
				return usageError("Provide --name, --ds, or --ds-file.");
			}
			const spinner = createSpinner("Updating drive...");
			try {
				const client = makeClient(await loadConfig());

				const patch: Record<string, any> = {};
				if (typeof opts.name === "string") patch.Name = opts.name; // capitalized
				const dataSources = await collectDataSources(opts);
				if (dataSources) patch.DataSources = dataSources;

				const res = await client.drives.update(id, patch as any);
				spinner.succeed(res.message || "Drive updated");
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to update drive");
				await handleCliError(e);
			}
		});

	// signaloid-cli drives delete --drive-id <id>
	cmd.command("delete")
		.description("Delete a drive")
		.requiredOption("--drive-id <id>", "Drive ID")
		.action(async (opts) => {
			const id = String(opts.driveId);
			const spinner = createSpinner("Deleting drive...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.drives.delete(id);
				spinner.succeed(res.message || "Drive deleted");
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to delete drive");
				await handleCliError(e);
			}
		});
}
