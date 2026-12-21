import { Command } from "commander";
import { createSpinner } from "../../utils/spinner";
import { loadConfig } from "../../utils/config";
import { makeClient } from "../../utils/sdk";
import { handleCliError } from "../../utils/error-handler";
import { useGhStyleHelp, addLearnMore } from "../../utils/help-formatter";
import { printData, printInfo } from "../../utils/verbosity";

/**
 * Registers the 'versions' command, which shows the versions the Signaloid Cloud Compute
 * Engine runs, which are its own release and commit, and the SDK release of its compute engine.
 *
 * @param program - The Commander program instance to register commands with
 *
 * @example
 * ```
 * signaloid-cli versions
 * ```
 */
export default function versions(program: Command) {
	const cmd = program.command("versions").description("Show the SCCE and SDK versions the API runs");
	useGhStyleHelp(cmd);
	addLearnMore(cmd, "https://docs.signaloid.io/docs/api/signaloid-cli/intro");
	cmd.action(async () => {
		const spinner = createSpinner("Fetching versions...");
		try {
			const client = makeClient(await loadConfig());
			const res = await client.versions.get();
			spinner.succeed("Fetched versions");
			printData(JSON.stringify(res, null, 2));
			// On stderr, so that stdout stays JSON.
			if (res.SDK === null) printInfo("The SDK version is not recorded yet for this environment.");
		} catch (e: any) {
			spinner.fail("Failed to fetch versions");
			await handleCliError(e);
		}
	});
}
