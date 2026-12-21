import { OutputStream, CreateTaskRequest } from "@signaloid/scce-sdk";
import { Command } from "commander";
import path from "node:path";
import { createSpinner } from "../../utils/spinner";
import { loadConfig } from "../../utils/config";
import { writeBinary } from "../../utils/fsx";
import {
	createCustomTable,
	displayResource,
	finishListingSpinner,
	fetchWithPagination,
	printListing,
	printListingTable,
	OutputFormat,
	parseColumns,
	showAvailableColumns,
	addPaginationOptions,
	formatOption,
} from "../../utils/output";
import { loadJsonIfPath, parseKeyVals } from "../../utils/params";
import { makeClient } from "../../utils/sdk";
import { handleCliError } from "../../utils/error-handler";
import { useGhStyleHelp, addLearnMore } from "../../utils/help-formatter";
import { printData } from "../../utils/verbosity";
import { MAX_DURATION_HELP, parseMaxDuration, parsePositiveInt } from "../../utils/validation";
import { describeFinalStatus, INTERNAL_ERROR_STOP_REASON } from "../../utils/stop-reason";
import { suggestAnonymizedIRSharing } from "../../utils/anonymized-ir-sharing";
import { EXIT_CODES, usageError } from "../../utils/exit-codes";

const TERMINAL_TASK_STATES = new Set(["completed", "cancelled", "stopped"]);

/**
 * Registers the 'tasks' command and subcommands for managing execution tasks.
 *
 * This command provides comprehensive task management functionality including
 * creating tasks from builds, listing tasks, checking status, retrieving outputs,
 * and canceling or deleting tasks. Tasks represent individual executions of
 * compiled builds with specific input parameters.
 *
 * Available subcommands:
 * - create: Create a new task from a build
 * - list: List all tasks with optional filtering
 * - get: Get details of a specific task
 * - status: Get the current status of a task
 * - output: Download task output (stdout/stderr)
 * - output-urls: Get URLs to task outputs
 * - watch: Wait for task completion
 * - cancel: Cancel a running task
 * - delete: Delete a task
 *
 * @param program - The Commander program instance to register commands with
 *
 * @example
 * ```
 * signaloid-cli tasks create --build-id build-123 --args "arg1 arg2" --max-duration 600
 * signaloid-cli tasks list --status completed
 * signaloid-cli tasks watch --task-id task-456
 * signaloid-cli tasks output --task-id task-456 --stream stdout --out ./output.txt
 * ```
 */
export default function tasks(program: Command) {
	const cmd = program.command("tasks").description("Create and manage execution tasks");
	useGhStyleHelp(cmd);
	addLearnMore(cmd, "https://docs.signaloid.io/docs/api/signaloid-cli/intro");

	// signaloid-cli tasks create --build-id <id> [--args "..."] [--params-file file.json] [--param Arguments="..."] [--max-duration <sec>] [--public]
	cmd.command("create")
		.description("Create a task from a build")
		.requiredOption("--build-id <id>", "Build ID")
		.option("--args <str>", "Default input arguments for the task")
		.option("--params-file <file>", "JSON file with CreateTaskRequest")
		.option("--param <k=v...>", "Inline param (repeatable)", (v, prev: string[]) => (prev ? [...prev, v] : [v]), [])
		.option("--max-duration <sec>", MAX_DURATION_HELP, parseMaxDuration)
		.option(
			"--public",
			"Create a task on a public build, without authentication. It mounts only the build's default data sources",
		)
		.action(async (opts) => {
			const spinner = createSpinner("Creating task...");
			try {
				const client = makeClient(await loadConfig());

				// Load params from JSON if provided
				const fromFile = (await loadJsonIfPath(opts.paramsFile)) as CreateTaskRequest | undefined;

				// Inline k=v → currently only merge Arguments, rest should go via --params-file
				const inline = parseKeyVals(opts.param as string[]);
				const payload: CreateTaskRequest = {
					...(fromFile || {}),
				};

				// Direct flags take precedence
				if (typeof opts.args === "string") {
					payload.Arguments = opts.args;
				} else if (inline.Arguments) {
					payload.Arguments = String(inline.Arguments);
				}
				if (opts.maxDuration !== undefined) payload.MaxDurationSeconds = opts.maxDuration;

				// A public task runs as the build's owner, so the API refuses data sources from the caller.
				if (opts.public && payload.DataSources != null) {
					spinner.fail("Task creation failed");
					return usageError(
						"A public task mounts only the build's default data sources. Remove DataSources from --params-file, or create the task without --public.",
					);
				}

				const buildId = String(opts.buildId);
				let res;
				if (opts.public) {
					// DataSources is null or absent here; drop it so the payload fits CreatePublicTaskRequest.
					const { DataSources: _dataSources, ...publicPayload } = payload;
					res = await client.tasks.createPublicTask(buildId, publicPayload);
				} else {
					res = await client.tasks.createTask(buildId, payload);
				}

				spinner.succeed(res.message || (opts.public ? "Public task created" : "Task created"));
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Task creation failed");
				await handleCliError(e);
			}
		});

	// signaloid-cli tasks list [--status ...] [--from <iso>] [--to <iso>] [--cursor <cursor>] [--count n] [--limit n] [--summary]
	addPaginationOptions(cmd.command("list"), {
		limitHelp: "Tasks per request, at most 25 (500 with --summary)",
		filtersAfterLimit: true,
	})
		.description("List tasks")
		.option(
			"--status <s...>",
			"Filter by status (Accepted|Initialising|Rescheduled|In Progress|Completed|Cancelled|Stopped). Repeatable: --status Completed --status Cancelled",
		)
		.option("--from <iso>", "From timestamp (ISO)")
		.option("--to <iso>", "To timestamp (ISO)")
		.option("--summary", "Return summary rows (TaskID/Owner/CreatedAt) instead of expanded tasks")
		.addOption(formatOption())
		.option("--columns <cols>", "Columns to display (comma-separated) or 'help' to see available columns")
		.action(async (opts) => {
			// Show column help if requested
			if (opts.columns === "help") {
				showAvailableColumns("tasks");
				return;
			}

			const spinner = createSpinner("Fetching tasks...");
			try {
				const client = makeClient(await loadConfig());

				const result = await fetchWithPagination(
					(query) => {
						const params = { ...query, status: opts.status, from: opts.from, to: opts.to };
						return opts.summary ? client.tasks.listSummary(params) : client.tasks.list(params);
					},
					"Tasks",
					// --status is applied after limit, so each request asks for a full page.
					{ ...opts, filtersAfterLimit: Boolean(opts.status) },
				);

				finishListingSpinner(spinner, result);

				const format = (opts.format || "json") as OutputFormat;
				if (format === "json") {
					printListing("Tasks", result);
				} else {
					const selectedColumns = parseColumns(opts.columns);
					printListingTable("tasks", result, selectedColumns);
				}
			} catch (e: any) {
				spinner.fail("Failed to list tasks");
				await handleCliError(e);
			}
		});

	// signaloid-cli tasks get --task-id <taskId> [--public]
	cmd.command("get")
		.description("Get one task")
		.requiredOption("--task-id <id>", "Task ID")
		.option("--public", "Fetch a public task without authentication scoping")
		.addOption(formatOption())
		.action(async (opts) => {
			const taskId = String(opts.taskId);
			const spinner = createSpinner("Fetching task...");
			try {
				const client = makeClient(await loadConfig());
				const res = opts.public ? await client.tasks.getPublic(taskId) : await client.tasks.getOne(taskId);
				spinner.succeed();

				const format = (opts.format || "json") as OutputFormat;
				if (format === "json") {
					printData(JSON.stringify(res, null, 2));
				} else {
					displayResource(res, `Task: ${taskId}`);
				}
			} catch (e: any) {
				spinner.fail("Failed to get task");
				await handleCliError(e);
			}
		});

	// signaloid-cli tasks status --task-id <taskId>
	cmd.command("status")
		.description("Get task status")
		.requiredOption("--task-id <id>", "Task ID")
		.action(async (opts) => {
			const taskId = String(opts.taskId);
			const spinner = createSpinner("Fetching status...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.tasks.getStatus(taskId);
				spinner.succeed();
				printData(JSON.stringify({ TaskID: taskId, Status: res }, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to get status");
				await handleCliError(e);
			}
		});

	// signaloid-cli tasks output-urls --task-id <taskId> [--public]
	cmd.command("output-urls")
		.description("Print URLs to task outputs")
		.requiredOption("--task-id <id>", "Task ID")
		.option("--public", "Fetch output URLs for a public task")
		.action(async (opts) => {
			const taskId = String(opts.taskId);
			const spinner = createSpinner("Fetching output URLs...");
			try {
				const client = makeClient(await loadConfig());
				const res = opts.public
					? await client.tasks.getPublicOutputURLs(taskId)
					: await client.tasks.getOutputURLs(taskId);
				spinner.succeed();
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to get output URLs");
				await handleCliError(e);
			}
		});

	// signaloid-cli tasks output --task-id <taskId> [--stream stdout|stderr] [--skip-cache] [--out ./outputs]
	cmd.command("output")
		.description("Download task output as text")
		.requiredOption("--task-id <id>", "Task ID")
		.option("--stream <stdout|stderr>", "Which stream to fetch", "stdout")
		.option("--skip-cache", "Bypass the server-side output cache and read fresh from S3", false)
		.option("--out <file>", "Path of the file to save the output to")
		.action(async (opts) => {
			const taskId = String(opts.taskId);
			const spinner = createSpinner("Downloading output...");
			try {
				const client = makeClient(await loadConfig());

				const streamOpt = String(opts.stream || "stdout").toLowerCase();
				if (streamOpt !== "stdout" && streamOpt !== "stderr") {
					spinner.fail(`Invalid --stream value: ${opts.stream}. Expected 'stdout' or 'stderr'.`);
					process.exitCode = EXIT_CODES.USAGE;
					return;
				}
				const outStream = streamOpt === "stderr" ? "Stderr" : "Stdout";
				const skipCache = Boolean(opts.skipCache);

				// SDK: getOutput(taskID, outStream, { skipCache }) -> string
				const outputRes: string = await client.tasks.getOutput(
					taskId,
					outStream as OutputStream,
					skipCache ? { skipCache: true } : undefined,
				);
				const outOpt = opts.out;
				if (outOpt) {
					// Use Node.js path utilities for proper path handling
					const fullPath = path.resolve(outOpt);
					const outDir = path.dirname(fullPath);
					const fileName = path.basename(fullPath);

					const content = typeof outputRes === "string" ? outputRes : JSON.stringify(outputRes, null, 2);
					await writeBinary(outDir, fileName, Buffer.from(content, "utf-8"));
					spinner.succeed(`Saved: ${fullPath}`);
				} else {
					spinner.succeed();
					printData(outputRes);
				}
			} catch (e: any) {
				spinner.fail("Failed to download output");
				await handleCliError(e);
			}
		});

	// signaloid-cli tasks cancel --task-id <taskId>
	cmd.command("cancel")
		.description("Cancel a running task")
		.requiredOption("--task-id <id>", "Task ID")
		.action(async (opts) => {
			const taskId = String(opts.taskId);
			const spinner = createSpinner("Canceling task...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.tasks.cancel(taskId);
				spinner.succeed(res.message || "Cancel requested");
				printData(JSON.stringify({ TaskID: taskId, cancelled: true }, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to cancel task");
				await handleCliError(e);
			}
		});

	// signaloid-cli tasks delete --task-id <taskId>
	cmd.command("delete")
		.description("Delete a task")
		.requiredOption("--task-id <id>", "Task ID")
		.action(async (opts) => {
			const taskId = String(opts.taskId);
			const spinner = createSpinner("Deleting task...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.tasks.deleteOne(taskId);
				spinner.succeed(res.message || "Task deleted");
				printData(JSON.stringify({ TaskID: taskId, deleted: true }, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to delete task");
				await handleCliError(e);
			}
		});

	// signaloid-cli tasks watch --task-id <taskId> [--timeout 60]
	cmd.command("watch")
		.description("Wait for task to reach a terminal state")
		.requiredOption("--task-id <id>", "Task ID")
		.option("--timeout <sec>", "Timeout in seconds (default 60)", parsePositiveInt)
		.action(async (opts) => {
			const taskId = String(opts.taskId);
			const spinner = createSpinner(`Waiting for task ${taskId}...`);
			try {
				const client = makeClient(await loadConfig());
				const status = await client.tasks.waitForTask(taskId, {
					timeoutSec: opts.timeout,
				});
				const final = String(status || "").toLowerCase();
				const finalStatus = await describeFinalStatus(status, () => client.tasks.getOne(taskId));
				spinner.succeed(`Task finished: ${finalStatus.description}`);
				if (finalStatus.reason === INTERNAL_ERROR_STOP_REASON) await suggestAnonymizedIRSharing(client);
				process.exit(TERMINAL_TASK_STATES.has(final) && final === "completed" ? 0 : 1);
			} catch (e: any) {
				spinner.fail("Failed to watch task");
				await handleCliError(e);
			}
		});
}
