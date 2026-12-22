import { deflateRawSync } from "node:zlib";
import { createCertificate, createPkcs7 } from "./certificate.js";

const u16 = (...values: number[]) => {
  const b = Buffer.alloc(values.length * 2);
  values.forEach((v, i) => b.writeUInt16LE(v, i * 2));
  return b;
};
const u32 = (...values: number[]) => {
  const b = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4));
  return b;
};
const u64 = (value: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(value));
  return b;
};

export interface ManifestOptions {
  packageName?: string;
  versionCode?: number;
  versionName?: string | { reference: number };
  debuggable?: boolean;
  targetSdk?: number | null;
  utf16?: boolean;
}

export function createManifest(options: ManifestOptions = {}): Buffer {
  const { packageName = "com.example.app", versionCode = 7, versionName = "1.2.0", targetSdk = 35 } = options;
  // The five framework attributes come first so that they line up with the resource map.
  // Their names are empty on purpose: some build tools strip them.
  const ids = [0x0101021b, 0x0101021c, 0x0101000f, 0x01010270, 0x0101020c];
  const strings = ["", "", "", "", "", "package", "manifest", "application", "uses-sdk", "activity"];
  const index = (text: string) => {
    if (!strings.slice(5).includes(text)) strings.push(text);
    return strings.indexOf(text, 5);
  };
  const NONE = 0xffffffff;
  const attribute = (nameIndex: number, type: number, data: number, raw = NONE) =>
    Buffer.concat([u32(NONE, nameIndex, raw), u16(8), Buffer.from([0, type]), u32(data)]);
  const chunk = (type: number, body: Buffer) => Buffer.concat([u16(type, 16), u32(16 + body.length, 1, NONE), body]);
  const start = (element: string, attributes: Buffer[] = []) =>
    chunk(0x0102, Buffer.concat([u32(NONE, index(element)), u16(20, 20, attributes.length, 0, 0, 0), ...attributes]));
  const end = (element: string) => chunk(0x0103, u32(NONE, index(element)));

  const nameAttribute =
    typeof versionName === "string"
      ? attribute(1, 0x03, index(versionName), index(versionName))
      : attribute(1, 0x01, versionName.reference);
  const elements = Buffer.concat([
    start("manifest", [
      attribute(0, 0x10, versionCode),
      nameAttribute,
      attribute(5, 0x03, index(packageName), index(packageName)),
    ]),
    start("uses-sdk", [attribute(4, 0x10, 24), ...(targetSdk === null ? [] : [attribute(3, 0x10, targetSdk)])]),
    end("uses-sdk"),
    start("application", options.debuggable === undefined ? [] : [attribute(2, 0x12, options.debuggable ? NONE : 0)]),
    start("activity"),
    end("activity"),
    end("application"),
    end("manifest"),
  ]);

  const encoded = strings.map((s) =>
    options.utf16
      ? Buffer.concat([u16(s.length), Buffer.from(s, "utf16le"), u16(0)])
      : Buffer.concat([Buffer.from([s.length, Buffer.byteLength(s)]), Buffer.from(s), Buffer.from([0])]),
  );
  let offset = 0;
  const offsets = encoded.map((b) => (offset += b.length) - b.length);
  const data = Buffer.concat([...encoded, Buffer.alloc((4 - (offset % 4)) % 4)]);
  const stringsStart = 28 + strings.length * 4;
  const pool = Buffer.concat([
    u16(0x0001, 28),
    u32(stringsStart + data.length, strings.length, 0, options.utf16 ? 0 : 0x100, stringsStart, 0),
    u32(...offsets),
    data,
  ]);
  const map = Buffer.concat([u16(0x0180, 8), u32(8 + ids.length * 4), u32(...ids)]);
  const body = Buffer.concat([pool, map, elements]);
  return Buffer.concat([u16(0x0003, 8), u32(8 + body.length), body]);
}

const SCHEME_IDS = { v2: 0x7109871a, v3: 0xf05368c0, "v3.1": 0x1b93ad61 } as const;
export type Scheme = keyof typeof SCHEME_IDS;

export function createSigningBlock(signers: Partial<Record<Scheme, Buffer>>): Buffer {
  const lp = (...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(body.length), body]);
  };
  const pairs = Object.entries(signers).map(([scheme, certificate]) => {
    const digests = lp(lp(u32(0x0201), lp(Buffer.alloc(32))));
    const value = lp(lp(lp(digests, lp(lp(certificate)), lp()), lp(), lp()));
    return Buffer.concat([u64(4 + value.length), u32(SCHEME_IDS[scheme as Scheme]), value]);
  });
  const padding = Buffer.concat([u64(4 + 100), u32(0x42726577), Buffer.alloc(100)]);
  const body = Buffer.concat([padding, ...pairs]);
  const size = u64(body.length + 24);
  return Buffer.concat([size, body, size, Buffer.from("APK Sig Block 42")]);
}

export function createZip(files: Record<string, Buffer>, signingBlock: Buffer = Buffer.alloc(0), comment = ""): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  Object.entries(files).forEach(([path, content], i) => {
    const name = Buffer.from(path);
    const method = i % 2 === 0 ? 8 : 0;
    const data = method === 8 ? deflateRawSync(content) : content;
    const common = Buffer.concat([u16(20, 0, method, 0, 0), u32(0, data.length, content.length), u16(name.length)]);
    // A local extra field that the central directory does not have, as zipalign writes.
    const local = Buffer.concat([u32(0x04034b50), common, u16(6), name, Buffer.alloc(6), data]);
    centrals.push(Buffer.concat([u32(0x02014b50), u16(20), common, u16(0, 0, 0, 0), u32(0, offset), name]));
    locals.push(local);
    offset += local.length;
  });
  const central = Buffer.concat(centrals);
  const n = centrals.length;
  const eocd = Buffer.concat([
    u32(0x06054b50),
    u16(0, 0, n, n),
    u32(central.length, offset + signingBlock.length),
    u16(comment.length),
    Buffer.from(comment),
  ]);
  return Buffer.concat([...locals, signingBlock, central, eocd]);
}

export interface ApkOptions {
  manifest?: ManifestOptions;
  signers?: Partial<Record<Scheme, Buffer>> | null;
  v1?: Buffer;
  libs?: string[];
  comment?: string;
}

export function createApk(options: ApkOptions = {}): Buffer {
  const files: Record<string, Buffer> = {
    "AndroidManifest.xml": createManifest(options.manifest),
    "classes.dex": Buffer.from("dex"),
  };
  for (const lib of options.libs ?? []) files[lib] = Buffer.from("elf");
  if (options.v1) files["META-INF/CERT.RSA"] = createPkcs7(options.v1);
  let signers = options.signers;
  if (signers === undefined) {
    const certificate = createCertificate();
    signers = { v2: certificate, v3: certificate };
  }
  return createZip(files, signers ? createSigningBlock(signers) : undefined, options.comment);
}
