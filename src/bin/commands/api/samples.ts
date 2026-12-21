import { Command } from "commander";
import { createSpinner } from "../../utils/spinner";
import { loadConfig } from "../../utils/config";
import { makeClient } from "../../utils/sdk";
import { loadUxPayloadFile } from "../../utils/params";
import { handleCliError } from "../../utils/error-handler";
import { useGhStyleHelp, addLearnMore } from "../../utils/help-formatter";
import { printData } from "../../utils/verbosity";
import { oneOf, parsePositiveInt } from "../../utils/validation";
import { usageError } from "../../utils/exit-codes";

/**
 * Registers the 'samples' command and subcommands for retrieving statistical samples.
 *
 * This command provides functionality for retrieving Monte Carlo samples from
 * Signaloid task outputs, allowing for detailed statistical analysis of
 * uncertainty-tracked values.
 *
 * Available subcommands:
 * - from-value-id: Retrieve samples for a specific task and value ID
 *
 * @param program - The Commander program instance to register commands with
 *
 * @example
 * ```
 * signaloid-cli samples from-value-id --task-id task-123 --value-id value-456 --count 1000
 * ```
 */
export default function samples(program: Command) {
	const cmd = program.command("samples").description("Retrieve statistical samples from task outputs");
	useGhStyleHelp(cmd);
	addLearnMore(cmd, "https://docs.signaloid.io/docs/api/signaloid-cli/intro");

	cmd.command("from-value-id")
		.description("Get samples from a Reference Core task using output Value IDs")
		.requiredOption("--task-id <id>", "Task ID")
		.requiredOption("--value-id <id>", "Value ID")
		.option("--count <n>", "Number of samples", parsePositiveInt)
		.option("--continuation-token <token>", "Pagination continuation token")
		.option(
			"--format <type>",
			"Output format: json (the only format for samples)",
			oneOf(["json"] as const, (v) => v.toLowerCase()),
			"json",
		)
		.action(async (opts) => {
			const spinner = createSpinner("Fetching samples...");
			try {
				const client = makeClient(await loadConfig());

				const taskId = opts.taskId;
				const valueId = opts.valueId;

				const res = await client.samples.getSamples({
					taskID: taskId,
					valueID: valueId,
					count: opts.count,
					continuationToken: opts.continuationToken,
				});
				spinner.succeed();
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to fetch samples");
				await handleCliError(e);
			}
		});

	cmd.command("from-ux-string")
		.description("Get samples from Ux strings")
		.option("--ux-string <ux-string>", "Ux string")
		.option("--file <json>", "JSON file with Ux string")
		.option("--count <n>", "Number of samples", parsePositiveInt)
		.option(
			"--format <type>",
			"Output format: json (the only format for samples)",
			oneOf(["json"] as const, (v) => v.toLowerCase()),
			"json",
		)
		.action(async (opts) => {
			if (!opts.uxString && !opts.file) {
				return usageError("Either --ux-string or --file is required.");
			}
			const spinner = createSpinner("Fetching samples from Ux string...");
			try {
				const client = makeClient(await loadConfig());
				let res;
				if (opts.file) {
					const payload = await loadUxPayloadFile(opts.file, { uxStringOnly: true });
					res = await client.samples.getSamplesFromUx(payload, opts.count);
				} else {
					const raw = opts.uxString;
					res = await client.samples.getSamplesFromUx(raw, opts.count);
				}
				spinner.succeed();
				printData(JSON.stringify(res, null, 2));
			} catch (e: any) {
				spinner.fail("Failed to fetch samples from Ux string");
				await handleCliError(e);
			}
		});
}
