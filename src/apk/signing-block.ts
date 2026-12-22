import { X509Certificate } from "node:crypto";
import type { ZipReader } from "./zip-reader.js";

const MAGIC = Buffer.from("APK Sig Block 42", "latin1");
const FOOTER_SIZE = 24;
const MAX_BLOCK_SIZE = 64 * 1024 * 1024;
const MAX_V1_SIGNATURE_SIZE = 4 * 1024 * 1024;

// Newest first: this is the order in which a recent Android version picks the signer.
const SCHEMES = [
  { name: "v3.1", id: 0x1b93ad61 },
  { name: "v3", id: 0xf05368c0 },
  { name: "v2", id: 0x7109871a },
] as const;

export interface SignatureInfo {
  /** Schemes present in the file, oldest first. */
  schemes: string[];
  certificate: X509Certificate | null;
}

/** Finds the signing certificate. It does NOT verify the signature itself. */
export async function readSignature(zip: ZipReader): Promise<SignatureInfo> {
  const schemes: string[] = [];
  let der: Buffer | null = null;

  const blocks = await readSigningBlock(zip);
  for (const { name, id } of SCHEMES) {
    const value = blocks.get(id);
    if (!value) continue;
    schemes.unshift(name);
    der ??= firstCertificate(value);
  }

  const v1Name = [...zip.entries.keys()].find((name) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(name));
  if (v1Name) {
    schemes.unshift("v1");
    der ??= certificateFromPkcs7(await zip.readEntry(v1Name, MAX_V1_SIGNATURE_SIZE));
  }
  return { schemes, certificate: der ? new X509Certificate(der) : null };
}

async function readSigningBlock(zip: ZipReader): Promise<Map<number, Buffer>> {
  const blocks = new Map<number, Buffer>();
  const end = zip.centralDirectoryOffset;
  if (end < FOOTER_SIZE + 8) return blocks;
  const footer = await zip.read(end - FOOTER_SIZE, FOOTER_SIZE);
  if (!footer.subarray(8).equals(MAGIC)) return blocks;

  const size = Number(footer.readBigUInt64LE(0));
  if (size < FOOTER_SIZE || size > MAX_BLOCK_SIZE || size + 8 > end) {
    throw new Error("the APK Signing Block has an invalid size");
  }
  const block = await zip.read(end - size - 8, size + 8);
  if (Number(block.readBigUInt64LE(0)) !== size) throw new Error("the APK Signing Block is corrupted");

  const pairsEnd = block.length - FOOTER_SIZE;
  let p = 8;
  while (p + 12 <= pairsEnd) {
    const length = Number(block.readBigUInt64LE(p));
    if (length < 4 || p + 8 + length > pairsEnd) throw new Error("the APK Signing Block is corrupted");
    blocks.set(block.readUInt32LE(p + 8), block.subarray(p + 12, p + 8 + length));
    p += 8 + length;
  }
  return blocks;
}

/** signers > signer > signed data > [digests, certificates] > certificate */
function firstCertificate(value: Buffer): Buffer {
  const signers = prefixed(value, 0);
  const signer = prefixed(signers, 0);
  const signedData = prefixed(signer, 0);
  const digests = prefixed(signedData, 0);
  const certificates = prefixed(signedData, 4 + digests.length);
  return prefixed(certificates, 0);
}

function prefixed(buffer: Buffer, offset: number): Buffer {
  const length = buffer.readUInt32LE(offset);
  const end = offset + 4 + length;
  if (end > buffer.length) throw new Error("the APK signature data is corrupted");
  return buffer.subarray(offset + 4, end);
}

/** ContentInfo > [0] > SignedData > [0] certificates > first certificate */
function certificateFromPkcs7(buffer: Buffer): Buffer {
  const contentInfo = derNode(buffer, 0);
  const oid = derNode(contentInfo.content, 0);
  const signedData = derNode(derNode(contentInfo.content, oid.end).content, 0).content;
  for (let p = 0; p < signedData.length; ) {
    const node = derNode(signedData, p);
    if (node.tag === 0xa0) return node.content.subarray(0, derNode(node.content, 0).end);
    p = node.end;
  }
  throw new Error("the v1 signature contains no certificate");
}

function derNode(buffer: Buffer, offset: number) {
  const tag = buffer.readUInt8(offset);
  let length = buffer.readUInt8(offset + 1);
  let start = offset + 2;
  if (length & 0x80) {
    const bytes = length & 0x7f;
    if (bytes < 1 || bytes > 4) throw new Error("the v1 signature is corrupted");
    length = buffer.readUIntBE(start, bytes);
    start += bytes;
  }
  const end = start + length;
  if (end > buffer.length) throw new Error("the v1 signature is corrupted");
  return { tag, content: buffer.subarray(start, end), end };
}
