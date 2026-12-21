import { Command } from "commander";
import { useGhStyleHelp, addLearnMore, addExamples } from "../utils/help-formatter";

/**
 * Generates shell completion scripts for bash, zsh, and fish.
 *
 * This command provides shell completion functionality to autocomplete
 * commands, subcommands, and flags in the user's shell.
 *
 * @param program - The Commander program instance to register commands with
 *
 * @example
 * ```
 * # Install bash completion
 * signaloid-cli completion bash > ~/.bash_completion.d/signaloid-cli
 * source ~/.bash_completion.d/signaloid-cli
 *
 * # Install zsh completion
 * signaloid-cli completion zsh > /usr/local/share/zsh/site-functions/_signaloid-cli
 *
 * # Install fish completion
 * signaloid-cli completion fish > ~/.config/fish/completions/signaloid-cli.fish
 * ```
 */
export default function completion(program: Command) {
	const cmd = program.command("completion").description("Generate shell completion scripts");

	useGhStyleHelp(cmd);
	addLearnMore(cmd, "https://docs.signaloid.io/docs/api/signaloid-cli/intro");
	addExamples(cmd, [
		{
			description: "Generate bash completion and save to file",
			command: "signaloid-cli completion bash > ~/.bash_completion.d/signaloid-cli",
		},
		{
			description: "Generate zsh completion",
			command: "signaloid-cli completion zsh > /usr/local/share/zsh/site-functions/_signaloid-cli",
		},
		{
			description: "Generate fish completion",
			command: "signaloid-cli completion fish > ~/.config/fish/completions/signaloid-cli.fish",
		},
	]);

	// The scripts are generated when the command runs, after every command is registered, so
	// they always list the commands, subcommands, aliases and options the CLI has.
	const root = program;
	cmd.command("bash")
		.description("Generate bash completion script")
		.action(() => {
			console.log(generateBashCompletion(completionTree(root)));
		});

	cmd.command("zsh")
		.description("Generate zsh completion script")
		.action(() => {
			console.log(generateZshCompletion(completionTree(root)));
		});

	cmd.command("fish")
		.description("Generate fish completion script")
		.action(() => {
			console.log(generateFishCompletion(completionTree(root)));
		});
}

type CompletionOption = { long: string; short?: string; description: string; takesValue: boolean };

type CompletionCommand = {
	name: string;
	aliases: string[];
	description: string;
	options: CompletionOption[];
	subcommands: CompletionCommand[];
};

/** The first line of a description, as a completion menu shows one line. */
function summary(text: string): string {
	return text.split("\n")[0].trim();
}

/** The options of `cmd` that its help shows. Options with only a short flag are left out. */
function completionOptions(cmd: Command): CompletionOption[] {
	return cmd.options
		.filter((option) => !option.hidden && option.long)
		.map((option) => ({
			long: option.long!,
			short: option.short,
			description: summary(option.description),
			takesValue: option.required || option.optional,
		}));
}

/** `cmd` and the commands under it that its help shows, as the completion scripts list them. */
export function completionTree(cmd: Command): CompletionCommand {
	return {
		name: cmd.name(),
		aliases: cmd.aliases(),
		description: summary(cmd.description()),
		options: completionOptions(cmd),
		subcommands: cmd.commands.filter((sub) => !(sub as any)._hidden).map(completionTree),
	};
}

// Commander adds --help to every command, and `help` to the program, outside `options` and `commands`.
const HELP_OPTION: CompletionOption = { long: "--help", description: "Display help for command", takesValue: false };

/**
 * `tree` with the program's `help` command, which commander leaves out of `commands`. `help` takes
 * the name or alias of a command, so the commands complete after it as if they were its subcommands.
 */
function withHelpCommand(tree: CompletionCommand): CompletionCommand {
	const help: CompletionCommand = {
		name: "help",
		aliases: [],
		description: "Display help for command",
		options: [],
		subcommands: tree.subcommands.map((command) => ({ ...command, options: [], subcommands: [] })),
	};
	return { ...tree, subcommands: [...tree.subcommands, help] };
}

function globalOptions(root: CompletionCommand): CompletionOption[] {
	return [HELP_OPTION, ...root.options];
}

/**
 * The flags, long and short, whose next word is their value, so the scripts leave the value out
 * of the command words. A flag that takes a value in one command but not in another is left out,
 * as it cannot be told which.
 */
function valueFlags(root: CompletionCommand): string[] {
	const options = [
		HELP_OPTION,
		...[root, ...completionNodes(root).map((node) => node.command)].flatMap((c) => c.options),
	];
	const flagsOf = (option: CompletionOption) => [option.long, ...(option.short ? [option.short] : [])];
	const plain = new Set(options.filter((option) => !option.takesValue).flatMap(flagsOf));
	const valued = options.filter((option) => option.takesValue).flatMap(flagsOf);
	return [...new Set(valued)].filter((flag) => !plain.has(flag)).sort();
}

/** A command below the program, with the commands above it, the program left out. */
type CompletionNode = { path: CompletionCommand[]; command: CompletionCommand };

/** Every command below `root`, at any depth, parents first. */
function completionNodes(root: CompletionCommand, path: CompletionCommand[] = []): CompletionNode[] {
	return root.subcommands.flatMap((command) => [{ path, command }, ...completionNodes(command, [...path, command])]);
}

/** Every way to type the command words of `path`, with names or aliases, separated by spaces. */
function typedPaths(path: CompletionCommand[]): string[] {
	return path.reduce<string[]>(
		(typed, command) =>
			typed.flatMap((prefix) =>
				[command.name, ...command.aliases].map((word) => `${prefix}${prefix ? " " : ""}${word}`),
			),
		[""],
	);
}

/**
 * A shell `case` pattern for the command words typed so far. A command with subcommands matches
 * only exactly. A command without matches with any words after it too, as the values of its
 * options are words as well.
 */
function pathPattern(node: CompletionNode): string {
	const typed = typedPaths([...node.path, node.command]);
	const leaf = node.command.subcommands.length === 0;
	return typed
		.flatMap((words) => (leaf ? [shellQuote(words), `${shellQuote(`${words} `)}*`] : [shellQuote(words)]))
		.join("|");
}

/** `text` in single quotes, for bash and zsh. */
function shellQuote(text: string): string {
	return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** `text` in single quotes, for fish, where a backslash escapes a quote or another backslash. */
function fishQuote(text: string): string {
	return `'${text.replace(/[\\']/g, "\\$&")}'`;
}

const INSTALL_NOTE = "# Generated from the commands of this version of the CLI. To install:";

/**
 * Generate bash completion script
 */
export function generateBashCompletion(tree: CompletionCommand): string {
	const root = withHelpCommand(tree);
	const words = (list: string[]) => shellQuote(list.join(" "));
	// What follows a command, which is its subcommands, if any, then its options.
	const candidates = (command: CompletionCommand) =>
		words([...command.subcommands.map((sub) => sub.name), ...command.options.map((option) => option.long)]);
	return [
		"#!/usr/bin/env bash",
		"",
		"# Bash completion for signaloid-cli",
		INSTALL_NOTE,
		"#   signaloid-cli completion bash > ~/.bash_completion.d/signaloid-cli",
		"#   source ~/.bash_completion.d/signaloid-cli",
		"",
		"_signaloid_cli_completion() {",
		"    local cur prev words cword",
		"    # -n := keeps subcommands such as create:source, and --flag=value, in one word each.",
		"    _init_completion -n := || return",
		"",
		"    # The command words typed before the current one, options and their values left out.",
		`    local value_flags=${shellQuote(` ${valueFlags(root).join(" ")} `)}`,
		"    local typed='' i",
		"    for (( i = 1; i < cword; i++ )); do",
		"        if [[ ${words[i]} == -* ]]; then",
		'            [[ $value_flags == *" ${words[i]} "* ]] && (( i++ ))',
		"        else",
		'            typed+="${typed:+ }${words[i]}"',
		"        fi",
		"    done",
		"",
		`    local global_opts=${words(globalOptions(root).map((option) => option.long))}`,
		"    local candidates=''",
		'    case "$typed" in',
		`        '') candidates=${words(root.subcommands.map((command) => command.name))} ;;`,
		...completionNodes(root).map(
			(node) => `        ${pathPattern(node)}) candidates=${candidates(node.command)} ;;`,
		),
		"    esac",
		'    COMPREPLY=( $(compgen -W "$candidates $global_opts" -- "$cur") )',
		'    __ltrim_colon_completions "$cur"',
		"}",
		"",
		"complete -F _signaloid_cli_completion signaloid-cli",
	].join("\n");
}

/** A `name:description` entry for zsh's `_describe`, where a colon in the name must be escaped. */
function zshEntry(name: string, description: string): string {
	return shellQuote(`${name.replace(/:/g, "\\:")}:${description}`);
}

function zshEntries(variable: string, entries: string[], indent: string): string {
	return `${indent}${variable}=(${entries.map((entry) => `\n${indent}    ${entry}`).join("")}\n${indent})`;
}

/** The zsh lines that offer the subcommands and options of `command`, and `extraOptions`. */
function zshCandidates(command: CompletionCommand, extraOptions: CompletionOption[], indent: string): string[] {
	const options = [...command.options, ...extraOptions];
	return [
		zshEntries(
			"subcmds",
			command.subcommands.map((sub) => zshEntry(sub.name, sub.description)),
			indent,
		),
		zshEntries(
			"opts",
			options.map((option) => zshEntry(option.long, option.description)),
			indent,
		),
	];
}

/**
 * Generate zsh completion script
 */
export function generateZshCompletion(tree: CompletionCommand): string {
	const root = withHelpCommand(tree);
	const global = globalOptions(root);
	return [
		"#compdef signaloid-cli",
		"",
		"# Zsh completion for signaloid-cli",
		INSTALL_NOTE,
		"#   signaloid-cli completion zsh > /usr/local/share/zsh/site-functions/_signaloid-cli",
		"#   Add /usr/local/share/zsh/site-functions to fpath in ~/.zshrc",
		"",
		"_signaloid_cli() {",
		"    # The command words typed before the current one, options and their values left out.",
		`    local -a value_flags=(${valueFlags(root).map(shellQuote).join(" ")})`,
		"    local -a typed_words",
		"    local i",
		"    for (( i = 2; i < CURRENT; i++ )); do",
		"        if [[ $words[i] == -* ]]; then",
		"            (( ${value_flags[(Ie)$words[i]]} )) && (( i++ ))",
		"        else",
		"            typed_words+=($words[i])",
		"        fi",
		"    done",
		'    local typed="${(j: :)typed_words}"',
		"",
		"    local -a subcmds opts",
		'    case "$typed" in',
		"        ('')",
		...zshCandidates(
			root,
			global.filter((option) => !root.options.includes(option)),
			"            ",
		),
		"            ;;",
		...completionNodes(root).flatMap((node) => [
			`        (${pathPattern(node)})`,
			...zshCandidates(node.command, global, "            "),
			"            ;;",
		]),
		"    esac",
		"",
		"    if [[ $PREFIX == -* ]]; then",
		"        _describe -t options 'option' opts",
		"    else",
		"        _describe -t commands 'command' subcmds",
		"    fi",
		"}",
		"",
		'_signaloid_cli "$@"',
	].join("\n");
}

/** A fish condition that the command words typed so far are `path`, or with `prefix`, start with it. */
function fishCondition(path: CompletionCommand[], prefix: boolean): string {
	const alternatives = path.map((command) => ` '${[command.name, ...command.aliases].join("|")}'`).join("");
	return `"__signaloid_cli_path ${prefix ? "--prefix" : "--exact"}${alternatives}"`;
}

function fishOptionLine(option: CompletionOption, condition?: string): string {
	return [
		"complete -c signaloid-cli",
		...(condition ? [`-n ${condition}`] : []),
		`-l ${option.long.slice(2)}`,
		...(option.takesValue ? ["-r"] : []),
		`-d ${fishQuote(option.description)}`,
	].join(" ");
}

/**
 * Generate fish completion script
 */
export function generateFishCompletion(tree: CompletionCommand): string {
	const root = withHelpCommand(tree);
	const subcommandLines = (path: CompletionCommand[], commands: CompletionCommand[]) =>
		commands.map(
			(command) =>
				`complete -c signaloid-cli -f -n ${fishCondition(path, false)} -a ${fishQuote(command.name)} -d ${fishQuote(command.description)}`,
		);
	return [
		"# Fish completion for signaloid-cli",
		INSTALL_NOTE,
		"#   signaloid-cli completion fish > ~/.config/fish/completions/signaloid-cli.fish",
		"",
		"# The flags whose next word is their value.",
		`set -g __signaloid_cli_value_flags ${valueFlags(root).map(fishQuote).join(" ")}`,
		"",
		"# True when the command words typed after signaloid-cli, options and their values left out,",
		"# are the arguments, or with --prefix start with them. Each argument is a name|alias|...",
		"# alternation.",
		"function __signaloid_cli_path",
		"    set -l mode $argv[1]",
		"    set -e argv[1]",
		"    set -l words (commandline -opc)",
		"    set -e words[1]",
		"    set -l typed",
		"    set -l skip 0",
		"    for word in $words",
		"        if test $skip -eq 1",
		"            set skip 0",
		"        else if string match -q -- '-*' $word",
		"            contains -- $word $__signaloid_cli_value_flags; and set skip 1",
		"        else",
		"            set -a typed $word",
		"        end",
		"    end",
		"    if test $mode = --exact",
		"        test (count $typed) -eq (count $argv); or return 1",
		"    else",
		"        test (count $typed) -ge (count $argv); or return 1",
		"    end",
		"    # A counter, not seq, as BSD seq counts down from 1 for seq 0.",
		"    set -l i 1",
		"    while test $i -le (count $argv)",
		'        string match -q -r -- "^($argv[$i])\\$" $typed[$i]; or return 1',
		"        set i (math $i + 1)",
		"    end",
		"end",
		"",
		"# Global options",
		...globalOptions(root).map((option) => fishOptionLine(option)),
		"",
		"# Commands",
		...subcommandLines([], root.subcommands),
		...completionNodes(root).flatMap(({ path, command }) => {
			const commandPath = [...path, command];
			const leaf = command.subcommands.length === 0;
			const lines = [
				...subcommandLines(commandPath, command.subcommands),
				...command.options.map((option) => fishOptionLine(option, fishCondition(commandPath, leaf))),
			];
			return lines.length ? ["", `# ${commandPath.map((c) => c.name).join(" ")}`, ...lines] : [];
		}),
	].join("\n");
}
