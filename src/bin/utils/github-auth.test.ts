jest.mock("execa", () => ({ execa: jest.fn() }));
jest.mock("inquirer", () => ({ __esModule: true, default: { prompt: jest.fn() } }));
jest.mock("chalk", () => {
	const identity = (s: string) => s;
	return { __esModule: true, default: { blue: identity, yellow: identity, green: identity, red: identity } };
});

import { execa } from "execa";
import inquirer from "inquirer";
import { checkGithubAuth } from "./github-auth";

describe("checkGithubAuth", () => {
	beforeEach(() => {
		jest.spyOn(console, "log").mockImplementation(() => {});
		jest.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it("lets a cancelled token prompt propagate, so it is not reported as a failed login", async () => {
		// SSH access fails, so the CLI asks for a token.
		(execa as unknown as jest.Mock).mockRejectedValue(new Error("Permission denied (publickey)"));
		const cancel = Object.assign(new Error("User force closed the prompt"), { name: "ExitPromptError" });
		(inquirer.prompt as unknown as jest.Mock).mockRejectedValueOnce(cancel);

		await expect(checkGithubAuth()).rejects.toBe(cancel);
	});
});
