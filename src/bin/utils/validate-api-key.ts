import { classifyError, printErrorWithAdvice } from "./error-handler";
import { makeClient } from "./sdk";
import { printDebugError } from "./verbosity";

/**
 * Checks an API key by calling GET /users/me with it.
 *
 * The request goes through the SDK client, so it targets the same API endpoint
 * as every other command (including an API_ENDPOINT override).
 *
 * Returns "invalid" only when the API rejected the key. Returns "unverified", and prints the
 * error, when the check failed for another reason, such as a network error, throttling or a 5xx,
 * so that a service problem is not reported as a rejected key.
 */
export type ApiKeyCheck = "valid" | "invalid" | "unverified";

export async function validateApiKey(apiKey: string): Promise<ApiKeyCheck> {
	try {
		const client = makeClient({ auth: { mode: "apikey", apiKey } });
		await client.users.me();
		return "valid";
	} catch (error: any) {
		const kind = classifyError(error);
		if (kind === "auth" || kind === "forbidden") {
			return "invalid";
		}
		printDebugError(error);
		printErrorWithAdvice(error);
		return "unverified";
	}
}
