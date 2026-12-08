import { createSpinner, Spinner } from "./spinner";
import chalk from "chalk";
import { loadConfig } from "./config";
import { printDebugError, printError, printTip } from "./verbosity";
import { EXIT_CODES } from "./exit-codes";
import { errorCodeOf, httpStatusOf } from "./http-error";
import { config } from "../../config/env.config";

/**
 * The API keys page of the web app. Creating a key there needs no working CLI login, and it is
 * the only way to get a key for an account that signs in with Google, since it has no password.
 */
export const API_KEYS_URL = `${config.SIGNALOID_URL}/settings/api`;

/**
 * Wraps an async function with consistent error handling and spinner management.
 * Automatically handles errors, stops the spinner, and exits the process on failure.
 *
 * @param spinnerText - Text to display while operation is in progress
 * @param successMessage - Message to display on success (optional - defaults to stopping without message)
 * @param failMessage - Message to display on failure
 * @param fn - The async function to execute
 * @returns The result of the async function
 */
export async function withErrorHandling<T>(
	spinnerText: string,
	successMessage: string | undefined,
	failMessage: string,
	fn: () => Promise<T>,
): Promise<T> {
	const spinner = createSpinner(spinnerText);
	try {
		const result = await fn();
		if (successMessage) {
			spinner.succeed(successMessage);
		} else {
			spinner.succeed();
		}
		return result;
	} catch (e: any) {
		spinner.fail(failMessage);
		printError(e?.message || String(e));
		process.exit(EXIT_CODES.ERROR);
	}
}

/**
 * Similar to withErrorHandling but allows custom success handling
 * that receives both the result and the spinner.
 */
export async function withErrorHandlingCustom<T>(
	spinnerText: string,
	failMessage: string,
	fn: () => Promise<T>,
	onSuccess: (result: T, spinner: Spinner) => void,
): Promise<T> {
	const spinner = createSpinner(spinnerText);
	try {
		const result = await fn();
		onSuccess(result, spinner);
		return result;
	} catch (e: any) {
		spinner.fail(failMessage);
		printError(e?.message || String(e));
		process.exit(EXIT_CODES.ERROR);
	}
}

/**
 * Some API errors carry a JSON string as their message, such as
 * `{"error":"You cannot perform this action"}`. Returns the inner message for those,
 * and the message unchanged otherwise.
 */
function unwrapErrorMessage(msg: string): string {
	const trimmed = msg.trim();
	if (!trimmed.startsWith("{")) return msg;
	try {
		const inner = JSON.parse(trimmed);
		const text = inner?.error ?? inner?.message;
		return typeof text === "string" && text ? text : msg;
	} catch {
		return msg;
	}
}

/** The message axios gives every HTTP error, which says nothing the status does not. */
const GENERIC_HTTP_MESSAGE = /^Request failed with status code \d+$/;

const nonEmpty = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

/**
 * The most useful message an error carries. The SDK sets `message` to the response body's
 * `message`, or else to the generic axios message, and keeps the body in `details` and its
 * `error` in `errorType`. So the body's `message` or `error` is preferred to the generic text.
 */
// TODO: the SDK could fall back to `errorType` itself (`body.message || errorType || err.message` in
// SignaloidClient's error sanitizer). Drop the GENERIC_HTTP_MESSAGE check once a release does that.
export function errorMessageOf(e: any): string {
	const own = nonEmpty(e?.message);
	const details = e?.details;
	const text =
		(own && !GENERIC_HTTP_MESSAGE.test(own.trim()) ? own : undefined) ??
		nonEmpty(details) ??
		nonEmpty(details?.message) ??
		nonEmpty(details?.error) ??
		nonEmpty(e?.errorType) ??
		own;
	return text ? unwrapErrorMessage(text) : "An error occurred";
}

/** Suggests the command that turns on anonymized code sharing for the organization, or else for the user. */
export function printAnonymizedIRSharingTip(organizationId?: string): void {
	const lines = organizationId
		? [
				"To help us reproduce failures like this one, an organization owner can turn on anonymized code sharing:",
				"",
				`  signaloid-cli organizations update --org-id ${organizationId} --share-anonymized-ir true`,
			]
		: [
				"To help us reproduce failures like this one, turn on anonymized code sharing:",
				"",
				"  signaloid-cli users update --share-anonymized-ir true",
			];
	printTip(chalk.yellow(["", ...lines, ""].join("\n")));
}

export async function handleCliError(e: any, context?: string): Promise<never> {
	const code = errorCodeOf(e);

	const status = httpStatusOf(e);

	const msg = errorMessageOf(e);

	const isAuthError =
		code === "AUTH_EXPIRED_TOKEN" ||
		code === "AUTH_INVALID_TOKEN" ||
		code === "AUTH_MISSING_TOKEN" ||
		code === "AUTH_NOT_LOGGED_IN" ||
		code === "AUTH_SESSION_FAILED" ||
		code === "API_UNAUTHORIZED" ||
		status === 401 ||
		msg === "Unauthorized";

	printDebugError(e);

	if (isAuthError) {
		let cfg: any = null;
		try {
			cfg = await loadConfig();
		} catch {
			// ignore; might fail before config exists
		}
		const mode = cfg?.auth?.mode;

		printError(chalk.red(msg));

		if (mode === "jwt") {
			printTip(
				chalk.yellow(
					[
						"",
						"Your CLI session has expired or is no longer valid.",
						"Please sign in again using:",
						"",
						"  signaloid-cli auth login --email <your-email> --password <your-password>",
						"",
						"If you sign in to Signaloid with Google, create an API key at",
						`${API_KEYS_URL} and log in with it:`,
						"",
						"  signaloid-cli auth login --api-key <your-key>",
						"",
					].join("\n"),
				),
			);
		} else if (mode === "apikey") {
			printTip(
				chalk.yellow(
					[
						"",
						"Your API key appears to be invalid or expired.",
						`Create a new key at ${API_KEYS_URL}, then log in with it:`,
						"",
						"  signaloid-cli auth login --api-key <new-key>",
						"",
					].join("\n"),
				),
			);
		} else {
			printTip(
				chalk.yellow(
					[
						"",
						"You are not authenticated. Please log in:",
						"",
						"  signaloid-cli auth login --api-key <your-key>",
						"  # or",
						"  signaloid-cli auth login --email <your-email> --password <your-password>",
						"",
						`You can create an API key at ${API_KEYS_URL}.`,
						"",
					].join("\n"),
				),
			);
		}

		process.exit(EXIT_CODES.AUTH);
	}

	// ---- NON-AUTH ERRORS ----
	if (context) {
		printError(chalk.red(`${context} failed.`));
	}

	printError(msg);

	// A 403 means valid credentials that are not allowed to do this, so it exits 3 like
	// other auth failures, but without a login tip.
	const forbidden = status === 403 || code === "API_FORBIDDEN";
	process.exit(forbidden ? EXIT_CODES.AUTH : status === 404 ? EXIT_CODES.NOT_FOUND : EXIT_CODES.ERROR);
}
