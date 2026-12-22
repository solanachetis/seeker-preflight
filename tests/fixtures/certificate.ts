import { generateKeyPairSync, sign } from "node:crypto";

export function der(tag: number, ...parts: Buffer[]): Buffer {
  const content = Buffer.concat(parts);
  const n = content.length;
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), content]);
}
const hex = (text: string) => Buffer.from(text, "hex");
const SEQUENCE = 0x30;
const SET = 0x31;
const OID = 0x06;
const ECDSA_SHA256 = der(SEQUENCE, der(OID, hex("2a8648ce3d040302")));
const OIDS = { C: "550406", O: "55040a", CN: "550403" } as const;

const name = (fields: Partial<Record<keyof typeof OIDS, string>>) =>
  der(
    SEQUENCE,
    ...Object.entries(fields).map(([key, value]) =>
      der(SET, der(SEQUENCE, der(OID, hex(OIDS[key as keyof typeof OIDS])), der(0x0c, Buffer.from(value)))),
    ),
  );
const utcTime = (date: string) => der(0x17, Buffer.from(date.slice(2).replaceAll("-", "") + "000000Z"));

/** Self-signed test certificate, in DER. */
export function createCertificate(options: { debug?: boolean; validTo?: string } = {}): Buffer {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const subject = name(options.debug ? { C: "US", O: "Android", CN: "Android Debug" } : { CN: "Test Release" });
  const tbs = der(
    SEQUENCE,
    der(0xa0, der(0x02, hex("02"))),
    der(0x02, hex("01")),
    ECDSA_SHA256,
    subject,
    der(SEQUENCE, utcTime("2020-01-01"), utcTime(options.validTo ?? "2049-01-01")),
    subject,
    publicKey.export({ type: "spki", format: "der" }),
  );
  return der(SEQUENCE, tbs, ECDSA_SHA256, der(0x03, hex("00"), sign("sha256", tbs, privateKey)));
}

/** Minimal PKCS#7 file, as found in META-INF/*.RSA. */
export const createPkcs7 = (certificate: Buffer) =>
  der(
    SEQUENCE,
    der(OID, hex("2a864886f70d010702")),
    der(
      0xa0,
      der(
        SEQUENCE,
        der(0x02, hex("01")),
        der(SET),
        der(SEQUENCE, der(OID, hex("2a864886f70d010701"))),
        der(0xa0, certificate),
        der(SET),
      ),
    ),
  );
