import { spawnSync } from "child_process";
import { existsSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Command, Option } from "commander";
import completion, {
	completionTree,
	generateBashCompletion,
	generateFishCompletion,
	generateZshCompletion,
} from "./completion";
// A small program with what the scripts must handle, which is aliases, a third level, a hidden
// command and option, options that take a value, a colon in a name and a quote in a description.
// and option, an option that takes a value, a colon in a name and a quote in a description.
function sampleProgram(): Command {
	const program = new Command("signaloid-cli")
		.option("--json", "Machine-readable JSON output")
		.option("--verbosity <n>", "Output verbosity level");
	const orgs = program.command("organizations").alias("orgs").description("Manage organizations");
	const users = orgs.command("users").description("Manage organization users");
	users.command("list").description("List members").option("--org-id <id>", "Organization ID");
	// Takes a value here, but is a plain flag under `versions`, so no value can be told apart.
	users.command("invite").description("Invite a member").option("--name <name>", "Their name");
	program
		.command("builds")
		.alias("b")
		.description("Manage builds")
		.command("create:source")
		.description("Build a file");
	program
		.command("versions")
		.description("Show the user's versions")
		.option("--format <type>", "Output format")
		.option("--name", "Show names")
		.addOption(new Option("--secret", "Hidden").hideHelp());
	program.command("internal", { hidden: true }).description("Not for users");
	return program;
}

const scripts = () => {
	const tree = completionTree(sampleProgram());
	return { bash: generateBashCompletion(tree), zsh: generateZshCompletion(tree), fish: generateFishCompletion(tree) };
};

describe("completion", () => {
	it("lists every visible command, alias and option, at any depth", () => {
		const { bash, zsh, fish } = scripts();
		expect(bash).toContain("'') candidates='organizations builds versions help'");
		expect(bash).toContain("'organizations users'|'orgs users') candidates='list invite'");
		expect(bash).toContain(
			"'organizations users list'|'organizations users list '*|'orgs users list'|'orgs users list '*) candidates='--org-id'",
		);
		expect(zsh).toContain("'create\\:source:Build a file'");
		expect(fish).toContain(
			`-n "__signaloid_cli_path --exact 'organizations|orgs' 'users'" -a 'list' -d 'List members'`,
		);
		expect(fish).toContain(`-n "__signaloid_cli_path --prefix 'versions'" -l format -r -d 'Output format'`);
		for (const script of [bash, zsh, fish]) {
			expect(script).not.toMatch(/internal|--secret/);
		}
	});

	it("completes the commands, and their aliases, after help", () => {
		const { bash, zsh, fish } = scripts();
		expect(bash).toContain("'help') candidates='organizations builds versions'");
		expect(bash).toContain("'help orgs'|'help orgs '*) candidates=''");
		expect(zsh).toMatch(/\('help'\)\n\s+subcmds=\(\n\s+'organizations:Manage organizations'/);
		expect(fish).toContain(`-n "__signaloid_cli_path --exact 'help'" -a 'organizations' -d 'Manage organizations'`);
	});

	it("leaves out of the command words the values of flags that always take one", () => {
		const { bash, zsh, fish } = scripts();
		expect(bash).toContain("local value_flags=' --format --org-id --verbosity '");
		expect(zsh).toContain("local -a value_flags=('--format' '--org-id' '--verbosity')");
		expect(fish).toContain("set -g __signaloid_cli_value_flags '--format' '--org-id' '--verbosity'");
		// BSD seq counts down for seq 0, so the fish script must not use it.
		expect(fish).not.toContain("(seq ");
	});

	it("quotes a description with an apostrophe for each shell", () => {
		const { zsh, fish } = scripts();
		expect(zsh).toContain(`'versions:Show the user'\\''s versions'`);
		expect(fish).toContain(`-d 'Show the user\\'s versions'`);
	});

	it("generates from the program it is registered on, including commands registered after it", async () => {
		const program = new Command("signaloid-cli").exitOverride();
		completion(program);
		program.command("versions").description("Show versions");
		const log = jest.spyOn(console, "log").mockImplementation(() => {});
		await program.parseAsync(["node", "x", "completion", "bash"]);
		expect(log.mock.calls[0][0]).toContain("candidates='completion versions help'");
		log.mockRestore();
	});

	const shellAvailable = (shell: string) => spawnSync(shell, ["-c", "true"]).status === 0;
	const writeScript = (name: string, text: string) => {
		const path = join(mkdtempSync(join(tmpdir(), "completion-")), name);
		writeFileSync(path, text);
		return path;
	};

	it.each(["bash", "zsh"] as const)("generates a %s script that parses", (shell) => {
		if (!shellAvailable(shell)) return;
		const result = spawnSync(shell, ["-n", writeScript(shell, scripts()[shell])]);
		expect(result.stderr.toString()).toBe("");
		expect(result.status).toBe(0);
	});

	it("completes in bash, following aliases and leaving out option values", () => {
		const bashCompletion = "/usr/share/bash-completion/bash_completion";
		if (!shellAvailable("bash") || !existsSync(bashCompletion)) return;
		const harness = [
			`source ${bashCompletion}`,
			`source ${writeScript("bash", scripts().bash)}`,
			't() { COMP_LINE="$*"; COMP_LINE="${COMP_LINE// = /=}"; COMP_WORDS=("$@"); COMP_CWORD=$((${#COMP_WORDS[@]}-1)); COMP_POINT=${#COMP_LINE}; COMPREPLY=(); _signaloid_cli_completion; echo "${COMPREPLY[*]}"; }',
			"t signaloid-cli orgs users ''",
			"t signaloid-cli versions --format json --f",
			"t signaloid-cli b create",
			"t signaloid-cli --verbosity 2 orgs users ''",
			"t signaloid-cli orgs users list --org-id o-1 ''",
			"t signaloid-cli help b",
			// Bash splits --flag=value at the = into three words. COMP_LINE has it as one.
			"t signaloid-cli --verbosity = 1 orgs users ''",
		].join("\n");
		const lines = spawnSync("bash", ["-c", harness]).stdout.toString().trim().split("\n");
		expect(lines).toEqual([
			"list invite --help --json --verbosity",
			"--format",
			"create:source",
			"list invite --help --json --verbosity",
			"--org-id --help --json --verbosity",
			"builds",
			"list invite --help --json --verbosity",
		]);
	});
});
