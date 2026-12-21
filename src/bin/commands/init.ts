import { Command } from "commander";
import { createDemo } from "../init/demo";
import { exportWebAppConfig } from "../init/export-config";
import { EXIT_CODES } from "../utils/exit-codes";
import inquirer from "inquirer";
import path from "path";
import { promises as fs } from "fs";
import { createSpinner } from "../utils/spinner";
import { validateApiKey } from "../utils/validate-api-key";
import chalk from "chalk";
import { updateApiKeyInEnvFile } from "../utils/update-api-key-to-env-files";
import { checkGithubAuth } from "../utils/github-auth";
import { config } from "../../config/env.config";
import { useGhStyleHelp, addLearnMore } from "../utils/help-formatter";

/**
 * Registers the 'init' command and subcommands for initializing Signaloid projects.
 *
 * This command provides scaffolding functionality to create new Signaloid applications
 * with the necessary project structure and configuration files.
 *
 * @param program - The Commander program instance to register commands with
 *
 * @example
 * ```
 * signaloid-cli init web-app
 * ```
 */
export default function (program: Command) {
	const initDemo = program.command("init").description("Initialize a new Signaloid project");
	useGhStyleHelp(initDemo);
	addLearnMore(initDemo, "https://docs.signaloid.io/docs/api/signaloid-cli/intro");
	initDemo
		.command("web-app")
		.description("Create a Signaloid web application project from the template")
		.option("--json-output <path>", "Output configuration to a JSON file")
		.option("--json-input <path>", "Read configuration from a JSON file")
		.action(async (options: { jsonOutput?: string; jsonInput?: string }) => {
			const hasAuth = await checkGithubAuth();
			if (!hasAuth) {
				console.log(chalk.red("Aborting project initialization due to failed GitHub authentication."));
				process.exitCode = EXIT_CODES.AUTH;
				return;
			}
			const { apiKey } = await inquirer.prompt<{ apiKey: string }>([
				{
					type: "password",
					name: "apiKey",
					message: `Create Signaloid API key on ${config.SIGNALOID_URL}/settings/api and paste it here (it will be stored in your environment files):`,
					validate: (input: string) => {
						if (input.trim().length === 0) {
							return "API key cannot be empty.";
						}
						return true;
					},
				},
			]);
			const validateionSpinner = createSpinner("Validating API key...");
			const keyCheck = await validateApiKey(apiKey);
			if (keyCheck === "unverified") {
				validateionSpinner.fail("Could not validate the API key.");
				process.exitCode = EXIT_CODES.ERROR;
				return;
			} else if (keyCheck === "invalid") {
				validateionSpinner.fail("Invalid API key.");
				console.log(chalk.red("Please create a valid API key and try again."));
				process.exitCode = EXIT_CODES.AUTH;
				return;
			} else {
				validateionSpinner.succeed("API key is valid.");
			}

			console.log(chalk.bold("\n\nWelcome to the Signaloid API application generator!\n\n"));
			const { name, outputDir } = await inquirer.prompt<{ name: string; outputDir: string }>([
				{
					type: "input",
					name: "outputDir",
					message: "Where should the project be created? (leave blank for current directory)",
					default: ".",
				},
				{
					type: "input",
					name: "name",
					message: "What is your project's name?",
					default: "Signaloid-API-Application",
					validate: (input: string) => {
						if (input.trim().length === 0) {
							return "Project name cannot be empty.";
						}
						return true;
					},
				},
			]);
			if (!(await createDemo(name, outputDir, options.jsonOutput, options.jsonInput))) {
				return;
			}

			const projectPath = path.join(outputDir, name);
			const envFiles = [
				path.join(projectPath, "src", "environments", "environment.ts"),
				path.join(projectPath, "src", "environments", "environment.development.ts"),
			];

			const apiKeyProperty = `\nSIGNALOID_API_KEY: '${apiKey}'`;

			try {
				// Create a spinner for user feedback, similar to your other functions
				const spinner = createSpinner("Updating API key in environment files...");

				// Use Promise.all to update files concurrently
				await Promise.all(envFiles.map((file) => updateApiKeyInEnvFile(file, apiKey)));

				spinner.succeed("Environment files updated successfully.");
			} catch (error) {
				// The spinner (if used) should be failed here.
				console.error("Failed to update environment files.");
				process.exitCode = EXIT_CODES.ERROR;
			}
		});

	initDemo
		.command("web-app:export")
		.description("Export an existing web app's configuration as JSON")
		.requiredOption("--project <dir>", "Path to the generated web-app project")
		.option("--out <path>", "Write the config JSON to this path instead of stdout")
		.action(async (options: { project: string; out?: string }) => {
			try {
				const webAppConfig = await exportWebAppConfig(options.project);
				const json = JSON.stringify(webAppConfig, null, 2);
				if (options.out) {
					const resolvedOut = path.resolve(options.out);
					await fs.writeFile(resolvedOut, json);
					console.log(chalk.green(`Configuration exported to ${resolvedOut}`));
				} else {
					console.log(json);
				}
			} catch (error: any) {
				console.error(chalk.red(error.message));
				process.exitCode = EXIT_CODES.ERROR;
			}
		});
}
