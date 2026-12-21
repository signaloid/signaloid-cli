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

const mockLoadJsonIfPath = jest.fn();
jest.mock("../../utils/params", () => ({
	loadJsonIfPath: jest.fn((...args) => mockLoadJsonIfPath(...args)),
}));

jest.mock("../../utils/sdk", () => {
	const users = {
		me: jest.fn().mockResolvedValue({ UserID: "u-1", Username: "me" }),
		update: jest.fn().mockResolvedValue({ ok: true }),
		getLogs: jest.fn().mockResolvedValue({ items: [] }),
		getLogsCsv: jest.fn(),
		getLogActions: jest.fn().mockResolvedValue({ actions: [] }),
		logoutAllSessions: jest.fn().mockResolvedValue({ ok: true }),
	};
	return {
		__esModule: true,
		makeClient: jest.fn().mockReturnValue({ users }),
		mockUsersAPI: users,
	};
});

import usersCmd, { csvRecords, fetchLogsCsv } from "./users";
import { paginationBlock } from "../../test-utils/pagination";
const { mockUsersAPI } = jest.requireMock("../../utils/sdk");

jest.spyOn(console, "log").mockImplementation(() => {});
jest.spyOn(console, "error").mockImplementation(() => {});
let exitCode: number | undefined;
jest.spyOn(process, "exit").mockImplementation(((code?: number) => {
	exitCode = code as number;
	throw new Error("EXIT");
}) as any);

const makeProgram = () => {
	const program = new Command();
	program.exitOverride();
	program.configureOutput({ writeOut() {}, writeErr() {} });
	usersCmd(program);
	return program;
};

describe("users CLI", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		exitCode = undefined;
	});

	afterEach(() => {
		// usageError sets the real exit code; never let it leak into later tests.
		process.exitCode = undefined;
	});

	it("me", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "me"]);
		expect(mockUsersAPI.me).toHaveBeenCalled();
	});

	it("update with inline preferences", async () => {
		mockLoadJsonIfPath.mockReset();
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "update", "--pref", "theme=dark", "--pref", "lang=en"]);
		expect(mockUsersAPI.update).toHaveBeenCalledWith("u-1", {
			Preferences: { theme: "dark", lang: "en" },
		});
	});

	it("update merges payload-file", async () => {
		mockLoadJsonIfPath.mockResolvedValueOnce({ Preferences: { theme: "dark" } });
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "update", "--payload-file", "extra.json"]);
		expect(mockLoadJsonIfPath).toHaveBeenCalledWith("extra.json");
		expect(mockUsersAPI.update).toHaveBeenCalledWith("u-1", { Preferences: { theme: "dark" } });
	});

	it("update sends only the given preferences, not the stored ones", async () => {
		mockUsersAPI.me.mockResolvedValueOnce({
			UserID: "u-1",
			Preferences: { UpdatedAt: 1, EditorTheme: "dark", PlatformTheme: "light", Editor_Layout: "split" },
		});
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "update", "--pref", "Editor_Theme=dark"]);
		expect(mockUsersAPI.update).toHaveBeenCalledWith("u-1", { Preferences: { Editor_Theme: "dark" } });
	});

	it("update drops UpdatedAt from a payload file", async () => {
		mockLoadJsonIfPath.mockResolvedValueOnce({ Preferences: { UpdatedAt: 5, Editor_Theme: "dark" } });
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "update", "--payload-file", "me.json"]);
		expect(mockUsersAPI.update).toHaveBeenCalledWith("u-1", { Preferences: { Editor_Theme: "dark" } });
	});

	it("update --remove alone sends no preferences", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "update", "--remove", "Editor_Execution_Core"]);
		expect(mockUsersAPI.update).toHaveBeenCalledWith("u-1", {}, { remove: ["Editor_Execution_Core"] });
	});

	it("update --role alone sends no preferences", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "update", "--role", "engineering"]);
		expect(mockUsersAPI.update).toHaveBeenCalledWith("u-1", { Role: "engineering" });
	});

	it("update with no options is a usage error", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "update"]);
		expect(process.exitCode).toBe(2);
		expect(mockUsersAPI.me).not.toHaveBeenCalled();
		expect(mockUsersAPI.update).not.toHaveBeenCalled();
	});

	it.each([["Editor_Theme"], ["=dark"]])("update --pref %s (not key=value) is a usage error", async (pref) => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "update", "--pref", pref]);
		expect(process.exitCode).toBe(2);
		expect(mockUsersAPI.update).not.toHaveBeenCalled();
	});

	it("logs with from/to and limit", async () => {
		mockUsersAPI.me.mockResolvedValueOnce({ UserID: "u-2" });
		const program = makeProgram();
		await program.parseAsync([
			"node",
			"x",
			"users",
			"logs",
			"--from",
			"2030-01-01T00:00:00Z",
			"--to",
			"2030-01-02T00:00:00Z",
			"--count",
			"50",
		]);
		expect(mockUsersAPI.getLogs).toHaveBeenCalledWith("u-2", {
			startTime: new Date("2030-01-01T00:00:00Z").getTime(),
			endTime: new Date("2030-01-02T00:00:00Z").getTime(),
			limit: 50,
		});
	});

	it("logs keeps queryTimeRange and totalResults in its output", async () => {
		mockUsersAPI.me.mockResolvedValueOnce({ UserID: "u-3" });
		const range = { startTime: 1000, endTime: 2000 };
		mockUsersAPI.getLogs.mockResolvedValueOnce({
			logs: [{ eventType: "SignIn" }],
			queryTimeRange: range,
			totalResults: 1,
			Pagination: paginationBlock(undefined, 100),
		});
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "logs"]);
		const log = jest.mocked(console.log);
		expect(JSON.parse(log.mock.calls[log.mock.calls.length - 1][0])).toEqual({
			logs: [{ eventType: "SignIn" }],
			queryTimeRange: range,
			totalResults: 1,
		});
	});

	const runLogs = (...args: string[]) => makeProgram().parseAsync(["node", "x", "users", "logs", ...args]);

	it("logs sends --source, --key-id and the names of --action", async () => {
		mockUsersAPI.me.mockResolvedValueOnce({ UserID: "u-4" });
		await runLogs(
			"--source",
			"api",
			"--action",
			"CoreCreate, CoreDelete",
			"--key-id",
			"3f9c0a7e1b2d4c5f8a6e9d0b1c2a3f4e",
		);
		expect(mockUsersAPI.getLogs).toHaveBeenCalledWith(
			"u-4",
			expect.objectContaining({
				source: "api",
				action: ["CoreCreate", "CoreDelete"],
				keyId: "3f9c0a7e1b2d4c5f8a6e9d0b1c2a3f4e",
			}),
		);
	});

	it("logs adds up repeated --action options", async () => {
		mockUsersAPI.me.mockResolvedValueOnce({ UserID: "u-6" });
		await runLogs("--action", "CoreCreate", "--action", "CoreDelete,KeyDelete");
		expect(mockUsersAPI.getLogs).toHaveBeenCalledWith(
			"u-6",
			expect.objectContaining({ action: ["CoreCreate", "CoreDelete", "KeyDelete"] }),
		);
	});

	it.each([[""], [","], [" , "]])("logs refuses --action %j, which names no action", async (value) => {
		await expect(runLogs("--action", value)).rejects.toThrow(/must name at least one action/);
		expect(mockUsersAPI.getLogs).not.toHaveBeenCalled();
	});

	it("logs refuses a --source that is not console, api or all", async () => {
		await expect(runLogs("--source", "web")).rejects.toThrow(/Allowed choices are console, api, all/);
		expect(mockUsersAPI.getLogs).not.toHaveBeenCalled();
	});

	it("logs keeps the filters the API searched with in its output", async () => {
		mockUsersAPI.me.mockResolvedValueOnce({ UserID: "u-5" });
		const filters = { source: "api", action: "RepositoryConnect" };
		mockUsersAPI.getLogs.mockResolvedValueOnce({
			logs: [],
			queryTimeRange: { startTime: 1000, endTime: 2000 },
			filters,
			totalResults: 0,
			Pagination: paginationBlock(undefined, 100),
		});
		await runLogs("--action", "RepositoryConnect");
		const log = jest.mocked(console.log);
		expect(JSON.parse(log.mock.calls[log.mock.calls.length - 1][0]).filters).toEqual(filters);
	});

	it("log-actions prints the action names", async () => {
		const reply = { actions: [{ name: "SignIn", source: "console", description: "Signed in" }] };
		mockUsersAPI.getLogActions.mockResolvedValueOnce(reply);
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "log-actions"]);
		const log = jest.mocked(console.log);
		expect(JSON.parse(log.mock.calls[log.mock.calls.length - 1][0])).toEqual(reply);
	});

	const HEADER = '"timestamp","eventType"\r\n';
	const row = (name: string) => `"t","${name}"\r\n`;

	it("logs --format csv joins the pages under one header, with the filters on each request", async () => {
		mockUsersAPI.getLogsCsv
			.mockResolvedValueOnce({ csv: HEADER + row("a") + row("b"), cursor: "c1" })
			.mockResolvedValueOnce({ csv: HEADER + row("c"), cursor: undefined });

		await runLogs("--format", "csv", "--source", "all", "--count", "10");

		expect(mockUsersAPI.getLogs).not.toHaveBeenCalled();
		expect(mockUsersAPI.getLogsCsv).toHaveBeenNthCalledWith(
			1,
			"u-1",
			expect.objectContaining({ source: "all", limit: 10 }),
		);
		expect(mockUsersAPI.getLogsCsv).toHaveBeenNthCalledWith(
			2,
			"u-1",
			expect.objectContaining({ source: "all", cursor: "c1", limit: 8 }),
		);
		const log = jest.mocked(console.log);
		expect(log.mock.calls[log.mock.calls.length - 1][0]).toBe(HEADER + row("a") + row("b") + '"t","c"');
	});

	it("logs --format csv stops at --count, and tells on stderr how to resume", async () => {
		mockUsersAPI.getLogsCsv.mockResolvedValueOnce({ csv: HEADER + row("a") + row("b"), cursor: "c1" });

		await runLogs("--format", "csv", "--count", "2");

		expect(mockUsersAPI.getLogsCsv).toHaveBeenCalledTimes(1);
		expect(jest.mocked(console.error)).toHaveBeenCalledWith("More items: --cursor c1");
	});

	it("logs --format rejects a value other than json or csv", async () => {
		await expect(runLogs("--format", "table")).rejects.toMatchObject({ code: "commander.invalidArgument" });

		expect(mockUsersAPI.getLogsCsv).not.toHaveBeenCalled();
		expect(mockUsersAPI.getLogs).not.toHaveBeenCalled();
	});

	it("logs --format csv without --count reads one page, as JSON does, and tells how to resume", async () => {
		mockUsersAPI.getLogsCsv.mockResolvedValueOnce({ csv: HEADER + row("a"), cursor: "c1" });

		await runLogs("--format", "csv");

		expect(mockUsersAPI.getLogsCsv).toHaveBeenCalledTimes(1);
		expect(jest.mocked(console.error)).toHaveBeenCalledWith("More items: --cursor c1");
	});

	it("fetchLogsCsv joins pages whose last row has no line end, and counts no rows for an empty page", async () => {
		const fetchPage = jest
			.fn()
			.mockResolvedValueOnce({ csv: HEADER + '"t","a"', cursor: "c1" })
			.mockResolvedValueOnce({ csv: "", cursor: "c2" })
			.mockResolvedValueOnce({ csv: HEADER + row("b") });

		const result = await fetchLogsCsv(fetchPage, { count: 2 });

		expect(result.csv).toBe(HEADER + row("a") + row("b"));
		expect(result.next).toEqual({});
		expect(fetchPage.mock.calls.map(([query]) => query.limit)).toEqual([2, 1, 1]);
	});

	it("csvRecords keeps a line break inside a quoted cell in its record", () => {
		expect(csvRecords('"a","b\r\nc"\r\n"d","e"\r\n')).toEqual(['"a","b\r\nc"\r\n', '"d","e"\r\n']);
	});

	it("csvRecords ends a record at a bare LF too, with CRLF in its place, and keeps a bare LF inside a quoted cell", () => {
		expect(csvRecords('"a","b\nc"\n"d","e"\r\n"f","g"')).toEqual(['"a","b\nc"\r\n', '"d","e"\r\n', '"f","g"\r\n']);
	});

	it("logs --format csv joins pages with LF line ends under one header, and counts their rows", async () => {
		const header = '"timestamp","eventType"\n';
		mockUsersAPI.getLogsCsv
			.mockResolvedValueOnce({ csv: `${header}"t","a"\n`, cursor: "c1" })
			.mockResolvedValueOnce({ csv: `${header}"t","b"\n`, cursor: "c2" });

		await runLogs("--format", "csv", "--count", "2");

		expect(mockUsersAPI.getLogsCsv).toHaveBeenCalledTimes(2);
		const log = jest.mocked(console.log);
		expect(log.mock.calls[log.mock.calls.length - 1][0]).toBe(HEADER + row("a") + '"t","b"');
	});

	it("fetchLogsCsv stops when the API repeats the cursor, instead of looping or passing for the end", async () => {
		const fetchPage = jest.fn().mockResolvedValue({ csv: HEADER + row("a"), cursor: "same" });

		const result = await fetchLogsCsv(fetchPage, { cursor: "same", count: 5 });

		expect(result.csv).toBe(HEADER + row("a"));
		expect(result.stalled).toMatch(/same cursor/);
		expect(fetchPage).toHaveBeenCalledTimes(1);
	});

	it("logs --format csv prints the rows read before a repeated cursor, reports the stall, and exits non-zero", async () => {
		mockUsersAPI.getLogsCsv
			.mockResolvedValueOnce({ csv: HEADER + row("a"), cursor: "c1" })
			.mockResolvedValueOnce({ csv: HEADER + row("b"), cursor: "c1" });
		const program = makeProgram();

		await program.parseAsync(["node", "x", "users", "logs", "--format", "csv", "--count", "10"]);

		expect(console.log).toHaveBeenCalledWith((HEADER + row("a") + row("b")).replace(/\r\n$/, ""));
		expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/same cursor/));
		expect(console.error).not.toHaveBeenCalledWith(expect.stringMatching(/--cursor/));
		expect(process.exitCode).toBe(1);
	});

	it("logs exits on invalid from date", async () => {
		const program = makeProgram();
		await expect(program.parseAsync(["node", "x", "users", "logs", "--from", "bad-date"])).rejects.toThrow(/EXIT/);
		expect(exitCode).toBe(1);
	});

	it("logout-all", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "logout-all", "--user-id", "target-1"]);
		expect(mockUsersAPI.logoutAllSessions).toHaveBeenCalledWith("target-1");
	});

	it("update --remove rejects a field the API cannot remove", async () => {
		const program = makeProgram();
		await expect(program.parseAsync(["node", "x", "users", "update", "--remove", "Theme"])).rejects.toThrow(
			/must be one of/,
		);
		expect(mockUsersAPI.update).not.toHaveBeenCalled();
	});

	it("update --share-anonymized-ir sends only the sharing setting, without resending preferences", async () => {
		mockUsersAPI.me.mockResolvedValueOnce({ UserID: "u-1", Preferences: { Editor_Theme: "dark" } });
		const program = makeProgram();
		await program.parseAsync(["node", "x", "users", "update", "--share-anonymized-ir", "true"]);
		expect(mockUsersAPI.update).toHaveBeenCalledWith("u-1", { ShareAnonymizedIR: { Enabled: true } });
	});

	it("update --share-anonymized-ir shows the API's error and exits 3 when the API refuses, as for an organization member", async () => {
		mockUsersAPI.update.mockRejectedValueOnce({ status: 403, message: "Forbidden" });
		const program = makeProgram();
		await expect(
			program.parseAsync(["node", "x", "users", "update", "--share-anonymized-ir", "false"]),
		).rejects.toThrow(/EXIT/);
		expect(console.error).toHaveBeenCalledWith("Forbidden");
		expect(exitCode).toBe(3);
	});

	it("update exits on error", async () => {
		mockUsersAPI.update.mockRejectedValueOnce(new Error("fail"));
		const program = makeProgram();
		await expect(program.parseAsync(["node", "x", "users", "update", "--pref", "theme=dark"])).rejects.toThrow(
			/EXIT/,
		);
		expect(exitCode).toBe(1);
	});
});
