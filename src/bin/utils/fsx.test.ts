import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureDir, isDirectory, pathExists, writeBinary, writeFileInto, webReadableToBuffer } from "./fsx";

const makeTmp = async () => await fs.mkdtemp(path.join(os.tmpdir(), "fsx-test-"));

describe("utils/fsx", () => {
	let tmp: string;
	let warnSpy: jest.SpyInstance;

	beforeEach(async () => {
		tmp = await makeTmp();
		warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(async () => {
		warnSpy.mockRestore();
		await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
	});

	it("ensureDir creates nested directories", async () => {
		const dir = path.join(tmp, "a", "b", "c");
		await ensureDir(dir);
		const stat = await fs.stat(dir);
		expect(stat.isDirectory()).toBe(true);
	});

	it("writeBinary writes file and returns path", async () => {
		const outDir = path.join(tmp, "out");
		const p = await writeBinary(outDir, "file.bin", Buffer.from("abc"));
		expect(p).toBe(path.join(outDir, "file.bin"));
		const data = await fs.readFile(p, "utf8");
		expect(data).toBe("abc");
	});

	it("writeBinary sanitizes filename with path separators", async () => {
		const outDir = path.join(tmp, "o");
		const p = await writeBinary(outDir, "../evil.txt", Buffer.from("x"));
		expect(p).toBe(path.join(outDir, "evil.txt"));
		expect(warnSpy).toHaveBeenCalled();
		const data = await fs.readFile(p, "utf8");
		expect(data).toBe("x");
	});

	it("writeFileInto writes into an existing directory", async () => {
		const p = await writeFileInto(tmp, "file.bin", Buffer.from("abc"));
		expect(p).toBe(path.join(tmp, "file.bin"));
		expect(await fs.readFile(p, "utf8")).toBe("abc");
	});

	it("writeFileInto replaces an existing file by default", async () => {
		await fs.writeFile(path.join(tmp, "file.bin"), "old");
		await writeFileInto(tmp, "file.bin", Buffer.from("new"));
		expect(await fs.readFile(path.join(tmp, "file.bin"), "utf8")).toBe("new");
	});

	it("writeFileInto with overwrite: false leaves an existing file as it is and fails with EEXIST", async () => {
		await fs.writeFile(path.join(tmp, "file.bin"), "old");
		await expect(writeFileInto(tmp, "file.bin", Buffer.from("new"), { overwrite: false })).rejects.toMatchObject({
			code: "EEXIST",
		});
		expect(await fs.readFile(path.join(tmp, "file.bin"), "utf8")).toBe("old");
	});

	it("pathExists tells an existing path from a missing one", async () => {
		await fs.writeFile(path.join(tmp, "file.bin"), "x");
		expect(await pathExists(path.join(tmp, "file.bin"))).toBe(true);
		expect(await pathExists(tmp)).toBe(true);
		expect(await pathExists(path.join(tmp, "missing"))).toBe(false);
		expect(await pathExists(path.join(tmp, "file.bin", "below"))).toBe(false);
	});

	it("writeFileInto does not create a missing directory", async () => {
		const outDir = path.join(tmp, "missing");
		await expect(writeFileInto(outDir, "file.bin", Buffer.from("abc"))).rejects.toThrow(/ENOENT/);
		expect(await isDirectory(outDir)).toBe(false);
	});

	it("isDirectory tells directories from files and missing paths", async () => {
		const file = path.join(tmp, "f.txt");
		await fs.writeFile(file, "x");
		expect(await isDirectory(tmp)).toBe(true);
		expect(await isDirectory(file)).toBe(false);
		expect(await isDirectory(path.join(file, "below"))).toBe(false);
		expect(await isDirectory(path.join(tmp, "missing"))).toBe(false);
	});

	it("webReadableToBuffer concatenates chunks", async () => {
		const chunks = [Buffer.from("he"), Buffer.from("ll"), Buffer.from("o")];
		const stream: any = {
			getReader() {
				let i = 0;
				return {
					async read() {
						if (i < chunks.length) return { done: false, value: chunks[i++] };
						return { done: true, value: undefined };
					},
				};
			},
		};
		const buf = await webReadableToBuffer(stream);
		expect(buf.equals(Buffer.from("hello"))).toBe(true);
	});
});
