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

jest.mock("../../utils/sdk", () => {
	const organizations = { listUsers: jest.fn(), update: jest.fn(), create: jest.fn() };
	return {
		__esModule: true,
		makeClient: jest.fn().mockReturnValue({ organizations }),
		mockOrganizationsAPI: organizations,
	};
});

import organizationsCmd from "./organizations";
import { paginationBlock } from "../../test-utils/pagination";
const { mockOrganizationsAPI } = jest.requireMock("../../utils/sdk");

jest.spyOn(console, "log").mockImplementation(() => {});
jest.spyOn(console, "error").mockImplementation(() => {});
jest.spyOn(process, "exit").mockImplementation((() => {
	throw new Error("EXIT");
}) as any);

const ORG_ID = "org_0123456789abcdef0123456789abcdef";

/** One page of users, with a `Next` link when `next` is given. */
function page(emails: string[], next?: string) {
	return {
		Users: emails.map((Email) => ({ Email })),
		Count: emails.length,
		Pagination: paginationBlock(next, 100),
	};
}

const makeProgram = () => {
	const program = new Command();
	program.exitOverride();
	program.configureOutput({ writeOut() {}, writeErr() {} });
	organizationsCmd(program);
	return program;
};

const run = async (...args: string[]) => {
	await makeProgram().parseAsync(["node", "x", "organizations", "users", "list", "--org-id", ORG_ID, ...args]);
	const log = jest.mocked(console.log);
	return JSON.parse(log.mock.calls[log.mock.calls.length - 1][0]);
};

describe("organizations users list", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		process.exitCode = undefined;
	});

	it("fetches one page of active members by default, and ends with the Cursor to resume", async () => {
		mockOrganizationsAPI.listUsers.mockResolvedValueOnce(page(["a@example.com"], "tok1"));
		const printed = await run();
		expect(mockOrganizationsAPI.listUsers).toHaveBeenCalledTimes(1);
		expect(mockOrganizationsAPI.listUsers).toHaveBeenCalledWith(ORG_ID, { status: "Active" });
		expect(printed).toEqual({ Users: [{ Email: "a@example.com" }], Count: 1, Cursor: "tok1" });
	});

	it("pages the pending invitations with --status Pending, --count and --limit", async () => {
		mockOrganizationsAPI.listUsers
			.mockResolvedValueOnce(page(["p1@example.com"], "tok1"))
			.mockResolvedValueOnce(page(["p2@example.com"]));
		const printed = await run("--status", "Pending", "--count", "5", "--limit", "1");
		expect(mockOrganizationsAPI.listUsers.mock.calls).toEqual([
			[ORG_ID, { limit: 1, status: "Pending" }],
			[ORG_ID, { cursor: "tok1", limit: 1, status: "Pending" }],
		]);
		expect(printed).toEqual({ Users: [{ Email: "p1@example.com" }, { Email: "p2@example.com" }], Count: 2 });
	});

	it("resumes from --cursor", async () => {
		mockOrganizationsAPI.listUsers.mockResolvedValueOnce(page(["b@example.com"]));
		await run("--cursor", "tok1");
		expect(mockOrganizationsAPI.listUsers).toHaveBeenCalledWith(ORG_ID, { cursor: "tok1", status: "Active" });
	});

	it("refuses a --status other than Active or Pending, and has no --start-key", async () => {
		await expect(run("--status", "Removed")).rejects.toThrow(/Allowed choices are Active, Pending/);
		await expect(run("--start-key", "usr_1")).rejects.toThrow(/unknown option/);
		expect(mockOrganizationsAPI.listUsers).not.toHaveBeenCalled();
	});
});

describe("organizations update", () => {
	const runUpdate = async (...args: string[]) => {
		await makeProgram().parseAsync(["node", "x", "organizations", "update", "--org-id", ORG_ID, ...args]);
	};

	beforeEach(() => {
		jest.clearAllMocks();
		process.exitCode = undefined;
	});

	it("sends the new name and prints the updated organization", async () => {
		const updated = { OrganizationID: ORG_ID, Name: "Acme Research" };
		mockOrganizationsAPI.update.mockResolvedValueOnce(updated);
		await runUpdate("--name", "Acme Research");
		expect(mockOrganizationsAPI.update).toHaveBeenCalledWith(ORG_ID, { Name: "Acme Research" });
		const log = jest.mocked(console.log);
		expect(JSON.parse(log.mock.calls[log.mock.calls.length - 1][0])).toEqual(updated);
	});

	it("is a usage error without a field to update, names both flags, and does not call the API", async () => {
		await runUpdate();
		expect(process.exitCode).toBe(2);
		expect(console.error).toHaveBeenCalledWith("Provide --name or --share-anonymized-ir.");
		expect(mockOrganizationsAPI.update).not.toHaveBeenCalled();
		process.exitCode = undefined;
	});

	it.each([
		["true", true],
		["false", false],
	])("sends --share-anonymized-ir %s as ShareAnonymizedIR.Enabled", async (value, enabled) => {
		mockOrganizationsAPI.update.mockResolvedValueOnce({ OrganizationID: ORG_ID });
		await runUpdate("--share-anonymized-ir", value);
		expect(mockOrganizationsAPI.update).toHaveBeenCalledWith(ORG_ID, { ShareAnonymizedIR: { Enabled: enabled } });
	});

	it("sends the name and the sharing setting together", async () => {
		mockOrganizationsAPI.update.mockResolvedValueOnce({ OrganizationID: ORG_ID });
		await runUpdate("--name", "Acme Research", "--share-anonymized-ir", "false");
		expect(mockOrganizationsAPI.update).toHaveBeenCalledWith(ORG_ID, {
			Name: "Acme Research",
			ShareAnonymizedIR: { Enabled: false },
		});
	});

	it("is a usage error for a --share-anonymized-ir value other than true or false", async () => {
		await runUpdate("--share-anonymized-ir", "yes");
		expect(process.exitCode).toBe(2);
		expect(console.error).toHaveBeenCalledWith("--share-anonymized-ir takes true or false.");
		expect(mockOrganizationsAPI.update).not.toHaveBeenCalled();
		process.exitCode = undefined;
	});

	it("shows the API's error and exits 3 when the API refuses, as for a Member", async () => {
		mockOrganizationsAPI.update.mockRejectedValueOnce({ status: 403, message: "Forbidden" });
		await expect(runUpdate("--name", "Acme Research")).rejects.toThrow(/EXIT/);
		expect(console.error).toHaveBeenCalledWith("Forbidden");
		expect(process.exit).toHaveBeenCalledWith(3);
	});
});

describe("organizations create", () => {
	const create = async (...args: string[]) => {
		await makeProgram().parseAsync(["node", "x", "organizations", "create", ...args]);
	};

	beforeEach(() => {
		jest.clearAllMocks();
		process.exitCode = undefined;
	});

	it("sends only the name", async () => {
		mockOrganizationsAPI.create.mockResolvedValueOnce({ message: "Organization created" });
		await create("--name", "Acme");
		expect(mockOrganizationsAPI.create).toHaveBeenCalledWith({ Name: "Acme" });
	});

	it("has no --dedicated-instance option, because the API refuses DedicatedInstanceName", async () => {
		await expect(create("--name", "Acme", "--dedicated-instance", "x")).rejects.toThrow(/unknown option/);
		expect(mockOrganizationsAPI.create).not.toHaveBeenCalled();
	});
});
