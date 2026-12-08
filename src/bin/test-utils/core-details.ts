// Fixtures for unit tests of commands that fetch a core. tsconfig.build.json leaves this folder out of the CLI build.
import type { CoreDetails, StoredMicroarchitecture } from "@signaloid/scce-sdk";

/** A C0Pro core as the API sends it, on the given microarchitecture. */
export function coreDetails(microarchitecture: StoredMicroarchitecture): CoreDetails {
	return {
		Object: "Core",
		CoreID: "cor_0123456789abcdef0123456789abcdef",
		Owner: "usr_0123456789abcdef0123456789abcdef",
		CreatedAt: 1735689600,
		UpdatedAt: 1735689600,
		Name: "Core",
		Class: "C0Pro",
		Microarchitecture: microarchitecture,
		DependencyTracking: "Basic",
		MemorySize: 8192000000,
		Precision: 32,
	};
}
