#!/usr/bin/env node
import { EventEmitter } from "events";
EventEmitter.defaultMaxListeners = 20;

import { Command } from "commander";
import chalk from "chalk";
import { EXIT_CODES } from "./utils/exit-codes";

// Code generation
import createInit from "./commands/init";
import completion from "./commands/completion";

// API calls
import auth from "./commands/api/auth";
import health from "./commands/api/health";
import builds from "./commands/api/builds";
import tasks from "./commands/api/tasks";
import buckets from "./commands/api/buckets";
import files from "./commands/api/files";
import repos from "./commands/api/repos";
import keys from "./commands/api/keys";
import organizations from "./commands/api/organizations";
import cores from "./commands/api/cores";
import drives from "./commands/api/drives";
import plot from "./commands/api/plot";
import samples from "./commands/api/samples";
import subscriptions from "./commands/api/subscriptions";
import users from "./commands/api/users";
import webhooks from "./commands/api/webhooks";
import github from "./commands/api/github";
import versions from "./commands/api/versions";
import { helpArgumentToFlag, useGhStyleHelp } from "./utils/help-formatter";
import { getVerbosity, printDebugError, printTip, setDebug, setVerbosity } from "./utils/verbosity";
import { errorMessageOf } from "./utils/error-handler";
import { startUpdateCheck } from "./utils/update-check";

// Read version from package.json so --version always matches the published release.
const { name, version } = require("../../package.json") as { name: string; version: string };

// Commander error codes that mean the command line itself is wrong.
const COMMANDER_USAGE_ERRORS = new Set([
	"commander.unknownOption",
	"commander.unknownCommand",
	"commander.missingArgument",
	"commander.missingMandatoryOptionValue",
	"commander.optionMissingArgument",
	"commander.excessArguments",
	"commander.invalidArgument",
	"commander.conflictingOption",
]);

const program = new Command();

program
	.name("signaloid-cli")
	.description("Signaloid CLI — Command-line interface for the Signaloid Cloud Compute Engine")
	.version(version)
	.option("-d, --debug", "Print error details (stack, HTTP request and response) on stderr")
	.option("--json", "Machine-readable JSON output")
	.option("--verbosity <n>", "Output verbosity level: 0=silent, 1=command output and errors, 2=full", "2")
	.helpCommand("help [command]", "Display help for command")
	// Every command registered below inherits this, so that a usage error, such as an unknown
	// command or too many arguments, is followed by the help of the command it is for.
	.showHelpAfterError()
	// Inherited the same way. Command-line errors that commander detects, such as an unknown
	// option or a missing required option, exit with the usage code like the CLI's own checks.
	.exitOverride((err) => {
		process.exit(COMMANDER_USAGE_ERRORS.has(err.code) ? EXIT_CODES.USAGE : err.exitCode);
	});

// Use gh-style help for the main program
useGhStyleHelp(program);

// Add a custom footer to the main help
(program as any)._learnMore = `
Use ${chalk.cyan("signaloid-cli <command> --help")} for more information about a command.

Read the manual at ${chalk.underline("https://docs.signaloid.io/docs/api/signaloid-cli/intro")}
`;

program.hook("preAction", (_thisCommand, actionCommand) => {
	setVerbosity(parseInt(program.opts().verbosity ?? "2", 10));
	setDebug(Boolean(program.opts().debug));
	if (program.opts().json) {
		actionCommand.setOptionValue("format", "json");
	}
	// --columns only shapes a table, so say so rather than ignore it without a word.
	const { columns, format } = actionCommand.opts();
	if (columns !== undefined && columns !== "help" && format !== "table") {
		printTip(chalk.yellow("--columns applies only with --format table, so it is ignored for JSON output."));
	}
	// Notify from the previous run's cache, refresh in the background.
	// Each build checks its own package. Silent in non-interactive sessions.
	startUpdateCheck({
		currentVersion: version,
		packageName: name,
		jsonOutput:
			Boolean(program.opts().json) ||
			(actionCommand.getOptionValueSource("format") === "cli" && actionCommand.opts().format === "json"),
		verbosity: getVerbosity(),
	});
});

auth(program);
buckets(program);
builds(program);
completion(program);
cores(program);
drives(program);
files(program);
github(program);
health(program);
createInit(program);
keys(program);
organizations(program);
plot(program);
repos(program);
samples(program);
subscriptions(program);
tasks(program);
users(program);
versions(program);
webhooks(program);

// Add command aliases for faster workflow
program.commands.forEach((cmd) => {
	switch (cmd.name()) {
		case "auth":
			cmd.alias("a");
			break;
		case "builds":
			cmd.aliases(["b", "build"]);
			break;
		case "tasks":
			cmd.aliases(["t", "task"]);
			break;
		case "repos":
			cmd.aliases(["r", "repo"]);
			break;
		case "cores":
			cmd.alias("c");
			break;
		case "keys":
			cmd.alias("k");
			break;
		case "files":
			cmd.alias("f");
			break;
		case "buckets":
			cmd.alias("bkt");
			break;
	}
});

program.parseAsync(helpArgumentToFlag(program, process.argv)).catch((error: any) => {
	// Anything a command failed to handle lands here. Print a message, not a
	// Node stack trace.
	if (error?.name === "ExitPromptError") {
		process.exit(EXIT_CODES.SUCCESS);
	}
	console.error(chalk.red(error?.stderr || error?.shortMessage || errorMessageOf(error)));
	printDebugError(error);
	process.exit(EXIT_CODES.ERROR);
});
