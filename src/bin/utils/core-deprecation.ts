import type { Microarchitecture, SignaloidClient } from "@signaloid/scce-sdk";
import { printError } from "./verbosity";

/** Microarchitectures we will deprecate soon. */
export const DEPRECATING_MICROARCHITECTURES: readonly Microarchitecture[] = ["Athens"];

/** Prints a warning on stderr when the microarchitecture will be deprecated soon. */
export function warnIfDeprecatingMicroarchitecture(microarchitecture: string): void {
	if (!DEPRECATING_MICROARCHITECTURES.some((deprecating) => deprecating === microarchitecture)) return;
	printError(
		`Warning: ${microarchitecture} Cores will be deprecated soon. We recommend switching to Rome Cores instead.`,
	);
}

/** Warns when the microarchitecture of the core will be deprecated soon. Prints nothing when the fetch fails. */
export async function warnIfDeprecatingCore(client: SignaloidClient, coreId: string): Promise<void> {
	const core = await client.cores.getOne(coreId).catch(() => undefined);
	if (core) warnIfDeprecatingMicroarchitecture(core.Microarchitecture);
}
