import type { SignaloidClient } from "@signaloid/scce-sdk";
import { printAnonymizedIRSharingTip } from "./error-handler";
import { getVerbosity } from "./verbosity";

const SHARING_LOOKUP_TIMEOUT_MS = 5000;

type SharingLookupClient = {
	users: Pick<SignaloidClient["users"], "me">;
	organizations: Pick<SignaloidClient["organizations"], "get">;
};

type SharingSetting = {
	isEnabled: boolean;
	organizationId?: string;
};

async function lookUpSharingSetting(client: SharingLookupClient): Promise<SharingSetting> {
	const me = await client.users.me();
	const organizationId: string | undefined = typeof me.OrganizationID === "string" ? me.OrganizationID : undefined;
	if (!organizationId) return { isEnabled: me.ShareAnonymizedIR?.Enabled === true };
	const organization = await client.organizations.get(organizationId);
	return { isEnabled: organization.ShareAnonymizedIR?.Enabled === true, organizationId };
}

/** Prints a tip to turn on anonymized code sharing when it is off, and nothing when the lookup fails or is slow. */
export async function suggestAnonymizedIRSharing(
	client: SharingLookupClient,
	timeoutMs = SHARING_LOOKUP_TIMEOUT_MS,
): Promise<void> {
	if (getVerbosity() < 2) return;
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => resolve(undefined), timeoutMs);
	});
	try {
		const setting = await Promise.race([lookUpSharingSetting(client).catch(() => undefined), timeout]);
		if (setting && !setting.isEnabled) printAnonymizedIRSharingTip(setting.organizationId);
	} finally {
		clearTimeout(timer);
	}
}
