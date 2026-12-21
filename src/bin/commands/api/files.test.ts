import { Command } from "commander";
import path from "node:path";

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

const mockReadFile = jest.fn();
const mockStat = jest.fn();
// No symlinks unless a test says so: the real path is the path resolved as text.
const mockRealpath = jest.fn();
jest.mock("node:fs/promises", () => ({
	__esModule: true,
	default: { readFile: mockReadFile, stat: mockStat, realpath: mockRealpath },
	readFile: mockReadFile,
	stat: mockStat,
	realpath: mockRealpath,
}));

/** Makes fs.stat report exactly these paths, as the code passes them, as directories, and the rest as missing. */
const existingDirs = (...dirs: string[]) => {
	mockStat.mockImplementation(async (p: string) => {
		if (dirs.includes(p)) return { isDirectory: () => true };
		throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
	});
};

const mockToBuffer = jest.fn();
jest.mock("../../utils/binary", () => ({
	toBuffer: jest.fn((x) => mockToBuffer(x)),
}));

const mockWriteFileInto = jest.fn(async (dir: string, name: string) => path.join(dir, name));
jest.mock("../../utils/fsx", () => ({
	...jest.requireActual("../../utils/fsx"),
	writeFileInto: jest.fn((...args) => mockWriteFileInto(...(args as [string, string]))),
}));

jest.mock("../../utils/sdk", () => {
	const files = {
		list: jest.fn().mockResolvedValue({ Files: [] }),
		get: jest.fn().mockResolvedValue({}),
		upload: jest.fn().mockResolvedValue({ ok: true }),
		createDirectory: jest.fn().mockResolvedValue({ created: true }),
		delete: jest.fn().mockResolvedValue({ deleted: true }),
	};
	return {
		__esModule: true,
		makeClient: jest.fn().mockReturnValue({ files }),
		mockFilesAPI: files,
	};
});

import filesCmd from "./files";
import { paginationBlock } from "../../test-utils/pagination";
const { mockFilesAPI } = jest.requireMock("../../utils/sdk");
const { toBuffer } = jest.requireMock("../../utils/binary");
const { writeFileInto } = jest.requireMock("../../utils/fsx");

const logs: string[] = [];
jest.spyOn(console, "log").mockImplementation((...args: any[]) => {
	logs.push(args.map(String).join(" "));
});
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
	filesCmd(program);
	return program;
};

describe("files CLI", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		// No local path exists unless a test says so.
		existingDirs();
		mockRealpath.mockImplementation(async (p: string) => path.resolve(p));
		logs.length = 0;
		exitCode = undefined;
		process.exitCode = undefined;
	});

	afterAll(() => {
		process.exitCode = undefined;
	});

	it("ls without options", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "ls"]);
		expect(mockFilesAPI.list).toHaveBeenCalledWith({ path: undefined, startKey: undefined });
	});

	it("ls with path and start-key", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "ls", "--path", "datasets/", "--start-key", "sk_1"]);
		expect(mockFilesAPI.list).toHaveBeenCalledWith({ path: "datasets/", startKey: "sk_1" });
	});

	it("stat calls get with no download", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "stat", "--path", "datasets/a.csv"]);
		expect(mockFilesAPI.get).toHaveBeenCalledWith("datasets/a.csv", false);
	});

	const runDownload = async (...args: string[]) => {
		// An object without DownloadURL takes the toBuffer() path.
		mockFilesAPI.get.mockResolvedValueOnce(JSON.stringify({ name: "file.txt" }));
		mockToBuffer.mockResolvedValueOnce(Buffer.from("DATA"));
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "download", ...args]);
	};

	it("download saves to the current directory under the remote name by default", async () => {
		await runDownload("--path", "folder/file.txt");
		expect(mockFilesAPI.get).toHaveBeenCalledWith("folder/file.txt", true);
		expect(writeFileInto).toHaveBeenCalledWith(process.cwd(), "file.txt", expect.any(Buffer), {
			overwrite: false,
		});
		expect(logs.join("\n")).toContain(path.join(process.cwd(), "file.txt"));
	});

	it.each([
		["--out <existing dir>", ["--out", "outdir"], ["outdir"], path.resolve("outdir"), "c.bin", false],
		[
			"--out <existing dir> --name",
			["--out", "outdir", "--name", "s.bin"],
			["outdir"],
			path.resolve("outdir"),
			"s.bin",
			true,
		],
		["--name alone", ["--name", "s.bin"], [], process.cwd(), "s.bin", true],
		["--out <file path>", ["--out", "outdir/r.bin"], ["outdir"], path.resolve("outdir"), "r.bin", true],
		["--out <file name>", ["--out", "r.bin"], ["."], process.cwd(), "r.bin", true],
		["--force", ["--force"], [], process.cwd(), "c.bin", true],
	])("download %s", async (_label, args, dirs, dir, name, overwrite) => {
		existingDirs(...dirs);
		await runDownload("--path", "a/b/c.bin", ...args);
		expect(writeFileInto).toHaveBeenCalledWith(dir, name, expect.any(Buffer), { overwrite });
	});

	it.each([
		["a file path", ["--out", "link/../r.bin"], "r.bin", true],
		["a directory", ["--out", "link/.."], "c.bin", false],
	])(
		"download writes through a symlinked parent in --out as %s where the kernel resolves it",
		async (_l, args, name, overwrite) => {
			// link -> /elsewhere/target, so link/.. is /elsewhere, not the current directory.
			existingDirs("link/..");
			mockRealpath.mockImplementation(async (p: string) => {
				if (p === "link/..") return "/elsewhere";
				throw new Error(`unexpected realpath(${p})`);
			});
			await runDownload("--path", "a/b/c.bin", ...args);
			expect(writeFileInto).toHaveBeenCalledWith("/elsewhere", name, expect.any(Buffer), { overwrite });
		},
	);

	it("download uses the remote name, not the URL key, when the server sends no filename", async () => {
		mockFilesAPI.get.mockResolvedValueOnce(JSON.stringify({ DownloadURL: "https://s3.test/u/7f3a9c0e?sig=1" }));
		const fetchSpy = jest.spyOn(global, "fetch").mockResolvedValue(new Response("DATA"));
		try {
			await makeProgram().parseAsync(["node", "x", "files", "download", "--path", "data/config.json"]);
		} finally {
			fetchSpy.mockRestore();
		}
		expect(writeFileInto).toHaveBeenCalledWith(process.cwd(), "config.json", expect.any(Buffer), {
			overwrite: false,
		});
	});

	describe("download with a name from the server", () => {
		const cwdFile = (name: string) => path.join(process.cwd(), name);
		let fetchSpy: jest.SpyInstance;

		beforeEach(() => {
			mockFilesAPI.get.mockResolvedValueOnce(JSON.stringify({ DownloadURL: "https://s3.test/key/obj" }));
			fetchSpy = jest
				.spyOn(global, "fetch")
				.mockResolvedValue(
					new Response("DATA", { headers: { "content-disposition": 'attachment; filename="package.json"' } }),
				);
			// ./package.json exists, as a file.
			mockStat.mockImplementation(async (p: string) => {
				if (p === cwdFile("package.json")) return { isDirectory: () => false };
				throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			});
		});
		afterEach(() => fetchSpy.mockRestore());

		const download = (...args: string[]) =>
			makeProgram().parseAsync(["node", "x", "files", "download", "--path", "data/config", ...args]);

		it("refuses to replace an existing file, before reading the download", async () => {
			await expect(download()).rejects.toThrow(/EXIT/);
			expect(exitCode).toBe(1);
			expect(jest.mocked(console.error).mock.calls.flat().join(" ")).toContain(
				`Not replacing the existing file ${cwdFile("package.json")}`,
			);
			expect(writeFileInto).not.toHaveBeenCalled();
		});

		it("replaces it with --force", async () => {
			await download("--force");
			expect(writeFileInto).toHaveBeenCalledWith(process.cwd(), "package.json", expect.any(Buffer), {
				overwrite: true,
			});
		});

		it("saves under a --name in place of the server's name", async () => {
			await download("--name", "config.json");
			expect(writeFileInto).toHaveBeenCalledWith(process.cwd(), "config.json", expect.any(Buffer), {
				overwrite: true,
			});
		});
	});

	it("download refuses a file that appears between the check and the write", async () => {
		mockWriteFileInto.mockRejectedValueOnce(
			Object.assign(new Error("EEXIST: file already exists"), { code: "EEXIST" }),
		);
		await expect(runDownload("--path", "a/b/c.bin")).rejects.toThrow(/EXIT/);
		expect(exitCode).toBe(1);
		expect(jest.mocked(console.error).mock.calls.flat().join(" ")).toContain("Not replacing the existing file");
	});

	it.each([
		["a missing parent directory", ["--out", "missing/r.bin"]],
		["a trailing-slash --out that does not exist", ["--out", "missing/"]],
		["an --out ending in '.' under a missing directory", ["--out", "missing/."]],
		["an --out ending in '..' under a missing directory", ["--out", "missing/.."]],
		["--name with an --out file path", ["--out", "r.bin", "--name", "other.bin"]],
		["a --name of '..'", ["--name", ".."]],
		["a --name of '.'", ["--name", "."]],
		["a --name with directories", ["--name", "sub/x.bin"]],
		["an empty --out", ["--out", ""]],
	])("download rejects %s before downloading", async (_label, args) => {
		existingDirs(".");
		await runDownload("--path", "a/b/c.bin", ...args);
		expect(process.exitCode).toBe(2);
		expect(mockFilesAPI.get).not.toHaveBeenCalled();
		expect(writeFileInto).not.toHaveBeenCalled();
	});

	it("download refuses to save over a directory, before reading the download", async () => {
		existingDirs(path.join(process.cwd(), "sub"));
		await expect(runDownload("--path", "a/b/c.bin", "--name", "sub")).rejects.toThrow(/EXIT/);
		expect(exitCode).toBe(1);
		expect(jest.mocked(console.error).mock.calls.flat().join(" ")).toContain("Cannot save over the directory");
		expect(toBuffer).not.toHaveBeenCalled();
		expect(writeFileInto).not.toHaveBeenCalled();
	});

	it("download falls back to download.bin when the remote name is '..'", async () => {
		await runDownload("--path", "a/..");
		expect(writeFileInto).toHaveBeenCalledWith(process.cwd(), "download.bin", expect.any(Buffer), {
			overwrite: false,
		});
	});

	it("download reports a stat error other than a missing directory as it is", async () => {
		mockStat.mockRejectedValue(Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }));
		await runDownload("--path", "a/b/c.bin", "--out", "/root/x.bin");
		expect(process.exitCode).toBe(2);
		expect(jest.mocked(console.error).mock.calls.flat().join(" ")).toContain("EACCES");
		expect(mockFilesAPI.get).not.toHaveBeenCalled();
	});

	it("upload with --text", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "upload", "--path", "datasets/note.txt", "--text", "hello"]);
		expect(mockFilesAPI.upload).toHaveBeenCalledWith("datasets/note.txt", "hello");
	});

	it("upload with --from", async () => {
		const buf = Buffer.from("abc");
		mockReadFile.mockResolvedValueOnce(buf);
		const program = makeProgram();
		await program.parseAsync([
			"node",
			"x",
			"files",
			"upload",
			"--path",
			"datasets/file.bin",
			"--from",
			"local.bin",
		]);
		expect(mockFilesAPI.upload).toHaveBeenCalledWith("datasets/file.bin", buf);
	});

	it("upload with neither --from nor --text is a usage error", async () => {
		await makeProgram().parseAsync(["node", "x", "files", "upload", "--path", "datasets/empty.txt"]);
		expect(process.exitCode).toBe(2);
	});

	it("upload with both --from and --text is a usage error", async () => {
		const program = makeProgram();
		await program.parseAsync([
			"node",
			"x",
			"files",
			"upload",
			"--path",
			"datasets/both.txt",
			"--from",
			"local.txt",
			"--text",
			"hello",
		]);
		expect(mockFilesAPI.upload).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(2);
	});

	it("ls --count follows Pagination.Links.Next and prints where to resume", async () => {
		mockFilesAPI.list
			.mockResolvedValueOnce({
				Count: 2,
				Files: [{ Path: "a" }, { Path: "b" }],
				Pagination: paginationBlock("t1", 3),
			})
			.mockResolvedValueOnce({ Count: 1, Files: [{ Path: "c" }], Pagination: paginationBlock("t2", 3) });
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "ls", "--path", "d/", "--count", "3"]);
		expect(mockFilesAPI.list).toHaveBeenNthCalledWith(1, { path: "d/", limit: 3 });
		expect(mockFilesAPI.list).toHaveBeenNthCalledWith(2, { path: "d/", cursor: "t1", limit: 1 });
		const output = JSON.parse(logs[logs.length - 1]);
		expect(output.Files).toHaveLength(3);
		expect(output.Cursor).toBe("t2");
	});

	it("ls --count follows ContinuationKey against an API without Pagination", async () => {
		mockFilesAPI.list
			.mockResolvedValueOnce({ Count: 2, Files: [{ Path: "a" }, { Path: "b" }], ContinuationKey: "k1" })
			.mockResolvedValueOnce({ Count: 1, Files: [{ Path: "c" }] });
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "ls", "--count", "3"]);
		expect(mockFilesAPI.list).toHaveBeenNthCalledWith(2, { path: undefined, startKey: "k1", limit: 1 });
		expect(JSON.parse(logs[logs.length - 1]).Files).toHaveLength(3);
	});

	it("mkdir creates directory", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "mkdir", "--path", "datasets/newdir/"]);
		expect(mockFilesAPI.createDirectory).toHaveBeenCalledWith("datasets/newdir/");
	});

	it("rm deletes file", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "rm", "--path", "datasets/a.csv"]);
		expect(mockFilesAPI.delete).toHaveBeenCalledWith("datasets/a.csv", { recursive: false, directory: false });
	});

	it("rm --recursive without --directory prints the usage error on stderr", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "rm", "--path", "datasets/dir/", "--recursive"]);
		expect(mockFilesAPI.delete).not.toHaveBeenCalled();
		expect(logs).toEqual([]);
		expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/--directory with --recursive/));
		expect(process.exitCode).toBe(2);
	});

	it("rm deletes directory recursively", async () => {
		const program = makeProgram();
		await program.parseAsync(["node", "x", "files", "rm", "--path", "datasets/dir/", "--recursive", "--directory"]);
		expect(mockFilesAPI.delete).toHaveBeenCalledWith("datasets/dir/", { recursive: true, directory: true });
	});
});
