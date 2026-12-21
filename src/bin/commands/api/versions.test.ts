import { Command } from "commander";

jest.mock("../../utils/config", () => ({
	loadConfig: jest.fn().mockResolvedValue({}),
}));

jest.mock("ora", () => ({
	__esModule: true,
	default: () => ({
		start: () => ({ succeed: () => ({}) as any, fail: () => ({}) as any }),
		succeed: () => ({}) as any,
		fail: () => ({}) as any,
	}),
}));

const versionsResponse = { SCCE: { Version: "6.0.0", Commit: "da28448e" }, SDK: { Version: "9.0.0" } };

jest.mock("../../utils/sdk", () => {
	const versions = { get: jest.fn() };
	return {
		__esModule: true,
		makeClient: jest.fn().mockReturnValue({ versions }),
		mockVersionsAPI: versions,
	};
});

import versionsCmd from "./versions";
const { mockVersionsAPI } = jest.requireMock("../../utils/sdk");

const log = jest.spyOn(console, "log").mockImplementation(() => {});
const error = jest.spyOn(console, "error").mockImplementation(() => {});
let exitCode: number | undefined;
jest.spyOn(process, "exit").mockImplementation(((code?: number) => {
	exitCode = code as number;
	throw new Error("EXIT");
}) as any);

const makeProgram = () => {
	const program = new Command();
	program.exitOverride();
	program.configureOutput({ writeOut() {}, writeErr() {} });
	versionsCmd(program);
	return program;
};

describe("versions CLI", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		exitCode = undefined;
	});

	it("prints the versions as JSON", async () => {
		mockVersionsAPI.get.mockResolvedValueOnce(versionsResponse);
		await makeProgram().parseAsync(["node", "x", "versions"]);
		expect(mockVersionsAPI.get).toHaveBeenCalled();
		expect(JSON.parse(log.mock.calls[0][0])).toEqual(versionsResponse);
		expect(error).not.toHaveBeenCalled();
		expect(exitCode).toBeUndefined();
	});

	it("notes on stderr when the SDK version is not recorded", async () => {
		const unrecorded = { SCCE: { Version: "6.0.0", Commit: null }, SDK: null };
		mockVersionsAPI.get.mockResolvedValueOnce(unrecorded);
		await makeProgram().parseAsync(["node", "x", "versions"]);
		expect(JSON.parse(log.mock.calls[0][0])).toEqual(unrecorded);
		expect(error).toHaveBeenCalledWith(expect.stringMatching(/not recorded/));
	});

	it("fails gracefully on error", async () => {
		mockVersionsAPI.get.mockRejectedValueOnce(new Error("server down"));
		await expect(makeProgram().parseAsync(["node", "x", "versions"])).rejects.toThrow(/EXIT/);
		expect(exitCode).toBe(1);
	});
});
