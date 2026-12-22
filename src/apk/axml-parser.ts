const CHUNK_STRING_POOL = 0x0001;
const CHUNK_XML = 0x0003;
const CHUNK_START_ELEMENT = 0x0102;
const CHUNK_END_ELEMENT = 0x0103;
const CHUNK_RESOURCE_MAP = 0x0180;
const UTF8_FLAG = 0x100;
const NO_INDEX = 0xffffffff;

const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const TYPE_INT_BOOLEAN = 0x12;

// Android framework attribute ids. Attribute names may be stripped, ids are not.
const ATTR_DEBUGGABLE = 0x0101000f;
const ATTR_MIN_SDK = 0x0101020c;
const ATTR_VERSION_CODE = 0x0101021b;
const ATTR_VERSION_NAME = 0x0101021c;
const ATTR_TARGET_SDK = 0x01010270;

/** `unresolved` means the value points to resources.arsc, which is not read. */
export type Value<T> = T | null | "unresolved";

export interface AndroidManifest {
  packageName: string | null;
  versionCode: Value<number>;
  versionName: Value<{ text: string }>;
  debuggable: Value<boolean>;
  minSdk: Value<number>;
  targetSdk: Value<number>;
}

interface Attribute {
  name: string | null;
  resourceId: number | null;
  type: number;
  data: number;
  text: string | null;
}

export function parseAndroidManifest(buffer: Buffer): AndroidManifest {
  if (buffer.length < 8 || buffer.readUInt16LE(0) !== CHUNK_XML) {
    throw new Error("AndroidManifest.xml is not in Android binary XML format");
  }
  const manifest: AndroidManifest = {
    packageName: null,
    versionCode: null,
    versionName: null,
    debuggable: null,
    minSdk: null,
    targetSdk: null,
  };
  let strings: (string | null)[] = [];
  let resourceIds: number[] = [];
  const path: string[] = [];
  let sawManifest = false;

  let p = buffer.readUInt16LE(2);
  while (p + 8 <= buffer.length) {
    const type = buffer.readUInt16LE(p);
    const headerSize = buffer.readUInt16LE(p + 2);
    const size = buffer.readUInt32LE(p + 4);
    if (size < 8 || p + size > buffer.length) throw new Error("AndroidManifest.xml has a corrupted chunk");
    const chunk = buffer.subarray(p, p + size);

    if (type === CHUNK_STRING_POOL) {
      strings = parseStringPool(chunk, headerSize);
    } else if (type === CHUNK_RESOURCE_MAP) {
      resourceIds = [];
      for (let i = headerSize; i + 4 <= size; i += 4) resourceIds.push(chunk.readUInt32LE(i));
    } else if (type === CHUNK_START_ELEMENT) {
      const name = strings[chunk.readUInt32LE(headerSize + 4)] ?? "";
      path.push(name);
      const attributes = parseAttributes(chunk, headerSize, strings, resourceIds);
      const byId = (id: number) => attributes.find((a) => a.resourceId === id);
      const location = path.join("/");
      if (location === "manifest") {
        sawManifest = true;
        manifest.packageName = attributes.find((a) => a.resourceId === null && a.name === "package")?.text ?? null;
        manifest.versionCode = toInteger(byId(ATTR_VERSION_CODE));
        manifest.versionName = toText(byId(ATTR_VERSION_NAME));
      } else if (location === "manifest/application") {
        manifest.debuggable = toBoolean(byId(ATTR_DEBUGGABLE));
      } else if (location === "manifest/uses-sdk") {
        manifest.minSdk = toInteger(byId(ATTR_MIN_SDK));
        manifest.targetSdk = toInteger(byId(ATTR_TARGET_SDK));
      }
    } else if (type === CHUNK_END_ELEMENT) {
      path.pop();
    }
    p += size;
  }
  if (!sawManifest) throw new Error("AndroidManifest.xml has no <manifest> element");
  return manifest;
}

function parseAttributes(
  chunk: Buffer,
  headerSize: number,
  strings: (string | null)[],
  resourceIds: number[],
): Attribute[] {
  const start = headerSize + chunk.readUInt16LE(headerSize + 8);
  const stride = chunk.readUInt16LE(headerSize + 10);
  const count = chunk.readUInt16LE(headerSize + 12);
  const attributes: Attribute[] = [];
  for (let i = 0; i < count; i++) {
    const p = start + i * stride;
    const nameIndex = chunk.readUInt32LE(p + 4);
    const rawIndex = chunk.readUInt32LE(p + 8);
    const type = chunk.readUInt8(p + 15);
    const data = chunk.readUInt32LE(p + 16);
    const textIndex = type === TYPE_STRING ? data : rawIndex;
    attributes.push({
      name: strings[nameIndex] ?? null,
      resourceId: resourceIds[nameIndex] || null,
      type,
      data,
      text: textIndex === NO_INDEX ? null : (strings[textIndex] ?? null),
    });
  }
  return attributes;
}

function toInteger(attribute: Attribute | undefined): Value<number> {
  if (!attribute) return null;
  if (attribute.type === TYPE_INT_DEC || attribute.type === TYPE_INT_HEX) return attribute.data;
  if (attribute.type === TYPE_STRING && /^\d+$/.test(attribute.text ?? "")) return Number(attribute.text);
  return "unresolved";
}

function toBoolean(attribute: Attribute | undefined): Value<boolean> {
  if (!attribute) return null;
  if (attribute.type === TYPE_INT_BOOLEAN) return attribute.data !== 0;
  return "unresolved";
}

function toText(attribute: Attribute | undefined): Value<{ text: string }> {
  if (!attribute) return null;
  if (attribute.type === TYPE_STRING) return { text: attribute.text ?? "" };
  if (attribute.type === TYPE_INT_DEC) return { text: String(attribute.data) };
  return "unresolved";
}

function parseStringPool(chunk: Buffer, headerSize: number): (string | null)[] {
  const count = chunk.readUInt32LE(8);
  const utf8 = (chunk.readUInt32LE(16) & UTF8_FLAG) !== 0;
  const stringsStart = chunk.readUInt32LE(20);
  if (headerSize + count * 4 > chunk.length) throw new Error("AndroidManifest.xml has a corrupted string pool");
  const strings: (string | null)[] = [];
  for (let i = 0; i < count; i++) {
    let p = stringsStart + chunk.readUInt32LE(headerSize + i * 4);
    if (utf8) {
      p += chunk.readUInt8(p) & 0x80 ? 2 : 1; // length in UTF-16 units, not needed
      let length = chunk.readUInt8(p++);
      if (length & 0x80) length = ((length & 0x7f) << 8) | chunk.readUInt8(p++);
      strings.push(chunk.toString("utf8", p, p + length));
    } else {
      let length = chunk.readUInt16LE(p);
      p += 2;
      if (length & 0x8000) {
        length = ((length & 0x7fff) << 16) | chunk.readUInt16LE(p);
        p += 2;
      }
      strings.push(chunk.toString("utf16le", p, p + length * 2));
    }
  }
  return strings;
}
