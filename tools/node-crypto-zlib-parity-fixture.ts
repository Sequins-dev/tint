const fixturePrivateKey =
  "-----BEGIN PRIVATE KEY-----\nMIICdwIBADANBgkqhkiG9w0BAQEFAASCAmEwggJdAgEAAoGBAMIEBunYTAFdAaFW\ndV4gZPT69lcB+oHEKEw953tQSHaDxKjrpg/dfGR7ZB/Mru+c9nsUL9M9jZaWpMAR\nVaxzrNb1doWmH16GEIeXEplyX6FhBaddbDLIrWgLbv1O0kBs2xLfi/25GXn3W44f\n7czUArKnJziBgQeSNqhDWUJKrGrvAgMBAAECgYAddX0TPrtzrYqU08roauTJad3D\nolJGJ+Gyiee/CpamICXZPEavvAKqQy4Vwf+B9IRcddk5Kux3xBHp8/fdQocorFRi\n3m/rPCFymOCB3nN4Y+MHgUrCGZF/owQl96U36WfgurM8UcZWmnyTGtVR4oeK/idE\nlyd74GbOmTC8co4CEQJBAPwuD+5QEqcv5+MuPpksFPmhL2E4as25noSq0NUheglF\nywim+S3MlQOlYX1jsKQeg9r5/C2ifndXzCMLYaW04BcCQQDE9Ghe5+y1akp9WZ7r\nsI4yDTIhcmNoof+xOEaeSz7fsOgs0g6g5LGvOWnaObkyc/PKMGgTp7ZpV9l5+gUX\nOvrpAkEAqetjoqFjoDGAXyxm05DHZVi9cxWvqYUcEaqDYkjXUO4tG1xe5ARImBdU\ndEe62ysQj3kH+bvW2RVYoHhnyF7y6wJAElNzirEl01OKjtNR+Dg7Yujba0VLfqbk\nNcc4uu3hccryL4l0FwBwkA9VjBqm4szrODr81Cdcz7x+3dynsJuqUQJBAOeTPYw6\nDmIIEOiXqCmsud8wm+kKBRvqp5DJ155eqjYRsKnvw5Pn/ApGMywWtp/0r6e0CtsQ\nehGW3tC/RbUoWzg=\n-----END PRIVATE KEY-----\n";

const fixtureRsaPublicKey =
  "-----BEGIN RSA PUBLIC KEY-----\nMIGJAoGBAMIEBunYTAFdAaFWdV4gZPT69lcB+oHEKEw953tQSHaDxKjrpg/dfGR7\nZB/Mru+c9nsUL9M9jZaWpMARVaxzrNb1doWmH16GEIeXEplyX6FhBaddbDLIrWgL\nbv1O0kBs2xLfi/25GXn3W44f7czUArKnJziBgQeSNqhDWUJKrGrvAgMBAAE=\n-----END RSA PUBLIC KEY-----\n";

const fixtureX509Key =
  "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg4HZXUa6kDIPSTgpO\nx8ouQYc+f0SNQO26eAHfMs98/gChRANCAAREIJDyIcI8qlaVXQSdBr/SkPvtiexX\n0GzAzkp2d/whaxYe/Wtuhvva/0fhPIGkLaMQvRSJe0HK/dR7PBmmj/5N\n-----END PRIVATE KEY-----\n";

const fixtureX509Cert =
  "-----BEGIN CERTIFICATE-----\nMIICUjCCAfegAwIBAgIUJ2azesVk7A/yzd0WW9OVAEOVVWQwCgYIKoZIzj0EAwIw\nPDEZMBcGA1UEAwwQdGludC5leGFtcGxlLmNvbTESMBAGA1UECgwJVGludCBUZXN0\nMQswCQYDVQQGEwJVUzAeFw0yNjEyMTIyMDQ0MzZaFw0zNjEyMDkyMDQ0MzZaMDwx\nGTAXBgNVBAMMEHRpbnQuZXhhbXBsZS5jb20xEjAQBgNVBAoMCVRpbnQgVGVzdDEL\nMAkGA1UEBhMCVVMwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAREIJDyIcI8qlaV\nXQSdBr/SkPvtiexX0GzAzkp2d/whaxYe/Wtuhvva/0fhPIGkLaMQvRSJe0HK/dR7\nPBmmj/5No4HWMIHTMB0GA1UdDgQWBBSkXYTs5u3/BdMYV/EjGHu4w0nPnTBLBgNV\nHREERDBCghB0aW50LmV4YW1wbGUuY29tghIqLnRpbnQuZXhhbXBsZS5jb22HBH8A\nAAGBFGRldkB0aW50LmV4YW1wbGUuY29tMAwGA1UdEwQFMAMBAf8wHQYDVR0lBBYw\nFAYIKwYBBQUHAwEGCCsGAQUFBwMCMDgGCCsGAQUFBwEBBCwwKjAoBggrBgEFBQcw\nAYYcaHR0cDovL29jc3AudGludC5leGFtcGxlLmNvbTAKBggqhkjOPQQDAgNJADBG\nAiEAguv99NLgbojMKgosF7z2sjCpIV8HlfVEBUhgtpkJWjECIQDItnf0Ekqd8nhW\nxhnuoxYIGPULy+IDM/GZczXIp1PmnQ==\n-----END CERTIFICATE-----\n";

const fixtureSpkac =
  "MIIBTjCBuDCBnzANBgkqhkiG9w0BAQEFAAOBjQAwgYkCgYEAoSuzOMI6SZG/ORby15lZl29MhoTMfXciq+M0d/sDZEFPk6NcRv7RPhTDNJAOP9bzMhU4l1z2van2hLdRzwryCjsIijvQNqLEDM77LwIzYqdJMBTKeOMuHDKGW9wsBQ5tCwtUa5XjZ5VDK9XCPMy8mtpX4s7LBvF8PJQ8uTtamHECAwEAARYUdGludC1zcGthYy1jaGFsbGVuZ2UwDQYJKoZIhvcNAQEEBQADgYEAIs3JkK35DgrPUkHu7n1OiIMaOzDNR7QMzpmfQK2xs+/bS3nhLK888Ce0hQuOLJJBALnW83Q69u6NYtG7hz83QPPHD6YQaH1nsInsCd4mqT9kZZ3RzUEMxhZeEpFo1DyzDhvGUB6LKE1iM6eh83kKqLkw0tMtSb0GzE49efRu6OE=";

export const m3p5CryptoZlibParitySource = `
import crypto, {
  KeyObject,
  ECDH,
  DiffieHellman,
  DiffieHellmanGroup,
  X509Certificate,
  Certificate,
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv,
  createSign,
  createVerify,
  createSecretKey,
  createPublicKey,
  createPrivateKey,
  generateKeyPair,
  generateKeyPairSync,
  sign,
  verify,
  publicEncrypt,
  privateDecrypt,
  createECDH,
  createDiffieHellman,
  createDiffieHellmanGroup,
  getDiffieHellman,
  diffieHellman,
  generatePrime,
  generatePrimeSync,
  checkPrime,
  checkPrimeSync,
  hash,
  randomBytes,
  randomInt,
  randomFill,
  randomFillSync,
  getRandomValues,
  timingSafeEqual,
  pbkdf2,
  pbkdf2Sync,
  scrypt,
  scryptSync,
  hkdf,
  hkdfSync,
  getHashes,
  getCiphers,
  getCurves,
  constants,
  webcrypto,
  subtle,
} from "node:crypto";
import {
  gzip,
  gzipSync,
  gunzipSync,
  brotliCompress,
  brotliDecompressSync,
  createGzip,
  createGunzip,
  createBrotliCompress,
  createBrotliDecompress,
  createZstdCompress,
  createZstdDecompress,
} from "node:zlib";
import { Buffer } from "node:buffer";
import process from "node:process";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

function fail(code: number, detail: string): number {
  console.error("FAIL " + code + ": " + detail);
  return code;
}

function captureError(fn: () => unknown): any {
  try {
    fn();
    return undefined;
  } catch (e) {
    return e;
  }
}

export async function run(): Promise<number> {
  // -------------------------------------------------------------------------
  // 1. Named & default exports parity
  // -------------------------------------------------------------------------
  const requiredNames = [
    "Hash", "Hmac", "Cipheriv", "Decipheriv", "Sign", "Verify",
    "KeyObject", "ECDH", "DiffieHellman", "DiffieHellmanGroup",
    "X509Certificate", "Certificate",
    "createHash", "createHmac", "createCipheriv", "createDecipheriv",
    "createSign", "createVerify",
    "createSecretKey", "createPublicKey", "createPrivateKey",
    "generateKeyPair", "generateKeyPairSync",
    "sign", "verify", "publicEncrypt", "privateDecrypt",
    "createECDH", "createDiffieHellman", "createDiffieHellmanGroup",
    "getDiffieHellman", "diffieHellman",
    "generatePrime", "generatePrimeSync", "checkPrime", "checkPrimeSync",
    "hash", "randomBytes", "randomUUID",
    "randomInt", "randomFill", "randomFillSync", "getRandomValues",
    "timingSafeEqual", "pbkdf2", "pbkdf2Sync", "scrypt", "scryptSync",
    "hkdf", "hkdfSync", "getHashes", "getCiphers", "getCurves", "constants",
    "webcrypto", "subtle",
  ];
  const ns: any = crypto;
  for (const name of requiredNames) {
    if (typeof ns[name] === "undefined") return fail(1, "missing default." + name);
  }
  if (
    ns.KeyObject !== KeyObject ||
    ns.ECDH !== ECDH ||
    ns.DiffieHellman !== DiffieHellman ||
    ns.DiffieHellmanGroup !== DiffieHellmanGroup ||
    ns.X509Certificate !== X509Certificate ||
    ns.Certificate !== Certificate ||
    ns.createSecretKey !== createSecretKey ||
    ns.createPublicKey !== createPublicKey ||
    ns.createPrivateKey !== createPrivateKey ||
    ns.generateKeyPair !== generateKeyPair ||
    ns.generateKeyPairSync !== generateKeyPairSync ||
    ns.sign !== sign ||
    ns.verify !== verify ||
    ns.publicEncrypt !== publicEncrypt ||
    ns.privateDecrypt !== privateDecrypt ||
    ns.createECDH !== createECDH ||
    ns.createDiffieHellman !== createDiffieHellman ||
    ns.createDiffieHellmanGroup !== createDiffieHellmanGroup ||
    ns.getDiffieHellman !== getDiffieHellman ||
    ns.diffieHellman !== diffieHellman ||
    ns.generatePrime !== generatePrime ||
    ns.generatePrimeSync !== generatePrimeSync ||
    ns.checkPrime !== checkPrime ||
    ns.checkPrimeSync !== checkPrimeSync ||
    ns.pbkdf2Sync !== pbkdf2Sync ||
    ns.timingSafeEqual !== timingSafeEqual ||
    ns.scryptSync !== scryptSync ||
    ns.hkdfSync !== hkdfSync ||
    ns.randomInt !== randomInt ||
    ns.randomFill !== randomFill ||
    ns.randomFillSync !== randomFillSync ||
    ns.getRandomValues !== getRandomValues ||
    ns.getHashes !== getHashes ||
    ns.getCiphers !== getCiphers ||
    ns.getCurves !== getCurves ||
    ns.constants !== constants ||
    ns.webcrypto !== webcrypto ||
    ns.subtle !== subtle
  ) {
    return fail(2, "named/default mismatch");
  }

  // -------------------------------------------------------------------------
  // 2. Cipher/Decipher/Sign/Verify error & PEM parity
  // -------------------------------------------------------------------------
  const k16 = Buffer.alloc(16, 1);
  const iv16 = Buffer.alloc(16, 2);
  const iv12 = Buffer.alloc(12, 3);

  const eKeylen = captureError(() => createCipheriv("aes-128-cbc", Buffer.alloc(5), iv16));
  if (!(eKeylen instanceof RangeError) || eKeylen.code !== "ERR_CRYPTO_INVALID_KEYLEN" || "errno" in eKeylen)
    return fail(10, "bad keylen: " + String(eKeylen));

  const eIv = captureError(() => createCipheriv("aes-128-cbc", k16, Buffer.alloc(5)));
  if (!(eIv instanceof TypeError) || eIv.code !== "ERR_CRYPTO_INVALID_IV" || "errno" in eIv)
    return fail(11, "bad iv: " + String(eIv));

  const eUnknown = captureError(() => createCipheriv("no-such-cipher", k16, iv16));
  if (!(eUnknown instanceof Error) || eUnknown.code !== "ERR_CRYPTO_UNKNOWN_CIPHER" || "errno" in eUnknown)
    return fail(12, "unknown cipher: " + String(eUnknown));

  const eCbcPad = captureError(() => {
    const d = createDecipheriv("aes-128-cbc", k16, iv16);
    d.update(Buffer.alloc(16, 1));
    d.final();
  });
  if (
    !(eCbcPad instanceof Error) ||
    eCbcPad.code !== "ERR_OSSL_BAD_DECRYPT" ||
    eCbcPad.library !== "Provider routines" ||
    eCbcPad.reason !== "bad decrypt" ||
    !eCbcPad.message.includes("bad decrypt") ||
    "errno" in eCbcPad
  ) return fail(13, "cbc bad pad: " + JSON.stringify({ code: eCbcPad?.code, lib: eCbcPad?.library, reason: eCbcPad?.reason, msg: eCbcPad?.message }));

  const isNode24 =
    typeof globalThis.process === "object" &&
    globalThis.process !== null &&
    typeof Reflect.get(Reflect.get(globalThis.process, "versions") ?? {}, "node") === "string" &&
    String(Reflect.get(Reflect.get(globalThis.process, "versions"), "node")).startsWith("24.");

  const eGcmAuth = captureError(() => {
    const d = createDecipheriv("aes-128-gcm", k16, iv12);
    d.setAuthTag(Buffer.alloc(16));
    d.update(Buffer.alloc(8));
    d.final();
  });
  if (isNode24) {
    if (!(eGcmAuth instanceof Error)) return fail(14, "node24 gcm auth fail");
  } else if (
    !(eGcmAuth instanceof Error) ||
    eGcmAuth.code !== "ERR_OSSL_BAD_DECRYPT" ||
    eGcmAuth.library !== "Provider routines" ||
    eGcmAuth.reason !== "bad decrypt" ||
    "errno" in eGcmAuth
  ) return fail(14, "gcm auth fail: " + JSON.stringify({ code: eGcmAuth?.code, lib: eGcmAuth?.library, reason: eGcmAuth?.reason }));

  const ePartial = captureError(() => {
    const c = createCipheriv("aes-128-cbc", k16, iv16);
    c.setAutoPadding(false);
    c.update(Buffer.alloc(3));
    c.final();
  });
  if (
    !(ePartial instanceof Error) ||
    ePartial.code !== "ERR_OSSL_WRONG_FINAL_BLOCK_LENGTH" ||
    ePartial.library !== "Provider routines" ||
    ePartial.reason !== "wrong final block length" ||
    "errno" in ePartial
  ) return fail(15, "partial block: " + JSON.stringify({ code: ePartial?.code, lib: ePartial?.library, reason: ePartial?.reason }));

  const eTag3 = captureError(() => createDecipheriv("aes-128-gcm", k16, iv12).setAuthTag(Buffer.alloc(3)));
  if (!(eTag3 instanceof TypeError) || eTag3.code !== "ERR_CRYPTO_INVALID_AUTH_TAG" || eTag3.message !== "Invalid authentication tag length: 3")
    return fail(16, "tag len 3: " + String(eTag3));

  const eTag10 = captureError(() => createDecipheriv("aes-128-gcm", k16, iv12).setAuthTag(Buffer.alloc(10)));
  if (!(eTag10 instanceof TypeError) || eTag10.code !== "ERR_CRYPTO_INVALID_AUTH_TAG" || eTag10.message !== "Invalid authentication tag length: 10")
    return fail(17, "tag len 10: " + String(eTag10));

  const eOptTag = captureError(() => createDecipheriv("aes-128-gcm", k16, iv12, { authTagLength: 10 }));
  if (!(eOptTag instanceof TypeError) || eOptTag.code !== "ERR_CRYPTO_INVALID_AUTH_TAG")
    return fail(18, "opt tag len 10");

  const eChachaTag = captureError(() => createDecipheriv("chacha20-poly1305", Buffer.alloc(32), iv12).setAuthTag(Buffer.alloc(12)));
  if (!(eChachaTag instanceof TypeError) || eChachaTag.code !== "ERR_CRYPTO_INVALID_AUTH_TAG")
    return fail(19, "chacha tag len 12");

  const eDoubleTag = captureError(() => {
    const d = createDecipheriv("aes-128-gcm", k16, iv12);
    d.setAuthTag(Buffer.alloc(16));
    d.setAuthTag(Buffer.alloc(16));
  });
  if (!(eDoubleTag instanceof Error) || eDoubleTag.code !== "ERR_CRYPTO_INVALID_STATE")
    return fail(20, "double setAuthTag");

  const eUpdFinal = captureError(() => {
    const c = createCipheriv("aes-128-cbc", k16, iv16);
    c.final();
    c.update("a");
  });
  if (!(eUpdFinal instanceof Error) || eUpdFinal.code !== undefined || eUpdFinal.message !== "Trying to add data in unsupported state")
    return fail(21, "update after final: " + JSON.stringify({ code: eUpdFinal?.code, msg: eUpdFinal?.message }));

  const eFinal2 = captureError(() => {
    const c = createCipheriv("aes-128-cbc", k16, iv16);
    c.final();
    c.final();
  });
  if (!(eFinal2 instanceof Error) || eFinal2.code !== "ERR_CRYPTO_INVALID_STATE" || eFinal2.message !== "Invalid state")
    return fail(22, "final twice: " + JSON.stringify({ code: eFinal2?.code, msg: eFinal2?.message }));

  const eUpdNum = captureError(() => (createCipheriv("aes-128-cbc", k16, iv16) as any).update(5));
  if (
    !(eUpdNum instanceof TypeError) ||
    eUpdNum.code !== "ERR_INVALID_ARG_TYPE" ||
    eUpdNum.message !== 'The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received type number (5)'
  ) return fail(23, "cipher update(5): " + eUpdNum?.message);

  // Verify with private PEM & PKCS#1 RSA PUBLIC KEY PEM
  const sig = createSign("sha256").update("verify-me").sign(${JSON.stringify(fixturePrivateKey)});
  if (!createVerify("sha256").update("verify-me").verify(${JSON.stringify(fixturePrivateKey)}, sig))
    return fail(24, "verify with private key PEM failed");
  if (!createVerify("sha256").update("verify-me").verify(${JSON.stringify(fixtureRsaPublicKey)}, sig))
    return fail(25, "verify with PKCS#1 RSA PUBLIC KEY PEM failed");

  // Abandoned cipher context hygiene (must reclaim cleanly without exhausting memory)
  const gcmKey = Buffer.alloc(32, 7);
  const sampleBuf = Buffer.from("0123456789abcdef");
  for (let i = 0; i < 10000; i++) {
    createCipheriv("aes-256-gcm", gcmKey, iv12).update(sampleBuf);
  }

  // -------------------------------------------------------------------------
  // 3. Hash.copy(), unknown encoding, ArrayBuffer rejection, XOF, validation
  // -------------------------------------------------------------------------
  const h1 = createHash("sha256").update("a");
  const h2 = h1.copy();
  h1.update("b");
  if (h1.digest("hex") !== "fb8e20fc2e4c3f248c60c39bd652f3c1347298bb977b8b4d5903b85055620603")
    return fail(30, "h1 digest mismatch");
  if (h2.digest("hex") !== "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb")
    return fail(31, "h2 copy digest mismatch");
  const eCopyDone = captureError(() => h1.copy());
  if (!(eCopyDone instanceof Error) || eCopyDone.code !== "ERR_CRYPTO_HASH_FINALIZED")
    return fail(32, "copy after digest");
  if (typeof (createHmac("sha256", "k") as any).copy !== "undefined")
    return fail(33, "Hmac should not have copy");

  // Unknown encoding falls back to utf8
  const abcSha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  if (createHash("sha256").update("abc", "bogus").digest("hex") !== abcSha)
    return fail(34, "hash unknown encoding fallback");
  const hmacRef = createHmac("sha256", "k").update("abc", "utf8").digest("hex");
  if (createHmac("sha256", "k").update("abc", "bogus").digest("hex") !== hmacRef)
    return fail(35, "hmac unknown encoding fallback");

  // ArrayBuffer rejected in update()
  const eAb = captureError(() => (createHash("sha256") as any).update(new ArrayBuffer(2)));
  if (
    !(eAb instanceof TypeError) ||
    eAb.code !== "ERR_INVALID_ARG_TYPE" ||
    !eAb.message.includes("ArrayBuffer")
  ) return fail(36, "hash update(ArrayBuffer): " + eAb?.message);

  // XOF shake128 / shake256 + DEP0198 warning + outputLength + copy({ outputLength })
  const dep198Warnings: { name: string; code: unknown; message: string; isError: boolean }[] = [];
  const onDep198 = (w: any) => {
    if (w && w.code === "DEP0198") {
      dep198Warnings.push({
        name: w.name,
        code: w.code,
        message: w.message,
        isError: w instanceof Error,
      });
    }
  };
  process.on("warning", onDep198);
  // Explicit outputLength (including 0) and invalid outputLength must NOT emit DEP0198.
  if (createHash("shake256", { outputLength: 10 }).update("a").digest("hex") !== "867e2cb04f5a04dcbd59")
    return fail(39, "shake256 outputLength 10");
  if (createHash("shake256", { outputLength: 100 }).update("a").digest().length !== 100)
    return fail(41, "shake256 outputLength 100");
  if (createHash("shake256", { outputLength: 0 }).update("a").digest().length !== 0)
    return fail(43, "shake256 outputLength 0");
  if (hash("shake256", "a", { outputEncoding: "hex", outputLength: 10 }) !== "867e2cb04f5a04dcbd59")
    return fail(44, "one-shot hash shake256");
  if (createHash("shake128", { outputLength: 16 }).copy().update("a").digest("hex") !== "85c8de88d28866bf0868090b3961162b")
    return fail(336, "shake128 explicit outputLength copy");
  captureError(() => createHash("shake128", { outputLength: -1 }));
  await new Promise<void>((r) => setImmediate(r));
  if (dep198Warnings.length !== 0)
    return fail(337, "DEP0198 emitted when outputLength was explicit: " + JSON.stringify(dep198Warnings));

  // Default-length XOF emits DEP0198 once on Node 26+ / Tint.
  if (createHash("shake256").update("a").digest("hex") !== "867e2cb04f5a04dcbd592501a5e8fe9ceaafca50255626ca736c138042530ba4")
    return fail(37, "shake256 default");
  if (createHash("shake128").update("a").digest("hex") !== "85c8de88d28866bf0868090b3961162b")
    return fail(38, "shake128 default");
  if (createHash("SHAKE128").update("a").digest("hex") !== "85c8de88d28866bf0868090b3961162b")
    return fail(338, "SHAKE128 default");
  if (hash("shake128", "a") !== "85c8de88d28866bf0868090b3961162b")
    return fail(339, "one-shot hash shake128 default");
  if (createHash("shake256").update("a").copy({ outputLength: 8 }).digest("hex") !== "867e2cb04f5a04dc")
    return fail(40, "shake256 copy outputLength 8");
  await new Promise<void>((r) => setImmediate(r));
  process.removeListener("warning", onDep198);
  const majorNode = Number(String(process.versions.node).split(".")[0]);
  if (majorNode >= 26) {
    if (dep198Warnings.length !== 1)
      return fail(340, "expected 1 DEP0198 warning, got " + dep198Warnings.length);
    const w = dep198Warnings[0];
    if (
      !w.isError ||
      w.name !== "DeprecationWarning" ||
      w.code !== "DEP0198" ||
      w.message !== "Creating SHAKE128/256 digests without an explicit options.outputLength is deprecated."
    ) return fail(341, "DEP0198 payload mismatch: " + JSON.stringify(w));
  }

  // determineSpecificType parity on crypto validation errors (functions, null-proto, symbols, bigints, long strings)
  const eFn = captureError(() => (randomBytes as any)(function myFn() {}));
  if (!(eFn instanceof TypeError) || eFn.code !== "ERR_INVALID_ARG_TYPE" ||
      eFn.message !== 'The "size" argument must be of type number. Received function myFn')
    return fail(342, "randomBytes(named fn): " + eFn?.message);
  const eAnon = captureError(() => (randomBytes as any)(() => {}));
  if (!(eAnon instanceof TypeError) || eAnon.code !== "ERR_INVALID_ARG_TYPE" ||
      eAnon.message !== 'The "size" argument must be of type number. Received function ')
    return fail(343, "randomBytes(anon fn): " + eAnon?.message);
  const eNullProto = captureError(() => (randomBytes as any)(Object.create(null)));
  if (!(eNullProto instanceof TypeError) || eNullProto.code !== "ERR_INVALID_ARG_TYPE" ||
      eNullProto.message !== 'The "size" argument must be of type number. Received [Object: null prototype] {}')
    return fail(344, "randomBytes(null-proto): " + eNullProto?.message);
  const eSym = captureError(() => (randomBytes as any)(Symbol("k")));
  if (!(eSym instanceof TypeError) || eSym.code !== "ERR_INVALID_ARG_TYPE" ||
      eSym.message !== 'The "size" argument must be of type number. Received type symbol (Symbol(k))')
    return fail(345, "randomBytes(symbol): " + eSym?.message);
  const eBig = captureError(() => (randomBytes as any)(42n));
  if (!(eBig instanceof TypeError) || eBig.code !== "ERR_INVALID_ARG_TYPE" ||
      eBig.message !== 'The "size" argument must be of type number. Received type bigint (42n)')
    return fail(346, "randomBytes(bigint): " + eBig?.message);
  const eLongStr = captureError(() => (randomBytes as any)("x".repeat(30)));
  if (!(eLongStr instanceof TypeError) || eLongStr.code !== "ERR_INVALID_ARG_TYPE" ||
      eLongStr.message !== 'The "size" argument must be of type number. Received type string (\\'' + "x".repeat(25) + "...')")
    return fail(347, "randomBytes(long string): " + eLongStr?.message);

  const eNotXof = captureError(() => createHash("sha256", { outputLength: 16 }));
  if (
    !(eNotXof instanceof Error) ||
    eNotXof.code !== "ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH" ||
    eNotXof.library !== "digital envelope routines" ||
    eNotXof.reason !== "not XOF or invalid length"
  ) return fail(45, "non-XOF outputLength: " + JSON.stringify({ code: eNotXof?.code, lib: eNotXof?.library, reason: eNotXof?.reason }));

  // pbkdf2 & randomBytes synchronous validation parity
  const eBadDig = captureError(() => pbkdf2("p", "s", 1, 8, "nope", () => {}));
  if (!(eBadDig instanceof TypeError) || eBadDig.code !== "ERR_CRYPTO_INVALID_DIGEST" || eBadDig.message !== "Invalid digest: nope")
    return fail(46, "pbkdf2 bad digest sync: " + String(eBadDig));
  const eIter0 = captureError(() => pbkdf2("p", "s", 0, 8, "sha256", () => {}));
  if (!(eIter0 instanceof RangeError) || eIter0.code !== "ERR_OUT_OF_RANGE" || eIter0.message !== 'The value of "iterations" is out of range. It must be >= 1 && <= 2147483647. Received 0')
    return fail(47, "pbkdf2 iter 0: " + eIter0?.message);
  const eRbStr = captureError(() => (randomBytes as any)("1"));
  if (!(eRbStr instanceof TypeError) || eRbStr.code !== "ERR_INVALID_ARG_TYPE" || eRbStr.message !== 'The "size" argument must be of type number. Received type string (\\'1\\')')
    return fail(48, "randomBytes('1'): " + eRbStr?.message);
  const eRbNeg = captureError(() => randomBytes(-1, () => {}));
  if (!(eRbNeg instanceof RangeError) || eRbNeg.code !== "ERR_OUT_OF_RANGE" || eRbNeg.message !== 'The value of "size" is out of range. It must be >= 0 && <= 2147483647. Received -1')
    return fail(49, "randomBytes(-1, cb): " + eRbNeg?.message);

  // -------------------------------------------------------------------------
  // 4. Tier-1 APIs & RFC vectors
  // -------------------------------------------------------------------------
  // RFC 6070 PBKDF2-HMAC-SHA1
  if (pbkdf2Sync("password", "salt", 1, 20, "sha1").toString("hex") !== "0c60c80f961f0e71f3a9b524af6012062fe037a6")
    return fail(50, "pbkdf2Sync RFC 6070 #1");
  if (pbkdf2Sync("password", "salt", 4096, 20, "sha1").toString("hex") !== "4b007901b765489abead49d926f721d065a429c1")
    return fail(51, "pbkdf2Sync RFC 6070 #3");

  // RFC 7914 scrypt
  if (scryptSync("", "", 64, { N: 16, r: 1, p: 1 }).toString("hex") !== "77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906")
    return fail(52, "scryptSync RFC 7914 #1");
  if (scryptSync("password", "NaCl", 64, { N: 1024, r: 8, p: 16 }).toString("hex") !== "fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640")
    return fail(53, "scryptSync RFC 7914 #2");
  const eScryptBadN = captureError(() => scryptSync("p", "s", 16, { N: 3 }));
  if (!(eScryptBadN instanceof RangeError) || eScryptBadN.code !== "ERR_CRYPTO_INVALID_SCRYPT_PARAMS")
    return fail(54, "scrypt bad N");
  const eScryptPair = captureError(() => scryptSync("p", "s", 16, { N: 1024, cost: 1024 }));
  if (!(eScryptPair instanceof TypeError) || eScryptPair.code !== "ERR_INCOMPATIBLE_OPTION_PAIR")
    return fail(55, "scrypt N+cost");
  const eScryptMem = captureError(() => scryptSync("p", "s", 16, { N: 16384, r: 8, p: 1, maxmem: 1024 }));
  if (!(eScryptMem instanceof RangeError) || eScryptMem.code !== "ERR_CRYPTO_INVALID_SCRYPT_PARAMS")
    return fail(56, "scrypt maxmem");

  // RFC 5869 HKDF Test Case 1
  const hkdfIkm = Buffer.from("0b".repeat(22), "hex");
  const hkdfSalt = Buffer.from("000102030405060708090a0b0c", "hex");
  const hkdfInfo = Buffer.from("f0f1f2f3f4f5f6f7f8f9", "hex");
  const hkdfExpected = "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865";
  const hkdfSyncAb = hkdfSync("sha256", hkdfIkm, hkdfSalt, hkdfInfo, 42);
  if (!(hkdfSyncAb instanceof ArrayBuffer) || Buffer.from(hkdfSyncAb).toString("hex") !== hkdfExpected)
    return fail(57, "hkdfSync RFC 5869");
  const hkdfAsyncAb = await new Promise<ArrayBuffer>((resolve, reject) => {
    hkdf("sha256", hkdfIkm, hkdfSalt, hkdfInfo, 42, (err, key) => err ? reject(err) : resolve(key));
  });
  if (!(hkdfAsyncAb instanceof ArrayBuffer) || Buffer.from(hkdfAsyncAb).toString("hex") !== hkdfExpected)
    return fail(58, "hkdf async RFC 5869");
  const eHkdfLen = captureError(() => hkdfSync("sha256", "k", "s", "i", 32 * 255 + 1));
  if (!(eHkdfLen instanceof RangeError) || eHkdfLen.code !== "ERR_CRYPTO_INVALID_KEYLEN")
    return fail(59, "hkdf keylen limit");

  // timingSafeEqual
  if (!timingSafeEqual(Buffer.from("abcd"), Buffer.from("abcd"))) return fail(60, "tse equal");
  if (timingSafeEqual(Buffer.from("abcd"), Buffer.from("abce"))) return fail(61, "tse diff");
  if (!timingSafeEqual(new ArrayBuffer(4), new Uint8Array(4))) return fail(62, "tse ArrayBuffer");
  const eTseLen = captureError(() => timingSafeEqual(Buffer.alloc(2), Buffer.alloc(3)));
  if (!(eTseLen instanceof RangeError) || eTseLen.code !== "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH")
    return fail(63, "tse diff len");
  const eTseType = captureError(() => (timingSafeEqual as any)("a", "a"));
  if (!(eTseType instanceof TypeError) || eTseType.code !== "ERR_INVALID_ARG_TYPE")
    return fail(64, "tse non-buf");

  // randomInt
  for (let i = 0; i < 32; i++) {
    const v1 = randomInt(10);
    if (!Number.isInteger(v1) || v1 < 0 || v1 >= 10) return fail(65, "randomInt(10) out of range");
    const v2 = randomInt(-5, 5);
    if (!Number.isInteger(v2) || v2 < -5 || v2 >= 5) return fail(66, "randomInt(-5, 5) out of range");
  }
  const riAsync = await new Promise<number>((resolve, reject) => {
    randomInt(100, 200, (err, v) => err ? reject(err) : resolve(v));
  });
  if (!Number.isInteger(riAsync) || riAsync < 100 || riAsync >= 200) return fail(67, "randomInt async");
  const eRiRange = captureError(() => randomInt(5, 5));
  if (!(eRiRange instanceof RangeError) || eRiRange.code !== "ERR_OUT_OF_RANGE") return fail(68, "randomInt min>=max");
  const eRiFloat = captureError(() => randomInt(1.5));
  if (!(eRiFloat instanceof TypeError) || eRiFloat.code !== "ERR_INVALID_ARG_TYPE") return fail(69, "randomInt float");

  // randomFillSync / randomFill
  const rfBuf = Buffer.alloc(16);
  const rfRet = randomFillSync(rfBuf, 4, 8);
  if (rfRet !== rfBuf || rfBuf[0] !== 0 || rfBuf[3] !== 0 || rfBuf[12] !== 0 || rfBuf[15] !== 0)
    return fail(70, "randomFillSync range");
  const u16 = new Uint16Array(4);
  randomFillSync(u16, 2, 2);
  if (u16[0] !== 0 || u16[1] !== 0) return fail(71, "randomFillSync Uint16Array offset");
  const rfAsyncBuf = Buffer.alloc(32);
  const rfAsyncRet = await new Promise<Buffer>((resolve, reject) => {
    randomFill(rfAsyncBuf, 8, 16, (err, b) => err ? reject(err) : resolve(b));
  });
  if (rfAsyncRet !== rfAsyncBuf || rfAsyncBuf[0] !== 0 || rfAsyncBuf[24] !== 0)
    return fail(72, "randomFill async");
  const eRfOff = captureError(() => randomFillSync(Buffer.alloc(4), 5));
  if (!(eRfOff instanceof RangeError) || eRfOff.code !== "ERR_OUT_OF_RANGE") return fail(73, "randomFill bad offset");

  // getRandomValues
  const grv = new Uint32Array(8);
  if (getRandomValues(grv) !== grv) return fail(74, "getRandomValues return");
  const eGrvFloat = captureError(() => getRandomValues(new Float32Array(2)));
  if (!eGrvFloat || eGrvFloat.name !== "TypeMismatchError") return fail(75, "getRandomValues Float32Array");
  const eGrvQuota = captureError(() => getRandomValues(new Uint8Array(65537)));
  if (!eGrvQuota || eGrvQuota.name !== "QuotaExceededError") return fail(76, "getRandomValues quota");

  // getHashes / getCiphers / constants
  const hashes = getHashes();
  if (!Array.isArray(hashes) || !hashes.includes("sha256") || !hashes.includes("shake256"))
    return fail(77, "getHashes");
  const ciphers = getCiphers();
  if (!Array.isArray(ciphers) || !ciphers.includes("aes-128-cbc") || !ciphers.includes("aes-256-gcm") || !ciphers.includes("chacha20-poly1305"))
    return fail(78, "getCiphers");
  if (
    constants.RSA_PKCS1_PADDING !== 1 ||
    constants.RSA_PKCS1_PSS_PADDING !== 6 ||
    constants.RSA_PSS_SALTLEN_DIGEST !== -1 ||
    constants.POINT_CONVERSION_UNCOMPRESSED !== 4 ||
    typeof constants.defaultCoreCipherList !== "string"
  ) return fail(79, "constants");

  // -------------------------------------------------------------------------
  // 5. Non-blocking async event-loop liveness & bounded zlib chunking
  // -------------------------------------------------------------------------
  let pbkdf2Ticks = 0;
  const tPbkdf2 = setInterval(() => { pbkdf2Ticks++; }, 5);
  const dk = await new Promise<Buffer>((resolve, reject) => {
    pbkdf2("password", "salt", 600000, 32, "sha256", (err, key) => err ? reject(err) : resolve(key));
  });
  clearInterval(tPbkdf2);
  if (dk.length !== 32 || pbkdf2Ticks < 1)
    return fail(80, "pbkdf2 blocked event loop: ticks=" + pbkdf2Ticks);

  let scryptTicks = 0;
  const tScrypt = setInterval(() => { scryptTicks++; }, 5);
  const sk = await new Promise<Buffer>((resolve, reject) => {
    scrypt("password", "salt", 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, key) => err ? reject(err) : resolve(key));
  });
  clearInterval(tScrypt);
  if (sk.length !== 32 || scryptTicks < 1)
    return fail(81, "scrypt blocked event loop: ticks=" + scryptTicks);

  const big = Buffer.alloc(8 * 1024 * 1024);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31 + (i >>> 8)) & 255;
  let gzipTicks = 0;
  const tGzip = setInterval(() => { gzipTicks++; }, 2);
  const gz = await new Promise<Buffer>((resolve, reject) => {
    gzip(big, { level: 9 }, (err, out) => err ? reject(err) : resolve(out as Buffer));
  });
  clearInterval(tGzip);
  if (gzipTicks < 1 || !gunzipSync(gz).equals(big))
    return fail(82, "gzip async ticks=" + gzipTicks);

  const brIn = big.subarray(0, 2 * 1024 * 1024);
  let brTicks = 0;
  const tBr = setInterval(() => { brTicks++; }, 2);
  const brOut = await new Promise<Buffer>((resolve, reject) => {
    brotliCompress(brIn, (err, out) => err ? reject(err) : resolve(out as Buffer));
  });
  clearInterval(tBr);
  if (brTicks < 1 || !brotliDecompressSync(brOut).equals(brIn))
    return fail(83, "brotliCompress async ticks=" + brTicks);

  // Bounded chunkSize output on streaming gunzip (4 MiB -> 256 events of 16384 B)
  const fourMeg = Buffer.alloc(4 * 1024 * 1024, 65);
  const compressedFourMeg = gzipSync(fourMeg) as Buffer;
  let dataEvents = 0;
  let maxChunk = 0;
  let totalOut = 0;
  await new Promise<void>((resolve, reject) => {
    const gunz = createGunzip();
    gunz.on("data", (chunk: Buffer) => {
      dataEvents++;
      if (chunk.length > maxChunk) maxChunk = chunk.length;
      totalOut += chunk.length;
    });
    gunz.on("error", reject);
    gunz.on("end", resolve);
    gunz.end(compressedFourMeg);
  });
  if (dataEvents !== 256 || maxChunk !== 16384 || totalOut !== fourMeg.length)
    return fail(84, "gunzip chunking events=" + dataEvents + " max=" + maxChunk + " total=" + totalOut);

  // Async streaming roundtrip across gzip, brotli, zstd
  const streamPayload = Buffer.from("stream-roundtrip-payload-".repeat(2000));
  for (const pair of [
    [createGzip, createGunzip],
    [createBrotliCompress, createBrotliDecompress],
    [createZstdCompress, createZstdDecompress],
  ]) {
    const pieces: Buffer[] = [];
    await pipeline(
      Readable.from([streamPayload.subarray(0, 20000), streamPayload.subarray(20000)]),
      pair[0](),
      pair[1](),
      new Writable({
        write(chunk, _enc, done) {
          pieces.push(chunk as Buffer);
          done();
        },
      }),
    );
    if (!Buffer.concat(pieces).equals(streamPayload))
      return fail(85, "stream pipeline mismatch");
  }

  // Destroy mid-flight must not fault
  const midDestroy = createGunzip();
  midDestroy.on("error", () => {});
  midDestroy.write(compressedFourMeg);
  midDestroy.destroy();
  await new Promise<void>((r) => setTimeout(r, 20));

  // -------------------------------------------------------------------------
  // 10. P1: KeyObject & SecretKeyObject + HMAC/Cipher integration
  // -------------------------------------------------------------------------
  const rawSecret = Buffer.from("0123456789abcdef");
  const secretKey = createSecretKey(rawSecret);
  if (
    !(secretKey instanceof KeyObject) ||
    secretKey.type !== "secret" ||
    secretKey.symmetricKeySize !== 16 ||
    secretKey.asymmetricKeyType !== undefined ||
    secretKey.asymmetricKeyDetails !== undefined
  ) {
    return fail(90, "SecretKeyObject metadata mismatch");
  }
  rawSecret[0] = 0xff; // mutating input must not affect KeyObject
  const exportedSecret = secretKey.export();
  if (!Buffer.isBuffer(exportedSecret) || exportedSecret.toString("utf8") !== "0123456789abcdef")
    return fail(91, "SecretKeyObject export copy mismatch");
  const secretJwk: any = secretKey.export({ format: "jwk" });
  if (secretJwk.kty !== "oct" || secretJwk.k !== Buffer.from("0123456789abcdef").toString("base64url"))
    return fail(92, "SecretKeyObject JWK export mismatch");
  const secretKeyStr = createSecretKey("0123456789abcdef", "utf8");
  const secretKeyHex = createSecretKey(Buffer.from("0123456789abcdef").toString("hex"), "hex");
  const secretKeyOther = createSecretKey("fedcba9876543210");
  if (!secretKey.equals(secretKeyStr) || !secretKey.equals(secretKeyHex) || secretKey.equals(secretKeyOther))
    return fail(93, "SecretKeyObject equals mismatch");
  const eqBadErr = captureError(() => secretKey.equals({} as any));
  if (!eqBadErr || eqBadErr.code !== "ERR_INVALID_ARG_TYPE")
    return fail(94, "SecretKeyObject equals bad arg");

  // HMAC with SecretKeyObject
  const hmacRaw = createHmac("sha256", "0123456789abcdef").update("hello").digest("hex");
  const hmacKeyObj = createHmac("sha256", secretKey).update("hello").digest("hex");
  if (hmacRaw !== hmacKeyObj) return fail(95, "HMAC KeyObject mismatch");

  // Cipheriv / Decipheriv with SecretKeyObject
  const cIv = Buffer.alloc(16, 7);
  const cObj = createCipheriv("aes-128-cbc", secretKey, cIv);
  const encObj = Buffer.concat([cObj.update("secret-key-cipher"), cObj.final()]);
  const dObj = createDecipheriv("aes-128-cbc", secretKey, cIv);
  const decObj = Buffer.concat([dObj.update(encObj), dObj.final()]).toString("utf8");
  if (decObj !== "secret-key-cipher") return fail(96, "Cipheriv KeyObject roundtrip mismatch");

  // -------------------------------------------------------------------------
  // 11. P2: generateKeyPairSync, createPublicKey, createPrivateKey (PEM/DER/JWK)
  // -------------------------------------------------------------------------
  const rsaPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const rsaPub = rsaPair.publicKey as KeyObject;
  const rsaPriv = rsaPair.privateKey as KeyObject;
  if (
    !(rsaPub instanceof KeyObject) ||
    !(rsaPriv instanceof KeyObject) ||
    rsaPub.type !== "public" ||
    rsaPriv.type !== "private" ||
    rsaPub.asymmetricKeyType !== "rsa" ||
    rsaPub.asymmetricKeyDetails?.modulusLength !== 2048 ||
    rsaPub.asymmetricKeyDetails?.publicExponent !== 65537n
  ) {
    return fail(97, "RSA KeyObject metadata mismatch");
  }
  // Reject non-secret KeyObject in HMAC / Cipher
  const hmacPubErr = captureError(() => createHmac("sha256", rsaPub));
  if (!hmacPubErr || hmacPubErr.code !== "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE")
    return fail(98, "HMAC publicKey should throw ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE");
  const ciphPubErr = captureError(() => createCipheriv("aes-128-cbc", rsaPub, cIv));
  if (!ciphPubErr || ciphPubErr.code !== "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE")
    return fail(99, "Cipheriv publicKey should throw ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE");

  // createPublicKey from PrivateKeyObject + error on PublicKeyObject
  if (!createPublicKey(rsaPriv).equals(rsaPub))
    return fail(100, "createPublicKey(priv) equals pub failed");
  const cpkPubErr = captureError(() => createPublicKey(rsaPub));
  if (!cpkPubErr || cpkPubErr.code !== "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE")
    return fail(101, "createPublicKey(pub) error mismatch");
  const cprPrivErr = captureError(() => createPrivateKey(rsaPriv));
  if (!cprPrivErr || cprPrivErr.code !== "ERR_INVALID_ARG_TYPE")
    return fail(102, "createPrivateKey(priv) error mismatch");

  // PEM + encrypted PEM + DER (spki, pkcs1, pkcs8) + JWK roundtrips for RSA
  const rsaSpkiPem = rsaPub.export({ type: "spki", format: "pem" }) as string;
  const rsaPkcs1PubPem = rsaPub.export({ type: "pkcs1", format: "pem" }) as string;
  const rsaSpkiDer = rsaPub.export({ type: "spki", format: "der" }) as Buffer;
  const rsaPkcs1PubDer = rsaPub.export({ type: "pkcs1", format: "der" }) as Buffer;
  const rsaPkcs8Pem = rsaPriv.export({ type: "pkcs8", format: "pem" }) as string;
  const rsaPkcs8EncPem = rsaPriv.export({
    type: "pkcs8",
    format: "pem",
    cipher: "aes-256-cbc",
    passphrase: "top secret",
  }) as string;
  const rsaPkcs8Der = rsaPriv.export({ type: "pkcs8", format: "der" }) as Buffer;
  const rsaPkcs1PrivDer = rsaPriv.export({ type: "pkcs1", format: "der" }) as Buffer;
  const rsaPubJwk = rsaPub.export({ format: "jwk" });
  const rsaPrivJwk = rsaPriv.export({ format: "jwk" });

  if (
    !createPublicKey(rsaSpkiPem).equals(rsaPub) ||
    !createPublicKey(rsaPkcs1PubPem).equals(rsaPub) ||
    !createPublicKey({ key: rsaSpkiDer, format: "der", type: "spki" }).equals(rsaPub) ||
    !createPublicKey({ key: rsaPkcs1PubDer, format: "der", type: "pkcs1" }).equals(rsaPub) ||
    !createPublicKey({ key: rsaPubJwk, format: "jwk" }).equals(rsaPub) ||
    !createPrivateKey(rsaPkcs8Pem).equals(rsaPriv) ||
    !createPrivateKey({ key: rsaPkcs8EncPem, passphrase: "top secret" }).equals(rsaPriv) ||
    !createPrivateKey({ key: rsaPkcs8Der, format: "der", type: "pkcs8" }).equals(rsaPriv) ||
    !createPrivateKey({ key: rsaPkcs1PrivDer, format: "der", type: "pkcs1" }).equals(rsaPriv) ||
    !createPrivateKey({ key: rsaPrivJwk, format: "jwk" }).equals(rsaPriv)
  ) {
    return fail(103, "RSA PEM/DER/JWK roundtrip failed");
  }
  // Wrong passphrase or missing passphrase on encrypted PEM must throw cleanly
  if (!captureError(() => createPrivateKey({ key: rsaPkcs8EncPem, passphrase: "wrong" })))
    return fail(104, "wrong passphrase should throw");
  if (!captureError(() => createPrivateKey(rsaPkcs8EncPem)))
    return fail(105, "missing passphrase on encrypted PEM should throw");

  // RSA-PSS keygen
  const pssPair = generateKeyPairSync("rsa-pss", {
    modulusLength: 2048,
    hashAlgorithm: "sha256",
    mgf1HashAlgorithm: "sha256",
    saltLength: 32,
  });
  const pssPub = pssPair.publicKey as KeyObject;
  if (
    pssPub.asymmetricKeyType !== "rsa-pss" ||
    pssPub.asymmetricKeyDetails?.modulusLength !== 2048 ||
    pssPub.asymmetricKeyDetails?.hashAlgorithm !== "sha256" ||
    pssPub.asymmetricKeyDetails?.saltLength !== 32
  ) {
    return fail(106, "RSA-PSS metadata mismatch");
  }

  // EC (P-256) keygen + SEC1 DER + JWK roundtrip
  const ecPair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecPub = ecPair.publicKey as KeyObject;
  const ecPriv = ecPair.privateKey as KeyObject;
  if (ecPub.asymmetricKeyType !== "ec" || ecPub.asymmetricKeyDetails?.namedCurve !== "prime256v1")
    return fail(107, "EC metadata mismatch");
  const ecSec1Der = ecPriv.export({ type: "sec1", format: "der" }) as Buffer;
  const ecPubJwk = ecPub.export({ format: "jwk" });
  const ecPrivJwk = ecPriv.export({ format: "jwk" });
  if (
    !createPrivateKey({ key: ecSec1Der, format: "der", type: "sec1" }).equals(ecPriv) ||
    !createPublicKey({ key: ecPubJwk, format: "jwk" }).equals(ecPub) ||
    !createPrivateKey({ key: ecPrivJwk, format: "jwk" }).equals(ecPriv)
  ) {
    return fail(108, "EC SEC1/JWK roundtrip failed");
  }

  // Ed25519 + X25519 keygen + JWK roundtrip
  const edPair = generateKeyPairSync("ed25519");
  const edPub = edPair.publicKey as KeyObject;
  const edPriv = edPair.privateKey as KeyObject;
  if (edPub.asymmetricKeyType !== "ed25519") return fail(109, "Ed25519 type mismatch");
  if (
    !createPublicKey({ key: edPub.export({ format: "jwk" }), format: "jwk" }).equals(edPub) ||
    !createPrivateKey({ key: edPriv.export({ format: "jwk" }), format: "jwk" }).equals(edPriv)
  ) {
    return fail(110, "Ed25519 JWK roundtrip failed");
  }

  const xPair1 = generateKeyPairSync("x25519");
  const xPair2 = generateKeyPairSync("x25519");
  const xPub1 = xPair1.publicKey as KeyObject;
  const xPriv1 = xPair1.privateKey as KeyObject;
  const xPub2 = xPair2.publicKey as KeyObject;
  const xPriv2 = xPair2.privateKey as KeyObject;
  if (xPub1.asymmetricKeyType !== "x25519") return fail(111, "X25519 type mismatch");
  if (
    !createPublicKey({ key: xPub1.export({ format: "jwk" }), format: "jwk" }).equals(xPub1) ||
    !createPrivateKey({ key: xPriv1.export({ format: "jwk" }), format: "jwk" }).equals(xPriv1)
  ) {
    return fail(112, "X25519 JWK roundtrip failed");
  }

  // Async generateKeyPair (off-loop)
  const asyncPair = await new Promise<{ pub: string; priv: string }>((resolve, reject) => {
    generateKeyPair(
      "ec",
      {
        namedCurve: "P-256",
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: {
          type: "pkcs8",
          format: "pem",
          cipher: "aes-256-cbc",
          passphrase: "async-pass",
        },
      },
      (err, pub, priv) => {
        if (err) reject(err);
        else resolve({ pub: pub as string, priv: priv as string });
      },
    );
  });
  if (
    !asyncPair.pub.includes("BEGIN PUBLIC KEY") ||
    !asyncPair.priv.includes("BEGIN ENCRYPTED PRIVATE KEY") ||
    !createPublicKey({ key: asyncPair.priv, passphrase: "async-pass" }).equals(createPublicKey(asyncPair.pub))
  ) {
    return fail(113, "async generateKeyPair mismatch");
  }

  // -------------------------------------------------------------------------
  // 12. P2: One-shot sign/verify + streaming Sign/Verify options
  // -------------------------------------------------------------------------
  const msg = Buffer.from("hello asymmetric world");
  // Ed25519 with algorithm = null (sync & async)
  const edSig = sign(null, msg, edPriv);
  if (!Buffer.isBuffer(edSig) || edSig.length !== 64 || !verify(null, msg, edPub, edSig))
    return fail(114, "Ed25519 one-shot sign/verify failed");
  if (verify(null, Buffer.from("tampered"), edPub, edSig))
    return fail(115, "Ed25519 verify should fail on tampered data");
  const edAsyncOk = await new Promise<boolean>((resolve, reject) => {
    sign(null, msg, edPriv, (err, sig) => {
      if (err) reject(err);
      else verify(null, msg, edPub, sig, (err2, ok) => err2 ? reject(err2) : resolve(ok));
    });
  });
  if (!edAsyncOk) return fail(116, "Ed25519 async sign/verify failed");

  // RSA-PSS padding + saltLength + encrypted PEM passphrase (one-shot & streaming)
  const pssSig = sign("sha256", msg, {
    key: rsaPkcs8EncPem,
    passphrase: "top secret",
    padding: constants.RSA_PKCS1_PSS_PADDING as number,
    saltLength: constants.RSA_PSS_SALTLEN_DIGEST as number,
  });
  const pssOk = verify(
    "sha256",
    msg,
    {
      key: rsaPub,
      padding: constants.RSA_PKCS1_PSS_PADDING as number,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST as number,
    },
    pssSig,
  );
  if (!pssOk) return fail(117, "RSA-PSS one-shot sign/verify failed");

  const streamPssSig = createSign("sha256")
    .update(msg)
    .sign({
      key: rsaPkcs8EncPem,
      passphrase: "top secret",
      padding: constants.RSA_PKCS1_PSS_PADDING as number,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST as number,
    });
  const streamPssOk = createVerify("sha256")
    .update(msg)
    .verify(
      {
        key: rsaPub,
        padding: constants.RSA_PKCS1_PSS_PADDING as number,
        saltLength: constants.RSA_PSS_SALTLEN_DIGEST as number,
      },
      streamPssSig,
    );
  if (!streamPssOk) return fail(118, "RSA-PSS streaming sign/verify failed");

  // ECDSA ieee-p1363 (one-shot & streaming)
  const p1363Sig = sign("sha256", msg, { key: ecPriv, dsaEncoding: "ieee-p1363" });
  if (
    p1363Sig.length !== 64 ||
    !verify("sha256", msg, { key: ecPub, dsaEncoding: "ieee-p1363" }, p1363Sig)
  ) {
    return fail(119, "ECDSA one-shot ieee-p1363 failed");
  }
  const streamP1363Sig = createSign("sha256")
    .update(msg)
    .sign({ key: ecPriv, dsaEncoding: "ieee-p1363" }) as Buffer;
  if (
    streamP1363Sig.length !== 64 ||
    !createVerify("sha256")
      .update(msg)
      .verify({ key: ecPub, dsaEncoding: "ieee-p1363" }, streamP1363Sig)
  ) {
    return fail(120, "ECDSA streaming ieee-p1363 failed");
  }

  // -------------------------------------------------------------------------
  // 13. P2: publicEncrypt & privateDecrypt (OAEP, oaepHash, oaepLabel, PKCS1)
  // -------------------------------------------------------------------------
  const plain = Buffer.from("confidential message");
  const ctDefault = publicEncrypt(rsaPub, plain);
  const ptDefault = privateDecrypt(rsaPriv, ctDefault);
  if (!ptDefault.equals(plain)) return fail(121, "RSA OAEP default roundtrip failed");

  const label = Buffer.from("custom-label");
  const ctOaep = publicEncrypt(
    {
      key: rsaPub,
      padding: constants.RSA_PKCS1_OAEP_PADDING as number,
      oaepHash: "sha256",
      oaepLabel: label,
    },
    plain,
  );
  const ptOaep = privateDecrypt(
    {
      key: rsaPkcs8EncPem,
      passphrase: "top secret",
      padding: constants.RSA_PKCS1_OAEP_PADDING as number,
      oaepHash: "sha256",
      oaepLabel: label,
    },
    ctOaep,
  );
  if (!ptOaep.equals(plain)) return fail(122, "RSA OAEP sha256+label roundtrip failed");
  if (
    !captureError(() =>
      privateDecrypt(
        {
          key: rsaPriv,
          padding: constants.RSA_PKCS1_OAEP_PADDING as number,
          oaepHash: "sha256",
          oaepLabel: Buffer.from("wrong-label"),
        },
        ctOaep,
      ),
    )
  ) {
    return fail(123, "RSA OAEP wrong label should fail");
  }

  const ctPkcs1 = publicEncrypt(
    { key: rsaPub, padding: constants.RSA_PKCS1_PADDING as number },
    plain,
  );
  const ptPkcs1 = privateDecrypt(
    { key: rsaPriv, padding: constants.RSA_PKCS1_PADDING as number },
    ctPkcs1,
  );
  if (!ptPkcs1.equals(plain)) return fail(124, "RSA PKCS1 encrypt/decrypt failed");

  // -------------------------------------------------------------------------
  // 14. P2: createECDH & diffieHellman
  // -------------------------------------------------------------------------
  const alice = createECDH("prime256v1");
  const bob = createECDH("prime256v1");
  if (!(alice instanceof ECDH)) return fail(125, "createECDH instanceof ECDH failed");
  const alicePub = alice.generateKeys() as Buffer;
  const bobPub = bob.generateKeys() as Buffer;
  const aliceComp = alice.getPublicKey(null, "compressed") as Buffer;
  const alicePriv = alice.getPrivateKey() as Buffer;
  if (alicePub.length !== 65 || aliceComp.length !== 33 || alicePriv.length < 1 || alicePriv.length > 32)
    return fail(126, "ECDH key sizes mismatch");
  const aliceSec = alice.computeSecret(bobPub) as Buffer;
  const bobSec = bob.computeSecret(aliceComp) as Buffer;
  if (aliceSec.length !== 32 || !aliceSec.equals(bobSec))
    return fail(127, "ECDH computeSecret mismatch");
  const aliceClone = createECDH("prime256v1");
  aliceClone.setPrivateKey(alice.getPrivateKey("hex") as string, "hex");
  if (!(aliceClone.getPublicKey() as Buffer).equals(alicePub))
    return fail(128, "ECDH setPrivateKey mismatch");

  // diffieHellman with X25519 & EC
  const xSec1 = diffieHellman({ privateKey: xPriv1, publicKey: xPub2 });
  const xSec2 = diffieHellman({ privateKey: xPriv2, publicKey: xPub1 });
  if (xSec1.length !== 32 || !xSec1.equals(xSec2))
    return fail(129, "diffieHellman X25519 mismatch");

  const ecPair2 = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecSec1 = diffieHellman({ privateKey: ecPriv, publicKey: ecPair2.publicKey as KeyObject });
  const ecSec2 = diffieHellman({ privateKey: ecPair2.privateKey as KeyObject, publicKey: ecPub });
  if (ecSec1.length !== 32 || !ecSec1.equals(ecSec2))
    return fail(130, "diffieHellman EC mismatch");

  // -------------------------------------------------------------------------
  // 15-19. P3 tests (split into focused helpers to keep async CFGs compact)
  // -------------------------------------------------------------------------
  const r15 = testP3CcmOcb(k16, iv12);
  if (r15 !== 0) return r15;
  const r16 = await testP3Primes();
  if (r16 !== 0) return r16;
  const r17 = testP3Dh();
  if (r17 !== 0) return r17;
  const r18 = testP3X509Spkac(ecPriv);
  if (r18 !== 0) return r18;
  const r19a = await testP3WebCryptoSymmetric(abcSha, isNode24);
  if (r19a !== 0) return r19a;
  const r19b = await testP3WebCryptoAsymmetric();
  if (r19b !== 0) return r19b;
  const r19c = await testP3WebCryptoKdf();
  if (r19c !== 0) return r19c;

  return 42;
}

function testP3CcmOcb(k16: Buffer, iv12: Buffer): number {
  const eCcmNoTag = captureError(() => createCipheriv("aes-128-ccm", k16, iv12));
  if (!(eCcmNoTag instanceof TypeError) || eCcmNoTag.code !== "ERR_CRYPTO_INVALID_AUTH_TAG")
    return fail(131, "CCM missing authTagLength");
  const eCcmOddTag = captureError(() => createCipheriv("aes-128-ccm", k16, iv12, { authTagLength: 15 }));
  if (!(eCcmOddTag instanceof TypeError) || eCcmOddTag.code !== "ERR_CRYPTO_INVALID_AUTH_TAG")
    return fail(132, "CCM odd authTagLength");
  const eCcmNoPtLen = captureError(() => {
    const c = createCipheriv("aes-128-ccm", k16, iv12, { authTagLength: 16 });
    c.setAAD(Buffer.from("aad"));
  });
  if (!(eCcmNoPtLen instanceof TypeError) || eCcmNoPtLen.code !== "ERR_MISSING_ARGS")
    return fail(133, "CCM setAAD missing plaintextLength");

  const ccmPt = Buffer.from("hello ccm authenticated world");
  const ccmAad = Buffer.from("ccm-header-aad");
  const ccmEnc = createCipheriv("aes-128-ccm", k16, iv12, { authTagLength: 16 });
  ccmEnc.setAAD(ccmAad, { plaintextLength: ccmPt.length });
  const ccmCt = Buffer.concat([ccmEnc.update(ccmPt), ccmEnc.final()]);
  const ccmTag = ccmEnc.getAuthTag();
  if (ccmTag.length !== 16) return fail(134, "CCM tag length");
  const ccmDec = createDecipheriv("aes-128-ccm", k16, iv12, { authTagLength: 16 });
  ccmDec.setAuthTag(ccmTag);
  ccmDec.setAAD(ccmAad, { plaintextLength: ccmCt.length });
  const ccmOut = Buffer.concat([ccmDec.update(ccmCt), ccmDec.final()]);
  if (!ccmOut.equals(ccmPt)) return fail(135, "CCM roundtrip failed");

  const ccmBadTag = Buffer.from(ccmTag);
  ccmBadTag[0] ^= 0xff;
  const eCcmBad = captureError(() => {
    const d = createDecipheriv("aes-128-ccm", k16, iv12, { authTagLength: 16 });
    d.setAuthTag(ccmBadTag);
    d.setAAD(ccmAad, { plaintextLength: ccmCt.length });
    d.update(ccmCt);
    d.final();
  });
  if (!(eCcmBad instanceof Error)) return fail(136, "CCM bad tag must throw");

  const ccmNoAadEnc = createCipheriv("aes-128-ccm", k16, iv12, { authTagLength: 8 });
  const ccmNoAadCt = Buffer.concat([ccmNoAadEnc.update("no-aad-ccm"), ccmNoAadEnc.final()]);
  const ccmNoAadTag = ccmNoAadEnc.getAuthTag();
  const ccmNoAadDec = createDecipheriv("aes-128-ccm", k16, iv12, { authTagLength: 8 });
  ccmNoAadDec.setAuthTag(ccmNoAadTag);
  const ccmNoAadOut = Buffer.concat([ccmNoAadDec.update(ccmNoAadCt), ccmNoAadDec.final()]);
  if (ccmNoAadOut.toString() !== "no-aad-ccm" || ccmNoAadTag.length !== 8)
    return fail(137, "CCM no-AAD roundtrip failed");

  const eOcbNoTag = captureError(() => createCipheriv("aes-128-ocb", k16, iv12));
  if (!(eOcbNoTag instanceof TypeError) || eOcbNoTag.code !== "ERR_CRYPTO_INVALID_AUTH_TAG")
    return fail(138, "OCB missing authTagLength");
  const ocbPt = Buffer.from("hello ocb authenticated world");
  const ocbAad = Buffer.from("ocb-header-aad");
  const ocbEnc = createCipheriv("aes-128-ocb", k16, iv12, { authTagLength: 12 });
  ocbEnc.setAAD(ocbAad);
  const ocbCt = Buffer.concat([ocbEnc.update(ocbPt), ocbEnc.final()]);
  const ocbTag = ocbEnc.getAuthTag();
  if (ocbTag.length !== 12) return fail(139, "OCB tag length");
  const ocbDec = createDecipheriv("aes-128-ocb", k16, iv12, { authTagLength: 12 });
  ocbDec.setAuthTag(ocbTag);
  ocbDec.setAAD(ocbAad);
  const ocbOut = Buffer.concat([ocbDec.update(ocbCt), ocbDec.final()]);
  if (!ocbOut.equals(ocbPt)) return fail(140, "OCB roundtrip failed");
  const ocbBadTag = Buffer.from(ocbTag);
  ocbBadTag[0] ^= 0xff;
  const eOcbBad = captureError(() => {
    const d = createDecipheriv("aes-128-ocb", k16, iv12, { authTagLength: 12 });
    d.setAuthTag(ocbBadTag);
    d.setAAD(ocbAad);
    d.update(ocbCt);
    d.final();
  });
  if (!(eOcbBad instanceof Error)) return fail(141, "OCB bad tag must throw");
  return 0;
}

async function testP3Primes(): Promise<number> {
  const curves = getCurves();
  if (!Array.isArray(curves) || !curves.includes("prime256v1") || !curves.includes("secp384r1"))
    return fail(142, "getCurves missing standard curves");

  const pBuf = generatePrimeSync(64);
  if (!(pBuf instanceof ArrayBuffer) || pBuf.byteLength !== 8 || !checkPrimeSync(pBuf))
    return fail(143, "generatePrimeSync(64) failed");

  const pBig = generatePrimeSync(64, { bigint: true, safe: true });
  if (typeof pBig !== "bigint" || !checkPrimeSync(pBig) || !checkPrimeSync((pBig - 1n) / 2n))
    return fail(144, "generatePrimeSync safe bigint failed");

  if (!checkPrimeSync(2n) || !checkPrimeSync(7n) || checkPrimeSync(1n) || checkPrimeSync(9n) || checkPrimeSync(15n))
    return fail(145, "checkPrimeSync small integers failed");

  const asyncPrime = await new Promise<bigint>((resolve, reject) => {
    generatePrime(64, { bigint: true }, (err, prime) => err ? reject(err) : resolve(prime));
  });
  const asyncPrimeOk = await new Promise<boolean>((resolve, reject) => {
    checkPrime(asyncPrime, { checks: 10 }, (err, ok) => err ? reject(err) : resolve(ok));
  });
  if (!asyncPrimeOk) return fail(146, "async generatePrime/checkPrime failed");
  return 0;
}

function testP3Dh(): number {
  const g1 = createDiffieHellmanGroup("modp14");
  const g2 = getDiffieHellman("modp14");
  if (!(g1 instanceof DiffieHellmanGroup) || !(g2 instanceof DiffieHellmanGroup))
    return fail(147, "DiffieHellmanGroup instanceof failed");
  const gPub1 = g1.generateKeys();
  const gPub2 = g2.generateKeys();
  const gSec1 = g1.computeSecret(gPub2);
  const gSec2 = g2.computeSecret(gPub1);
  if (
    !gSec1.equals(gSec2) ||
    g1.getPrime().length !== 256 ||
    g1.getGenerator("hex") !== "02" ||
    g1.verifyError !== 0
  ) {
    return fail(148, "DiffieHellmanGroup modp14 exchange failed");
  }
  const eBadGrp = captureError(() => createDiffieHellmanGroup("no-such-group"));
  if (!(eBadGrp instanceof Error) || eBadGrp.code !== "ERR_CRYPTO_UNKNOWN_DH_GROUP")
    return fail(149, "unknown DH group error mismatch");

  const dh1 = createDiffieHellman(512);
  if (!(dh1 instanceof DiffieHellman)) return fail(150, "DiffieHellman instanceof failed");
  const dh2 = createDiffieHellman(dh1.getPrime(), dh1.getGenerator());
  const dhPub1 = dh1.generateKeys("hex");
  const dhPub2 = dh2.generateKeys("hex");
  const dhSec1 = dh1.computeSecret(dhPub2, "hex", "hex");
  const dhSec2 = dh2.computeSecret(dhPub1, "hex", "hex");
  if (dhSec1 !== dhSec2 || dhSec1.length === 0)
    return fail(151, "DiffieHellman 512 exchange failed");
  const dhClone = createDiffieHellman(dh1.getPrime(), dh1.getGenerator());
  dhClone.setPrivateKey(dh1.getPrivateKey());
  dhClone.setPublicKey(dh1.getPublicKey());
  if (dhClone.computeSecret(dhPub2, "hex", "hex") !== dhSec1)
    return fail(152, "DiffieHellman setPrivateKey/setPublicKey failed");
  return 0;
}

function testP3X509Spkac(ecPriv: KeyObject): number {
  const x509 = new X509Certificate(${JSON.stringify(fixtureX509Cert)});
  const x509FromDer = new X509Certificate(x509.raw);
  if (
    !x509.ca ||
    x509.fingerprint !== x509FromDer.fingerprint ||
    x509.fingerprint256.split(":").length !== 32 ||
    x509.fingerprint512.split(":").length !== 64 ||
    x509.subject !== "CN=tint.example.com\\nO=Tint Test\\nC=US" ||
    x509.issuer !== x509.subject ||
    x509.serialNumber.length === 0 ||
    !(x509.validFromDate instanceof Date) ||
    Number.isNaN(x509.validFromDate.getTime()) ||
    !(x509.validToDate instanceof Date) ||
    Number.isNaN(x509.validToDate.getTime()) ||
    !(x509.publicKey instanceof KeyObject) ||
    x509.publicKey.type !== "public" ||
    x509.publicKey.asymmetricKeyType !== "ec" ||
    !x509.toString().startsWith("-----BEGIN CERTIFICATE-----") ||
    x509.toJSON() !== x509.toString() ||
    x509.issuerCertificate !== undefined
  ) {
    return fail(153, "X509Certificate basic properties mismatch");
  }
  if (
    !x509.subjectAltName ||
    !x509.subjectAltName.includes("DNS:tint.example.com") ||
    !x509.infoAccess ||
    !x509.infoAccess.includes("http://ocsp.tint.example.com") ||
    !Array.isArray(x509.keyUsage) ||
    !x509.keyUsage.includes("1.3.6.1.5.5.7.3.1") ||
    !x509.keyUsage.includes("1.3.6.1.5.5.7.3.2")
  ) {
    return fail(154, "X509Certificate extensions mismatch");
  }
  if (
    x509.checkHost("tint.example.com") !== "tint.example.com" ||
    x509.checkHost("sub.tint.example.com") !== "*.tint.example.com" ||
    x509.checkHost("sub.tint.example.com", { wildcards: false }) !== undefined ||
    x509.checkHost("other.example.org") !== undefined ||
    x509.checkEmail("dev@tint.example.com") !== "dev@tint.example.com" ||
    x509.checkEmail("nope@tint.example.com") !== undefined ||
    x509.checkIP("127.0.0.1") !== "127.0.0.1" ||
    x509.checkIP("10.0.0.1") !== undefined
  ) {
    return fail(155, "X509Certificate checkHost/Email/IP mismatch");
  }
  const certPriv = createPrivateKey(${JSON.stringify(fixtureX509Key)});
  if (
    !x509.checkIssued(x509) ||
    !x509.verify(x509.publicKey) ||
    !x509.checkPrivateKey(certPriv) ||
    x509.checkPrivateKey(ecPriv)
  ) {
    return fail(156, "X509Certificate checkIssued/verify/checkPrivateKey failed");
  }

  const spkacStr = ${JSON.stringify(fixtureSpkac)};
  const certObj1 = new Certificate();
  const certObj2 = Certificate();
  if (
    !(certObj1 instanceof Certificate) ||
    !(certObj2 instanceof Certificate) ||
    !Certificate.verifySpkac(Buffer.from(spkacStr)) ||
    !certObj1.verifySpkac(Buffer.from(spkacStr)) ||
    Certificate.exportChallenge(spkacStr).toString() !== "tint-spkac-challenge" ||
    !Certificate.exportPublicKey(spkacStr).toString().startsWith("-----BEGIN PUBLIC KEY-----") ||
    Certificate.verifySpkac(Buffer.from("invalid-spkac")) !== false ||
    Certificate.exportChallenge("invalid-spkac").length !== 0 ||
    Certificate.exportPublicKey("invalid-spkac").length !== 0
  ) {
    return fail(157, "Certificate SPKAC parity failed");
  }
  return 0;
}

async function testP3WebCryptoSymmetric(abcSha: string, isNode24: boolean): Promise<number> {
  if (webcrypto.subtle !== subtle) return fail(158, "webcrypto.subtle !== subtle");
  if (globalThis.crypto !== webcrypto)
    return fail(159, "globalThis.crypto !== webcrypto");
  const wcUuid = webcrypto.randomUUID();
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(wcUuid))
    return fail(160, "webcrypto.randomUUID format");
  const wcRand = new Uint8Array(16);
  if (webcrypto.getRandomValues(wcRand) !== wcRand)
    return fail(161, "webcrypto.getRandomValues return");

  const digestAb = await subtle.digest("SHA-256", Buffer.from("abc"));
  if (Buffer.from(digestAb).toString("hex") !== abcSha)
    return fail(162, "subtle.digest SHA-256 mismatch");

  const aesGcmKey = (await subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  )) as any;
  const gcmIv = webcrypto.getRandomValues(new Uint8Array(12));
  const gcmAad = Buffer.from("webcrypto-aad");
  const gcmPlain = Buffer.from("webcrypto aes-gcm payload");
  const gcmCt = await subtle.encrypt(
    { name: "AES-GCM", iv: gcmIv, additionalData: gcmAad, tagLength: 128 },
    aesGcmKey,
    gcmPlain,
  );
  const gcmPt = await subtle.decrypt(
    { name: "AES-GCM", iv: gcmIv, additionalData: gcmAad, tagLength: 128 },
    aesGcmKey,
    gcmCt,
  );
  if (!Buffer.from(gcmPt).equals(gcmPlain))
    return fail(163, "subtle AES-GCM roundtrip failed");

  const rawAes = (await subtle.exportKey("raw", aesGcmKey)) as ArrayBuffer;
  const jwkAes = (await subtle.exportKey("jwk", aesGcmKey)) as any;
  if (rawAes.byteLength !== 32 || jwkAes.kty !== "oct" || jwkAes.alg !== "A256GCM")
    return fail(164, "subtle AES-GCM export failed");
  const reimpAes = await subtle.importKey(
    "jwk",
    jwkAes,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const gcmPt2 = await subtle.decrypt(
    { name: "AES-GCM", iv: gcmIv, additionalData: gcmAad },
    reimpAes,
    gcmCt,
  );
  if (!Buffer.from(gcmPt2).equals(gcmPlain))
    return fail(165, "subtle AES-GCM JWK re-import decrypt failed");

  const fromKeyObj = KeyObject.from(aesGcmKey);
  if (!(fromKeyObj instanceof KeyObject) || fromKeyObj.type !== "secret" || !fromKeyObj.export().equals(Buffer.from(rawAes)))
    return fail(166, "KeyObject.from(CryptoKey) failed");

  let nonExtErr: any = undefined;
  try {
    await subtle.exportKey("raw", reimpAes);
  } catch (e) {
    nonExtErr = e;
  }
  if (
    !nonExtErr ||
    (isNode24
      ? nonExtErr.name !== "InvalidAccessException" &&
        nonExtErr.name !== "InvalidAccessError"
      : nonExtErr.name !== "InvalidAccessError")
  )
    return fail(167, "non-extractable exportKey error: " + String(nonExtErr));

  const cbcKey = (await subtle.generateKey({ name: "AES-CBC", length: 128 }, true, ["encrypt", "decrypt"])) as any;
  const cbcIv = webcrypto.getRandomValues(new Uint8Array(16));
  const cbcCt = await subtle.encrypt({ name: "AES-CBC", iv: cbcIv }, cbcKey, gcmPlain);
  const cbcPt = await subtle.decrypt({ name: "AES-CBC", iv: cbcIv }, cbcKey, cbcCt);
  if (!Buffer.from(cbcPt).equals(gcmPlain)) return fail(168, "subtle AES-CBC failed");

  const ctrKey = (await subtle.generateKey({ name: "AES-CTR", length: 128 }, true, ["encrypt", "decrypt"])) as any;
  const ctrBlock = new Uint8Array(16);
  ctrBlock.fill(0xff);
  const ctrData = Buffer.alloc(48, 0x42);
  const ctrCt = await subtle.encrypt({ name: "AES-CTR", counter: ctrBlock, length: 64 }, ctrKey, ctrData);
  const ctrPt = await subtle.decrypt({ name: "AES-CTR", counter: ctrBlock, length: 64 }, ctrKey, ctrCt);
  if (!Buffer.from(ctrPt).equals(ctrData)) return fail(169, "subtle AES-CTR failed");

  const kwKey = (await subtle.generateKey({ name: "AES-KW", length: 256 }, true, ["wrapKey", "unwrapKey"])) as any;
  const wrappedRaw = await subtle.wrapKey("raw", aesGcmKey, kwKey, "AES-KW");
  const unwrappedKey = await subtle.unwrapKey(
    "raw",
    wrappedRaw,
    kwKey,
    "AES-KW",
    "AES-GCM",
    true,
    ["decrypt"],
  );
  const gcmPt3 = await subtle.decrypt(
    { name: "AES-GCM", iv: gcmIv, additionalData: gcmAad },
    unwrappedKey,
    gcmCt,
  );
  if (!Buffer.from(gcmPt3).equals(gcmPlain))
    return fail(170, "subtle AES-KW wrapKey/unwrapKey failed");

  const hmacKey = (await subtle.generateKey(
    { name: "HMAC", hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as any;
  const hmacSig = await subtle.sign("HMAC", hmacKey, gcmPlain);
  const hmacOk = await subtle.verify("HMAC", hmacKey, hmacSig, gcmPlain);
  const hmacBad = await subtle.verify("HMAC", hmacKey, hmacSig, Buffer.from("tampered"));
  if (!hmacOk || hmacBad) return fail(171, "subtle HMAC sign/verify failed");
  return 0;
}

async function testP3WebCryptoAsymmetric(): Promise<number> {
  const gcmPlain = Buffer.from("webcrypto aes-gcm payload");
  const pssPair = (await subtle.generateKey(
    {
      name: "RSA-PSS",
      modulusLength: 1024,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as any;
  const wcPssSig = await subtle.sign({ name: "RSA-PSS", saltLength: 32 }, pssPair.privateKey, gcmPlain);
  const wcPssOk = await subtle.verify({ name: "RSA-PSS", saltLength: 32 }, pssPair.publicKey, wcPssSig, gcmPlain);
  if (!wcPssOk) return fail(172, "subtle RSA-PSS sign/verify failed");

  const oaepPair = (await subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 1024,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["encrypt", "decrypt"],
  )) as any;
  const oaepLabel = Buffer.from("wc-label");
  const wcOaepCt = await subtle.encrypt({ name: "RSA-OAEP", label: oaepLabel }, oaepPair.publicKey, gcmPlain);
  const wcOaepPt = await subtle.decrypt({ name: "RSA-OAEP", label: oaepLabel }, oaepPair.privateKey, wcOaepCt);
  if (!Buffer.from(wcOaepPt).equals(gcmPlain)) return fail(173, "subtle RSA-OAEP failed");

  const ecdsaPair = (await subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as any;
  const ecdsaSig = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, ecdsaPair.privateKey, gcmPlain);
  const ecdsaRawPub = (await subtle.exportKey("raw", ecdsaPair.publicKey)) as ArrayBuffer;
  if (ecdsaRawPub.byteLength !== 65) return fail(174, "subtle ECDSA raw export size");
  const ecdsaReimpPub = await subtle.importKey(
    "raw",
    ecdsaRawPub,
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );
  const ecdsaOk = await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, ecdsaReimpPub, ecdsaSig, gcmPlain);
  if (!ecdsaOk) return fail(175, "subtle ECDSA raw re-import verify failed");

  const edPair = (await subtle.generateKey("Ed25519", true, ["sign", "verify"])) as any;
  const wcEdSig = await subtle.sign("Ed25519", edPair.privateKey, gcmPlain);
  const edRawPub = (await subtle.exportKey("raw", edPair.publicKey)) as ArrayBuffer;
  const edReimpPub = await subtle.importKey("raw", edRawPub, "Ed25519", true, ["verify"]);
  if (!(await subtle.verify("Ed25519", edReimpPub, wcEdSig, gcmPlain)))
    return fail(178, "subtle Ed25519 failed");
  return 0;
}

async function testP3WebCryptoKdf(): Promise<number> {
  const ecdhA = (await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"])) as any;
  const ecdhB = (await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey", "deriveBits"])) as any;
  const bitsA = await subtle.deriveBits({ name: "ECDH", public: ecdhB.publicKey }, ecdhA.privateKey, 256);
  const bitsB = await subtle.deriveBits({ name: "ECDH", public: ecdhA.publicKey }, ecdhB.privateKey, 256);
  if (!Buffer.from(bitsA).equals(Buffer.from(bitsB)) || bitsA.byteLength !== 32)
    return fail(176, "subtle ECDH deriveBits failed");
  const derivedAesA = await subtle.deriveKey(
    { name: "ECDH", public: ecdhB.publicKey },
    ecdhA.privateKey,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"],
  );
  if (!Buffer.from((await subtle.exportKey("raw", derivedAesA)) as ArrayBuffer).equals(Buffer.from(bitsA)))
    return fail(177, "subtle ECDH deriveKey failed");

  const xPairA = (await subtle.generateKey("X25519", true, ["deriveBits"])) as any;
  const xPairB = (await subtle.generateKey("X25519", true, ["deriveBits"])) as any;
  const xBitsA = await subtle.deriveBits({ name: "X25519", public: xPairB.publicKey }, xPairA.privateKey, 256);
  const xBitsB = await subtle.deriveBits({ name: "X25519", public: xPairA.publicKey }, xPairB.privateKey, 256);
  if (!Buffer.from(xBitsA).equals(Buffer.from(xBitsB)) || xBitsA.byteLength !== 32)
    return fail(179, "subtle X25519 deriveBits failed");

  const pbkdfKey = await subtle.importKey("raw", Buffer.from("secret-pass"), "PBKDF2", false, ["deriveBits", "deriveKey"]);
  const pbkdfBits = await subtle.deriveBits(
    { name: "PBKDF2", salt: Buffer.from("salt"), iterations: 100, hash: "SHA-256" },
    pbkdfKey,
    256,
  );
  const pbkdfRef = pbkdf2Sync("secret-pass", "salt", 100, 32, "sha256");
  if (!Buffer.from(pbkdfBits).equals(pbkdfRef))
    return fail(180, "subtle PBKDF2 deriveBits mismatch");

  const hkdfKey = await subtle.importKey("raw", Buffer.from("ikm-material"), "HKDF", false, ["deriveBits", "deriveKey"]);
  const hkdfBits = await subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: Buffer.from("hkdf-salt"), info: Buffer.from("hkdf-info") },
    hkdfKey,
    256,
  );
  const hkdfRef = hkdfSync("sha256", "ikm-material", "hkdf-salt", "hkdf-info", 32);
  if (!Buffer.from(hkdfBits).equals(Buffer.from(hkdfRef)))
    return fail(181, "subtle HKDF deriveBits mismatch");
  return 0;
}
`;
