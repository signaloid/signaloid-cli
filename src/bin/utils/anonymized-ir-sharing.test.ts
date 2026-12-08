import type { AnonymizedIRConsent } from "@signaloid/scce-sdk";
import { stripVTControlCharacters } from "node:util";

// `ora` is an ES module that Jest cannot load, and the sharing tip never starts a spinner.
jest.mock("./spinner", () => ({ createSpinner: jest.fn() }));

import { suggestAnonymizedIRSharing } from "./anonymized-ir-sharing";
import { getVerbosity, setVerbosity } from "./verbosity";

const USERS_COMMAND = "signaloid-cli users update --share-anonymized-ir true";
const organizationsCommand = (organizationId: string) =>
	`signaloid-cli organizations update --org-id ${organizationId} --share-anonymized-ir true`;

const stderr: string[] = [];
jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
	stderr.push(stripVTControlCharacters(args.map(String).join(" ")));
});

const consent = (Enabled: boolean): AnonymizedIRConsent => ({
	Enabled,
	UpdatedAt: "2026-01-01T00:00:00Z",
	UpdatedBy: "u-1",
});

const fakeClient = ({
	user,
	organizationId,
	organization,
}: {
	user?: AnonymizedIRConsent;
	organizationId?: string;
	organization?: AnonymizedIRConsent;
}) => ({
	users: {
		me: jest.fn().mockResolvedValue({ UserID: "u-1", OrganizationID: organizationId, ShareAnonymizedIR: user }),
	},
	organizations: {
		get: jest.fn().mockResolvedValue({ OrganizationID: organizationId, ShareAnonymizedIR: organization }),
	},
});
type FakeClient = ReturnType<typeof fakeClient>;

const initialVerbosity = getVerbosity();

describe("suggestAnonymizedIRSharing", () => {
	beforeEach(() => {
		stderr.length = 0;
	});

	afterEach(() => {
		setVerbosity(initialVerbosity);
	});

	it.each([
		["is off", consent(false)],
		["is missing", undefined],
	])("suggests the users update command to a user outside an organization whose setting %s", async (_, user) => {
		const client = fakeClient({ user });
		await suggestAnonymizedIRSharing(client);
		expect(stderr.join("\n")).toContain(USERS_COMMAND);
		expect(client.organizations.get).not.toHaveBeenCalled();
	});

	it("prints no tip to a user outside an organization whose sharing is on", async () => {
		await suggestAnonymizedIRSharing(fakeClient({ user: consent(true) }));
		expect(stderr).toEqual([]);
	});

	it.each([
		["is off", consent(false)],
		["is missing", undefined],
	])(
		"suggests the organizations update command for the user's organization when its setting %s, whatever the user's own setting",
		async (_, organization) => {
			const client = fakeClient({ user: consent(true), organizationId: "org-1", organization });
			await suggestAnonymizedIRSharing(client);
			expect(client.organizations.get).toHaveBeenCalledWith("org-1");
			const output = stderr.join("\n");
			expect(output).toContain(organizationsCommand("org-1"));
			expect(output).not.toContain(USERS_COMMAND);
		},
	);

	it("prints no tip when the organization's sharing is on, even when the user's own sharing is off", async () => {
		await suggestAnonymizedIRSharing(
			fakeClient({ user: consent(false), organizationId: "org-1", organization: consent(true) }),
		);
		expect(stderr).toEqual([]);
	});

	it("makes no API calls when tips are hidden", async () => {
		setVerbosity(1);
		const client = fakeClient({ user: consent(false) });
		await suggestAnonymizedIRSharing(client);
		expect(client.users.me).not.toHaveBeenCalled();
	});

	it.each<[string, (client: FakeClient) => void]>([
		["the user", (client) => client.users.me.mockRejectedValue(new Error("network down"))],
		["the organization", (client) => client.organizations.get.mockRejectedValue(new Error("network down"))],
	])("prints no tip and does not throw when %s cannot be fetched", async (_, failLookup) => {
		const client = fakeClient({ organizationId: "org-1", organization: consent(false) });
		failLookup(client);
		await expect(suggestAnonymizedIRSharing(client)).resolves.toBeUndefined();
		expect(stderr).toEqual([]);
	});

	it("gives up without a tip when the lookups take longer than the timeout", async () => {
		jest.useFakeTimers();
		try {
			const client = fakeClient({ user: consent(false) });
			client.users.me.mockImplementation(
				() => new Promise((resolve) => setTimeout(() => resolve({ UserID: "u-1" }), 60_000)),
			);
			const suggestion = suggestAnonymizedIRSharing(client, 1000);
			await jest.advanceTimersByTimeAsync(1000);
			await expect(suggestion).resolves.toBeUndefined();
			await jest.advanceTimersByTimeAsync(60_000);
		} finally {
			jest.useRealTimers();
		}
		expect(stderr).toEqual([]);
	});
});
