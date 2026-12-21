import { createSpinner, Spinner } from "./spinner";
import chalk from "chalk";
import { loadConfig } from "./config";
import { printDebugError, printError, printTip } from "./verbosity";
import { EXIT_CODES } from "./exit-codes";
import { errorCodeOf, httpStatusOf } from "./http-error";
import { ERROR_CODES } from "@signaloid/scce-sdk";
import type { GatewayErrorCode } from "@signaloid/scce-sdk";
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

/**
 * SDK codes for a request that the API could not answer, whatever the credentials. The SDK gives
 * 5xx and 429 their own codes, but the status checks in isServiceFailure also cover raw axios errors.
 */
const SERVICE_FAILURE_CODES = new Set<string>([
	ERROR_CODES.API_NETWORK_ERROR,
	ERROR_CODES.API_TIMEOUT,
	ERROR_CODES.API_SERVER_ERROR,
	ERROR_CODES.API_TOO_MANY_REQUESTS,
	ERROR_CODES.AUTH_NETWORK_ERROR,
	ERROR_CODES.AUTH_RATE_LIMITED,
]);

/**
 * API Gateway codes that say nothing about the credentials: an unknown endpoint, throttling, a
 * request blocked at the edge (such as by a firewall rule), or a failure.
 */
const GATEWAY_SERVICE_FAILURES = new Set<unknown>([
	"RouteNotFound",
	"Throttled",
	"IntegrationTimeout",
	"RequestRejected",
	"GatewayError",
] satisfies GatewayErrorCode[]);

/**
 * The SDK codes that wrap another error in `details`: the error from a failed token refresh, or
 * the auth error that made the live-updates WebSocket give up.
 */
const WRAPPER_CODES = new Set<string>([ERROR_CODES.AUTH_SESSION_FAILED, ERROR_CODES.AUTH_FAILED]);

/** Cognito's error for a session it no longer accepts, such as an expired refresh token. */
const COGNITO_SESSION_REJECTIONS = new Set<unknown>(["NotAuthorizedException"]);

/**
 * The errors that `e` wraps through WRAPPER_CODES, innermost last. The SDK can nest them, for
 * example AUTH_FAILED around AUTH_FAILED around WS_UNAUTHORIZED when live updates give up.
 */
function causesOf(e: any): any[] {
	const causes: any[] = [];
	let current = e;
	// Bounded, in case an error ever refers back to itself.
	while (causes.length < 5 && WRAPPER_CODES.has(errorCodeOf(current) ?? "") && current?.details) {
		current = current.details;
		causes.push(current);
	}
	return causes;
}

/**
 * Cognito errors from a token refresh that failed for a reason other than the session. The SDK
 * wraps these in AUTH_SESSION_FAILED or AUTH_FAILED and keeps the original error in `details`.
 */
const COGNITO_SERVICE_FAILURES = new Set<unknown>([
	"NetworkError",
	"TooManyRequestsException",
	"LimitExceededException",
	"InternalErrorException",
]);

/** SDK codes for credentials that are missing or were rejected, including at sign-in. */
const AUTH_FAILURE_CODES = new Set<string>([
	ERROR_CODES.AUTH_EXPIRED_TOKEN,
	ERROR_CODES.AUTH_INVALID_TOKEN,
	ERROR_CODES.AUTH_MISSING_TOKEN,
	ERROR_CODES.AUTH_NOT_LOGGED_IN,
	ERROR_CODES.AUTH_SESSION_FAILED,
	ERROR_CODES.AUTH_INCORRECT_CREDENTIALS,
	ERROR_CODES.AUTH_USER_NOT_FOUND,
	ERROR_CODES.API_UNAUTHORIZED,
	// The live-updates WebSocket (`tasks watch`) refused the session, for example because it expired.
	ERROR_CODES.WS_UNAUTHORIZED,
]);

/** SDK codes for valid credentials that may not do this, or a sign-in method the request does not accept. */
const FORBIDDEN_CODES = new Set<string>([ERROR_CODES.API_FORBIDDEN, ERROR_CODES.AUTH_UNSUPPORTED_METHOD]);

/**
 * What an error says about the request:
 *
 * - `service`: the service could not answer it (no connection, a timeout, throttling, a 5xx, a
 *   request blocked at the edge, or an endpoint this CLI version expects but the API does not
 *   have), even when the SDK reports it with an auth or 4xx code. Exit code 1.
 * - `auth`: the credentials were missing or rejected. Exit code 3, with a login tip.
 * - `forbidden`: valid credentials that may not do this. Exit code 3, without a login tip.
 * - `notFound`: exit code 4.
 * - `other`: any other error. Exit code 1.
 */
export type ErrorKind = "service" | "auth" | "forbidden" | "notFound" | "other";

export function classifyError(e: any): ErrorKind {
	const status = httpStatusOf(e);
	const causes = causesOf(e);
	// The codes of the error and of every error it wraps. Cognito names are checked only on the
	// wrapped errors, because the SDK never throws a bare Cognito error.
	const codes = [e, ...causes].map((x) => errorCodeOf(x) ?? "");
	const hasCode = (set: Set<string>) => codes.some((c) => set.has(c));
	const hasCauseName = (set: Set<unknown>) => causes.some((cause) => set.has(cause?.name));
	if (
		hasCode(SERVICE_FAILURE_CODES) ||
		hasCauseName(COGNITO_SERVICE_FAILURES) ||
		GATEWAY_SERVICE_FAILURES.has(e?.gatewayCode) ||
		status === 429 ||
		(status !== undefined && status >= 500)
	) {
		return "service";
	}
	if (
		hasCode(AUTH_FAILURE_CODES) ||
		hasCauseName(COGNITO_SESSION_REJECTIONS) ||
		status === 401 ||
		errorMessageOf(e) === "Unauthorized"
	) {
		return "auth";
	}
	if (hasCode(FORBIDDEN_CODES) || status === 403) return "forbidden";
	return status === 404 ? "notFound" : "other";
}

const EXIT_CODE_OF_KIND: Record<ErrorKind, number> = {
	service: EXIT_CODES.ERROR,
	auth: EXIT_CODES.AUTH,
	forbidden: EXIT_CODES.AUTH,
	notFound: EXIT_CODES.NOT_FOUND,
	other: EXIT_CODES.ERROR,
};

/** Prints an error's message, then API Gateway's advice about it or else `tip`. */
export function printErrorWithAdvice(e: any, tip?: string): void {
	printError(errorMessageOf(e));
	const advice = gatewayErrorTip(e?.gatewayCode, e?.retryAfter) ?? tip;
	if (advice) {
		printTip(chalk.yellow(["", advice, ""].join("\n")));
	}
}

/**
 * Prints an error and exits with the matching exit code. `tip`, when given, is printed after a
 * non-auth error, for advice that only the calling command knows.
 */
export async function handleCliError(e: any, context?: string, tip?: string): Promise<never> {
	const kind = classifyError(e);

	printDebugError(e);

	if (kind === "auth") {
		let cfg: any = null;
		try {
			cfg = await loadConfig();
		} catch {
			// ignore; might fail before config exists
		}
		const mode = cfg?.auth?.mode;

		printError(chalk.red(errorMessageOf(e)));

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
	printErrorWithAdvice(e, tip);
	process.exit(EXIT_CODE_OF_KIND[kind]);
}

/**
 * What to do about an error that API Gateway sent before the request reached Signaloid's services.
 * The SDK names it in `gatewayCode` (from version 6.3.0). Older API deployments send no code.
 */
export function gatewayErrorTip(gatewayCode: unknown, retryAfter?: number): string | undefined {
	switch (gatewayCode) {
		case "RouteNotFound":
			return [
				"The API has no endpoint for this request, which usually means this signaloid-cli is out of date.",
				"Update it with:",
				"",
				"  npm install -g @signaloid/signaloid-cli",
			].join("\n");
		case "Throttled":
			return retryAfter
				? `Too many requests. Try again in ${retryAfter} seconds.`
				: "Too many requests. Wait a little, then try again.";
		case "IntegrationTimeout":
			return "The API took too long to answer. Try again in a moment.";
		default:
			return undefined;
	}
}
