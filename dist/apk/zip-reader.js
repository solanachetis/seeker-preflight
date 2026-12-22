import { open } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN_SIZE = 22;
const MAX_COMMENT_SIZE = 0xffff;
const MAX_CENTRAL_DIRECTORY_SIZE = 128 * 1024 * 1024;
/** Reads only the parts of a ZIP file that are asked for, never the whole file. */
export class ZipReader {
    handle;
    centralDirectoryOffset;
    entries;
    constructor(handle, centralDirectoryOffset, entries) {
        this.handle = handle;
        this.centralDirectoryOffset = centralDirectoryOffset;
        this.entries = entries;
    }
    static async open(path) {
        const handle = await open(path, "r");
        try {
            const { size } = await handle.stat();
            const directory = await findCentralDirectory(handle, size);
            const buffer = await readExactly(handle, directory.offset, directory.size);
            return new ZipReader(handle, directory.offset, parseCentralDirectory(buffer, directory.count));
        }
        catch (error) {
            await handle.close();
            throw error;
        }
    }
    read(offset, length) {
        return readExactly(this.handle, offset, length);
    }
    async readEntry(name, maxSize) {
        const entry = this.entries.get(name);
        if (!entry)
            throw new Error(`${name} is missing from the archive`);
        if (entry.compressedSize > maxSize)
            throw new Error(`${name} is unexpectedly large`);
        const header = await this.read(entry.localHeaderOffset, 30);
        if (header.readUInt32LE(0) !== LOCAL_SIGNATURE)
            throw new Error(`${name} has an invalid local header`);
        const dataOffset = entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        const data = await this.read(dataOffset, entry.compressedSize);
        // Android treats every method other than "stored" as deflate.
        return entry.method === 0 ? data : inflateRawSync(data, { maxOutputLength: maxSize });
    }
    close() {
        return this.handle.close();
    }
}
async function readExactly(handle, offset, length) {
    const buffer = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
        const { bytesRead } = await handle.read(buffer, done, length - done, offset + done);
        if (bytesRead === 0)
            throw new Error("the file is truncated");
        done += bytesRead;
    }
    return buffer;
}
async function findCentralDirectory(handle, fileSize) {
    if (fileSize < EOCD_MIN_SIZE)
        throw new Error("the file is too small to be a ZIP archive");
    const tailSize = Math.min(fileSize, EOCD_MIN_SIZE + MAX_COMMENT_SIZE);
    const tail = await readExactly(handle, fileSize - tailSize, tailSize);
    for (let i = tailSize - EOCD_MIN_SIZE; i >= 0; i--) {
        if (tail.readUInt32LE(i) !== EOCD_SIGNATURE)
            continue;
        if (tail.readUInt16LE(i + 20) !== tailSize - i - EOCD_MIN_SIZE)
            continue;
        const count = tail.readUInt16LE(i + 10);
        const size = tail.readUInt32LE(i + 12);
        const offset = tail.readUInt32LE(i + 16);
        if (offset === 0xffffffff || size === 0xffffffff)
            throw new Error("ZIP64 archives are not supported by Android");
        if (offset + size > fileSize - tailSize + i)
            throw new Error("the ZIP central directory is out of bounds");
        if (size > MAX_CENTRAL_DIRECTORY_SIZE)
            throw new Error("the ZIP central directory is unexpectedly large");
        return { offset, size, count };
    }
    throw new Error("no ZIP end record was found");
}
function parseCentralDirectory(buffer, count) {
    const entries = new Map();
    let p = 0;
    for (let i = 0; i < count; i++) {
        if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== CENTRAL_SIGNATURE) {
            throw new Error("the ZIP central directory is corrupted");
        }
        const nameLength = buffer.readUInt16LE(p + 28);
        const name = buffer.toString("utf8", p + 46, p + 46 + nameLength);
        entries.set(name, {
            name,
            method: buffer.readUInt16LE(p + 10),
            compressedSize: buffer.readUInt32LE(p + 20),
            localHeaderOffset: buffer.readUInt32LE(p + 42),
        });
        p += 46 + nameLength + buffer.readUInt16LE(p + 30) + buffer.readUInt16LE(p + 32);
    }
    return entries;
}
