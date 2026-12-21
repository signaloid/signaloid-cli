import ora from "ora";

const succeed = jest.fn();
const fail = jest.fn();
const start = jest.fn(() => ({ succeed, fail }));

jest.mock("ora", () => ({
	__esModule: true,
	default: jest.fn(() => ({ start })),
}));

jest.mock("./config", () => ({
	loadConfig: jest.fn().mockResolvedValue({ auth: { mode: "apikey" } }),
}));

import {
	withErrorHandling,
	withErrorHandlingCustom,
	handleCliError,
	errorMessageOf,
	gatewayErrorTip,
	classifyError,
	API_KEYS_URL,
} from "./error-handler";
import { EXIT_CODES } from "./exit-codes";
import { loadConfig } from "./config";

describe("error-handler utils", () => {
	const origExit = process.exit;
	const mockExit = jest.fn() as unknown as typeof process.exit;
	const mockErr = jest.spyOn(console, "error").mockImplementation(() => {});

	beforeAll(() => {
		process.exit = mockExit;
	});

	beforeEach(() => {
		jest.clearAllMocks();
		succeed.mockClear();
		fail.mockClear();
		start.mockClear();
	});

	afterAll(() => {
		process.exit = origExit;
		mockErr.mockRestore();
	});

	it("withErrorHandling: success with message", async () => {
		const fn = jest.fn().mockResolvedValue("OK");
		const result = await withErrorHandling("Spinning...", "Done!", "Fail!", fn);
		expect(fn).toHaveBeenCalled();
		expect((ora as unknown as jest.Mock).mock.calls[0][0]).toMatchObject({ text: "Spinning..." });
		expect(start).toHaveBeenCalled();
		expect(succeed).toHaveBeenCalledWith("Done!");
		expect(fail).not.toHaveBeenCalled();
		expect(result).toBe("OK");
		expect(mockExit).not.toHaveBeenCalled();
	});

	it("withErrorHandling: success without message calls succeed()", async () => {
		const fn = jest.fn().mockResolvedValue(123);
		const result = await withErrorHandling("Load", undefined, "Fail!", fn);
		expect(succeed).toHaveBeenCalledWith();
		expect(result).toBe(123);
	});

	it("withErrorHandling: failure logs and exits(1)", async () => {
		const fn = jest.fn().mockRejectedValue(new Error("boom"));
		await withErrorHandling("Spin", "OK", "Failed run", fn);
		expect(fail).toHaveBeenCalledWith("Failed run");
		expect(mockErr).toHaveBeenCalledWith("boom");
		expect(mockExit).toHaveBeenCalledWith(1);
	});

	it("withErrorHandlingCustom: success passes result + spinner", async () => {
		const fn = jest.fn().mockResolvedValue("RES");
		const onSuccess = jest.fn();
		const result = await withErrorHandlingCustom("Spin", "Fail", fn, onSuccess);
		expect(fn).toHaveBeenCalled();
		expect(onSuccess).toHaveBeenCalledWith("RES", expect.objectContaining({ succeed, fail }));
		expect(result).toBe("RES");
		expect(mockExit).not.toHaveBeenCalled();
	});

	it("withErrorHandlingCustom: failure logs and exits(1)", async () => {
		const fn = jest.fn().mockRejectedValue(new Error("x"));
		const onSuccess = jest.fn();
		await withErrorHandlingCustom("Spin", "Bad", fn, onSuccess);
		expect(onSuccess).not.toHaveBeenCalled();
		expect(fail).toHaveBeenCalledWith("Bad");
		expect(mockErr).toHaveBeenCalledWith("x");
		expect(mockExit).toHaveBeenCalledWith(1);
	});

	it("handleCliError: SdkError with status 404 exits NOT_FOUND", async () => {
		// SdkError from the SDK carries the HTTP status on e.status
		const e = {
			name: "SdkError",
			code: "API_NOT_FOUND",
			message: "The requested Build was not found.",
			status: 404,
		};
		await handleCliError(e);
		expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.NOT_FOUND);
	});

	it("handleCliError: axios-style response status 404 exits NOT_FOUND", async () => {
		const e = { message: "Not Found", response: { status: 404 } };
		await handleCliError(e);
		expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.NOT_FOUND);
	});

	it("handleCliError: 403 exits AUTH with the unwrapped message", async () => {
		const e = {
			code: "API_FORBIDDEN",
			message: '{"error":"You cannot perform this action"}',
			status: 403,
		};
		await handleCliError(e);
		expect(mockExit).toHaveBeenNthCalledWith(1, EXIT_CODES.AUTH);
		expect(mockErr).toHaveBeenCalledWith("You cannot perform this action");
	});

	it("handleCliError: an SdkError with the generic axios message prints the API's error text", async () => {
		await handleCliError({
			name: "SdkError",
			code: "API_FORBIDDEN",
			message: "Request failed with status code 403",
			details: { error: "You cannot perform this action" },
			errorType: "You cannot perform this action",
			status: 403,
		});
		expect(mockErr).toHaveBeenCalledWith("You cannot perform this action");
	});

	it("errorMessageOf picks the most useful message", () => {
		expect(errorMessageOf({ message: "", details: { error: "quota exceeded" } })).toBe("quota exceeded");
		expect(errorMessageOf({ message: "Request failed with status code 500", errorType: "Boom" })).toBe("Boom");
		expect(errorMessageOf({ message: "Request failed with status code 500", details: {} })).toBe(
			"Request failed with status code 500",
		);
		expect(errorMessageOf({ message: "Specific", details: { error: "other" } })).toBe("Specific");
		expect(errorMessageOf({ message: "", details: "plain detail" })).toBe("plain detail");
		expect(errorMessageOf({ message: "", details: { message: "inner detail" } })).toBe("inner detail");
		expect(errorMessageOf({})).toBe("An error occurred");
	});

	it("errorMessageOf unwraps a JSON-string message and leaves others alone", () => {
		expect(errorMessageOf({ message: '{"message":"inner"}' })).toBe("inner");
		expect(errorMessageOf({ message: "plain" })).toBe("plain");
		expect(errorMessageOf({ message: "{not json" })).toBe("{not json");
	});

	it("handleCliError: 401 status exits AUTH", async () => {
		const e = { name: "SdkError", code: "API_UNAUTHORIZED", message: "Invalid API key.", status: 401 };
		await handleCliError(e);
		expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.AUTH);
	});

	it("handleCliError: missing credentials (AUTH_NOT_LOGGED_IN) exit AUTH", async () => {
		const { notLoggedInError } = jest.requireActual("./sdk");
		await handleCliError(notLoggedInError("Not authenticated. Run `signaloid-cli auth login` first."));
		expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.AUTH);
	});

	it("handleCliError: a session the SDK cannot read (AUTH_SESSION_FAILED) exits AUTH", async () => {
		const e = { name: "SdkError", code: "AUTH_SESSION_FAILED", message: "Your session expired. Sign in again." };
		await handleCliError(e);
		expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.AUTH);
	});

	describe("handleCliError: login tip", () => {
		const unauthorized = { name: "SdkError", code: "API_UNAUTHORIZED", message: "Invalid API key.", status: 401 };
		const printed = () => mockErr.mock.calls.flat().join("\n");

		it("sends a rejected API key to the API keys page, not to `keys create`", async () => {
			(loadConfig as jest.Mock).mockResolvedValueOnce({ auth: { mode: "apikey" } });
			await handleCliError(unauthorized);
			expect(printed()).toContain(API_KEYS_URL);
			expect(printed()).toContain("signaloid-cli auth login --api-key <new-key>");
			expect(printed()).not.toContain("keys create");
		});

		it.each(["jwt", undefined])("offers an API key from the web app (auth mode %s)", async (mode) => {
			(loadConfig as jest.Mock).mockResolvedValueOnce(mode ? { auth: { mode } } : {});
			await handleCliError(unauthorized);
			expect(printed()).toContain(API_KEYS_URL);
			expect(printed()).toContain("signaloid-cli auth login --api-key");
		});
	});

	it("handleCliError: other errors exit ERROR", async () => {
		const e = { name: "SdkError", code: "API_SERVER_ERROR", message: "boom", status: 500 };
		await handleCliError(e);
		expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.ERROR);
	});

	describe("handleCliError: API Gateway errors", () => {
		const printed = () => mockErr.mock.calls.flat().join("\n");
		const gateway = (gatewayCode: string, status: number, extra: object = {}) => ({
			name: "SdkError",
			code: status === 403 ? "API_FORBIDDEN" : "API_SERVER_ERROR",
			message: "Request failed",
			status,
			gatewayCode,
			...extra,
		});

		it("RouteNotFound exits ERROR, not AUTH, and suggests updating the CLI", async () => {
			await handleCliError(gateway("RouteNotFound", 403));
			expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.ERROR);
			expect(printed()).toContain("npm install -g @signaloid/signaloid-cli");
		});

		it("RouteNotFound with 404 exits ERROR, not NOT_FOUND", async () => {
			await handleCliError(gateway("RouteNotFound", 404));
			expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.ERROR);
		});

		it("another 403 from API Gateway still exits AUTH without a tip", async () => {
			await handleCliError(gateway("InvalidSignature", 403));
			expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.AUTH);
			expect(printed()).not.toContain("npm install");
		});

		it("Throttled says how long to wait when the API says", async () => {
			await handleCliError(gateway("Throttled", 429, { retryAfter: 30 }));
			expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.ERROR);
			expect(printed()).toContain("Try again in 30 seconds.");
		});

		it("gives tips only for the codes it knows", () => {
			expect(gatewayErrorTip("Throttled")).toContain("Wait a little");
			expect(gatewayErrorTip("IntegrationTimeout")).toContain("took too long");
			expect(gatewayErrorTip("GatewayError")).toBeUndefined();
			expect(gatewayErrorTip(undefined)).toBeUndefined();
		});
	});

	describe("service failures are not auth failures", () => {
		const cases: Array<[string, object]> = [
			["a 500", { code: "API_SERVER_ERROR", status: 500, message: "Unauthorized" }],
			["a 503 from API Gateway", { code: "API_SERVER_ERROR", status: 503, gatewayCode: "GatewayError" }],
			["throttling", { code: "API_TOO_MANY_REQUESTS", status: 429, gatewayCode: "Throttled" }],
			["an integration timeout", { code: "API_SERVER_ERROR", status: 504, gatewayCode: "IntegrationTimeout" }],
			["an unknown endpoint", { code: "API_FORBIDDEN", status: 403, gatewayCode: "RouteNotFound" }],
			["no connection", { code: "API_NETWORK_ERROR", details: { code: "ECONNREFUSED" } }],
			["Cognito rate limiting", { code: "AUTH_RATE_LIMITED" }],
			[
				"a token refresh that could not reach Cognito",
				{ code: "AUTH_SESSION_FAILED", details: { name: "NetworkError" } },
			],
			[
				"a token refresh that Cognito throttled",
				{ code: "AUTH_SESSION_FAILED", details: { name: "TooManyRequestsException" } },
			],
			[
				"a token refresh that the SDK found was offline",
				{ code: "AUTH_SESSION_FAILED", details: { name: "Error", code: "AUTH_NETWORK_ERROR" } },
			],
			["a request blocked at the edge", { code: "API_FORBIDDEN", status: 403, gatewayCode: "RequestRejected" }],
			[
				"a token refresh that failed inside Cognito",
				{ code: "AUTH_SESSION_FAILED", details: { name: "InternalErrorException" } },
			],
		];

		it.each(cases)("%s exits ERROR", async (_label, e) => {
			expect(classifyError(e)).toBe("service");
			await handleCliError(e);
			expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.ERROR);
		});

		it.each<[string, object]>([
			["a 401", { code: "API_UNAUTHORIZED", status: 401 }],
			["an expired session", { code: "AUTH_SESSION_FAILED", details: { name: "NotAuthorizedException" } }],
			["live updates refusing an expired session", { code: "WS_UNAUTHORIZED" }],
			[
				"live updates giving up on a rejected session",
				{ code: "AUTH_FAILED", details: { code: "WS_UNAUTHORIZED" } },
			],
			[
				"live updates giving up through nested wrappers",
				{ code: "AUTH_FAILED", details: { code: "AUTH_FAILED", details: { code: "WS_UNAUTHORIZED" } } },
			],
			["an expired refresh token", { code: "AUTH_FAILED", details: { name: "NotAuthorizedException" } }],
			[
				"a 401 whose details name a Cognito error",
				{ code: "API_UNAUTHORIZED", status: 401, details: { name: "NetworkError" } },
			],
		])("%s still exits AUTH", async (_label, e) => {
			expect(classifyError(e)).toBe("auth");
			await handleCliError(e);
			expect(mockExit).toHaveBeenCalledWith(EXIT_CODES.AUTH);
		});

		it("a wrapped sign-in method that the request does not accept is forbidden", () => {
			expect(classifyError({ code: "AUTH_FAILED", details: { code: "AUTH_UNSUPPORTED_METHOD" } })).toBe(
				"forbidden",
			);
		});
	});
});
