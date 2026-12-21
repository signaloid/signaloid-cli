import { Command } from "commander";
import { addLearnMore, helpArgumentToFlag, useGhStyleHelp } from "./help-formatter";

function sampleProgram(): Command {
	const program = new Command("signaloid-cli")
		.option("--json", "Machine-readable JSON output")
		.option("--verbosity <n>", "Output verbosity level");
	program.command("versions");
	const buckets = program.command("buckets").alias("bkt");
	buckets.command("list").option("--count <n>", "How many");
	buckets.command("get").argument("<id>");
	return program;
}

const argv = (...args: string[]) => ["node", "cli.js", ...args];

describe("helpArgumentToFlag", () => {
	it.each([
		[
			["versions", "help"],
			["versions", "--help"],
		],
		[
			["buckets", "list", "help"],
			["buckets", "list", "--help"],
		],
		[
			["bkt", "list", "help"],
			["bkt", "list", "--help"],
		],
		[
			["--verbosity", "1", "versions", "help"],
			["--verbosity", "1", "versions", "--help"],
		],
		[
			["buckets", "list", "--count", "5", "help"],
			["buckets", "list", "--count", "5", "--help"],
		],
		[
			["buckets", "list", "--count=5", "help", "--json"],
			["buckets", "list", "--count=5", "--help", "--json"],
		],
	])("turns %j into %j", (args, expected) => {
		expect(helpArgumentToFlag(sampleProgram(), argv(...args))).toEqual(argv(...expected));
	});

	it.each([
		// Commander handles these, with its help command.
		["help"],
		["help", "versions"],
		["buckets", "help"],
		// `help` is a value here.
		["buckets", "get", "help"],
		["buckets", "list", "--count", "help"],
		["versions", "--", "help"],
		// Not `help`, so left for Commander to reject.
		["versions", "foo"],
		["versions", "foo", "help"],
	])("leaves %j as it is", (...args) => {
		expect(helpArgumentToFlag(sampleProgram(), argv(...args))).toEqual(argv(...args));
	});
});

describe("addLearnMore", () => {
	const url = "https://docs.example.com";
	const learnMore = (cmd: Command) => {
		useGhStyleHelp(cmd);
		addLearnMore(cmd, url);
		return cmd;
	};

	it("points to the help of the subcommands of a command that has them", () => {
		const program = new Command("signaloid-cli");
		// Subcommands registered after addLearnMore, as the commands do.
		const buckets = learnMore(program.command("buckets"));
		buckets.command("list");
		const help = buckets.helpInformation();
		expect(help).toContain("buckets <command> --help");
		expect(help).toContain(url);
	});

	it("only links the manual on a command without subcommands", () => {
		const program = new Command("signaloid-cli");
		const help = learnMore(program.command("versions")).helpInformation();
		expect(help).not.toContain("<command> --help");
		expect(help).toContain(url);
	});
});
