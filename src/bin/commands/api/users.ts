import { Command, InvalidArgumentError, Option } from "commander";
import type { UserLogSource, UserPatchRemovableField } from "@signaloid/scce-sdk";
import { createSpinner } from "../../utils/spinner";
import { loadConfig } from "../../utils/config";
import { makeClient } from "../../utils/sdk";
import { loadJsonIfPath } from "../../utils/params";
import { handleCliError } from "../../utils/error-handler";
import { useGhStyleHelp, addLearnMore } from "../../utils/help-formatter";
import {
	addPaginationOptions,
	displayResource,
	finishListingSpinner,
	fetchWithPagination,
	limitHelp,
	ListingResult,
	OutputFormat,
	PaginationOptions,
	parseColumns,
	printResumeHint,
	formatOption,
} from "../../utils/output";
import { printData } from "../../utils/verbosity";
import { usageError } from "../../utils/exit-codes";
import { oneOf, parseTrueFalse } from "../../utils/validation";

const LOG_SOURCES: readonly UserLogSource[] = ["console", "api", "all"];

/** `--action` takes one or more action names, separated by commas, and can be repeated. */
function actionNames(value: string, previous: string[] = []): string[] {
	const names = parseColumns(value) ?? [];
	if (names.length === 0) {
		throw new InvalidArgumentError("must name at least one action, such as RepositoryConnect");
	}
	return [...previous, ...names];
}

const REMOVABLE_FIELDS: readonly UserPatchRemovableField[] = ["Editor_Execution_DataSources", "Editor_Execution_Core"];

function removableField(value: string, previous: UserPatchRemovableField[]): UserPatchRemovableField[] {
	if (!REMOVABLE_FIELDS.includes(value as UserPatchRemovableField)) {
		throw new InvalidArgumentError(`must be one of ${REMOVABLE_FIELDS.join(", ")}`);
	}
	return [...previous, value as UserPatchRemovableField];
}

function toEpochMs(iso?: string): number | undefined {
	if (!iso) return undefined;
	const d = new Date(iso);
	if (isNaN(d.getTime())) {
		throw new Error(`Invalid ISO datetime: ${iso}`);
	}
	return d.getTime();
}

/**
 * Registers the 'users' command and subcommands for managing user accounts.
 *
 * This command provides comprehensive user account management functionality
 * including viewing current user information, updating user profiles,
 * fetching activity logs, and managing user sessions.
 *
 * Available subcommands:
 * - me: Get current authenticated user information
 * - update: Update current user's profile (role, industry, sharing of anonymized compiled code, preferences)
 * - logs: Fetch activity logs for the current user: account events, API calls, or both
 * - log-actions: List the action names that logs entries have and that `logs --action` takes
 * - logout-all: Invalidate all sessions for a specific user
 *
 * @param program - The Commander program instance to register commands with
 *
 * @example
 * ```
 * signaloid-cli users me
 * signaloid-cli users update --pref Editor_Theme=dark --role engineering
 * signaloid-cli users update --share-anonymized-ir true
 * signaloid-cli users logs --from 2025-01-01T00:00:00Z --to 2025-12-31T23:59:59Z
 * signaloid-cli users logs --action RepositoryConnect --from 2026-11-10T00:00:00Z
 * signaloid-cli users logs --source api --key-id 3f9c0a7e1b2d4c5f8a6e9d0b1c2a3f4e
 * signaloid-cli users log-actions
 * signaloid-cli users logout-all --user-id user-123
 * ```
 */
export default function users(program: Command) {
	const cmd = program.command("users").description("View and manage user account information");
	useGhStyleHelp(cmd);
	addLearnMore(cmd, "https://docs.signaloid.io/docs/api/signaloid-cli/intro");

	// signaloid-cli users me
	cmd.command("me")
		.description("View current authenticated user information")
		.addOption(formatOption())
		.action(async (opts) => {
			const spinner = createSpinner("Fetching user...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.users.me();
				spinner.succeed();

				const format = (opts.format || "json") as OutputFormat;
				if (format === "json") {
					printData(JSON.stringify(res, null, 2));
				} else {
					displayResource(res, "Current User");
				}
			} catch (e: any) {
				spinner.fail("Failed to fetch user");
				await handleCliError(e);
			}
		});

	// signaloid-cli users customization
	cmd.command("customization")
		.description("View user customization (organizations, atomic networks)")
		.addOption(formatOption())
		.action(async (opts) => {
			const spinner = createSpinner("Fetching customization...");
			try {
				const client = makeClient(await loadConfig());
				const me = await client.users.me();
				const res = await client.users.getCustomization(me.UserID);
				spinner.succeed();

				const format = (opts.format || "json") as OutputFormat;
				if (format === "json") {
					printData(JSON.stringify(res, null, 2));
				} else {
					displayResource(res, "User Customization");
				}
			} catch (e: any) {
				spinner.fail("Failed to fetch customization");
				await handleCliError(e);
			}
		});

	// signaloid-cli users delete --user-id <id>
	cmd.command("delete")
		.description("Delete a user account")
		.requiredOption("--user-id <id>", "User ID to delete")
		.action(async (opts) => {
			const spinner = createSpinner("Deleting user...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.users.delete(String(opts.userId));
				spinner.succeed(res.message || "User deleted");
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to delete user");
				await handleCliError(e);
			}
		});

	// signaloid-cli users update [--pref Key=Value ...] [--role r] [--industry i] [--share-anonymized-ir true|false] [--payload-file file.json]
	cmd.command("update")
		.description("Update current user profile and preferences")
		.option(
			"--pref <key=value>",
			"Set a preference (repeatable)",
			(v: string, prev: string[]) => (prev ? [...prev, v] : [v]),
			[] as string[],
		)
		.option(
			"--remove <field>",
			`Remove a preference field (repeatable, allowed: ${REMOVABLE_FIELDS.join(", ")})`,
			removableField,
			[] as UserPatchRemovableField[],
		)
		.addOption(new Option("--role <role>", "Set your role").conflicts("clearRole"))
		.addOption(new Option("--industry <industry>", "Set your industry").conflicts("clearIndustry"))
		.addOption(new Option("--clear-role", "Clear your role"))
		.addOption(new Option("--clear-industry", "Clear your industry"))
		.option("--payload-file <json>", "JSON file with Preferences object")
		.option(
			"--share-anonymized-ir <true|false>",
			"Share anonymized compiled code with us (true or false, users without an organization only)",
		)
		.addOption(formatOption())
		.action(async (opts) => {
			const shareAnonymizedIR =
				opts.shareAnonymizedIr === undefined ? undefined : parseTrueFalse(opts.shareAnonymizedIr);
			if (opts.shareAnonymizedIr !== undefined && shareAnonymizedIR === undefined) {
				return usageError("--share-anonymized-ir takes true or false.");
			}
			const profile: Record<string, unknown> = {};
			if (opts.role !== undefined || opts.clearRole) {
				profile.Role = opts.clearRole ? null : opts.role;
			}
			if (opts.industry !== undefined || opts.clearIndustry) {
				profile.Industry = opts.clearIndustry ? null : opts.industry;
			}
			if (shareAnonymizedIR !== undefined) {
				profile.ShareAnonymizedIR = { Enabled: shareAnonymizedIR };
			}
			const prefPairs: [string, string][] = [];
			for (const kv of opts.pref as string[]) {
				const idx = kv.indexOf("=");
				if (idx <= 0) {
					usageError(`Invalid --pref "${kv}": expected key=value.`);
					return;
				}
				prefPairs.push([kv.slice(0, idx), kv.slice(idx + 1)]);
			}
			const hasPrefInput = Boolean(opts.payloadFile) || (opts.pref as string[]).length > 0;
			const removeFields = opts.remove as UserPatchRemovableField[];
			if (!hasPrefInput && Object.keys(profile).length === 0 && removeFields.length === 0) {
				usageError(
					"At least one option must be provided: --pref, --remove, --role, --industry, --clear-role, --clear-industry, --share-anonymized-ir or --payload-file.",
				);
				return;
			}

			const spinner = createSpinner("Updating user...");
			try {
				// Read the payload file first, so that a bad one fails before any request.
				const extra = opts.payloadFile ? (await loadJsonIfPath(opts.payloadFile)) || {} : undefined;

				const client = makeClient(await loadConfig());

				const me = await client.users.me();
				const userID = me.UserID;

				// The API sets each given preference key and leaves the others as they are, so
				// only the keys given here are sent. Resending the stored ones would fail with 400
				// for accounts with legacy keys (such as EditorTheme), which the API no longer accepts.
				const prefs: Record<string, unknown> = {};

				// Merge the payload file, unwrapping its Preferences key if present. UpdatedAt is
				// dropped, so that the Preferences of `users me` can be passed back as they are.
				if (extra) {
					const { UpdatedAt, ...extraPrefs } = (extra.Preferences ?? extra) as Record<string, unknown>;
					Object.assign(prefs, extraPrefs);
				}

				// Merge inline --pref flags
				Object.assign(prefs, Object.fromEntries(prefPairs));

				const patch = hasPrefInput ? { Preferences: prefs, ...profile } : profile;
				const res =
					removeFields.length > 0
						? await client.users.update(userID, patch as any, { remove: removeFields })
						: await client.users.update(userID, patch as any);
				spinner.succeed(res.message || "User updated");

				const format = (opts.format || "json") as OutputFormat;
				if (format === "json") {
					printData(JSON.stringify(res, null, 2));
				} else {
					displayResource(res, "Updated User");
				}
			} catch (e: any) {
				spinner.fail("Failed to update user");
				await handleCliError(e);
			}
		});

	// signaloid-cli users logs [--from <iso>] [--to <iso>] [--source <source>] [--action <names>] [--key-id <id>] [--format <json|csv>]
	//   [--count <n>] [--limit <n>] [--cursor <cursor>]
	// Fetches logs for the CURRENT user (use logout-all for a specific user by ID), newest first.
	addPaginationOptions(cmd.command("logs"), {
		limitHelp: limitHelp(100, 10_000),
		startKey: false,
	})
		.description("Fetch activity logs for the current user")
		.option("--from <iso>", "From timestamp (ISO)")
		.option("--to <iso>", "To timestamp (ISO)")
		.addOption(
			new Option(
				"--source <source>",
				"Which logs to search: console (account events), api (API calls) or all. Default: console, unless --action or --key-id is given",
			).choices(LOG_SOURCES),
		)
		.option(
			"--action <names>",
			"Only entries with these action names, comma-separated or repeated, such as RepositoryConnect. See `users log-actions`",
			actionNames,
		)
		.option("--key-id <id>", "Only API calls made with the API key of this KeyID, as `keys list` shows it")
		.option(
			"--format <type>",
			"Output format: json or csv",
			oneOf(["json", "csv"] as const, (v) => v.toLowerCase()),
			"json",
		)
		.action(async (opts) => {
			const spinner = createSpinner("Fetching logs...");
			try {
				const client = makeClient(await loadConfig());
				const me = await client.users.me();

				const filters = {
					startTime: toEpochMs(opts.from),
					endTime: toEpochMs(opts.to),
					source: opts.source,
					action: opts.action,
					keyId: opts.keyId,
				};
				if (opts.format === "csv") {
					const result = await fetchLogsCsv(
						(query) => client.users.getLogsCsv(me.UserID, { ...query, ...filters }),
						opts,
					);
					// Reports a stall on stderr and sets a non-zero exit code. The rows read so far still print.
					finishListingSpinner(spinner, result);
					printData(result.csv.endsWith("\r\n") ? result.csv.slice(0, -2) : result.csv);
					// A CSV has no room for the cursor, so it goes to stderr, as for a table.
					printResumeHint(result.next);
					return;
				}
				const result = await fetchWithPagination(
					(query) => client.users.getLogs(me.UserID, { ...query, ...filters }),
					"logs",
					opts,
				);
				finishListingSpinner(spinner, result);

				// The fields besides the entries keep their names from the API: `totalResults`
				// counts the entries shown, and `filters` says what the API searched, after its defaults.
				const output = {
					logs: result.items,
					...result.next,
					queryTimeRange: result.lastPage?.queryTimeRange,
					filters: result.lastPage?.filters,
					totalResults: result.items.length,
				};
				printData(JSON.stringify(output, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to fetch logs");
				await handleCliError(e);
			}
		});

	// signaloid-cli users log-actions
	cmd.command("log-actions")
		.description("List the action names of the activity logs, which `users logs --action` takes")
		.action(async () => {
			const spinner = createSpinner("Fetching log actions...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.users.getLogActions();
				spinner.succeed();
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to fetch log actions");
				await handleCliError(e);
			}
		});

	// signaloid-cli users logout-all <userId>
	cmd.command("logout-all")
		.description("Invalidate all sessions for a user")
		.requiredOption("--user-id <id>", "User ID")
		.addOption(formatOption())
		.action(async (opts) => {
			const spinner = createSpinner("Logging out all sessions...");
			try {
				const client = makeClient(await loadConfig());
				const res = await client.users.logoutAllSessions(String(opts.userId));
				spinner.succeed(res.message || "Logout-all requested");

				const format = (opts.format || "json") as OutputFormat;
				if (format === "json") {
					printData(JSON.stringify(res, null, 2));
				} else {
					displayResource(res, "Logout Result");
				}
			} catch (e: any) {
				spinner.fail("Failed to logout-all");
				await handleCliError(e);
			}
		});
}

type CsvPage = { csv: string; cursor?: string };

/**
 * The CSV pages of the logs joined into one CSV, with the header row once, then the rows of
 * each page. Each page goes through fetchWithPagination() as a listing page whose items are its
 * rows, so CSV pages, stops at `count`, and handles a stall as JSON does.
 */
export async function fetchLogsCsv(
	fetchPage: (query: { cursor?: string; limit?: number }) => Promise<CsvPage>,
	options: PaginationOptions,
): Promise<ListingResult<string> & { csv: string }> {
	let header = "";
	const result = await fetchWithPagination<string>(
		async ({ cursor, limit }) => {
			const page = await fetchPage({ cursor, limit });
			// Every page repeats the header row, which the joined CSV has once.
			const [head = "", ...rows] = csvRecords(page.csv);
			header ||= head;
			// Only `Links.Next.Cursor` is read. The other fields are there to fill the type.
			const Links = { First: { Href: "" }, ...(page.cursor && { Next: { Href: "", Cursor: page.cursor } }) };
			return { Rows: rows, Pagination: { Limit: limit ?? rows.length, Links } };
		},
		"Rows",
		{ ...options, continuationKey: false },
	);
	return { ...result, csv: header + result.items.join("") };
}

/**
 * The records of a CSV, each ending in CRLF, so records of several CSVs join. A record ends at
 * CRLF, as RFC 4180 has it, or at a bare LF, which gets CRLF in its place. The last record gets
 * CRLF if it had no line end. A line break inside a quoted cell stays in its record as it was.
 */
export function csvRecords(csv: string): string[] {
	const records: string[] = [];
	let start = 0;
	let quoted = false;
	for (let index = 0; index < csv.length; index++) {
		if (csv[index] === '"') quoted = !quoted;
		else if (!quoted && csv[index] === "\n") {
			const end = csv[index - 1] === "\r" ? index - 1 : index;
			records.push(`${csv.slice(start, end)}\r\n`);
			start = index + 1;
		}
	}
	if (start < csv.length) records.push(`${csv.slice(start)}\r\n`);
	return records;
}
