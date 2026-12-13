// System OpenSSL selected by the Node crypto adapter. Bind against the chosen
// handle so opaque contexts and their deleters always use the same library.
import { TARGET_AAPCS64 } from "tint:c/dl";
import {
  bytesAt,
  closeLibrary,
  cStringAt,
  findSymbol,
  foreignFunction,
  invoke,
  openLibrary,
  openProgram,
  registerOptionalLibrary,
  resultNumber,
  setBytes,
  setNumber,
  type ForeignFunction,
  type ForeignType,
  type LibraryHandle,
} from "tint:ffi/unsafe";
import {
  createUTF8Decoder,
  decodeUTF8,
  encodeUTF8,
} from "@tint/foundation/text/text-encoding";
import { codedError } from "./errors.ts";

const voidType: ForeignType = { kind: "void" };
const pointer: ForeignType = { kind: "pointer", pointee: voidType };
const integer: ForeignType = { kind: "scalar", scalar: "i32" };
const major: ForeignType = { kind: "scalar", scalar: "u32" };
const i64Type: ForeignType = { kind: "scalar", scalar: "i64" };
const u64Type: ForeignType = { kind: "scalar", scalar: "u64" };
const usizeType: ForeignType = { kind: "scalar", scalar: "usize" };

function bind(
  library: LibraryHandle,
  name: string,
  result: ForeignType,
  parameters: readonly ForeignType[],
): ForeignFunction {
  return foreignFunction(findSymbol(library, name), {
    parameters,
    result,
    fixedParameters: parameters.length,
    callClass: "leaf",
    errno: "none",
  });
}

function environment(name: string): string | undefined {
  const program = openProgram();
  try {
    const getenv = bind(program, "getenv", pointer, [pointer]);
    setBytes(getenv, 0, encodeUTF8(name + String.fromCharCode(0)));
    invoke(getenv);
    const value = resultNumber(getenv);
    return value === 0 ? undefined : cStringAt(value);
  } finally {
    closeLibrary(program);
  }
}

function resolveMacLibrary(path: string): string {
  if (
    !path.startsWith("/") ||
    !path.endsWith("/libcrypto.3.dylib") ||
    path.startsWith("/usr/lib/") ||
    path.includes(String.fromCharCode(0))
  )
    throw new Error(
      "expected an absolute path to libcrypto.3.dylib outside /usr/lib",
    );
  const program = openProgram();
  try {
    const realpath = bind(program, "realpath", pointer, [pointer, pointer]);
    const result = new Uint8Array(1024); // PATH_MAX on Darwin.
    setBytes(realpath, 0, encodeUTF8(path + String.fromCharCode(0)));
    setBytes(realpath, 1, result);
    invoke(realpath);
    if (resultNumber(realpath) === 0)
      throw new Error("could not resolve library path");
    let end = 0;
    while (end < result.length && result[end] !== 0) end++;
    const filename = decodeUTF8(
      createUTF8Decoder(false, true),
      result.subarray(0, end),
    );
    if (
      filename === undefined ||
      filename.startsWith("/usr/lib/") ||
      !filename.endsWith("/libcrypto.3.dylib")
    )
      throw new Error("library path does not resolve to an OpenSSL 3 dylib");
    return filename;
  } finally {
    closeLibrary(program);
  }
}

export interface OpenSSL {
  readonly handle: LibraryHandle;
  readonly path: string;
  readonly libraryContext: number;
  readonly digestFetch: ForeignFunction;
  readonly digestFree: ForeignFunction;
  readonly digestIsA: ForeignFunction;
  readonly digestName: ForeignFunction;
  readonly digestSize: ForeignFunction;
  readonly mdCtxCopyEx: ForeignFunction;
  readonly digestFinalXOF: ForeignFunction;
  readonly clearErrors: ForeignFunction;
  readonly errGetError: ForeignFunction;
  readonly errErrorStringN: ForeignFunction;
  readonly errLibErrorString: ForeignFunction;
  readonly errReasonErrorString: ForeignFunction;
  readonly pbkdf2: ForeignFunction;
  readonly pbeScrypt: ForeignFunction;
  readonly hmacOneShot: ForeignFunction;
  readonly cryptoMemcmp: ForeignFunction;
  readonly randBytesEx: ForeignFunction;
  readonly setThreadContext: ForeignFunction;
  readonly signFinal: ForeignFunction;
  readonly verifyFinal: ForeignFunction;
  readonly bioCtrl: ForeignFunction;
  readonly pemReadBioRSAPublicKey: ForeignFunction;
  readonly rsaFree: ForeignFunction;
  readonly pkeyNew: ForeignFunction;
  readonly pkeySet1RSA: ForeignFunction;
  readonly pemReadBioX509: ForeignFunction;
  readonly x509GetPubkey: ForeignFunction;
  readonly x509Free: ForeignFunction;
  // BIO memory I/O
  readonly bioSMem: ForeignFunction;
  readonly bioNew: ForeignFunction;
  readonly bioNewMemBuf: ForeignFunction;
  readonly bioWrite: ForeignFunction;
  readonly bioFree: ForeignFunction;
  // PEM / DER key I/O
  readonly pemReadBioPrivateKey: ForeignFunction;
  readonly pemReadBioPubkey: ForeignFunction;
  readonly pemWriteBioPubkey: ForeignFunction;
  readonly pemWriteBioPkcs8PrivateKey: ForeignFunction;
  readonly pemWriteBioPrivateKeyTraditional: ForeignFunction;
  readonly pemWriteBioRSAPublicKey: ForeignFunction;
  readonly d2iPubkeyBio: ForeignFunction;
  readonly i2dPubkeyBio: ForeignFunction;
  readonly d2iPrivateKeyBio: ForeignFunction;
  readonly d2iPkcs8PrivateKeyBio: ForeignFunction;
  readonly i2dPkcs8PrivateKeyBio: ForeignFunction;
  readonly i2dPrivateKeyBio: ForeignFunction;
  readonly d2iRSAPublicKeyBio: ForeignFunction;
  readonly i2dRSAPublicKeyBio: ForeignFunction;
  // EVP_PKEY inspection, equality & lifecycle
  readonly pkeyFree: ForeignFunction;
  readonly pkeyGetBaseId: ForeignFunction;
  readonly pkeyGetBits: ForeignFunction;
  readonly pkeyGetSize: ForeignFunction;
  readonly pkeyEq: ForeignFunction;
  readonly pkeyGetBnParam: ForeignFunction;
  readonly pkeyGetUtf8StringParam: ForeignFunction;
  readonly pkeyGetIntParam: ForeignFunction;
  readonly pkeyGetRawPublicKey: ForeignFunction;
  readonly pkeyGetRawPrivateKey: ForeignFunction;
  readonly pkeyNewRawPublicKey: ForeignFunction;
  readonly pkeyNewRawPrivateKey: ForeignFunction;
  readonly pkeyGet1RSA: ForeignFunction;
  readonly pkeySet1ECKey: ForeignFunction;
  // BIGNUM
  readonly bnFree: ForeignFunction;
  readonly bnBn2bin: ForeignFunction;
  readonly bnBn2binpad: ForeignFunction;
  readonly bnNumBits: ForeignFunction;
  readonly bnBin2bn: ForeignFunction;
  // EVP_PKEY_CTX keygen / sign / verify / encrypt / decrypt / derive
  readonly pkeyCtxNewId: ForeignFunction;
  readonly pkeyCtxNewFromName: ForeignFunction;
  readonly pkeyCtxNew: ForeignFunction;
  readonly pkeyCtxFree: ForeignFunction;
  readonly pkeyKeygenInit: ForeignFunction;
  readonly pkeyKeygen: ForeignFunction;
  readonly pkeyCtxCtrlStr: ForeignFunction;
  readonly mdCtxNew: ForeignFunction;
  readonly mdCtxFree: ForeignFunction;
  readonly digestFinalEx: ForeignFunction;
  readonly digestSignInit: ForeignFunction;
  readonly digestSign: ForeignFunction;
  readonly digestVerifyInit: ForeignFunction;
  readonly digestVerify: ForeignFunction;
  readonly pkeySignInit: ForeignFunction;
  readonly pkeySign: ForeignFunction;
  readonly pkeyVerifyInit: ForeignFunction;
  readonly pkeyVerify: ForeignFunction;
  readonly pkeyEncryptInit: ForeignFunction;
  readonly pkeyEncrypt: ForeignFunction;
  readonly pkeyDecryptInit: ForeignFunction;
  readonly pkeyDecrypt: ForeignFunction;
  readonly pkeyDeriveInit: ForeignFunction;
  readonly pkeyDeriveSetPeer: ForeignFunction;
  readonly pkeyDerive: ForeignFunction;
  // EC / ECDH / RSA construction
  readonly objTxt2nid: ForeignFunction;
  readonly ecGroupNewByCurveName: ForeignFunction;
  readonly ecGroupFree: ForeignFunction;
  readonly ecGroupOrderBits: ForeignFunction;
  readonly ecGroupGetDegree: ForeignFunction;
  readonly ecPointNew: ForeignFunction;
  readonly ecPointFree: ForeignFunction;
  readonly ecPointOct2point: ForeignFunction;
  readonly ecPointPoint2oct: ForeignFunction;
  readonly ecPointMul: ForeignFunction;
  readonly ecPointSetAffineCoordinates: ForeignFunction;
  readonly ecKeyNewByCurveName: ForeignFunction;
  readonly ecKeyFree: ForeignFunction;
  readonly ecKeyGenerateKey: ForeignFunction;
  readonly ecKeySetPrivateKey: ForeignFunction;
  readonly ecKeySetPublicKey: ForeignFunction;
  readonly ecKeyGet0PrivateKey: ForeignFunction;
  readonly ecKeyGet0PublicKey: ForeignFunction;
  readonly ecKeyGet0Group: ForeignFunction;
  readonly ecKeySetAsn1Flag: ForeignFunction;
  readonly ecdhComputeKey: ForeignFunction;
  readonly rsaNew: ForeignFunction;
  readonly rsaSet0Key: ForeignFunction;
  readonly rsaSet0Factors: ForeignFunction;
  readonly rsaSet0CrtParams: ForeignFunction;
  readonly evpGetCipherByName: ForeignFunction;
}

export interface OpenSSLErrorInfo {
  readonly message: string;
  readonly code: string;
  readonly library: string | undefined;
  readonly reason: string | undefined;
}

function loadLibrary(path: string): OpenSSL {
  const resolved = TARGET_AAPCS64 === 0 ? resolveMacLibrary(path) : path;
  const library = openLibrary(resolved);
  try {
    const version = bind(library, "OPENSSL_version_major", major, []);
    invoke(version);
    if (resultNumber(version) !== 3)
      throw new Error("expected OpenSSL major version 3");
    const contextNew = bind(library, "OSSL_LIB_CTX_new", pointer, []);
    const contextFree = bind(library, "OSSL_LIB_CTX_free", voidType, [pointer]);
    const loadProvider = bind(library, "OSSL_PROVIDER_load", pointer, [
      pointer,
      pointer,
    ]);
    for (const symbol of [
      "RAND_bytes_ex",
      "EVP_get_digestbyname",
      "EVP_md_null",
      "EVP_MD_CTX_new",
      "EVP_MD_CTX_free",
      "EVP_MD_CTX_reset",
      "EVP_MD_get_flags",
      "EVP_DigestInit_ex2",
      "EVP_DigestUpdate",
      "EVP_DigestFinal_ex",
      "HMAC_CTX_new",
      "HMAC_CTX_free",
      "HMAC_CTX_reset",
      "HMAC_Init_ex",
      "HMAC_Update",
      "HMAC_Final",
      "EVP_SignFinal",
      "EVP_VerifyFinal",
    ]) {
      if (symbol === undefined || findSymbol(library, symbol) === 0)
        throw new Error("OpenSSL symbol is unavailable");
    }
    const backend: OpenSSL = {
      handle: library,
      path: resolved,
      libraryContext: 0,
      digestFetch: bind(library, "EVP_MD_fetch", pointer, [
        pointer,
        pointer,
        pointer,
      ]),
      digestFree: bind(library, "EVP_MD_free", voidType, [pointer]),
      digestIsA: bind(library, "EVP_MD_is_a", integer, [pointer, pointer]),
      digestName: bind(library, "EVP_MD_get0_name", pointer, [pointer]),
      digestSize: bind(library, "EVP_MD_get_size", integer, [pointer]),
      mdCtxCopyEx: bind(library, "EVP_MD_CTX_copy_ex", integer, [
        pointer,
        pointer,
      ]),
      digestFinalXOF: bind(library, "EVP_DigestFinalXOF", integer, [
        pointer,
        pointer,
        usizeType,
      ]),
      clearErrors: bind(library, "ERR_clear_error", voidType, []),
      errGetError: bind(library, "ERR_get_error", u64Type, []),
      errErrorStringN: bind(library, "ERR_error_string_n", voidType, [
        u64Type,
        pointer,
        usizeType,
      ]),
      errLibErrorString: bind(library, "ERR_lib_error_string", pointer, [
        u64Type,
      ]),
      errReasonErrorString: bind(library, "ERR_reason_error_string", pointer, [
        u64Type,
      ]),
      pbkdf2: bind(library, "PKCS5_PBKDF2_HMAC", integer, [
        pointer,
        integer,
        pointer,
        integer,
        integer,
        pointer,
        integer,
        pointer,
      ]),
      pbeScrypt: bind(library, "EVP_PBE_scrypt", integer, [
        pointer,
        usizeType,
        pointer,
        usizeType,
        u64Type,
        u64Type,
        u64Type,
        u64Type,
        pointer,
        usizeType,
      ]),
      hmacOneShot: bind(library, "HMAC", pointer, [
        pointer,
        pointer,
        integer,
        pointer,
        usizeType,
        pointer,
        pointer,
      ]),
      cryptoMemcmp: bind(library, "CRYPTO_memcmp", integer, [
        pointer,
        pointer,
        usizeType,
      ]),
      randBytesEx: bind(library, "RAND_bytes_ex", integer, [
        pointer,
        pointer,
        usizeType,
        major,
      ]),
      setThreadContext: bind(library, "OSSL_LIB_CTX_set0_default", pointer, [
        pointer,
      ]),
      signFinal: bind(library, "EVP_SignFinal", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      verifyFinal: bind(library, "EVP_VerifyFinal", integer, [
        pointer,
        pointer,
        major,
        pointer,
      ]),
      bioCtrl: bind(library, "BIO_ctrl", i64Type, [
        pointer,
        integer,
        i64Type,
        pointer,
      ]),
      pemReadBioRSAPublicKey: bind(
        library,
        "PEM_read_bio_RSAPublicKey",
        pointer,
        [pointer, pointer, pointer, pointer],
      ),
      rsaFree: bind(library, "RSA_free", voidType, [pointer]),
      pkeyNew: bind(library, "EVP_PKEY_new", pointer, []),
      pkeySet1RSA: bind(library, "EVP_PKEY_set1_RSA", integer, [
        pointer,
        pointer,
      ]),
      pemReadBioX509: bind(library, "PEM_read_bio_X509", pointer, [
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      x509GetPubkey: bind(library, "X509_get_pubkey", pointer, [pointer]),
      x509Free: bind(library, "X509_free", voidType, [pointer]),
      bioSMem: bind(library, "BIO_s_mem", pointer, []),
      bioNew: bind(library, "BIO_new", pointer, [pointer]),
      bioNewMemBuf: bind(library, "BIO_new_mem_buf", pointer, [
        pointer,
        integer,
      ]),
      bioWrite: bind(library, "BIO_write", integer, [
        pointer,
        pointer,
        integer,
      ]),
      bioFree: bind(library, "BIO_free", integer, [pointer]),
      pemReadBioPrivateKey: bind(library, "PEM_read_bio_PrivateKey", pointer, [
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      pemReadBioPubkey: bind(library, "PEM_read_bio_PUBKEY", pointer, [
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      pemWriteBioPubkey: bind(library, "PEM_write_bio_PUBKEY", integer, [
        pointer,
        pointer,
      ]),
      pemWriteBioPkcs8PrivateKey: bind(
        library,
        "PEM_write_bio_PKCS8PrivateKey",
        integer,
        [pointer, pointer, pointer, pointer, integer, pointer, pointer],
      ),
      pemWriteBioPrivateKeyTraditional: bind(
        library,
        "PEM_write_bio_PrivateKey_traditional",
        integer,
        [pointer, pointer, pointer, pointer, integer, pointer, pointer],
      ),
      pemWriteBioRSAPublicKey: bind(
        library,
        "PEM_write_bio_RSAPublicKey",
        integer,
        [pointer, pointer],
      ),
      d2iPubkeyBio: bind(library, "d2i_PUBKEY_bio", pointer, [
        pointer,
        pointer,
      ]),
      i2dPubkeyBio: bind(library, "i2d_PUBKEY_bio", integer, [
        pointer,
        pointer,
      ]),
      d2iPrivateKeyBio: bind(library, "d2i_PrivateKey_bio", pointer, [
        pointer,
        pointer,
      ]),
      d2iPkcs8PrivateKeyBio: bind(library, "d2i_PKCS8PrivateKey_bio", pointer, [
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      i2dPkcs8PrivateKeyBio: bind(library, "i2d_PKCS8PrivateKey_bio", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
        integer,
        pointer,
        pointer,
      ]),
      i2dPrivateKeyBio: bind(library, "i2d_PrivateKey_bio", integer, [
        pointer,
        pointer,
      ]),
      d2iRSAPublicKeyBio: bind(library, "d2i_RSAPublicKey_bio", pointer, [
        pointer,
        pointer,
      ]),
      i2dRSAPublicKeyBio: bind(library, "i2d_RSAPublicKey_bio", integer, [
        pointer,
        pointer,
      ]),
      pkeyFree: bind(library, "EVP_PKEY_free", voidType, [pointer]),
      pkeyGetBaseId: bind(library, "EVP_PKEY_get_base_id", integer, [pointer]),
      pkeyGetBits: bind(library, "EVP_PKEY_get_bits", integer, [pointer]),
      pkeyGetSize: bind(library, "EVP_PKEY_get_size", integer, [pointer]),
      pkeyEq: bind(library, "EVP_PKEY_eq", integer, [pointer, pointer]),
      pkeyGetBnParam: bind(library, "EVP_PKEY_get_bn_param", integer, [
        pointer,
        pointer,
        pointer,
      ]),
      pkeyGetUtf8StringParam: bind(
        library,
        "EVP_PKEY_get_utf8_string_param",
        integer,
        [pointer, pointer, pointer, usizeType, pointer],
      ),
      pkeyGetIntParam: bind(library, "EVP_PKEY_get_int_param", integer, [
        pointer,
        pointer,
        pointer,
      ]),
      pkeyGetRawPublicKey: bind(
        library,
        "EVP_PKEY_get_raw_public_key",
        integer,
        [pointer, pointer, pointer],
      ),
      pkeyGetRawPrivateKey: bind(
        library,
        "EVP_PKEY_get_raw_private_key",
        integer,
        [pointer, pointer, pointer],
      ),
      pkeyNewRawPublicKey: bind(
        library,
        "EVP_PKEY_new_raw_public_key",
        pointer,
        [integer, pointer, pointer, usizeType],
      ),
      pkeyNewRawPrivateKey: bind(
        library,
        "EVP_PKEY_new_raw_private_key",
        pointer,
        [integer, pointer, pointer, usizeType],
      ),
      pkeyGet1RSA: bind(library, "EVP_PKEY_get1_RSA", pointer, [pointer]),
      pkeySet1ECKey: bind(library, "EVP_PKEY_set1_EC_KEY", integer, [
        pointer,
        pointer,
      ]),
      bnFree: bind(library, "BN_free", voidType, [pointer]),
      bnBn2bin: bind(library, "BN_bn2bin", integer, [pointer, pointer]),
      bnBn2binpad: bind(library, "BN_bn2binpad", integer, [
        pointer,
        pointer,
        integer,
      ]),
      bnNumBits: bind(library, "BN_num_bits", integer, [pointer]),
      bnBin2bn: bind(library, "BN_bin2bn", pointer, [
        pointer,
        integer,
        pointer,
      ]),
      pkeyCtxNewId: bind(library, "EVP_PKEY_CTX_new_id", pointer, [
        integer,
        pointer,
      ]),
      pkeyCtxNewFromName: bind(library, "EVP_PKEY_CTX_new_from_name", pointer, [
        pointer,
        pointer,
        pointer,
      ]),
      pkeyCtxNew: bind(library, "EVP_PKEY_CTX_new", pointer, [
        pointer,
        pointer,
      ]),
      pkeyCtxFree: bind(library, "EVP_PKEY_CTX_free", voidType, [pointer]),
      pkeyKeygenInit: bind(library, "EVP_PKEY_keygen_init", integer, [pointer]),
      pkeyKeygen: bind(library, "EVP_PKEY_keygen", integer, [pointer, pointer]),
      pkeyCtxCtrlStr: bind(library, "EVP_PKEY_CTX_ctrl_str", integer, [
        pointer,
        pointer,
        pointer,
      ]),
      mdCtxNew: bind(library, "EVP_MD_CTX_new", pointer, []),
      mdCtxFree: bind(library, "EVP_MD_CTX_free", voidType, [pointer]),
      digestFinalEx: bind(library, "EVP_DigestFinal_ex", integer, [
        pointer,
        pointer,
        pointer,
      ]),
      digestSignInit: bind(library, "EVP_DigestSignInit", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      digestSign: bind(library, "EVP_DigestSign", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
        usizeType,
      ]),
      digestVerifyInit: bind(library, "EVP_DigestVerifyInit", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      digestVerify: bind(library, "EVP_DigestVerify", integer, [
        pointer,
        pointer,
        usizeType,
        pointer,
        usizeType,
      ]),
      pkeySignInit: bind(library, "EVP_PKEY_sign_init", integer, [pointer]),
      pkeySign: bind(library, "EVP_PKEY_sign", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
        usizeType,
      ]),
      pkeyVerifyInit: bind(library, "EVP_PKEY_verify_init", integer, [pointer]),
      pkeyVerify: bind(library, "EVP_PKEY_verify", integer, [
        pointer,
        pointer,
        usizeType,
        pointer,
        usizeType,
      ]),
      pkeyEncryptInit: bind(library, "EVP_PKEY_encrypt_init", integer, [
        pointer,
      ]),
      pkeyEncrypt: bind(library, "EVP_PKEY_encrypt", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
        usizeType,
      ]),
      pkeyDecryptInit: bind(library, "EVP_PKEY_decrypt_init", integer, [
        pointer,
      ]),
      pkeyDecrypt: bind(library, "EVP_PKEY_decrypt", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
        usizeType,
      ]),
      pkeyDeriveInit: bind(library, "EVP_PKEY_derive_init", integer, [pointer]),
      pkeyDeriveSetPeer: bind(library, "EVP_PKEY_derive_set_peer", integer, [
        pointer,
        pointer,
      ]),
      pkeyDerive: bind(library, "EVP_PKEY_derive", integer, [
        pointer,
        pointer,
        pointer,
      ]),
      objTxt2nid: bind(library, "OBJ_txt2nid", integer, [pointer]),
      ecGroupNewByCurveName: bind(
        library,
        "EC_GROUP_new_by_curve_name",
        pointer,
        [integer],
      ),
      ecGroupFree: bind(library, "EC_GROUP_free", voidType, [pointer]),
      ecGroupOrderBits: bind(library, "EC_GROUP_order_bits", integer, [
        pointer,
      ]),
      ecGroupGetDegree: bind(library, "EC_GROUP_get_degree", integer, [
        pointer,
      ]),
      ecPointNew: bind(library, "EC_POINT_new", pointer, [pointer]),
      ecPointFree: bind(library, "EC_POINT_free", voidType, [pointer]),
      ecPointOct2point: bind(library, "EC_POINT_oct2point", integer, [
        pointer,
        pointer,
        pointer,
        usizeType,
        pointer,
      ]),
      ecPointPoint2oct: bind(library, "EC_POINT_point2oct", usizeType, [
        pointer,
        pointer,
        integer,
        pointer,
        usizeType,
        pointer,
      ]),
      ecPointMul: bind(library, "EC_POINT_mul", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      ecPointSetAffineCoordinates: bind(
        library,
        "EC_POINT_set_affine_coordinates",
        integer,
        [pointer, pointer, pointer, pointer, pointer],
      ),
      ecKeyNewByCurveName: bind(library, "EC_KEY_new_by_curve_name", pointer, [
        integer,
      ]),
      ecKeyFree: bind(library, "EC_KEY_free", voidType, [pointer]),
      ecKeyGenerateKey: bind(library, "EC_KEY_generate_key", integer, [
        pointer,
      ]),
      ecKeySetPrivateKey: bind(library, "EC_KEY_set_private_key", integer, [
        pointer,
        pointer,
      ]),
      ecKeySetPublicKey: bind(library, "EC_KEY_set_public_key", integer, [
        pointer,
        pointer,
      ]),
      ecKeyGet0PrivateKey: bind(library, "EC_KEY_get0_private_key", pointer, [
        pointer,
      ]),
      ecKeyGet0PublicKey: bind(library, "EC_KEY_get0_public_key", pointer, [
        pointer,
      ]),
      ecKeyGet0Group: bind(library, "EC_KEY_get0_group", pointer, [pointer]),
      ecKeySetAsn1Flag: bind(library, "EC_KEY_set_asn1_flag", voidType, [
        pointer,
        integer,
      ]),
      ecdhComputeKey: bind(library, "ECDH_compute_key", integer, [
        pointer,
        usizeType,
        pointer,
        pointer,
        pointer,
      ]),
      rsaNew: bind(library, "RSA_new", pointer, []),
      rsaSet0Key: bind(library, "RSA_set0_key", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      rsaSet0Factors: bind(library, "RSA_set0_factors", integer, [
        pointer,
        pointer,
        pointer,
      ]),
      rsaSet0CrtParams: bind(library, "RSA_set0_crt_params", integer, [
        pointer,
        pointer,
        pointer,
        pointer,
      ]),
      evpGetCipherByName: bind(library, "EVP_get_cipherbyname", pointer, [
        pointer,
      ]),
    };
    invoke(contextNew);
    const context = resultNumber(contextNew);
    if (context === 0)
      throw new Error("could not create OpenSSL library context");
    try {
      setNumber(loadProvider, 0, context);
      setBytes(loadProvider, 1, encodeUTF8("default\0"));
      invoke(loadProvider);
      if (resultNumber(loadProvider) === 0) {
        invoke(backend.clearErrors);
        throw new Error("could not load the OpenSSL default provider");
      }
    } catch (error) {
      disposeAddress(contextFree, context);
      throw error;
    }
    registerOptionalLibrary("tint:system-openssl3", library);
    return { ...backend, libraryContext: context };
  } catch (error) {
    closeLibrary(library);
    throw error;
  }
}

let selected: OpenSSL | undefined = undefined;

interface OpenSSLP3 {
  // P3: CCM raw update, EC builtin curves, BIGNUM prime gen/check, DH, X509, SPKAC
  readonly evpCipherUpdateRaw: ForeignFunction;
  readonly cryptoFree: ForeignFunction;
  readonly ecGetBuiltinCurves: ForeignFunction;
  readonly objNid2sn: ForeignFunction;
  readonly objObj2txt: ForeignFunction;
  readonly bnNew: ForeignFunction;
  readonly bnCtxNew: ForeignFunction;
  readonly bnCtxFree: ForeignFunction;
  readonly bnGeneratePrimeEx2: ForeignFunction;
  readonly bnCheckPrime: ForeignFunction;
  readonly bnIsPrimeEx: ForeignFunction;
  readonly bnBn2hex: ForeignFunction;
  readonly bnSetWord: ForeignFunction;
  readonly bnRfc2409Prime768: ForeignFunction;
  readonly bnRfc2409Prime1024: ForeignFunction;
  readonly bnRfc3526Prime1536: ForeignFunction;
  readonly bnRfc3526Prime2048: ForeignFunction;
  readonly bnRfc3526Prime3072: ForeignFunction;
  readonly bnRfc3526Prime4096: ForeignFunction;
  readonly bnRfc3526Prime6144: ForeignFunction;
  readonly bnRfc3526Prime8192: ForeignFunction;
  readonly dhNew: ForeignFunction;
  readonly dhFree: ForeignFunction;
  readonly dhGenerateParametersEx: ForeignFunction;
  readonly dhSet0Pqg: ForeignFunction;
  readonly dhGenerateKey: ForeignFunction;
  readonly dhComputeKey: ForeignFunction;
  readonly dhSize: ForeignFunction;
  readonly dhGet0P: ForeignFunction;
  readonly dhGet0G: ForeignFunction;
  readonly dhGet0PubKey: ForeignFunction;
  readonly dhGet0PrivKey: ForeignFunction;
  readonly dhSet0Key: ForeignFunction;
  readonly dhCheck: ForeignFunction;
  readonly d2iX509Bio: ForeignFunction;
  readonly i2dX509Bio: ForeignFunction;
  readonly pemWriteBioX509: ForeignFunction;
  readonly x509Digest: ForeignFunction;
  readonly x509GetSerialNumber: ForeignFunction;
  readonly asn1IntegerToBn: ForeignFunction;
  readonly x509GetSubjectName: ForeignFunction;
  readonly x509GetIssuerName: ForeignFunction;
  readonly x509NamePrintEx: ForeignFunction;
  readonly x509Get0NotBefore: ForeignFunction;
  readonly x509Get0NotAfter: ForeignFunction;
  readonly asn1TimePrint: ForeignFunction;
  readonly x509CheckCa: ForeignFunction;
  readonly x509CheckHost: ForeignFunction;
  readonly x509CheckEmail: ForeignFunction;
  readonly x509CheckIpAsc: ForeignFunction;
  readonly x509CheckIssued: ForeignFunction;
  readonly x509CheckPrivateKey: ForeignFunction;
  readonly x509Verify: ForeignFunction;
  readonly x509GetExtByNid: ForeignFunction;
  readonly x509GetExt: ForeignFunction;
  readonly x509v3ExtPrint: ForeignFunction;
  readonly x509GetExtD2i: ForeignFunction;
  readonly skNum: ForeignFunction;
  readonly skValue: ForeignFunction;
  readonly extendedKeyUsageFree: ForeignFunction;
  readonly netscapeSpkiB64Decode: ForeignFunction;
  readonly netscapeSpkiFree: ForeignFunction;
  readonly netscapeSpkiVerify: ForeignFunction;
  readonly netscapeSpkiGetPubkey: ForeignFunction;
  readonly i2dNetscapeSpki: ForeignFunction;
}

let selectedP3: OpenSSLP3 | undefined = undefined;
let selectedP3Handle: LibraryHandle | undefined = undefined;

function systemOpenSSLP3(ffi: OpenSSL): OpenSSLP3 {
  const loaded = selectedP3;
  if (loaded !== undefined && selectedP3Handle === ffi.handle) return loaded;
  const library = ffi.handle;
  const ext: OpenSSLP3 = {
    evpCipherUpdateRaw: bind(library, "EVP_CipherUpdate", integer, [
      pointer,
      pointer,
      pointer,
      pointer,
      integer,
    ]),
    cryptoFree: bind(library, "CRYPTO_free", voidType, [
      pointer,
      pointer,
      integer,
    ]),
    ecGetBuiltinCurves: bind(library, "EC_get_builtin_curves", usizeType, [
      pointer,
      usizeType,
    ]),
    objNid2sn: bind(library, "OBJ_nid2sn", pointer, [integer]),
    objObj2txt: bind(library, "OBJ_obj2txt", integer, [
      pointer,
      integer,
      pointer,
      integer,
    ]),
    bnNew: bind(library, "BN_new", pointer, []),
    bnCtxNew: bind(library, "BN_CTX_new", pointer, []),
    bnCtxFree: bind(library, "BN_CTX_free", voidType, [pointer]),
    bnGeneratePrimeEx2: bind(library, "BN_generate_prime_ex2", integer, [
      pointer,
      integer,
      integer,
      pointer,
      pointer,
      pointer,
      pointer,
    ]),
    bnCheckPrime: bind(library, "BN_check_prime", integer, [
      pointer,
      pointer,
      pointer,
    ]),
    bnIsPrimeEx: bind(library, "BN_is_prime_ex", integer, [
      pointer,
      integer,
      pointer,
      pointer,
    ]),
    bnBn2hex: bind(library, "BN_bn2hex", pointer, [pointer]),
    bnSetWord: bind(library, "BN_set_word", integer, [pointer, u64Type]),
    bnRfc2409Prime768: bind(library, "BN_get_rfc2409_prime_768", pointer, [
      pointer,
    ]),
    bnRfc2409Prime1024: bind(library, "BN_get_rfc2409_prime_1024", pointer, [
      pointer,
    ]),
    bnRfc3526Prime1536: bind(library, "BN_get_rfc3526_prime_1536", pointer, [
      pointer,
    ]),
    bnRfc3526Prime2048: bind(library, "BN_get_rfc3526_prime_2048", pointer, [
      pointer,
    ]),
    bnRfc3526Prime3072: bind(library, "BN_get_rfc3526_prime_3072", pointer, [
      pointer,
    ]),
    bnRfc3526Prime4096: bind(library, "BN_get_rfc3526_prime_4096", pointer, [
      pointer,
    ]),
    bnRfc3526Prime6144: bind(library, "BN_get_rfc3526_prime_6144", pointer, [
      pointer,
    ]),
    bnRfc3526Prime8192: bind(library, "BN_get_rfc3526_prime_8192", pointer, [
      pointer,
    ]),
    dhNew: bind(library, "DH_new", pointer, []),
    dhFree: bind(library, "DH_free", voidType, [pointer]),
    dhGenerateParametersEx: bind(
      library,
      "DH_generate_parameters_ex",
      integer,
      [pointer, integer, integer, pointer],
    ),
    dhSet0Pqg: bind(library, "DH_set0_pqg", integer, [
      pointer,
      pointer,
      pointer,
      pointer,
    ]),
    dhGenerateKey: bind(library, "DH_generate_key", integer, [pointer]),
    dhComputeKey: bind(library, "DH_compute_key", integer, [
      pointer,
      pointer,
      pointer,
    ]),
    dhSize: bind(library, "DH_size", integer, [pointer]),
    dhGet0P: bind(library, "DH_get0_p", pointer, [pointer]),
    dhGet0G: bind(library, "DH_get0_g", pointer, [pointer]),
    dhGet0PubKey: bind(library, "DH_get0_pub_key", pointer, [pointer]),
    dhGet0PrivKey: bind(library, "DH_get0_priv_key", pointer, [pointer]),
    dhSet0Key: bind(library, "DH_set0_key", integer, [
      pointer,
      pointer,
      pointer,
    ]),
    dhCheck: bind(library, "DH_check", integer, [pointer, pointer]),
    d2iX509Bio: bind(library, "d2i_X509_bio", pointer, [pointer, pointer]),
    i2dX509Bio: bind(library, "i2d_X509_bio", integer, [pointer, pointer]),
    pemWriteBioX509: bind(library, "PEM_write_bio_X509", integer, [
      pointer,
      pointer,
    ]),
    x509Digest: bind(library, "X509_digest", integer, [
      pointer,
      pointer,
      pointer,
      pointer,
    ]),
    x509GetSerialNumber: bind(library, "X509_get_serialNumber", pointer, [
      pointer,
    ]),
    asn1IntegerToBn: bind(library, "ASN1_INTEGER_to_BN", pointer, [
      pointer,
      pointer,
    ]),
    x509GetSubjectName: bind(library, "X509_get_subject_name", pointer, [
      pointer,
    ]),
    x509GetIssuerName: bind(library, "X509_get_issuer_name", pointer, [
      pointer,
    ]),
    x509NamePrintEx: bind(library, "X509_NAME_print_ex", integer, [
      pointer,
      pointer,
      integer,
      u64Type,
    ]),
    x509Get0NotBefore: bind(library, "X509_get0_notBefore", pointer, [pointer]),
    x509Get0NotAfter: bind(library, "X509_get0_notAfter", pointer, [pointer]),
    asn1TimePrint: bind(library, "ASN1_TIME_print", integer, [
      pointer,
      pointer,
    ]),
    x509CheckCa: bind(library, "X509_check_ca", integer, [pointer]),
    x509CheckHost: bind(library, "X509_check_host", integer, [
      pointer,
      pointer,
      usizeType,
      major,
      pointer,
    ]),
    x509CheckEmail: bind(library, "X509_check_email", integer, [
      pointer,
      pointer,
      usizeType,
      major,
    ]),
    x509CheckIpAsc: bind(library, "X509_check_ip_asc", integer, [
      pointer,
      pointer,
      major,
    ]),
    x509CheckIssued: bind(library, "X509_check_issued", integer, [
      pointer,
      pointer,
    ]),
    x509CheckPrivateKey: bind(library, "X509_check_private_key", integer, [
      pointer,
      pointer,
    ]),
    x509Verify: bind(library, "X509_verify", integer, [pointer, pointer]),
    x509GetExtByNid: bind(library, "X509_get_ext_by_NID", integer, [
      pointer,
      integer,
      integer,
    ]),
    x509GetExt: bind(library, "X509_get_ext", pointer, [pointer, integer]),
    x509v3ExtPrint: bind(library, "X509V3_EXT_print", integer, [
      pointer,
      pointer,
      u64Type,
      integer,
    ]),
    x509GetExtD2i: bind(library, "X509_get_ext_d2i", pointer, [
      pointer,
      integer,
      pointer,
      pointer,
    ]),
    skNum: bind(library, "OPENSSL_sk_num", integer, [pointer]),
    skValue: bind(library, "OPENSSL_sk_value", pointer, [pointer, integer]),
    extendedKeyUsageFree: bind(library, "EXTENDED_KEY_USAGE_free", voidType, [
      pointer,
    ]),
    netscapeSpkiB64Decode: bind(library, "NETSCAPE_SPKI_b64_decode", pointer, [
      pointer,
      integer,
    ]),
    netscapeSpkiFree: bind(library, "NETSCAPE_SPKI_free", voidType, [pointer]),
    netscapeSpkiVerify: bind(library, "NETSCAPE_SPKI_verify", integer, [
      pointer,
      pointer,
    ]),
    netscapeSpkiGetPubkey: bind(library, "NETSCAPE_SPKI_get_pubkey", pointer, [
      pointer,
    ]),
    i2dNetscapeSpki: bind(library, "i2d_NETSCAPE_SPKI", integer, [
      pointer,
      pointer,
    ]),
  };
  selectedP3 = ext;
  selectedP3Handle = library;
  return ext;
}

export function disposeDh(ffi: OpenSSL, address: number): void {
  disposeAddress(systemOpenSSLP3(ffi).dhFree, address);
}

export function systemOpenSSL(): OpenSSL {
  const loaded = selected;
  if (loaded !== undefined) return loaded;
  const mac = TARGET_AAPCS64 === 0;
  const candidates: string[] = [];
  const override = environment("TINT_OPENSSL_LIBRARY");
  if (override !== undefined) candidates.push(override);
  else if (mac) {
    const brewPrefix = environment("HOMEBREW_PREFIX");
    if (
      brewPrefix !== undefined &&
      brewPrefix !== "/opt/homebrew" &&
      brewPrefix !== "/usr/local"
    )
      candidates.push(brewPrefix + "/opt/openssl@3/lib/libcrypto.3.dylib");
    candidates.push("/opt/homebrew/opt/openssl@3/lib/libcrypto.3.dylib");
    candidates.push("/usr/local/opt/openssl@3/lib/libcrypto.3.dylib");
    candidates.push("/opt/local/libexec/openssl3/lib/libcrypto.3.dylib");
  } else candidates.push("libcrypto.so.3");
  let failures = "";
  for (const path of candidates) {
    if (path === undefined) throw "OpenSSL candidate invariant";
    try {
      const backend = loadLibrary(path);
      selected = backend;
      return backend;
    } catch (error) {
      failures +=
        " " +
        path +
        ": " +
        (error instanceof Error ? error.message : "loader failed");
    }
  }
  const guidance = mac
    ? "Install Homebrew openssl@3 or set TINT_OPENSSL_LIBRARY."
    : "Install the distribution package providing libcrypto.so.3.";
  throw codedError(
    "node:crypto requires OpenSSL 3. " + guidance + failures,
    "ERR_NO_CRYPTO",
  );
}

export function disposeAddress(fn: ForeignFunction, address: number): void {
  setNumber(fn, 0, address);
  invoke(fn);
}

export function fetchDigest(ffi: OpenSSL, algorithm: string): number {
  invoke(ffi.clearErrors);
  setNumber(ffi.digestFetch, 0, ffi.libraryContext);
  setBytes(ffi.digestFetch, 1, encodeUTF8(algorithm + String.fromCharCode(0)));
  setBytes(ffi.digestFetch, 2, encodeUTF8("provider=default\0"));
  invoke(ffi.digestFetch);
  const digest = resultNumber(ffi.digestFetch);
  setNumber(ffi.digestFetch, 1, 0);
  setNumber(ffi.digestFetch, 2, 0);
  if (digest === 0) invoke(ffi.clearErrors);
  return digest;
}

export function findDigestAlias(
  ffi: OpenSSL,
  digests: readonly number[],
  name: Uint8Array,
): number {
  if (digests.length === 0) return 0;
  let match = 0;
  setBytes(ffi.digestIsA, 1, name);
  try {
    for (const digest of digests) {
      if (digest === undefined) throw "digest cache invariant";
      setNumber(ffi.digestIsA, 0, digest);
      invoke(ffi.digestIsA);
      if (resultNumber(ffi.digestIsA) === 1) {
        match = digest;
        break;
      }
    }
  } finally {
    setNumber(ffi.digestIsA, 1, 0);
  }
  return match;
}

export function registeredDigestName(
  ffi: OpenSSL,
  digest: number,
): string | undefined {
  setNumber(ffi.digestName, 0, digest);
  invoke(ffi.digestName);
  const address = resultNumber(ffi.digestName);
  return address === 0 ? undefined : cStringAt(address);
}

export function signFinal(
  ffi: OpenSSL,
  ctx: number,
  out: Uint8Array,
  outLen: Uint8Array,
  pkey: number,
): number {
  setNumber(ffi.signFinal, 0, ctx);
  setBytes(ffi.signFinal, 1, out);
  setBytes(ffi.signFinal, 2, outLen);
  setNumber(ffi.signFinal, 3, pkey);
  try {
    invoke(ffi.signFinal);
    return resultNumber(ffi.signFinal);
  } finally {
    setNumber(ffi.signFinal, 1, 0);
    setNumber(ffi.signFinal, 2, 0);
  }
}

const emptyVerifySignature = new Uint8Array(1);

export function verifyFinal(
  ffi: OpenSSL,
  ctx: number,
  sig: Uint8Array,
  sigLen: number,
  pkey: number,
): number {
  setNumber(ffi.verifyFinal, 0, ctx);
  setBytes(ffi.verifyFinal, 1, sigLen === 0 ? emptyVerifySignature : sig);
  setNumber(ffi.verifyFinal, 2, sigLen);
  setNumber(ffi.verifyFinal, 3, pkey);
  try {
    invoke(ffi.verifyFinal);
    return resultNumber(ffi.verifyFinal);
  } finally {
    setNumber(ffi.verifyFinal, 1, 0);
  }
}

/** Node's OpenSSL bindings pass digest names as C strings and map legacy dss1 to sha1. */
export function digestName(value: string): string {
  const end = value.indexOf(String.fromCharCode(0));
  const trimmed = end === -1 ? value : value.slice(0, end);
  if (
    trimmed.length === 4 &&
    (trimmed.charCodeAt(0) | 32) === 100 &&
    (trimmed.charCodeAt(1) | 32) === 115 &&
    (trimmed.charCodeAt(2) | 32) === 115 &&
    trimmed.charCodeAt(3) === 49
  ) {
    return "sha1";
  }
  return trimmed;
}

const errTextScratch = new Uint8Array(256);
const emptyByteScratch = new Uint8Array(1);
const hmacLenScratch = new Uint8Array(4);

function opensslLibraryPrefix(library: string | undefined): string {
  if (library === undefined) return "";
  switch (library) {
    case "digital envelope routines":
      return "EVP_";
    case "rsa routines":
      return "RSA_";
    case "elliptic curve routines":
      return "EC_";
    case "PEM routines":
      return "PEM_";
    case "x509 certificate routines":
      return "X509_";
    case "asn1 encoding routines":
      return "ASN1_";
    case "BIO routines":
      return "BIO_";
    case "bignum routines":
      return "BN_";
    case "Provider routines":
    case "common libcrypto routines":
      return "";
    default:
      return "";
  }
}

function normalizeOpenSSLReason(reason: string): string {
  let out = "";
  let prevUnderscore = false;
  for (let i = 0; i < reason.length; i++) {
    const code = reason.charCodeAt(i);
    if (code >= 97 && code <= 122) {
      out += String.fromCharCode(code - 32);
      prevUnderscore = false;
    } else if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57)) {
      out += String.fromCharCode(code);
      prevUnderscore = false;
    } else if (!prevUnderscore && out.length > 0) {
      out += "_";
      prevUnderscore = true;
    }
  }
  if (out.endsWith("_")) out = out.slice(0, out.length - 1);
  return out;
}

export function readOpenSSLError(ffi: OpenSSL): OpenSSLErrorInfo | undefined {
  invoke(ffi.errGetError);
  const codeNum = resultNumber(ffi.errGetError);
  if (codeNum === 0) return undefined;
  errTextScratch.fill(0);
  setNumber(ffi.errErrorStringN, 0, codeNum);
  setBytes(ffi.errErrorStringN, 1, errTextScratch);
  setNumber(ffi.errErrorStringN, 2, errTextScratch.length);
  try {
    invoke(ffi.errErrorStringN);
  } finally {
    setNumber(ffi.errErrorStringN, 1, 0);
  }
  let end = 0;
  while (end < errTextScratch.length && errTextScratch[end] !== 0) end++;
  const message =
    decodeUTF8(
      createUTF8Decoder(false, true),
      errTextScratch.subarray(0, end),
    ) ?? "OpenSSL error";
  setNumber(ffi.errLibErrorString, 0, codeNum);
  invoke(ffi.errLibErrorString);
  const libPtr = resultNumber(ffi.errLibErrorString);
  const library = libPtr === 0 ? undefined : cStringAt(libPtr);
  setNumber(ffi.errReasonErrorString, 0, codeNum);
  invoke(ffi.errReasonErrorString);
  const reasonPtr = resultNumber(ffi.errReasonErrorString);
  const reason = reasonPtr === 0 ? undefined : cStringAt(reasonPtr);
  invoke(ffi.clearErrors);
  const code =
    reason === undefined
      ? "ERR_OSSL_UNSUPPORTED"
      : "ERR_OSSL_" +
        opensslLibraryPrefix(library) +
        normalizeOpenSSLReason(reason);
  return { message, code, library, reason };
}

export function digestSize(ffi: OpenSSL, md: number): number {
  setNumber(ffi.digestSize, 0, md);
  invoke(ffi.digestSize);
  return resultNumber(ffi.digestSize);
}

export function copyDigestContext(
  ffi: OpenSSL,
  dest: number,
  source: number,
): number {
  setNumber(ffi.mdCtxCopyEx, 0, dest);
  setNumber(ffi.mdCtxCopyEx, 1, source);
  invoke(ffi.mdCtxCopyEx);
  return resultNumber(ffi.mdCtxCopyEx);
}

export function finishDigestXOF(
  ffi: OpenSSL,
  ctx: number,
  out: Uint8Array,
  length: number,
): number {
  setNumber(ffi.digestFinalXOF, 0, ctx);
  setBytes(ffi.digestFinalXOF, 1, length === 0 ? emptyByteScratch : out);
  setNumber(ffi.digestFinalXOF, 2, length);
  try {
    invoke(ffi.digestFinalXOF);
    return resultNumber(ffi.digestFinalXOF);
  } finally {
    setNumber(ffi.digestFinalXOF, 1, 0);
  }
}

export function timingSafeCompare(
  ffi: OpenSSL,
  a: Uint8Array,
  b: Uint8Array,
  length: number,
): number {
  if (length === 0) return 0;
  setBytes(ffi.cryptoMemcmp, 0, a);
  setBytes(ffi.cryptoMemcmp, 1, b);
  setNumber(ffi.cryptoMemcmp, 2, length);
  try {
    invoke(ffi.cryptoMemcmp);
    return resultNumber(ffi.cryptoMemcmp);
  } finally {
    setNumber(ffi.cryptoMemcmp, 0, 0);
    setNumber(ffi.cryptoMemcmp, 1, 0);
  }
}

export function deriveScryptBytes(
  ffi: OpenSSL,
  pass: Uint8Array,
  passLen: number,
  salt: Uint8Array,
  saltLen: number,
  N: number,
  r: number,
  p: number,
  maxmem: number,
  out: Uint8Array,
  keyLen: number,
): number {
  setNumber(ffi.setThreadContext, 0, ffi.libraryContext);
  invoke(ffi.setThreadContext);
  const previous = resultNumber(ffi.setThreadContext);
  try {
    setBytes(ffi.pbeScrypt, 0, passLen === 0 ? emptyByteScratch : pass);
    setNumber(ffi.pbeScrypt, 1, passLen);
    setBytes(ffi.pbeScrypt, 2, saltLen === 0 ? emptyByteScratch : salt);
    setNumber(ffi.pbeScrypt, 3, saltLen);
    setNumber(ffi.pbeScrypt, 4, N);
    setNumber(ffi.pbeScrypt, 5, r);
    setNumber(ffi.pbeScrypt, 6, p);
    setNumber(ffi.pbeScrypt, 7, maxmem);
    setBytes(ffi.pbeScrypt, 8, keyLen === 0 ? emptyByteScratch : out);
    setNumber(ffi.pbeScrypt, 9, keyLen);
    invoke(ffi.pbeScrypt);
    return resultNumber(ffi.pbeScrypt);
  } finally {
    setNumber(ffi.pbeScrypt, 0, 0);
    setNumber(ffi.pbeScrypt, 2, 0);
    setNumber(ffi.pbeScrypt, 8, 0);
    setNumber(ffi.setThreadContext, 0, previous);
    invoke(ffi.setThreadContext);
  }
}

function hmacInto(
  ffi: OpenSSL,
  digest: number,
  key: Uint8Array,
  keyLen: number,
  data: Uint8Array,
  dataLen: number,
  out: Uint8Array,
): boolean {
  setNumber(ffi.hmacOneShot, 0, digest);
  setBytes(ffi.hmacOneShot, 1, keyLen === 0 ? emptyByteScratch : key);
  setNumber(ffi.hmacOneShot, 2, keyLen);
  setBytes(ffi.hmacOneShot, 3, dataLen === 0 ? emptyByteScratch : data);
  setNumber(ffi.hmacOneShot, 4, dataLen);
  setBytes(ffi.hmacOneShot, 5, out);
  setBytes(ffi.hmacOneShot, 6, hmacLenScratch);
  try {
    invoke(ffi.hmacOneShot);
    return resultNumber(ffi.hmacOneShot) !== 0;
  } finally {
    setNumber(ffi.hmacOneShot, 1, 0);
    setNumber(ffi.hmacOneShot, 3, 0);
    setNumber(ffi.hmacOneShot, 5, 0);
    setNumber(ffi.hmacOneShot, 6, 0);
  }
}

/** RFC 5869 HKDF (Extract + Expand) over OpenSSL's one-shot HMAC. */
export function deriveHkdfBytes(
  ffi: OpenSSL,
  digest: number,
  ikm: Uint8Array,
  ikmLen: number,
  salt: Uint8Array,
  saltLen: number,
  info: Uint8Array,
  infoLen: number,
  out: Uint8Array,
  keyLen: number,
): boolean {
  const hashLen = digestSize(ffi, digest);
  if (hashLen <= 0 || keyLen > hashLen * 255) return false;
  if (keyLen === 0) return true;
  const prk = new Uint8Array(hashLen);
  const extractKey = saltLen === 0 ? new Uint8Array(hashLen) : salt;
  const extractKeyLen = saltLen === 0 ? hashLen : saltLen;
  if (!hmacInto(ffi, digest, extractKey, extractKeyLen, ikm, ikmLen, prk)) {
    prk.fill(0);
    return false;
  }
  const block = new Uint8Array(hashLen);
  const input = new Uint8Array(hashLen + infoLen + 1);
  let written = 0;
  let counter = 1;
  try {
    while (written < keyLen) {
      let inputLen = 0;
      if (counter > 1) {
        input.set(block, 0);
        inputLen = hashLen;
      }
      if (infoLen > 0) {
        input.set(
          infoLen === info.length ? info : info.subarray(0, infoLen),
          inputLen,
        );
        inputLen += infoLen;
      }
      input[inputLen] = counter;
      inputLen += 1;
      if (!hmacInto(ffi, digest, prk, hashLen, input, inputLen, block))
        return false;
      const take = Math.min(hashLen, keyLen - written);
      out.set(block.subarray(0, take), written);
      written += take;
      counter++;
    }
    return true;
  } finally {
    prk.fill(0);
    block.fill(0);
    input.fill(0);
  }
}

export function resetBio(ffi: OpenSSL, bio: number): void {
  setNumber(ffi.bioCtrl, 0, bio);
  setNumber(ffi.bioCtrl, 1, 1); // BIO_CTRL_RESET
  setNumber(ffi.bioCtrl, 2, 0);
  setNumber(ffi.bioCtrl, 3, 0);
  invoke(ffi.bioCtrl);
}

export function readPublicKeyFallback(ffi: OpenSSL, bio: number): number {
  // Try PKCS#1 RSA PUBLIC KEY
  resetBio(ffi, bio);
  invoke(ffi.clearErrors);
  setNumber(ffi.pemReadBioRSAPublicKey, 0, bio);
  setNumber(ffi.pemReadBioRSAPublicKey, 1, 0);
  setNumber(ffi.pemReadBioRSAPublicKey, 2, 0);
  setNumber(ffi.pemReadBioRSAPublicKey, 3, 0);
  invoke(ffi.pemReadBioRSAPublicKey);
  const rsa = resultNumber(ffi.pemReadBioRSAPublicKey);
  if (rsa !== 0) {
    invoke(ffi.pkeyNew);
    const pkey = resultNumber(ffi.pkeyNew);
    if (pkey !== 0) {
      setNumber(ffi.pkeySet1RSA, 0, pkey);
      setNumber(ffi.pkeySet1RSA, 1, rsa);
      invoke(ffi.pkeySet1RSA);
      const ok = resultNumber(ffi.pkeySet1RSA);
      disposeAddress(ffi.rsaFree, rsa);
      if (ok === 1) return pkey;
    } else {
      disposeAddress(ffi.rsaFree, rsa);
    }
  }
  // Try X.509 CERTIFICATE
  resetBio(ffi, bio);
  invoke(ffi.clearErrors);
  setNumber(ffi.pemReadBioX509, 0, bio);
  setNumber(ffi.pemReadBioX509, 1, 0);
  setNumber(ffi.pemReadBioX509, 2, 0);
  setNumber(ffi.pemReadBioX509, 3, 0);
  invoke(ffi.pemReadBioX509);
  const cert = resultNumber(ffi.pemReadBioX509);
  if (cert !== 0) {
    setNumber(ffi.x509GetPubkey, 0, cert);
    invoke(ffi.x509GetPubkey);
    const pubkey = resultNumber(ffi.x509GetPubkey);
    disposeAddress(ffi.x509Free, cert);
    if (pubkey !== 0) return pubkey;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// OpenSSL 3 EVP key, signing, encryption, and ECDH helpers
// ---------------------------------------------------------------------------

export const EVP_PKEY_RSA = 6;
export const EVP_PKEY_RSA_PSS = 912;
export const EVP_PKEY_DSA = 116;
export const EVP_PKEY_EC = 408;
export const EVP_PKEY_ED25519 = 1087;
export const EVP_PKEY_ED448 = 1088;
export const EVP_PKEY_X25519 = 1034;
export const EVP_PKEY_X448 = 1035;
export const EVP_PKEY_DH = 28;

const emptyCStr = new Uint8Array([0]);

function readPtr64(buf: Uint8Array, offset: number = 0): number {
  const lo =
    (buf[offset] ?? 0) +
    (buf[offset + 1] ?? 0) * 256 +
    (buf[offset + 2] ?? 0) * 65536 +
    (buf[offset + 3] ?? 0) * 16777216;
  const hi =
    (buf[offset + 4] ?? 0) +
    (buf[offset + 5] ?? 0) * 256 +
    (buf[offset + 6] ?? 0) * 65536 +
    (buf[offset + 7] ?? 0) * 16777216;
  return lo + hi * 4294967296;
}

function writeUsize64(
  buf: Uint8Array,
  value: number,
  offset: number = 0,
): void {
  const lo = value >>> 0;
  const hi = Math.floor(value / 4294967296) >>> 0;
  buf[offset] = lo & 255;
  buf[offset + 1] = (lo >>> 8) & 255;
  buf[offset + 2] = (lo >>> 16) & 255;
  buf[offset + 3] = (lo >>> 24) & 255;
  buf[offset + 4] = hi & 255;
  buf[offset + 5] = (hi >>> 8) & 255;
  buf[offset + 6] = (hi >>> 16) & 255;
  buf[offset + 7] = (hi >>> 24) & 255;
}

function readI32(buf: Uint8Array, offset: number = 0): number {
  const u =
    (buf[offset] ?? 0) |
    ((buf[offset + 1] ?? 0) << 8) |
    ((buf[offset + 2] ?? 0) << 16) |
    ((buf[offset + 3] ?? 0) << 24);
  return u | 0;
}

function cstr(value: string): Uint8Array {
  return encodeUTF8(value + "\0");
}

function passphraseCStr(passphrase: Uint8Array | undefined): Uint8Array {
  if (passphrase === undefined || passphrase.length === 0) return emptyCStr;
  const out = new Uint8Array(passphrase.length + 1);
  out.set(passphrase, 0);
  out[passphrase.length] = 0;
  return out;
}

function enterDefaultLibCtx(ffi: OpenSSL): number {
  setNumber(ffi.setThreadContext, 0, ffi.libraryContext);
  invoke(ffi.setThreadContext);
  return resultNumber(ffi.setThreadContext);
}

function leaveDefaultLibCtx(ffi: OpenSSL, previous: number): void {
  setNumber(ffi.setThreadContext, 0, previous);
  invoke(ffi.setThreadContext);
}

export function createMemBio(ffi: OpenSSL): number {
  invoke(ffi.bioSMem);
  const method = resultNumber(ffi.bioSMem);
  if (method === 0) return 0;
  setNumber(ffi.bioNew, 0, method);
  invoke(ffi.bioNew);
  return resultNumber(ffi.bioNew);
}

export function createReadBio(ffi: OpenSSL, data: Uint8Array): number {
  const bio = createMemBio(ffi);
  if (bio === 0) return 0;
  if (data.length > 0) {
    setNumber(ffi.bioWrite, 0, bio);
    setBytes(ffi.bioWrite, 1, data);
    setNumber(ffi.bioWrite, 2, data.length);
    try {
      invoke(ffi.bioWrite);
      if (resultNumber(ffi.bioWrite) <= 0) {
        freeBio(ffi, bio);
        return 0;
      }
    } finally {
      setNumber(ffi.bioWrite, 1, 0);
    }
  }
  return bio;
}

export function freeBio(ffi: OpenSSL, bio: number): void {
  if (bio === 0) return;
  setNumber(ffi.bioFree, 0, bio);
  invoke(ffi.bioFree);
}

export function readBioBytes(ffi: OpenSSL, bio: number): Uint8Array {
  const ptrOut = new Uint8Array(8);
  setNumber(ffi.bioCtrl, 0, bio);
  setNumber(ffi.bioCtrl, 1, 3); // BIO_CTRL_INFO (BIO_get_mem_data)
  setNumber(ffi.bioCtrl, 2, 0);
  setBytes(ffi.bioCtrl, 3, ptrOut);
  try {
    invoke(ffi.bioCtrl);
    const len = resultNumber(ffi.bioCtrl);
    if (len <= 0) return new Uint8Array(0);
    const dataPtr = readPtr64(ptrOut, 0);
    if (dataPtr === 0) return new Uint8Array(0);
    const view = bytesAt(dataPtr, len);
    const copy = new Uint8Array(len);
    copy.set(view);
    return copy;
  } finally {
    setNumber(ffi.bioCtrl, 3, 0);
  }
}

export function normalizeCurveName(curve: string): string {
  switch (curve) {
    case "P-256":
      return "prime256v1";
    case "P-384":
      return "secp384r1";
    case "P-521":
      return "secp521r1";
    default:
      return curve;
  }
}

export function curveToJwkCrv(opensslName: string): string {
  switch (opensslName) {
    case "prime256v1":
    case "P-256":
      return "P-256";
    case "secp384r1":
    case "P-384":
      return "P-384";
    case "secp521r1":
    case "P-521":
      return "P-521";
    case "secp256k1":
      return "secp256k1";
    default:
      return opensslName;
  }
}

export function ecCurveCoordSize(opensslName: string): number {
  switch (opensslName) {
    case "prime256v1":
    case "P-256":
    case "secp256k1":
      return 32;
    case "secp384r1":
    case "P-384":
      return 48;
    case "secp521r1":
    case "P-521":
      return 66;
    default:
      return 0;
  }
}

export function loadPrivateKeyPem(
  ffi: OpenSSL,
  data: Uint8Array,
  passphrase?: Uint8Array,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const bio = createReadBio(ffi, data);
    if (bio === 0) return 0;
    const pass = passphraseCStr(passphrase);
    try {
      invoke(ffi.clearErrors);
      setNumber(ffi.pemReadBioPrivateKey, 0, bio);
      setNumber(ffi.pemReadBioPrivateKey, 1, 0);
      setNumber(ffi.pemReadBioPrivateKey, 2, 0);
      setBytes(ffi.pemReadBioPrivateKey, 3, pass);
      try {
        invoke(ffi.pemReadBioPrivateKey);
        return resultNumber(ffi.pemReadBioPrivateKey);
      } finally {
        setNumber(ffi.pemReadBioPrivateKey, 3, 0);
      }
    } finally {
      pass.fill(0);
      freeBio(ffi, bio);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function loadPublicKeyPem(
  ffi: OpenSSL,
  data: Uint8Array,
  passphrase?: Uint8Array,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const pass = passphraseCStr(passphrase);
    try {
      // 1. Try SPKI PUBLIC KEY
      let bio = createReadBio(ffi, data);
      if (bio !== 0) {
        try {
          invoke(ffi.clearErrors);
          setNumber(ffi.pemReadBioPubkey, 0, bio);
          setNumber(ffi.pemReadBioPubkey, 1, 0);
          setNumber(ffi.pemReadBioPubkey, 2, 0);
          setBytes(ffi.pemReadBioPubkey, 3, pass);
          try {
            invoke(ffi.pemReadBioPubkey);
            const pub = resultNumber(ffi.pemReadBioPubkey);
            if (pub !== 0) return pub;
          } finally {
            setNumber(ffi.pemReadBioPubkey, 3, 0);
          }
        } finally {
          freeBio(ffi, bio);
        }
      }
      // 2. Try private key PEM (derives public key)
      bio = createReadBio(ffi, data);
      if (bio !== 0) {
        try {
          invoke(ffi.clearErrors);
          setNumber(ffi.pemReadBioPrivateKey, 0, bio);
          setNumber(ffi.pemReadBioPrivateKey, 1, 0);
          setNumber(ffi.pemReadBioPrivateKey, 2, 0);
          setBytes(ffi.pemReadBioPrivateKey, 3, pass);
          try {
            invoke(ffi.pemReadBioPrivateKey);
            const priv = resultNumber(ffi.pemReadBioPrivateKey);
            if (priv !== 0) {
              const derived = derivePublicPkey(ffi, priv);
              disposeAddress(ffi.pkeyFree, priv);
              if (derived !== 0) return derived;
            }
          } finally {
            setNumber(ffi.pemReadBioPrivateKey, 3, 0);
          }
        } finally {
          freeBio(ffi, bio);
        }
      }
      // 3. Try PKCS#1 RSA PUBLIC KEY
      bio = createReadBio(ffi, data);
      if (bio !== 0) {
        try {
          invoke(ffi.clearErrors);
          setNumber(ffi.pemReadBioRSAPublicKey, 0, bio);
          setNumber(ffi.pemReadBioRSAPublicKey, 1, 0);
          setNumber(ffi.pemReadBioRSAPublicKey, 2, 0);
          setNumber(ffi.pemReadBioRSAPublicKey, 3, 0);
          invoke(ffi.pemReadBioRSAPublicKey);
          const rsa = resultNumber(ffi.pemReadBioRSAPublicKey);
          if (rsa !== 0) {
            invoke(ffi.pkeyNew);
            const pkey = resultNumber(ffi.pkeyNew);
            if (pkey !== 0) {
              setNumber(ffi.pkeySet1RSA, 0, pkey);
              setNumber(ffi.pkeySet1RSA, 1, rsa);
              invoke(ffi.pkeySet1RSA);
              const ok = resultNumber(ffi.pkeySet1RSA);
              disposeAddress(ffi.rsaFree, rsa);
              if (ok === 1) return pkey;
              disposeAddress(ffi.pkeyFree, pkey);
            } else {
              disposeAddress(ffi.rsaFree, rsa);
            }
          }
        } finally {
          freeBio(ffi, bio);
        }
      }
      // 4. Try X.509 CERTIFICATE
      bio = createReadBio(ffi, data);
      if (bio !== 0) {
        try {
          invoke(ffi.clearErrors);
          setNumber(ffi.pemReadBioX509, 0, bio);
          setNumber(ffi.pemReadBioX509, 1, 0);
          setNumber(ffi.pemReadBioX509, 2, 0);
          setNumber(ffi.pemReadBioX509, 3, 0);
          invoke(ffi.pemReadBioX509);
          const cert = resultNumber(ffi.pemReadBioX509);
          if (cert !== 0) {
            setNumber(ffi.x509GetPubkey, 0, cert);
            invoke(ffi.x509GetPubkey);
            const pubkey = resultNumber(ffi.x509GetPubkey);
            disposeAddress(ffi.x509Free, cert);
            if (pubkey !== 0) return pubkey;
          }
        } finally {
          freeBio(ffi, bio);
        }
      }
      return 0;
    } finally {
      pass.fill(0);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function loadPrivateKeyDer(
  ffi: OpenSSL,
  data: Uint8Array,
  keyType: string,
  passphrase?: Uint8Array,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const pass = passphraseCStr(passphrase);
    try {
      if (keyType === "pkcs8" && passphrase !== undefined) {
        const encBio = createReadBio(ffi, data);
        if (encBio !== 0) {
          try {
            invoke(ffi.clearErrors);
            setNumber(ffi.d2iPkcs8PrivateKeyBio, 0, encBio);
            setNumber(ffi.d2iPkcs8PrivateKeyBio, 1, 0);
            setNumber(ffi.d2iPkcs8PrivateKeyBio, 2, 0);
            setBytes(ffi.d2iPkcs8PrivateKeyBio, 3, pass);
            try {
              invoke(ffi.d2iPkcs8PrivateKeyBio);
              const enc = resultNumber(ffi.d2iPkcs8PrivateKeyBio);
              if (enc !== 0) return enc;
            } finally {
              setNumber(ffi.d2iPkcs8PrivateKeyBio, 3, 0);
            }
          } finally {
            freeBio(ffi, encBio);
          }
        }
      }
      const bio = createReadBio(ffi, data);
      if (bio === 0) return 0;
      try {
        invoke(ffi.clearErrors);
        setNumber(ffi.d2iPrivateKeyBio, 0, bio);
        setNumber(ffi.d2iPrivateKeyBio, 1, 0);
        invoke(ffi.d2iPrivateKeyBio);
        const pkey = resultNumber(ffi.d2iPrivateKeyBio);
        if (pkey === 0) return 0;
        if (keyType === "pkcs8") return pkey;
        const baseId = pkeyBaseId(ffi, pkey);
        if (keyType === "pkcs1" && baseId !== EVP_PKEY_RSA) {
          disposeAddress(ffi.pkeyFree, pkey);
          return 0;
        }
        if (keyType === "sec1" && baseId !== EVP_PKEY_EC) {
          disposeAddress(ffi.pkeyFree, pkey);
          return 0;
        }
        return pkey;
      } finally {
        freeBio(ffi, bio);
      }
    } finally {
      pass.fill(0);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function loadPublicKeyDer(
  ffi: OpenSSL,
  data: Uint8Array,
  keyType: string,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const bio = createReadBio(ffi, data);
    if (bio === 0) return 0;
    try {
      invoke(ffi.clearErrors);
      if (keyType === "pkcs1") {
        setNumber(ffi.d2iRSAPublicKeyBio, 0, bio);
        setNumber(ffi.d2iRSAPublicKeyBio, 1, 0);
        invoke(ffi.d2iRSAPublicKeyBio);
        const rsa = resultNumber(ffi.d2iRSAPublicKeyBio);
        if (rsa === 0) return 0;
        invoke(ffi.pkeyNew);
        const pkey = resultNumber(ffi.pkeyNew);
        if (pkey === 0) {
          disposeAddress(ffi.rsaFree, rsa);
          return 0;
        }
        setNumber(ffi.pkeySet1RSA, 0, pkey);
        setNumber(ffi.pkeySet1RSA, 1, rsa);
        invoke(ffi.pkeySet1RSA);
        const ok = resultNumber(ffi.pkeySet1RSA);
        disposeAddress(ffi.rsaFree, rsa);
        if (ok !== 1) {
          disposeAddress(ffi.pkeyFree, pkey);
          return 0;
        }
        return pkey;
      }
      setNumber(ffi.d2iPubkeyBio, 0, bio);
      setNumber(ffi.d2iPubkeyBio, 1, 0);
      invoke(ffi.d2iPubkeyBio);
      return resultNumber(ffi.d2iPubkeyBio);
    } finally {
      freeBio(ffi, bio);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function derivePublicPkey(ffi: OpenSSL, privKey: number): number {
  const der = exportPublicKeyDer(ffi, privKey, "spki");
  if (der === undefined) return 0;
  return loadPublicKeyDer(ffi, der, "spki");
}

export function exportPublicKeyPem(
  ffi: OpenSSL,
  pkey: number,
  keyType: string,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const bio = createMemBio(ffi);
    if (bio === 0) return undefined;
    try {
      invoke(ffi.clearErrors);
      if (keyType === "pkcs1") {
        setNumber(ffi.pkeyGet1RSA, 0, pkey);
        invoke(ffi.pkeyGet1RSA);
        const rsa = resultNumber(ffi.pkeyGet1RSA);
        if (rsa === 0) return undefined;
        try {
          setNumber(ffi.pemWriteBioRSAPublicKey, 0, bio);
          setNumber(ffi.pemWriteBioRSAPublicKey, 1, rsa);
          invoke(ffi.pemWriteBioRSAPublicKey);
          if (resultNumber(ffi.pemWriteBioRSAPublicKey) !== 1) return undefined;
        } finally {
          disposeAddress(ffi.rsaFree, rsa);
        }
      } else {
        setNumber(ffi.pemWriteBioPubkey, 0, bio);
        setNumber(ffi.pemWriteBioPubkey, 1, pkey);
        invoke(ffi.pemWriteBioPubkey);
        if (resultNumber(ffi.pemWriteBioPubkey) !== 1) return undefined;
      }
      return readBioBytes(ffi, bio);
    } finally {
      freeBio(ffi, bio);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function exportPublicKeyDer(
  ffi: OpenSSL,
  pkey: number,
  keyType: string,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const bio = createMemBio(ffi);
    if (bio === 0) return undefined;
    try {
      invoke(ffi.clearErrors);
      if (keyType === "pkcs1") {
        setNumber(ffi.pkeyGet1RSA, 0, pkey);
        invoke(ffi.pkeyGet1RSA);
        const rsa = resultNumber(ffi.pkeyGet1RSA);
        if (rsa === 0) return undefined;
        try {
          setNumber(ffi.i2dRSAPublicKeyBio, 0, bio);
          setNumber(ffi.i2dRSAPublicKeyBio, 1, rsa);
          invoke(ffi.i2dRSAPublicKeyBio);
          if (resultNumber(ffi.i2dRSAPublicKeyBio) !== 1) return undefined;
        } finally {
          disposeAddress(ffi.rsaFree, rsa);
        }
      } else {
        setNumber(ffi.i2dPubkeyBio, 0, bio);
        setNumber(ffi.i2dPubkeyBio, 1, pkey);
        invoke(ffi.i2dPubkeyBio);
        if (resultNumber(ffi.i2dPubkeyBio) !== 1) return undefined;
      }
      return readBioBytes(ffi, bio);
    } finally {
      freeBio(ffi, bio);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

function resolveOpenSSLCipher(ffi: OpenSSL, cipherName: string): number {
  const nameBytes = cstr(cipherName);
  setBytes(ffi.evpGetCipherByName, 0, nameBytes);
  try {
    invoke(ffi.evpGetCipherByName);
    return resultNumber(ffi.evpGetCipherByName);
  } finally {
    setNumber(ffi.evpGetCipherByName, 0, 0);
  }
}

export function exportPrivateKeyPem(
  ffi: OpenSSL,
  pkey: number,
  keyType: string,
  cipherName?: string,
  passphrase?: Uint8Array,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const bio = createMemBio(ffi);
    if (bio === 0) return undefined;
    let cipher = 0;
    if (cipherName !== undefined) {
      cipher = resolveOpenSSLCipher(ffi, cipherName);
      if (cipher === 0) {
        freeBio(ffi, bio);
        return undefined;
      }
    }
    const passBuf =
      passphrase !== undefined && passphrase.length > 0
        ? passphrase
        : emptyCStr;
    const passLen = passphrase !== undefined ? passphrase.length : 0;
    try {
      invoke(ffi.clearErrors);
      const fn =
        keyType === "pkcs1" || keyType === "sec1"
          ? ffi.pemWriteBioPrivateKeyTraditional
          : ffi.pemWriteBioPkcs8PrivateKey;
      setNumber(fn, 0, bio);
      setNumber(fn, 1, pkey);
      setNumber(fn, 2, cipher);
      if (cipher !== 0) {
        setBytes(fn, 3, passBuf);
        setNumber(fn, 4, passLen);
      } else {
        setNumber(fn, 3, 0);
        setNumber(fn, 4, 0);
      }
      setNumber(fn, 5, 0);
      setNumber(fn, 6, 0);
      try {
        invoke(fn);
        if (resultNumber(fn) !== 1) return undefined;
      } finally {
        setNumber(fn, 3, 0);
      }
      return readBioBytes(ffi, bio);
    } finally {
      freeBio(ffi, bio);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function exportPrivateKeyDer(
  ffi: OpenSSL,
  pkey: number,
  keyType: string,
  cipherName?: string,
  passphrase?: Uint8Array,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const bio = createMemBio(ffi);
    if (bio === 0) return undefined;
    try {
      invoke(ffi.clearErrors);
      if (keyType === "pkcs1" || keyType === "sec1") {
        setNumber(ffi.i2dPrivateKeyBio, 0, bio);
        setNumber(ffi.i2dPrivateKeyBio, 1, pkey);
        invoke(ffi.i2dPrivateKeyBio);
        if (resultNumber(ffi.i2dPrivateKeyBio) !== 1) return undefined;
        return readBioBytes(ffi, bio);
      }
      let cipher = 0;
      if (cipherName !== undefined) {
        cipher = resolveOpenSSLCipher(ffi, cipherName);
        if (cipher === 0) return undefined;
      }
      const passBuf =
        passphrase !== undefined && passphrase.length > 0
          ? passphrase
          : emptyCStr;
      const passLen = passphrase !== undefined ? passphrase.length : 0;
      setNumber(ffi.i2dPkcs8PrivateKeyBio, 0, bio);
      setNumber(ffi.i2dPkcs8PrivateKeyBio, 1, pkey);
      setNumber(ffi.i2dPkcs8PrivateKeyBio, 2, cipher);
      if (cipher !== 0) {
        setBytes(ffi.i2dPkcs8PrivateKeyBio, 3, passBuf);
        setNumber(ffi.i2dPkcs8PrivateKeyBio, 4, passLen);
      } else {
        setNumber(ffi.i2dPkcs8PrivateKeyBio, 3, 0);
        setNumber(ffi.i2dPkcs8PrivateKeyBio, 4, 0);
      }
      setNumber(ffi.i2dPkcs8PrivateKeyBio, 5, 0);
      setNumber(ffi.i2dPkcs8PrivateKeyBio, 6, 0);
      try {
        invoke(ffi.i2dPkcs8PrivateKeyBio);
        if (resultNumber(ffi.i2dPkcs8PrivateKeyBio) !== 1) return undefined;
      } finally {
        setNumber(ffi.i2dPkcs8PrivateKeyBio, 3, 0);
      }
      return readBioBytes(ffi, bio);
    } finally {
      freeBio(ffi, bio);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function pkeyBaseId(ffi: OpenSSL, pkey: number): number {
  setNumber(ffi.pkeyGetBaseId, 0, pkey);
  invoke(ffi.pkeyGetBaseId);
  return resultNumber(ffi.pkeyGetBaseId);
}

export function pkeyBits(ffi: OpenSSL, pkey: number): number {
  setNumber(ffi.pkeyGetBits, 0, pkey);
  invoke(ffi.pkeyGetBits);
  return resultNumber(ffi.pkeyGetBits);
}

export function pkeySize(ffi: OpenSSL, pkey: number): number {
  setNumber(ffi.pkeyGetSize, 0, pkey);
  invoke(ffi.pkeyGetSize);
  return resultNumber(ffi.pkeyGetSize);
}

export function pkeyEquals(ffi: OpenSSL, a: number, b: number): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ffi.pkeyEq, 0, a);
    setNumber(ffi.pkeyEq, 1, b);
    invoke(ffi.pkeyEq);
    return resultNumber(ffi.pkeyEq);
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function pkeyGetBnBytes(
  ffi: OpenSSL,
  pkey: number,
  paramName: string,
  padLen?: number,
): Uint8Array | undefined {
  const bnOut = new Uint8Array(8);
  const name = cstr(paramName);
  setNumber(ffi.pkeyGetBnParam, 0, pkey);
  setBytes(ffi.pkeyGetBnParam, 1, name);
  setBytes(ffi.pkeyGetBnParam, 2, bnOut);
  try {
    invoke(ffi.pkeyGetBnParam);
    if (resultNumber(ffi.pkeyGetBnParam) !== 1) {
      invoke(ffi.clearErrors);
      return undefined;
    }
  } finally {
    setNumber(ffi.pkeyGetBnParam, 1, 0);
    setNumber(ffi.pkeyGetBnParam, 2, 0);
  }
  const bn = readPtr64(bnOut, 0);
  if (bn === 0) return undefined;
  try {
    setNumber(ffi.bnNumBits, 0, bn);
    invoke(ffi.bnNumBits);
    const bits = resultNumber(ffi.bnNumBits);
    const byteLen =
      padLen !== undefined ? padLen : Math.max(1, (bits + 7) >> 3);
    const out = new Uint8Array(byteLen);
    if (padLen !== undefined) {
      setNumber(ffi.bnBn2binpad, 0, bn);
      setBytes(ffi.bnBn2binpad, 1, out);
      setNumber(ffi.bnBn2binpad, 2, byteLen);
      try {
        invoke(ffi.bnBn2binpad);
        if (resultNumber(ffi.bnBn2binpad) < 0) return undefined;
      } finally {
        setNumber(ffi.bnBn2binpad, 1, 0);
      }
    } else {
      setNumber(ffi.bnBn2bin, 0, bn);
      setBytes(ffi.bnBn2bin, 1, out);
      try {
        invoke(ffi.bnBn2bin);
        const written = resultNumber(ffi.bnBn2bin);
        if (written < 0) return undefined;
        if (written < byteLen) return out.subarray(0, written);
      } finally {
        setNumber(ffi.bnBn2bin, 1, 0);
      }
    }
    return out;
  } finally {
    disposeAddress(ffi.bnFree, bn);
  }
}

export function pkeyGetUtf8Param(
  ffi: OpenSSL,
  pkey: number,
  paramName: string,
): string | undefined {
  const buf = new Uint8Array(128);
  const outSz = new Uint8Array(8);
  const name = cstr(paramName);
  setNumber(ffi.pkeyGetUtf8StringParam, 0, pkey);
  setBytes(ffi.pkeyGetUtf8StringParam, 1, name);
  setBytes(ffi.pkeyGetUtf8StringParam, 2, buf);
  setNumber(ffi.pkeyGetUtf8StringParam, 3, buf.length);
  setBytes(ffi.pkeyGetUtf8StringParam, 4, outSz);
  try {
    invoke(ffi.pkeyGetUtf8StringParam);
    if (resultNumber(ffi.pkeyGetUtf8StringParam) !== 1) {
      invoke(ffi.clearErrors);
      return undefined;
    }
    const len = readPtr64(outSz, 0);
    return decodeUTF8(createUTF8Decoder(false, true), buf.subarray(0, len));
  } finally {
    setNumber(ffi.pkeyGetUtf8StringParam, 1, 0);
    setNumber(ffi.pkeyGetUtf8StringParam, 2, 0);
    setNumber(ffi.pkeyGetUtf8StringParam, 4, 0);
  }
}

export function pkeyGetIntParam(
  ffi: OpenSSL,
  pkey: number,
  paramName: string,
): number | undefined {
  const out = new Uint8Array(4);
  const name = cstr(paramName);
  setNumber(ffi.pkeyGetIntParam, 0, pkey);
  setBytes(ffi.pkeyGetIntParam, 1, name);
  setBytes(ffi.pkeyGetIntParam, 2, out);
  try {
    invoke(ffi.pkeyGetIntParam);
    if (resultNumber(ffi.pkeyGetIntParam) !== 1) {
      invoke(ffi.clearErrors);
      return undefined;
    }
    return readI32(out, 0);
  } finally {
    setNumber(ffi.pkeyGetIntParam, 1, 0);
    setNumber(ffi.pkeyGetIntParam, 2, 0);
  }
}

export function pkeyGetRawPublic(
  ffi: OpenSSL,
  pkey: number,
): Uint8Array | undefined {
  const lenBuf = new Uint8Array(8);
  setNumber(ffi.pkeyGetRawPublicKey, 0, pkey);
  setNumber(ffi.pkeyGetRawPublicKey, 1, 0);
  setBytes(ffi.pkeyGetRawPublicKey, 2, lenBuf);
  try {
    invoke(ffi.pkeyGetRawPublicKey);
    if (resultNumber(ffi.pkeyGetRawPublicKey) !== 1) return undefined;
  } finally {
    setNumber(ffi.pkeyGetRawPublicKey, 2, 0);
  }
  const len = readPtr64(lenBuf, 0);
  const out = new Uint8Array(len);
  writeUsize64(lenBuf, len, 0);
  setNumber(ffi.pkeyGetRawPublicKey, 0, pkey);
  setBytes(ffi.pkeyGetRawPublicKey, 1, out);
  setBytes(ffi.pkeyGetRawPublicKey, 2, lenBuf);
  try {
    invoke(ffi.pkeyGetRawPublicKey);
    if (resultNumber(ffi.pkeyGetRawPublicKey) !== 1) return undefined;
    return out;
  } finally {
    setNumber(ffi.pkeyGetRawPublicKey, 1, 0);
    setNumber(ffi.pkeyGetRawPublicKey, 2, 0);
  }
}

export function pkeyGetRawPrivate(
  ffi: OpenSSL,
  pkey: number,
): Uint8Array | undefined {
  const lenBuf = new Uint8Array(8);
  setNumber(ffi.pkeyGetRawPrivateKey, 0, pkey);
  setNumber(ffi.pkeyGetRawPrivateKey, 1, 0);
  setBytes(ffi.pkeyGetRawPrivateKey, 2, lenBuf);
  try {
    invoke(ffi.pkeyGetRawPrivateKey);
    if (resultNumber(ffi.pkeyGetRawPrivateKey) !== 1) return undefined;
  } finally {
    setNumber(ffi.pkeyGetRawPrivateKey, 2, 0);
  }
  const len = readPtr64(lenBuf, 0);
  const out = new Uint8Array(len);
  writeUsize64(lenBuf, len, 0);
  setNumber(ffi.pkeyGetRawPrivateKey, 0, pkey);
  setBytes(ffi.pkeyGetRawPrivateKey, 1, out);
  setBytes(ffi.pkeyGetRawPrivateKey, 2, lenBuf);
  try {
    invoke(ffi.pkeyGetRawPrivateKey);
    if (resultNumber(ffi.pkeyGetRawPrivateKey) !== 1) return undefined;
    return out;
  } finally {
    setNumber(ffi.pkeyGetRawPrivateKey, 1, 0);
    setNumber(ffi.pkeyGetRawPrivateKey, 2, 0);
  }
}

export function pkeyCtxCtrlStr(
  ffi: OpenSSL,
  ctx: number,
  key: string,
  val: string,
): number {
  const k = cstr(key);
  const v = cstr(val);
  setNumber(ffi.pkeyCtxCtrlStr, 0, ctx);
  setBytes(ffi.pkeyCtxCtrlStr, 1, k);
  setBytes(ffi.pkeyCtxCtrlStr, 2, v);
  try {
    invoke(ffi.pkeyCtxCtrlStr);
    return resultNumber(ffi.pkeyCtxCtrlStr);
  } finally {
    setNumber(ffi.pkeyCtxCtrlStr, 1, 0);
    setNumber(ffi.pkeyCtxCtrlStr, 2, 0);
  }
}

export function generateEvpKeyPair(
  ffi: OpenSSL,
  type: string,
  modulusLength: number,
  publicExponent: number,
  namedCurve: string,
  paramEncoding: string,
  hashAlgorithm: string,
  mgf1HashAlgorithm: string,
  saltLength: number,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    let nid = 0;
    if (type === "rsa") nid = EVP_PKEY_RSA;
    else if (type === "rsa-pss") nid = EVP_PKEY_RSA_PSS;
    else if (type === "ec") nid = EVP_PKEY_EC;
    else if (type === "ed25519") nid = EVP_PKEY_ED25519;
    else if (type === "x25519") nid = EVP_PKEY_X25519;
    else if (type === "ed448") nid = EVP_PKEY_ED448;
    else if (type === "x448") nid = EVP_PKEY_X448;
    else return 0;

    setNumber(ffi.pkeyCtxNewId, 0, nid);
    setNumber(ffi.pkeyCtxNewId, 1, 0);
    invoke(ffi.pkeyCtxNewId);
    const ctx = resultNumber(ffi.pkeyCtxNewId);
    if (ctx === 0) return 0;
    try {
      setNumber(ffi.pkeyKeygenInit, 0, ctx);
      invoke(ffi.pkeyKeygenInit);
      if (resultNumber(ffi.pkeyKeygenInit) <= 0) return 0;

      if (type === "rsa" || type === "rsa-pss") {
        if (
          pkeyCtxCtrlStr(ffi, ctx, "rsa_keygen_bits", String(modulusLength)) <=
          0
        )
          return 0;
        if (
          publicExponent > 0 &&
          pkeyCtxCtrlStr(
            ffi,
            ctx,
            "rsa_keygen_pubexp",
            String(publicExponent),
          ) <= 0
        )
          return 0;
        if (type === "rsa-pss") {
          if (
            hashAlgorithm.length > 0 &&
            pkeyCtxCtrlStr(ffi, ctx, "rsa_pss_keygen_md", hashAlgorithm) <= 0
          )
            return 0;
          if (
            mgf1HashAlgorithm.length > 0 &&
            pkeyCtxCtrlStr(
              ffi,
              ctx,
              "rsa_pss_keygen_mgf1_md",
              mgf1HashAlgorithm,
            ) <= 0
          )
            return 0;
          if (
            saltLength >= 0 &&
            pkeyCtxCtrlStr(
              ffi,
              ctx,
              "rsa_pss_keygen_saltlen",
              String(saltLength),
            ) <= 0
          )
            return 0;
        }
      } else if (type === "ec") {
        const curve = normalizeCurveName(namedCurve);
        if (pkeyCtxCtrlStr(ffi, ctx, "ec_paramgen_curve", curve) <= 0) return 0;
        const enc = paramEncoding === "explicit" ? "explicit" : "named_curve";
        if (pkeyCtxCtrlStr(ffi, ctx, "ec_param_enc", enc) <= 0) return 0;
      }

      const pkeyOut = new Uint8Array(8);
      setNumber(ffi.pkeyKeygen, 0, ctx);
      setBytes(ffi.pkeyKeygen, 1, pkeyOut);
      try {
        invoke(ffi.pkeyKeygen);
        if (resultNumber(ffi.pkeyKeygen) <= 0) return 0;
      } finally {
        setNumber(ffi.pkeyKeygen, 1, 0);
      }
      return readPtr64(pkeyOut, 0);
    } finally {
      disposeAddress(ffi.pkeyCtxFree, ctx);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

function bytesToBn(ffi: OpenSSL, data: Uint8Array): number {
  setBytes(ffi.bnBin2bn, 0, data.length === 0 ? emptyByteScratch : data);
  setNumber(ffi.bnBin2bn, 1, data.length);
  setNumber(ffi.bnBin2bn, 2, 0);
  try {
    invoke(ffi.bnBin2bn);
    return resultNumber(ffi.bnBin2bn);
  } finally {
    setNumber(ffi.bnBin2bn, 0, 0);
  }
}

export function importRsaJwk(
  ffi: OpenSSL,
  isPrivate: boolean,
  n: Uint8Array,
  e: Uint8Array,
  d?: Uint8Array,
  p?: Uint8Array,
  q?: Uint8Array,
  dp?: Uint8Array,
  dq?: Uint8Array,
  qi?: Uint8Array,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    invoke(ffi.rsaNew);
    const rsa = resultNumber(ffi.rsaNew);
    if (rsa === 0) return 0;
    const bnN = bytesToBn(ffi, n);
    const bnE = bytesToBn(ffi, e);
    const bnD = isPrivate && d !== undefined ? bytesToBn(ffi, d) : 0;
    if (bnN === 0 || bnE === 0 || (isPrivate && d !== undefined && bnD === 0)) {
      if (bnN !== 0) disposeAddress(ffi.bnFree, bnN);
      if (bnE !== 0) disposeAddress(ffi.bnFree, bnE);
      if (bnD !== 0) disposeAddress(ffi.bnFree, bnD);
      disposeAddress(ffi.rsaFree, rsa);
      return 0;
    }
    setNumber(ffi.rsaSet0Key, 0, rsa);
    setNumber(ffi.rsaSet0Key, 1, bnN);
    setNumber(ffi.rsaSet0Key, 2, bnE);
    setNumber(ffi.rsaSet0Key, 3, bnD);
    invoke(ffi.rsaSet0Key);
    if (resultNumber(ffi.rsaSet0Key) !== 1) {
      disposeAddress(ffi.bnFree, bnN);
      disposeAddress(ffi.bnFree, bnE);
      if (bnD !== 0) disposeAddress(ffi.bnFree, bnD);
      disposeAddress(ffi.rsaFree, rsa);
      return 0;
    }
    if (isPrivate && p !== undefined && q !== undefined) {
      const bnP = bytesToBn(ffi, p);
      const bnQ = bytesToBn(ffi, q);
      if (bnP === 0 || bnQ === 0) {
        if (bnP !== 0) disposeAddress(ffi.bnFree, bnP);
        if (bnQ !== 0) disposeAddress(ffi.bnFree, bnQ);
        disposeAddress(ffi.rsaFree, rsa);
        return 0;
      }
      setNumber(ffi.rsaSet0Factors, 0, rsa);
      setNumber(ffi.rsaSet0Factors, 1, bnP);
      setNumber(ffi.rsaSet0Factors, 2, bnQ);
      invoke(ffi.rsaSet0Factors);
      if (resultNumber(ffi.rsaSet0Factors) !== 1) {
        disposeAddress(ffi.bnFree, bnP);
        disposeAddress(ffi.bnFree, bnQ);
        disposeAddress(ffi.rsaFree, rsa);
        return 0;
      }
    }
    if (isPrivate && dp !== undefined && dq !== undefined && qi !== undefined) {
      const bnDp = bytesToBn(ffi, dp);
      const bnDq = bytesToBn(ffi, dq);
      const bnQi = bytesToBn(ffi, qi);
      if (bnDp === 0 || bnDq === 0 || bnQi === 0) {
        if (bnDp !== 0) disposeAddress(ffi.bnFree, bnDp);
        if (bnDq !== 0) disposeAddress(ffi.bnFree, bnDq);
        if (bnQi !== 0) disposeAddress(ffi.bnFree, bnQi);
        disposeAddress(ffi.rsaFree, rsa);
        return 0;
      }
      setNumber(ffi.rsaSet0CrtParams, 0, rsa);
      setNumber(ffi.rsaSet0CrtParams, 1, bnDp);
      setNumber(ffi.rsaSet0CrtParams, 2, bnDq);
      setNumber(ffi.rsaSet0CrtParams, 3, bnQi);
      invoke(ffi.rsaSet0CrtParams);
      if (resultNumber(ffi.rsaSet0CrtParams) !== 1) {
        disposeAddress(ffi.bnFree, bnDp);
        disposeAddress(ffi.bnFree, bnDq);
        disposeAddress(ffi.bnFree, bnQi);
        disposeAddress(ffi.rsaFree, rsa);
        return 0;
      }
    }
    invoke(ffi.pkeyNew);
    const pkey = resultNumber(ffi.pkeyNew);
    if (pkey === 0) {
      disposeAddress(ffi.rsaFree, rsa);
      return 0;
    }
    setNumber(ffi.pkeySet1RSA, 0, pkey);
    setNumber(ffi.pkeySet1RSA, 1, rsa);
    invoke(ffi.pkeySet1RSA);
    const ok = resultNumber(ffi.pkeySet1RSA);
    disposeAddress(ffi.rsaFree, rsa);
    if (ok !== 1) {
      disposeAddress(ffi.pkeyFree, pkey);
      return 0;
    }
    return pkey;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function resolveCurveNid(ffi: OpenSSL, curveName: string): number {
  const normalized = normalizeCurveName(curveName);
  const name = cstr(normalized);
  setBytes(ffi.objTxt2nid, 0, name);
  try {
    invoke(ffi.objTxt2nid);
    return resultNumber(ffi.objTxt2nid);
  } finally {
    setNumber(ffi.objTxt2nid, 0, 0);
  }
}

export function importEcJwk(
  ffi: OpenSSL,
  curveName: string,
  x: Uint8Array,
  y: Uint8Array,
  d?: Uint8Array,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    const nid = resolveCurveNid(ffi, curveName);
    if (nid === 0) return 0;
    setNumber(ffi.ecKeyNewByCurveName, 0, nid);
    invoke(ffi.ecKeyNewByCurveName);
    const ecKey = resultNumber(ffi.ecKeyNewByCurveName);
    if (ecKey === 0) return 0;
    try {
      setNumber(ffi.ecKeySetAsn1Flag, 0, ecKey);
      setNumber(ffi.ecKeySetAsn1Flag, 1, 1); // OPENSSL_EC_NAMED_CURVE
      invoke(ffi.ecKeySetAsn1Flag);
      setNumber(ffi.ecKeyGet0Group, 0, ecKey);
      invoke(ffi.ecKeyGet0Group);
      const group = resultNumber(ffi.ecKeyGet0Group);
      if (group === 0) return 0;

      setNumber(ffi.ecPointNew, 0, group);
      invoke(ffi.ecPointNew);
      const point = resultNumber(ffi.ecPointNew);
      if (point === 0) return 0;
      const bnX = bytesToBn(ffi, x);
      const bnY = bytesToBn(ffi, y);
      try {
        if (bnX === 0 || bnY === 0) return 0;
        setNumber(ffi.ecPointSetAffineCoordinates, 0, group);
        setNumber(ffi.ecPointSetAffineCoordinates, 1, point);
        setNumber(ffi.ecPointSetAffineCoordinates, 2, bnX);
        setNumber(ffi.ecPointSetAffineCoordinates, 3, bnY);
        setNumber(ffi.ecPointSetAffineCoordinates, 4, 0);
        invoke(ffi.ecPointSetAffineCoordinates);
        if (resultNumber(ffi.ecPointSetAffineCoordinates) !== 1) return 0;
        setNumber(ffi.ecKeySetPublicKey, 0, ecKey);
        setNumber(ffi.ecKeySetPublicKey, 1, point);
        invoke(ffi.ecKeySetPublicKey);
        if (resultNumber(ffi.ecKeySetPublicKey) !== 1) return 0;
      } finally {
        if (bnX !== 0) disposeAddress(ffi.bnFree, bnX);
        if (bnY !== 0) disposeAddress(ffi.bnFree, bnY);
        disposeAddress(ffi.ecPointFree, point);
      }

      if (d !== undefined) {
        const bnD = bytesToBn(ffi, d);
        if (bnD === 0) return 0;
        try {
          setNumber(ffi.ecKeySetPrivateKey, 0, ecKey);
          setNumber(ffi.ecKeySetPrivateKey, 1, bnD);
          invoke(ffi.ecKeySetPrivateKey);
          if (resultNumber(ffi.ecKeySetPrivateKey) !== 1) return 0;
        } finally {
          disposeAddress(ffi.bnFree, bnD);
        }
      }

      invoke(ffi.pkeyNew);
      const pkey = resultNumber(ffi.pkeyNew);
      if (pkey === 0) return 0;
      setNumber(ffi.pkeySet1ECKey, 0, pkey);
      setNumber(ffi.pkeySet1ECKey, 1, ecKey);
      invoke(ffi.pkeySet1ECKey);
      if (resultNumber(ffi.pkeySet1ECKey) !== 1) {
        disposeAddress(ffi.pkeyFree, pkey);
        return 0;
      }
      return pkey;
    } finally {
      disposeAddress(ffi.ecKeyFree, ecKey);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function importOkpJwk(
  ffi: OpenSSL,
  nid: number,
  isPrivate: boolean,
  rawBytes: Uint8Array,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    const fn = isPrivate ? ffi.pkeyNewRawPrivateKey : ffi.pkeyNewRawPublicKey;
    setNumber(fn, 0, nid);
    setNumber(fn, 1, 0);
    setBytes(fn, 2, rawBytes.length === 0 ? emptyByteScratch : rawBytes);
    setNumber(fn, 3, rawBytes.length);
    try {
      invoke(fn);
      return resultNumber(fn);
    } finally {
      setNumber(fn, 2, 0);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

function applyRsaPadding(
  ffi: OpenSSL,
  pctx: number,
  padding: number | undefined,
  saltLength: number | undefined,
): boolean {
  if (padding !== undefined) {
    let mode = "";
    if (padding === 1) mode = "pkcs1";
    else if (padding === 3) mode = "none";
    else if (padding === 4) mode = "oaep";
    else if (padding === 5) mode = "x931";
    else if (padding === 6) mode = "pss";
    else return false;
    if (pkeyCtxCtrlStr(ffi, pctx, "rsa_padding_mode", mode) <= 0) return false;
  }
  if (saltLength !== undefined) {
    let val = "";
    if (saltLength === -1) val = "digest";
    else if (saltLength === -2) val = "auto";
    else if (saltLength === -3) val = "max";
    else val = String(saltLength);
    if (pkeyCtxCtrlStr(ffi, pctx, "rsa_pss_saltlen", val) <= 0) return false;
  }
  return true;
}

export function oneShotSign(
  ffi: OpenSSL,
  algorithm: string | undefined,
  data: Uint8Array,
  pkey: number,
  padding?: number,
  saltLength?: number,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    let md = 0;
    if (algorithm !== undefined) {
      md = fetchDigest(ffi, digestName(algorithm));
      if (md === 0) return undefined;
    }
    invoke(ffi.mdCtxNew);
    const mdCtx = resultNumber(ffi.mdCtxNew);
    if (mdCtx === 0) {
      if (md !== 0) disposeAddress(ffi.digestFree, md);
      return undefined;
    }
    try {
      const pctxOut = new Uint8Array(8);
      setNumber(ffi.digestSignInit, 0, mdCtx);
      setBytes(ffi.digestSignInit, 1, pctxOut);
      setNumber(ffi.digestSignInit, 2, md);
      setNumber(ffi.digestSignInit, 3, 0);
      setNumber(ffi.digestSignInit, 4, pkey);
      try {
        invoke(ffi.digestSignInit);
        if (resultNumber(ffi.digestSignInit) !== 1) return undefined;
      } finally {
        setNumber(ffi.digestSignInit, 1, 0);
      }
      const pctx = readPtr64(pctxOut, 0);
      if (
        pctx !== 0 &&
        (padding !== undefined || saltLength !== undefined) &&
        !applyRsaPadding(ffi, pctx, padding, saltLength)
      )
        return undefined;

      const sigLenBuf = new Uint8Array(8);
      const input = data.length === 0 ? emptyByteScratch : data;
      setNumber(ffi.digestSign, 0, mdCtx);
      setNumber(ffi.digestSign, 1, 0);
      setBytes(ffi.digestSign, 2, sigLenBuf);
      setBytes(ffi.digestSign, 3, input);
      setNumber(ffi.digestSign, 4, data.length);
      try {
        invoke(ffi.digestSign);
        if (resultNumber(ffi.digestSign) !== 1) return undefined;
      } finally {
        setNumber(ffi.digestSign, 2, 0);
        setNumber(ffi.digestSign, 3, 0);
      }
      const maxLen = readPtr64(sigLenBuf, 0);
      const out = new Uint8Array(maxLen);
      writeUsize64(sigLenBuf, maxLen, 0);
      setNumber(ffi.digestSign, 0, mdCtx);
      setBytes(ffi.digestSign, 1, out);
      setBytes(ffi.digestSign, 2, sigLenBuf);
      setBytes(ffi.digestSign, 3, input);
      setNumber(ffi.digestSign, 4, data.length);
      try {
        invoke(ffi.digestSign);
        if (resultNumber(ffi.digestSign) !== 1) return undefined;
      } finally {
        setNumber(ffi.digestSign, 1, 0);
        setNumber(ffi.digestSign, 2, 0);
        setNumber(ffi.digestSign, 3, 0);
      }
      const written = readPtr64(sigLenBuf, 0);
      return written === out.length ? out : out.subarray(0, written);
    } finally {
      disposeAddress(ffi.mdCtxFree, mdCtx);
      if (md !== 0) disposeAddress(ffi.digestFree, md);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function oneShotVerify(
  ffi: OpenSSL,
  algorithm: string | undefined,
  data: Uint8Array,
  pkey: number,
  sig: Uint8Array,
  padding?: number,
  saltLength?: number,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    let md = 0;
    if (algorithm !== undefined) {
      md = fetchDigest(ffi, digestName(algorithm));
      if (md === 0) return -1;
    }
    invoke(ffi.mdCtxNew);
    const mdCtx = resultNumber(ffi.mdCtxNew);
    if (mdCtx === 0) {
      if (md !== 0) disposeAddress(ffi.digestFree, md);
      return -1;
    }
    try {
      const pctxOut = new Uint8Array(8);
      setNumber(ffi.digestVerifyInit, 0, mdCtx);
      setBytes(ffi.digestVerifyInit, 1, pctxOut);
      setNumber(ffi.digestVerifyInit, 2, md);
      setNumber(ffi.digestVerifyInit, 3, 0);
      setNumber(ffi.digestVerifyInit, 4, pkey);
      try {
        invoke(ffi.digestVerifyInit);
        if (resultNumber(ffi.digestVerifyInit) !== 1) return -1;
      } finally {
        setNumber(ffi.digestVerifyInit, 1, 0);
      }
      const pctx = readPtr64(pctxOut, 0);
      if (
        pctx !== 0 &&
        (padding !== undefined || saltLength !== undefined) &&
        !applyRsaPadding(ffi, pctx, padding, saltLength)
      )
        return -1;

      const input = data.length === 0 ? emptyByteScratch : data;
      const sigBuf = sig.length === 0 ? emptyByteScratch : sig;
      setNumber(ffi.digestVerify, 0, mdCtx);
      setBytes(ffi.digestVerify, 1, sigBuf);
      setNumber(ffi.digestVerify, 2, sig.length);
      setBytes(ffi.digestVerify, 3, input);
      setNumber(ffi.digestVerify, 4, data.length);
      try {
        invoke(ffi.digestVerify);
        const status = resultNumber(ffi.digestVerify);
        if (status !== 1) invoke(ffi.clearErrors);
        return status === 1 ? 1 : 0;
      } finally {
        setNumber(ffi.digestVerify, 1, 0);
        setNumber(ffi.digestVerify, 3, 0);
      }
    } finally {
      disposeAddress(ffi.mdCtxFree, mdCtx);
      if (md !== 0) disposeAddress(ffi.digestFree, md);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function digestSignWithOptions(
  ffi: OpenSSL,
  mdCtx: number,
  algorithm: string,
  pkey: number,
  padding?: number,
  saltLength?: number,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    const digestBuf = new Uint8Array(64);
    const digestLenBuf = new Uint8Array(4);
    setNumber(ffi.digestFinalEx, 0, mdCtx);
    setBytes(ffi.digestFinalEx, 1, digestBuf);
    setBytes(ffi.digestFinalEx, 2, digestLenBuf);
    try {
      invoke(ffi.digestFinalEx);
      if (resultNumber(ffi.digestFinalEx) !== 1) return undefined;
    } finally {
      setNumber(ffi.digestFinalEx, 1, 0);
      setNumber(ffi.digestFinalEx, 2, 0);
    }
    const digestLen = readI32(digestLenBuf, 0);
    setNumber(ffi.pkeyCtxNew, 0, pkey);
    setNumber(ffi.pkeyCtxNew, 1, 0);
    invoke(ffi.pkeyCtxNew);
    const pctx = resultNumber(ffi.pkeyCtxNew);
    if (pctx === 0) return undefined;
    try {
      setNumber(ffi.pkeySignInit, 0, pctx);
      invoke(ffi.pkeySignInit);
      if (resultNumber(ffi.pkeySignInit) <= 0) return undefined;
      if (pkeyCtxCtrlStr(ffi, pctx, "digest", digestName(algorithm)) <= 0)
        return undefined;
      if (
        (padding !== undefined || saltLength !== undefined) &&
        !applyRsaPadding(ffi, pctx, padding, saltLength)
      )
        return undefined;
      const sigLenBuf = new Uint8Array(8);
      setNumber(ffi.pkeySign, 0, pctx);
      setNumber(ffi.pkeySign, 1, 0);
      setBytes(ffi.pkeySign, 2, sigLenBuf);
      setBytes(ffi.pkeySign, 3, digestBuf);
      setNumber(ffi.pkeySign, 4, digestLen);
      try {
        invoke(ffi.pkeySign);
        if (resultNumber(ffi.pkeySign) <= 0) return undefined;
      } finally {
        setNumber(ffi.pkeySign, 2, 0);
        setNumber(ffi.pkeySign, 3, 0);
      }
      const maxLen = readPtr64(sigLenBuf, 0);
      const out = new Uint8Array(maxLen);
      writeUsize64(sigLenBuf, maxLen, 0);
      setNumber(ffi.pkeySign, 0, pctx);
      setBytes(ffi.pkeySign, 1, out);
      setBytes(ffi.pkeySign, 2, sigLenBuf);
      setBytes(ffi.pkeySign, 3, digestBuf);
      setNumber(ffi.pkeySign, 4, digestLen);
      try {
        invoke(ffi.pkeySign);
        if (resultNumber(ffi.pkeySign) <= 0) return undefined;
      } finally {
        setNumber(ffi.pkeySign, 1, 0);
        setNumber(ffi.pkeySign, 2, 0);
        setNumber(ffi.pkeySign, 3, 0);
      }
      const written = readPtr64(sigLenBuf, 0);
      return written === out.length ? out : out.subarray(0, written);
    } finally {
      disposeAddress(ffi.pkeyCtxFree, pctx);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function digestVerifyWithOptions(
  ffi: OpenSSL,
  mdCtx: number,
  algorithm: string,
  pkey: number,
  sig: Uint8Array,
  padding?: number,
  saltLength?: number,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    const digestBuf = new Uint8Array(64);
    const digestLenBuf = new Uint8Array(4);
    setNumber(ffi.digestFinalEx, 0, mdCtx);
    setBytes(ffi.digestFinalEx, 1, digestBuf);
    setBytes(ffi.digestFinalEx, 2, digestLenBuf);
    try {
      invoke(ffi.digestFinalEx);
      if (resultNumber(ffi.digestFinalEx) !== 1) return -1;
    } finally {
      setNumber(ffi.digestFinalEx, 1, 0);
      setNumber(ffi.digestFinalEx, 2, 0);
    }
    const digestLen = readI32(digestLenBuf, 0);
    setNumber(ffi.pkeyCtxNew, 0, pkey);
    setNumber(ffi.pkeyCtxNew, 1, 0);
    invoke(ffi.pkeyCtxNew);
    const pctx = resultNumber(ffi.pkeyCtxNew);
    if (pctx === 0) return -1;
    try {
      setNumber(ffi.pkeyVerifyInit, 0, pctx);
      invoke(ffi.pkeyVerifyInit);
      if (resultNumber(ffi.pkeyVerifyInit) <= 0) return -1;
      if (pkeyCtxCtrlStr(ffi, pctx, "digest", digestName(algorithm)) <= 0)
        return -1;
      if (
        (padding !== undefined || saltLength !== undefined) &&
        !applyRsaPadding(ffi, pctx, padding, saltLength)
      )
        return -1;
      const sigBuf = sig.length === 0 ? emptyByteScratch : sig;
      setNumber(ffi.pkeyVerify, 0, pctx);
      setBytes(ffi.pkeyVerify, 1, sigBuf);
      setNumber(ffi.pkeyVerify, 2, sig.length);
      setBytes(ffi.pkeyVerify, 3, digestBuf);
      setNumber(ffi.pkeyVerify, 4, digestLen);
      try {
        invoke(ffi.pkeyVerify);
        const status = resultNumber(ffi.pkeyVerify);
        if (status !== 1) invoke(ffi.clearErrors);
        return status === 1 ? 1 : 0;
      } finally {
        setNumber(ffi.pkeyVerify, 1, 0);
        setNumber(ffi.pkeyVerify, 3, 0);
      }
    } finally {
      disposeAddress(ffi.pkeyCtxFree, pctx);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

function bytesToHex(data: Uint8Array): string {
  const hexChars = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < data.length; i++) {
    const b = data[i] ?? 0;
    out += hexChars.charAt((b >>> 4) & 15) + hexChars.charAt(b & 15);
  }
  return out;
}

function applyEncryptDecryptOptions(
  ffi: OpenSSL,
  pctx: number,
  padding: number,
  oaepHash?: string,
  oaepLabel?: Uint8Array,
): boolean {
  if (!applyRsaPadding(ffi, pctx, padding, undefined)) return false;
  if (padding === 4) {
    if (oaepHash !== undefined) {
      if (pkeyCtxCtrlStr(ffi, pctx, "rsa_oaep_md", oaepHash) <= 0) return false;
      if (pkeyCtxCtrlStr(ffi, pctx, "rsa_mgf1_md", oaepHash) <= 0) return false;
    }
    if (oaepLabel !== undefined && oaepLabel.length > 0) {
      if (
        pkeyCtxCtrlStr(ffi, pctx, "rsa_oaep_label", bytesToHex(oaepLabel)) <= 0
      )
        return false;
    }
  }
  return true;
}

export function pkeyPublicEncrypt(
  ffi: OpenSSL,
  pkey: number,
  data: Uint8Array,
  padding: number,
  oaepHash?: string,
  oaepLabel?: Uint8Array,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ffi.pkeyCtxNew, 0, pkey);
    setNumber(ffi.pkeyCtxNew, 1, 0);
    invoke(ffi.pkeyCtxNew);
    const pctx = resultNumber(ffi.pkeyCtxNew);
    if (pctx === 0) return undefined;
    try {
      setNumber(ffi.pkeyEncryptInit, 0, pctx);
      invoke(ffi.pkeyEncryptInit);
      if (resultNumber(ffi.pkeyEncryptInit) <= 0) return undefined;
      if (!applyEncryptDecryptOptions(ffi, pctx, padding, oaepHash, oaepLabel))
        return undefined;
      const outLenBuf = new Uint8Array(8);
      const input = data.length === 0 ? emptyByteScratch : data;
      setNumber(ffi.pkeyEncrypt, 0, pctx);
      setNumber(ffi.pkeyEncrypt, 1, 0);
      setBytes(ffi.pkeyEncrypt, 2, outLenBuf);
      setBytes(ffi.pkeyEncrypt, 3, input);
      setNumber(ffi.pkeyEncrypt, 4, data.length);
      try {
        invoke(ffi.pkeyEncrypt);
        if (resultNumber(ffi.pkeyEncrypt) <= 0) return undefined;
      } finally {
        setNumber(ffi.pkeyEncrypt, 2, 0);
        setNumber(ffi.pkeyEncrypt, 3, 0);
      }
      const maxLen = readPtr64(outLenBuf, 0);
      const out = new Uint8Array(maxLen);
      writeUsize64(outLenBuf, maxLen, 0);
      setNumber(ffi.pkeyEncrypt, 0, pctx);
      setBytes(ffi.pkeyEncrypt, 1, out);
      setBytes(ffi.pkeyEncrypt, 2, outLenBuf);
      setBytes(ffi.pkeyEncrypt, 3, input);
      setNumber(ffi.pkeyEncrypt, 4, data.length);
      try {
        invoke(ffi.pkeyEncrypt);
        if (resultNumber(ffi.pkeyEncrypt) <= 0) return undefined;
      } finally {
        setNumber(ffi.pkeyEncrypt, 1, 0);
        setNumber(ffi.pkeyEncrypt, 2, 0);
        setNumber(ffi.pkeyEncrypt, 3, 0);
      }
      const written = readPtr64(outLenBuf, 0);
      return written === out.length ? out : out.subarray(0, written);
    } finally {
      disposeAddress(ffi.pkeyCtxFree, pctx);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function pkeyPrivateDecrypt(
  ffi: OpenSSL,
  pkey: number,
  data: Uint8Array,
  padding: number,
  oaepHash?: string,
  oaepLabel?: Uint8Array,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ffi.pkeyCtxNew, 0, pkey);
    setNumber(ffi.pkeyCtxNew, 1, 0);
    invoke(ffi.pkeyCtxNew);
    const pctx = resultNumber(ffi.pkeyCtxNew);
    if (pctx === 0) return undefined;
    try {
      setNumber(ffi.pkeyDecryptInit, 0, pctx);
      invoke(ffi.pkeyDecryptInit);
      if (resultNumber(ffi.pkeyDecryptInit) <= 0) return undefined;
      if (!applyEncryptDecryptOptions(ffi, pctx, padding, oaepHash, oaepLabel))
        return undefined;
      const outLenBuf = new Uint8Array(8);
      const input = data.length === 0 ? emptyByteScratch : data;
      setNumber(ffi.pkeyDecrypt, 0, pctx);
      setNumber(ffi.pkeyDecrypt, 1, 0);
      setBytes(ffi.pkeyDecrypt, 2, outLenBuf);
      setBytes(ffi.pkeyDecrypt, 3, input);
      setNumber(ffi.pkeyDecrypt, 4, data.length);
      try {
        invoke(ffi.pkeyDecrypt);
        if (resultNumber(ffi.pkeyDecrypt) <= 0) return undefined;
      } finally {
        setNumber(ffi.pkeyDecrypt, 2, 0);
        setNumber(ffi.pkeyDecrypt, 3, 0);
      }
      const maxLen = readPtr64(outLenBuf, 0);
      const out = new Uint8Array(maxLen);
      writeUsize64(outLenBuf, maxLen, 0);
      setNumber(ffi.pkeyDecrypt, 0, pctx);
      setBytes(ffi.pkeyDecrypt, 1, out);
      setBytes(ffi.pkeyDecrypt, 2, outLenBuf);
      setBytes(ffi.pkeyDecrypt, 3, input);
      setNumber(ffi.pkeyDecrypt, 4, data.length);
      try {
        invoke(ffi.pkeyDecrypt);
        if (resultNumber(ffi.pkeyDecrypt) <= 0) return undefined;
      } finally {
        setNumber(ffi.pkeyDecrypt, 1, 0);
        setNumber(ffi.pkeyDecrypt, 2, 0);
        setNumber(ffi.pkeyDecrypt, 3, 0);
      }
      const written = readPtr64(outLenBuf, 0);
      return written === out.length ? out : out.subarray(0, written);
    } finally {
      disposeAddress(ffi.pkeyCtxFree, pctx);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function pkeyDeriveSecret(
  ffi: OpenSSL,
  privKey: number,
  pubKey: number,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ffi.pkeyCtxNew, 0, privKey);
    setNumber(ffi.pkeyCtxNew, 1, 0);
    invoke(ffi.pkeyCtxNew);
    const pctx = resultNumber(ffi.pkeyCtxNew);
    if (pctx === 0) return undefined;
    try {
      setNumber(ffi.pkeyDeriveInit, 0, pctx);
      invoke(ffi.pkeyDeriveInit);
      if (resultNumber(ffi.pkeyDeriveInit) <= 0) return undefined;
      setNumber(ffi.pkeyDeriveSetPeer, 0, pctx);
      setNumber(ffi.pkeyDeriveSetPeer, 1, pubKey);
      invoke(ffi.pkeyDeriveSetPeer);
      if (resultNumber(ffi.pkeyDeriveSetPeer) <= 0) return undefined;
      const lenBuf = new Uint8Array(8);
      setNumber(ffi.pkeyDerive, 0, pctx);
      setNumber(ffi.pkeyDerive, 1, 0);
      setBytes(ffi.pkeyDerive, 2, lenBuf);
      try {
        invoke(ffi.pkeyDerive);
        if (resultNumber(ffi.pkeyDerive) <= 0) return undefined;
      } finally {
        setNumber(ffi.pkeyDerive, 2, 0);
      }
      const secretLen = readPtr64(lenBuf, 0);
      const out = new Uint8Array(secretLen);
      writeUsize64(lenBuf, secretLen, 0);
      setNumber(ffi.pkeyDerive, 0, pctx);
      setBytes(ffi.pkeyDerive, 1, out);
      setBytes(ffi.pkeyDerive, 2, lenBuf);
      try {
        invoke(ffi.pkeyDerive);
        if (resultNumber(ffi.pkeyDerive) <= 0) return undefined;
      } finally {
        setNumber(ffi.pkeyDerive, 1, 0);
        setNumber(ffi.pkeyDerive, 2, 0);
      }
      const written = readPtr64(lenBuf, 0);
      return written === out.length ? out : out.subarray(0, written);
    } finally {
      disposeAddress(ffi.pkeyCtxFree, pctx);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function ecOrderByteLength(ffi: OpenSSL, pkey: number): number {
  const curve = pkeyGetUtf8Param(ffi, pkey, "group");
  if (curve !== undefined) {
    const known = ecCurveCoordSize(curve);
    if (known > 0) return known;
    const nid = resolveCurveNid(ffi, curve);
    if (nid !== 0) {
      setNumber(ffi.ecGroupNewByCurveName, 0, nid);
      invoke(ffi.ecGroupNewByCurveName);
      const group = resultNumber(ffi.ecGroupNewByCurveName);
      if (group !== 0) {
        try {
          setNumber(ffi.ecGroupOrderBits, 0, group);
          invoke(ffi.ecGroupOrderBits);
          const bits = resultNumber(ffi.ecGroupOrderBits);
          if (bits > 0) return (bits + 7) >> 3;
        } finally {
          disposeAddress(ffi.ecGroupFree, group);
        }
      }
    }
  }
  const bits = pkeyBits(ffi, pkey);
  return bits > 0 ? (bits + 7) >> 3 : 0;
}

export function derToIeeeP1363(
  der: Uint8Array,
  coordLen: number,
): Uint8Array | undefined {
  if (der.length < 6 || der[0] !== 0x30) return undefined;
  let pos = 1;
  let seqLen = der[pos++] ?? 0;
  if (seqLen & 0x80) {
    const numBytes = seqLen & 0x7f;
    if (numBytes === 0 || pos + numBytes > der.length) return undefined;
    seqLen = 0;
    for (let i = 0; i < numBytes; i++)
      seqLen = (seqLen << 8) | (der[pos++] ?? 0);
  }
  if (pos + seqLen > der.length) return undefined;
  const out = new Uint8Array(coordLen * 2);
  for (let part = 0; part < 2; part++) {
    if (pos + 2 > der.length || der[pos++] !== 0x02) return undefined;
    const len = der[pos++] ?? 0;
    if (pos + len > der.length) return undefined;
    let start = pos;
    let count = len;
    while (count > 0 && der[start] === 0) {
      start++;
      count--;
    }
    if (count > coordLen) return undefined;
    out.set(
      der.subarray(start, start + count),
      part * coordLen + (coordLen - count),
    );
    pos += len;
  }
  return out;
}

export function ieeeP1363ToDer(
  sig: Uint8Array,
  coordLen: number,
): Uint8Array | undefined {
  if (sig.length !== coordLen * 2) return undefined;
  function encodeInt(slice: Uint8Array): Uint8Array {
    let i = 0;
    while (i < slice.length - 1 && slice[i] === 0) i++;
    const needPad = ((slice[i] ?? 0) & 0x80) !== 0;
    const len = slice.length - i + (needPad ? 1 : 0);
    const out = new Uint8Array(2 + len);
    out[0] = 0x02;
    out[1] = len;
    let dst = 2;
    if (needPad) out[dst++] = 0;
    out.set(slice.subarray(i), dst);
    return out;
  }
  const rDer = encodeInt(sig.subarray(0, coordLen));
  const sDer = encodeInt(sig.subarray(coordLen, coordLen * 2));
  const bodyLen = rDer.length + sDer.length;
  const headerLen = bodyLen >= 128 ? 3 : 2;
  const out = new Uint8Array(headerLen + bodyLen);
  out[0] = 0x30;
  if (bodyLen >= 128) {
    out[1] = 0x81;
    out[2] = bodyLen;
  } else {
    out[1] = bodyLen;
  }
  out.set(rDer, headerLen);
  out.set(sDer, headerLen + rDer.length);
  return out;
}

export function createEcdhKey(ffi: OpenSSL, curveName: string): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    const nid = resolveCurveNid(ffi, curveName);
    if (nid === 0) return 0;
    setNumber(ffi.ecKeyNewByCurveName, 0, nid);
    invoke(ffi.ecKeyNewByCurveName);
    return resultNumber(ffi.ecKeyNewByCurveName);
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function ecdhGenerateKeys(ffi: OpenSSL, ecKey: number): boolean {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ffi.ecKeyGenerateKey, 0, ecKey);
    invoke(ffi.ecKeyGenerateKey);
    return resultNumber(ffi.ecKeyGenerateKey) === 1;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function ecdhGetPublicKey(
  ffi: OpenSSL,
  ecKey: number,
  form: number,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ffi.ecKeyGet0PublicKey, 0, ecKey);
    invoke(ffi.ecKeyGet0PublicKey);
    const point = resultNumber(ffi.ecKeyGet0PublicKey);
    if (point === 0) return undefined;
    setNumber(ffi.ecKeyGet0Group, 0, ecKey);
    invoke(ffi.ecKeyGet0Group);
    const group = resultNumber(ffi.ecKeyGet0Group);
    if (group === 0) return undefined;
    setNumber(ffi.ecPointPoint2oct, 0, group);
    setNumber(ffi.ecPointPoint2oct, 1, point);
    setNumber(ffi.ecPointPoint2oct, 2, form);
    setNumber(ffi.ecPointPoint2oct, 3, 0);
    setNumber(ffi.ecPointPoint2oct, 4, 0);
    setNumber(ffi.ecPointPoint2oct, 5, 0);
    invoke(ffi.ecPointPoint2oct);
    const len = resultNumber(ffi.ecPointPoint2oct);
    if (len === 0) return undefined;
    const out = new Uint8Array(len);
    setNumber(ffi.ecPointPoint2oct, 0, group);
    setNumber(ffi.ecPointPoint2oct, 1, point);
    setNumber(ffi.ecPointPoint2oct, 2, form);
    setBytes(ffi.ecPointPoint2oct, 3, out);
    setNumber(ffi.ecPointPoint2oct, 4, len);
    setNumber(ffi.ecPointPoint2oct, 5, 0);
    try {
      invoke(ffi.ecPointPoint2oct);
      if (resultNumber(ffi.ecPointPoint2oct) !== len) return undefined;
      return out;
    } finally {
      setNumber(ffi.ecPointPoint2oct, 3, 0);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function ecdhGetPrivateKey(
  ffi: OpenSSL,
  ecKey: number,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ffi.ecKeyGet0PrivateKey, 0, ecKey);
    invoke(ffi.ecKeyGet0PrivateKey);
    const bn = resultNumber(ffi.ecKeyGet0PrivateKey);
    if (bn === 0) return undefined;
    setNumber(ffi.ecKeyGet0Group, 0, ecKey);
    invoke(ffi.ecKeyGet0Group);
    const group = resultNumber(ffi.ecKeyGet0Group);
    if (group === 0) return undefined;
    setNumber(ffi.ecGroupOrderBits, 0, group);
    invoke(ffi.ecGroupOrderBits);
    const orderBits = resultNumber(ffi.ecGroupOrderBits);
    const padLen = Math.max(1, (orderBits + 7) >> 3);
    const out = new Uint8Array(padLen);
    setNumber(ffi.bnBn2binpad, 0, bn);
    setBytes(ffi.bnBn2binpad, 1, out);
    setNumber(ffi.bnBn2binpad, 2, padLen);
    try {
      invoke(ffi.bnBn2binpad);
      if (resultNumber(ffi.bnBn2binpad) < 0) return undefined;
      return out;
    } finally {
      setNumber(ffi.bnBn2binpad, 1, 0);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function ecdhSetPrivateKey(
  ffi: OpenSSL,
  ecKey: number,
  privBytes: Uint8Array,
): boolean {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ffi.ecKeyGet0Group, 0, ecKey);
    invoke(ffi.ecKeyGet0Group);
    const group = resultNumber(ffi.ecKeyGet0Group);
    if (group === 0) return false;
    const bn = bytesToBn(ffi, privBytes);
    if (bn === 0) return false;
    setNumber(ffi.ecPointNew, 0, group);
    invoke(ffi.ecPointNew);
    const point = resultNumber(ffi.ecPointNew);
    if (point === 0) {
      disposeAddress(ffi.bnFree, bn);
      return false;
    }
    try {
      setNumber(ffi.ecPointMul, 0, group);
      setNumber(ffi.ecPointMul, 1, point);
      setNumber(ffi.ecPointMul, 2, bn);
      setNumber(ffi.ecPointMul, 3, 0);
      setNumber(ffi.ecPointMul, 4, 0);
      setNumber(ffi.ecPointMul, 5, 0);
      invoke(ffi.ecPointMul);
      if (resultNumber(ffi.ecPointMul) !== 1) return false;
      setNumber(ffi.ecKeySetPrivateKey, 0, ecKey);
      setNumber(ffi.ecKeySetPrivateKey, 1, bn);
      invoke(ffi.ecKeySetPrivateKey);
      if (resultNumber(ffi.ecKeySetPrivateKey) !== 1) return false;
      setNumber(ffi.ecKeySetPublicKey, 0, ecKey);
      setNumber(ffi.ecKeySetPublicKey, 1, point);
      invoke(ffi.ecKeySetPublicKey);
      return resultNumber(ffi.ecKeySetPublicKey) === 1;
    } finally {
      disposeAddress(ffi.bnFree, bn);
      disposeAddress(ffi.ecPointFree, point);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function ecdhComputeSecret(
  ffi: OpenSSL,
  ecKey: number,
  otherPubBytes: Uint8Array,
): Uint8Array | undefined {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ffi.ecKeyGet0Group, 0, ecKey);
    invoke(ffi.ecKeyGet0Group);
    const group = resultNumber(ffi.ecKeyGet0Group);
    if (group === 0) return undefined;
    setNumber(ffi.ecPointNew, 0, group);
    invoke(ffi.ecPointNew);
    const peerPoint = resultNumber(ffi.ecPointNew);
    if (peerPoint === 0) return undefined;
    try {
      const input =
        otherPubBytes.length === 0 ? emptyByteScratch : otherPubBytes;
      setNumber(ffi.ecPointOct2point, 0, group);
      setNumber(ffi.ecPointOct2point, 1, peerPoint);
      setBytes(ffi.ecPointOct2point, 2, input);
      setNumber(ffi.ecPointOct2point, 3, otherPubBytes.length);
      setNumber(ffi.ecPointOct2point, 4, 0);
      try {
        invoke(ffi.ecPointOct2point);
        if (resultNumber(ffi.ecPointOct2point) !== 1) return undefined;
      } finally {
        setNumber(ffi.ecPointOct2point, 2, 0);
      }
      setNumber(ffi.ecGroupGetDegree, 0, group);
      invoke(ffi.ecGroupGetDegree);
      const degree = resultNumber(ffi.ecGroupGetDegree);
      const secretLen = (degree + 7) >> 3;
      const out = new Uint8Array(secretLen);
      setBytes(ffi.ecdhComputeKey, 0, out);
      setNumber(ffi.ecdhComputeKey, 1, secretLen);
      setNumber(ffi.ecdhComputeKey, 2, peerPoint);
      setNumber(ffi.ecdhComputeKey, 3, ecKey);
      setNumber(ffi.ecdhComputeKey, 4, 0);
      try {
        invoke(ffi.ecdhComputeKey);
        const written = resultNumber(ffi.ecdhComputeKey);
        if (written <= 0) return undefined;
        return written === out.length ? out : out.subarray(0, written);
      } finally {
        setNumber(ffi.ecdhComputeKey, 0, 0);
      }
    } finally {
      disposeAddress(ffi.ecPointFree, peerPoint);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

// ---------------------------------------------------------------------------
// P3: CCM plaintextLength, getCurves, generatePrime/checkPrime, DH, X509,
// SPKAC Certificate, and EC raw public key import/export
// ---------------------------------------------------------------------------

export function setCipherCcmPlaintextLength(
  ffi: OpenSSL,
  ctx: number,
  plaintextLength: number,
): boolean {
  const ext = systemOpenSSLP3(ffi);
  const outLenBuf = new Uint8Array(4);
  setNumber(ext.evpCipherUpdateRaw, 0, ctx);
  setNumber(ext.evpCipherUpdateRaw, 1, 0);
  setBytes(ext.evpCipherUpdateRaw, 2, outLenBuf);
  setNumber(ext.evpCipherUpdateRaw, 3, 0);
  setNumber(ext.evpCipherUpdateRaw, 4, plaintextLength);
  try {
    invoke(ext.evpCipherUpdateRaw);
    return resultNumber(ext.evpCipherUpdateRaw) === 1;
  } finally {
    setNumber(ext.evpCipherUpdateRaw, 2, 0);
  }
}

export function listBuiltinCurves(ffi: OpenSSL): string[] {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.ecGetBuiltinCurves, 0, 0);
    setNumber(ext.ecGetBuiltinCurves, 1, 0);
    invoke(ext.ecGetBuiltinCurves);
    const count = resultNumber(ext.ecGetBuiltinCurves);
    if (count <= 0) return [];
    const buf = new Uint8Array(count * 16);
    setBytes(ext.ecGetBuiltinCurves, 0, buf);
    setNumber(ext.ecGetBuiltinCurves, 1, count);
    let actual = 0;
    try {
      invoke(ext.ecGetBuiltinCurves);
      actual = resultNumber(ext.ecGetBuiltinCurves);
    } finally {
      setNumber(ext.ecGetBuiltinCurves, 0, 0);
    }
    const result: string[] = [];
    for (let i = 0; i < actual; i++) {
      const nid = readI32(buf, i * 16);
      setNumber(ext.objNid2sn, 0, nid);
      invoke(ext.objNid2sn);
      const namePtr = resultNumber(ext.objNid2sn);
      if (namePtr !== 0) result.push(cStringAt(namePtr));
    }
    return result;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

function bnToPaddedBytes(
  ffi: OpenSSL,
  bn: number,
  padLength: number,
): Uint8Array | undefined {
  const out = new Uint8Array(padLength);
  setNumber(ffi.bnBn2binpad, 0, bn);
  setBytes(ffi.bnBn2binpad, 1, out);
  setNumber(ffi.bnBn2binpad, 2, padLength);
  try {
    invoke(ffi.bnBn2binpad);
    if (resultNumber(ffi.bnBn2binpad) < 0) return undefined;
    return out;
  } finally {
    setNumber(ffi.bnBn2binpad, 1, 0);
  }
}

function bnToMinimalBytes(ffi: OpenSSL, bn: number): Uint8Array | undefined {
  setNumber(ffi.bnNumBits, 0, bn);
  invoke(ffi.bnNumBits);
  const bits = resultNumber(ffi.bnNumBits);
  const len = (bits + 7) >> 3;
  if (len === 0) return new Uint8Array(1);
  const out = new Uint8Array(len);
  setNumber(ffi.bnBn2bin, 0, bn);
  setBytes(ffi.bnBn2bin, 1, out);
  try {
    invoke(ffi.bnBn2bin);
    const written = resultNumber(ffi.bnBn2bin);
    if (written < 0) return undefined;
    return written === len ? out : out.subarray(0, written);
  } finally {
    setNumber(ffi.bnBn2bin, 1, 0);
  }
}

export function generatePrimeBytes(
  ffi: OpenSSL,
  bits: number,
  safe: boolean,
  addBytes: Uint8Array | undefined,
  remBytes: Uint8Array | undefined,
): Uint8Array | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  let bn = 0;
  let bnCtx = 0;
  let addBn = 0;
  let remBn = 0;
  try {
    invoke(ffi.clearErrors);
    invoke(ext.bnNew);
    bn = resultNumber(ext.bnNew);
    if (bn === 0) return undefined;
    invoke(ext.bnCtxNew);
    bnCtx = resultNumber(ext.bnCtxNew);
    if (bnCtx === 0) return undefined;
    if (addBytes !== undefined) {
      addBn = bytesToBn(ffi, addBytes);
      if (addBn === 0) return undefined;
    }
    if (remBytes !== undefined) {
      remBn = bytesToBn(ffi, remBytes);
      if (remBn === 0) return undefined;
    }
    setNumber(ext.bnGeneratePrimeEx2, 0, bn);
    setNumber(ext.bnGeneratePrimeEx2, 1, bits);
    setNumber(ext.bnGeneratePrimeEx2, 2, safe ? 1 : 0);
    setNumber(ext.bnGeneratePrimeEx2, 3, addBn);
    setNumber(ext.bnGeneratePrimeEx2, 4, remBn);
    setNumber(ext.bnGeneratePrimeEx2, 5, 0);
    setNumber(ext.bnGeneratePrimeEx2, 6, bnCtx);
    invoke(ext.bnGeneratePrimeEx2);
    if (resultNumber(ext.bnGeneratePrimeEx2) !== 1) return undefined;
    const byteLen = Math.max(1, (bits + 7) >> 3);
    return bnToPaddedBytes(ffi, bn, byteLen);
  } finally {
    if (remBn !== 0) disposeAddress(ffi.bnFree, remBn);
    if (addBn !== 0) disposeAddress(ffi.bnFree, addBn);
    if (bnCtx !== 0) disposeAddress(ext.bnCtxFree, bnCtx);
    if (bn !== 0) disposeAddress(ffi.bnFree, bn);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function checkPrimeBytes(
  ffi: OpenSSL,
  candidateBytes: Uint8Array,
  checks: number,
): number {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  let bn = 0;
  let bnCtx = 0;
  try {
    invoke(ffi.clearErrors);
    bn = bytesToBn(ffi, candidateBytes);
    if (bn === 0) return -1;
    invoke(ext.bnCtxNew);
    bnCtx = resultNumber(ext.bnCtxNew);
    if (bnCtx === 0) return -1;
    if (checks > 0) {
      setNumber(ext.bnIsPrimeEx, 0, bn);
      setNumber(ext.bnIsPrimeEx, 1, checks);
      setNumber(ext.bnIsPrimeEx, 2, bnCtx);
      setNumber(ext.bnIsPrimeEx, 3, 0);
      invoke(ext.bnIsPrimeEx);
      return resultNumber(ext.bnIsPrimeEx);
    }
    setNumber(ext.bnCheckPrime, 0, bn);
    setNumber(ext.bnCheckPrime, 1, bnCtx);
    setNumber(ext.bnCheckPrime, 2, 0);
    invoke(ext.bnCheckPrime);
    return resultNumber(ext.bnCheckPrime);
  } finally {
    if (bnCtx !== 0) disposeAddress(ext.bnCtxFree, bnCtx);
    if (bn !== 0) disposeAddress(ffi.bnFree, bn);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

// ---------------------------------------------------------------------------
// DiffieHellman / DiffieHellmanGroup
// ---------------------------------------------------------------------------

export function createDhByLength(
  ffi: OpenSSL,
  primeLength: number,
  generator: number,
): number {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    invoke(ext.dhNew);
    const dh = resultNumber(ext.dhNew);
    if (dh === 0) return 0;
    setNumber(ext.dhGenerateParametersEx, 0, dh);
    setNumber(ext.dhGenerateParametersEx, 1, primeLength);
    setNumber(ext.dhGenerateParametersEx, 2, generator);
    setNumber(ext.dhGenerateParametersEx, 3, 0);
    invoke(ext.dhGenerateParametersEx);
    if (resultNumber(ext.dhGenerateParametersEx) !== 1) {
      disposeAddress(ext.dhFree, dh);
      return 0;
    }
    return dh;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function createDhByGroup(ffi: OpenSSL, groupName: string): number {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    let primeFn: ForeignFunction | undefined = undefined;
    if (groupName === "modp1") primeFn = ext.bnRfc2409Prime768;
    else if (groupName === "modp2") primeFn = ext.bnRfc2409Prime1024;
    else if (groupName === "modp5") primeFn = ext.bnRfc3526Prime1536;
    else if (groupName === "modp14") primeFn = ext.bnRfc3526Prime2048;
    else if (groupName === "modp15") primeFn = ext.bnRfc3526Prime3072;
    else if (groupName === "modp16") primeFn = ext.bnRfc3526Prime4096;
    else if (groupName === "modp17") primeFn = ext.bnRfc3526Prime6144;
    else if (groupName === "modp18") primeFn = ext.bnRfc3526Prime8192;
    if (primeFn === undefined) return 0;
    setNumber(primeFn, 0, 0);
    invoke(primeFn);
    const p = resultNumber(primeFn);
    if (p === 0) return 0;
    invoke(ext.bnNew);
    const g = resultNumber(ext.bnNew);
    if (g === 0) {
      disposeAddress(ffi.bnFree, p);
      return 0;
    }
    setNumber(ext.bnSetWord, 0, g);
    setNumber(ext.bnSetWord, 1, 2);
    invoke(ext.bnSetWord);
    if (resultNumber(ext.bnSetWord) !== 1) {
      disposeAddress(ffi.bnFree, p);
      disposeAddress(ffi.bnFree, g);
      return 0;
    }
    invoke(ext.dhNew);
    const dh = resultNumber(ext.dhNew);
    if (dh === 0) {
      disposeAddress(ffi.bnFree, p);
      disposeAddress(ffi.bnFree, g);
      return 0;
    }
    setNumber(ext.dhSet0Pqg, 0, dh);
    setNumber(ext.dhSet0Pqg, 1, p);
    setNumber(ext.dhSet0Pqg, 2, 0);
    setNumber(ext.dhSet0Pqg, 3, g);
    invoke(ext.dhSet0Pqg);
    if (resultNumber(ext.dhSet0Pqg) !== 1) {
      disposeAddress(ffi.bnFree, p);
      disposeAddress(ffi.bnFree, g);
      disposeAddress(ext.dhFree, dh);
      return 0;
    }
    return dh;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function createDhFromParams(
  ffi: OpenSSL,
  primeBytes: Uint8Array,
  genBytes: Uint8Array,
): number {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    const p = bytesToBn(ffi, primeBytes);
    if (p === 0) return 0;
    const g = bytesToBn(ffi, genBytes);
    if (g === 0) {
      disposeAddress(ffi.bnFree, p);
      return 0;
    }
    invoke(ext.dhNew);
    const dh = resultNumber(ext.dhNew);
    if (dh === 0) {
      disposeAddress(ffi.bnFree, p);
      disposeAddress(ffi.bnFree, g);
      return 0;
    }
    setNumber(ext.dhSet0Pqg, 0, dh);
    setNumber(ext.dhSet0Pqg, 1, p);
    setNumber(ext.dhSet0Pqg, 2, 0);
    setNumber(ext.dhSet0Pqg, 3, g);
    invoke(ext.dhSet0Pqg);
    if (resultNumber(ext.dhSet0Pqg) !== 1) {
      disposeAddress(ffi.bnFree, p);
      disposeAddress(ffi.bnFree, g);
      disposeAddress(ext.dhFree, dh);
      return 0;
    }
    return dh;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function dhVerifyError(ffi: OpenSSL, dh: number): number {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    const codesBuf = new Uint8Array(4);
    setNumber(ext.dhCheck, 0, dh);
    setBytes(ext.dhCheck, 1, codesBuf);
    try {
      invoke(ext.dhCheck);
      if (resultNumber(ext.dhCheck) !== 1) return 1;
      return readI32(codesBuf, 0);
    } finally {
      setNumber(ext.dhCheck, 1, 0);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function dhGenerateKeys(ffi: OpenSSL, dh: number): boolean {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ext.dhGenerateKey, 0, dh);
    invoke(ext.dhGenerateKey);
    return resultNumber(ext.dhGenerateKey) === 1;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function dhGetPrime(ffi: OpenSSL, dh: number): Uint8Array | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.dhGet0P, 0, dh);
    invoke(ext.dhGet0P);
    const p = resultNumber(ext.dhGet0P);
    if (p === 0) return undefined;
    return bnToMinimalBytes(ffi, p);
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function dhGetGenerator(
  ffi: OpenSSL,
  dh: number,
): Uint8Array | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.dhGet0G, 0, dh);
    invoke(ext.dhGet0G);
    const g = resultNumber(ext.dhGet0G);
    if (g === 0) return undefined;
    return bnToMinimalBytes(ffi, g);
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function dhGetPublicKey(
  ffi: OpenSSL,
  dh: number,
): Uint8Array | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.dhGet0PubKey, 0, dh);
    invoke(ext.dhGet0PubKey);
    const pub = resultNumber(ext.dhGet0PubKey);
    if (pub === 0) return undefined;
    setNumber(ext.dhSize, 0, dh);
    invoke(ext.dhSize);
    const size = resultNumber(ext.dhSize);
    if (size <= 0) return bnToMinimalBytes(ffi, pub);
    return bnToPaddedBytes(ffi, pub, size);
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function dhGetPrivateKey(
  ffi: OpenSSL,
  dh: number,
): Uint8Array | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.dhGet0PrivKey, 0, dh);
    invoke(ext.dhGet0PrivKey);
    const priv = resultNumber(ext.dhGet0PrivKey);
    if (priv === 0) return undefined;
    return bnToMinimalBytes(ffi, priv);
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function dhSetPublicKey(
  ffi: OpenSSL,
  dh: number,
  pubBytes: Uint8Array,
): boolean {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    const pub = bytesToBn(ffi, pubBytes);
    if (pub === 0) return false;
    setNumber(ext.dhSet0Key, 0, dh);
    setNumber(ext.dhSet0Key, 1, pub);
    setNumber(ext.dhSet0Key, 2, 0);
    invoke(ext.dhSet0Key);
    if (resultNumber(ext.dhSet0Key) !== 1) {
      disposeAddress(ffi.bnFree, pub);
      return false;
    }
    return true;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function dhSetPrivateKey(
  ffi: OpenSSL,
  dh: number,
  privBytes: Uint8Array,
): boolean {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    const priv = bytesToBn(ffi, privBytes);
    if (priv === 0) return false;
    setNumber(ext.dhSet0Key, 0, dh);
    setNumber(ext.dhSet0Key, 1, 0);
    setNumber(ext.dhSet0Key, 2, priv);
    invoke(ext.dhSet0Key);
    if (resultNumber(ext.dhSet0Key) !== 1) {
      disposeAddress(ffi.bnFree, priv);
      return false;
    }
    return true;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function dhComputeSecret(
  ffi: OpenSSL,
  dh: number,
  otherPubBytes: Uint8Array,
): Uint8Array | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  let pubBn = 0;
  try {
    invoke(ffi.clearErrors);
    pubBn = bytesToBn(ffi, otherPubBytes);
    if (pubBn === 0) return undefined;
    setNumber(ext.dhSize, 0, dh);
    invoke(ext.dhSize);
    const size = resultNumber(ext.dhSize);
    if (size <= 0) return undefined;
    const out = new Uint8Array(size);
    setBytes(ext.dhComputeKey, 0, out);
    setNumber(ext.dhComputeKey, 1, pubBn);
    setNumber(ext.dhComputeKey, 2, dh);
    let written = -1;
    try {
      invoke(ext.dhComputeKey);
      written = resultNumber(ext.dhComputeKey);
    } finally {
      setNumber(ext.dhComputeKey, 0, 0);
    }
    if (written <= 0) return undefined;
    if (written === size) return out;
    // Left-pad to DH_size(dh) to match Node.js DiffieHellman.computeSecret
    const padded = new Uint8Array(size);
    padded.set(out.subarray(0, written), size - written);
    return padded;
  } finally {
    if (pubBn !== 0) disposeAddress(ffi.bnFree, pubBn);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

// ---------------------------------------------------------------------------
// X509Certificate
// ---------------------------------------------------------------------------

export function parseX509Cert(ffi: OpenSSL, data: Uint8Array): number {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const bioPem = createReadBio(ffi, data);
    if (bioPem === 0) return 0;
    try {
      invoke(ffi.clearErrors);
      setNumber(ffi.pemReadBioX509, 0, bioPem);
      setNumber(ffi.pemReadBioX509, 1, 0);
      setNumber(ffi.pemReadBioX509, 2, 0);
      setNumber(ffi.pemReadBioX509, 3, 0);
      invoke(ffi.pemReadBioX509);
      const pemCert = resultNumber(ffi.pemReadBioX509);
      if (pemCert !== 0) return pemCert;
    } finally {
      freeBio(ffi, bioPem);
    }
    const bioDer = createReadBio(ffi, data);
    if (bioDer === 0) return 0;
    try {
      invoke(ffi.clearErrors);
      setNumber(ext.d2iX509Bio, 0, bioDer);
      setNumber(ext.d2iX509Bio, 1, 0);
      invoke(ext.d2iX509Bio);
      return resultNumber(ext.d2iX509Bio);
    } finally {
      freeBio(ffi, bioDer);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509ToPem(ffi: OpenSSL, cert: number): string | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  const bio = createMemBio(ffi);
  if (bio === 0) {
    leaveDefaultLibCtx(ffi, prevCtx);
    return undefined;
  }
  try {
    invoke(ffi.clearErrors);
    setNumber(ext.pemWriteBioX509, 0, bio);
    setNumber(ext.pemWriteBioX509, 1, cert);
    invoke(ext.pemWriteBioX509);
    if (resultNumber(ext.pemWriteBioX509) !== 1) return undefined;
    const raw = readBioBytes(ffi, bio);
    return decodeUTF8(createUTF8Decoder(false, false), raw) ?? "";
  } finally {
    freeBio(ffi, bio);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509ToDer(ffi: OpenSSL, cert: number): Uint8Array | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  const bio = createMemBio(ffi);
  if (bio === 0) {
    leaveDefaultLibCtx(ffi, prevCtx);
    return undefined;
  }
  try {
    invoke(ffi.clearErrors);
    setNumber(ext.i2dX509Bio, 0, bio);
    setNumber(ext.i2dX509Bio, 1, cert);
    invoke(ext.i2dX509Bio);
    if (resultNumber(ext.i2dX509Bio) !== 1) return undefined;
    return readBioBytes(ffi, bio);
  } finally {
    freeBio(ffi, bio);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509Fingerprint(
  ffi: OpenSSL,
  cert: number,
  mdName: string,
): string | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  const md = fetchDigest(ffi, mdName);
  if (md === 0) {
    leaveDefaultLibCtx(ffi, prevCtx);
    return undefined;
  }
  try {
    invoke(ffi.clearErrors);
    const out = new Uint8Array(64);
    const lenBuf = new Uint8Array(4);
    setNumber(ext.x509Digest, 0, cert);
    setNumber(ext.x509Digest, 1, md);
    setBytes(ext.x509Digest, 2, out);
    setBytes(ext.x509Digest, 3, lenBuf);
    let ok = 0;
    try {
      invoke(ext.x509Digest);
      ok = resultNumber(ext.x509Digest);
    } finally {
      setNumber(ext.x509Digest, 2, 0);
      setNumber(ext.x509Digest, 3, 0);
    }
    if (ok !== 1) return undefined;
    const len = readI32(lenBuf, 0);
    const hex = bytesToHex(out.subarray(0, len)).toUpperCase();
    const parts: string[] = [];
    for (let i = 0; i < hex.length; i += 2) {
      parts.push(hex.slice(i, i + 2));
    }
    return parts.join(":");
  } finally {
    disposeAddress(ffi.digestFree, md);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509SerialNumber(ffi: OpenSSL, cert: number): string {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  let bn = 0;
  let hexPtr = 0;
  try {
    setNumber(ext.x509GetSerialNumber, 0, cert);
    invoke(ext.x509GetSerialNumber);
    const serial = resultNumber(ext.x509GetSerialNumber);
    if (serial === 0) return "";
    setNumber(ext.asn1IntegerToBn, 0, serial);
    setNumber(ext.asn1IntegerToBn, 1, 0);
    invoke(ext.asn1IntegerToBn);
    bn = resultNumber(ext.asn1IntegerToBn);
    if (bn === 0) return "";
    setNumber(ext.bnBn2hex, 0, bn);
    invoke(ext.bnBn2hex);
    hexPtr = resultNumber(ext.bnBn2hex);
    if (hexPtr === 0) return "";
    return cStringAt(hexPtr);
  } finally {
    if (hexPtr !== 0) {
      setNumber(ext.cryptoFree, 0, hexPtr);
      setNumber(ext.cryptoFree, 1, 0);
      setNumber(ext.cryptoFree, 2, 0);
      invoke(ext.cryptoFree);
    }
    if (bn !== 0) disposeAddress(ffi.bnFree, bn);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

function x509PrintName(ffi: OpenSSL, namePtr: number): string {
  const ext = systemOpenSSLP3(ffi);
  if (namePtr === 0) return "";
  const bio = createMemBio(ffi);
  if (bio === 0) return "";
  try {
    // XN_FLAG_SEP_MULTILINE | XN_FLAG_FN_SN | ASN1_STRFLGS_ESC_CTRL |
    // ASN1_STRFLGS_UTF8_CONVERT | XN_FLAG_DUMP_UNKNOWN_FIELDS
    const flags = 0x1040012;
    setNumber(ext.x509NamePrintEx, 0, bio);
    setNumber(ext.x509NamePrintEx, 1, namePtr);
    setNumber(ext.x509NamePrintEx, 2, 0);
    setNumber(ext.x509NamePrintEx, 3, flags);
    invoke(ext.x509NamePrintEx);
    const raw = readBioBytes(ffi, bio);
    return decodeUTF8(createUTF8Decoder(false, false), raw) ?? "";
  } finally {
    freeBio(ffi, bio);
  }
}

export function x509Subject(ffi: OpenSSL, cert: number): string {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.x509GetSubjectName, 0, cert);
    invoke(ext.x509GetSubjectName);
    return x509PrintName(ffi, resultNumber(ext.x509GetSubjectName));
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509Issuer(ffi: OpenSSL, cert: number): string {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.x509GetIssuerName, 0, cert);
    invoke(ext.x509GetIssuerName);
    return x509PrintName(ffi, resultNumber(ext.x509GetIssuerName));
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

function x509PrintTime(ffi: OpenSSL, timePtr: number): string {
  const ext = systemOpenSSLP3(ffi);
  if (timePtr === 0) return "";
  const bio = createMemBio(ffi);
  if (bio === 0) return "";
  try {
    setNumber(ext.asn1TimePrint, 0, bio);
    setNumber(ext.asn1TimePrint, 1, timePtr);
    invoke(ext.asn1TimePrint);
    const raw = readBioBytes(ffi, bio);
    return decodeUTF8(createUTF8Decoder(false, false), raw) ?? "";
  } finally {
    freeBio(ffi, bio);
  }
}

export function x509ValidFrom(ffi: OpenSSL, cert: number): string {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.x509Get0NotBefore, 0, cert);
    invoke(ext.x509Get0NotBefore);
    return x509PrintTime(ffi, resultNumber(ext.x509Get0NotBefore));
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509ValidTo(ffi: OpenSSL, cert: number): string {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.x509Get0NotAfter, 0, cert);
    invoke(ext.x509Get0NotAfter);
    return x509PrintTime(ffi, resultNumber(ext.x509Get0NotAfter));
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509IsCa(ffi: OpenSSL, cert: number): boolean {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.x509CheckCa, 0, cert);
    invoke(ext.x509CheckCa);
    return resultNumber(ext.x509CheckCa) > 0;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509GetPublicKey(ffi: OpenSSL, cert: number): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ffi.x509GetPubkey, 0, cert);
    invoke(ffi.x509GetPubkey);
    return resultNumber(ffi.x509GetPubkey);
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509ExtensionText(
  ffi: OpenSSL,
  cert: number,
  nid: number,
): string | undefined {
  const p3 = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(p3.x509GetExtByNid, 0, cert);
    setNumber(p3.x509GetExtByNid, 1, nid);
    setNumber(p3.x509GetExtByNid, 2, -1);
    invoke(p3.x509GetExtByNid);
    const idx = resultNumber(p3.x509GetExtByNid);
    if (idx < 0) return undefined;
    setNumber(p3.x509GetExt, 0, cert);
    setNumber(p3.x509GetExt, 1, idx);
    invoke(p3.x509GetExt);
    const ext = resultNumber(p3.x509GetExt);
    if (ext === 0) return undefined;
    const bio = createMemBio(ffi);
    if (bio === 0) return undefined;
    try {
      setNumber(p3.x509v3ExtPrint, 0, bio);
      setNumber(p3.x509v3ExtPrint, 1, ext);
      setNumber(p3.x509v3ExtPrint, 2, 0);
      setNumber(p3.x509v3ExtPrint, 3, 0);
      invoke(p3.x509v3ExtPrint);
      if (resultNumber(p3.x509v3ExtPrint) !== 1) return undefined;
      const raw = readBioBytes(ffi, bio);
      const text = decodeUTF8(createUTF8Decoder(false, false), raw) ?? "";
      return text.endsWith("\n") ? text.slice(0, -1) : text;
    } finally {
      freeBio(ffi, bio);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509KeyUsage(ffi: OpenSSL, cert: number): string[] | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    // NID_ext_key_usage = 126
    setNumber(ext.x509GetExtD2i, 0, cert);
    setNumber(ext.x509GetExtD2i, 1, 126);
    setNumber(ext.x509GetExtD2i, 2, 0);
    setNumber(ext.x509GetExtD2i, 3, 0);
    invoke(ext.x509GetExtD2i);
    const eku = resultNumber(ext.x509GetExtD2i);
    if (eku === 0) return undefined;
    try {
      setNumber(ext.skNum, 0, eku);
      invoke(ext.skNum);
      const count = resultNumber(ext.skNum);
      const result: string[] = [];
      const buf = new Uint8Array(256);
      for (let i = 0; i < count; i++) {
        setNumber(ext.skValue, 0, eku);
        setNumber(ext.skValue, 1, i);
        invoke(ext.skValue);
        const obj = resultNumber(ext.skValue);
        if (obj === 0) continue;
        setBytes(ext.objObj2txt, 0, buf);
        setNumber(ext.objObj2txt, 1, buf.length);
        setNumber(ext.objObj2txt, 2, obj);
        setNumber(ext.objObj2txt, 3, 1);
        let written = 0;
        try {
          invoke(ext.objObj2txt);
          written = resultNumber(ext.objObj2txt);
        } finally {
          setNumber(ext.objObj2txt, 0, 0);
        }
        if (written > 0) {
          const end = Math.min(written, buf.length - 1);
          const oid =
            decodeUTF8(createUTF8Decoder(false, false), buf.subarray(0, end)) ??
            "";
          if (oid.length > 0) result.push(oid);
        }
      }
      return result;
    } finally {
      disposeAddress(ext.extendedKeyUsageFree, eku);
    }
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509CheckHost(
  ffi: OpenSSL,
  cert: number,
  name: string,
  flags: number,
): string | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const nameBytes = encodeUTF8(name);
    const input = nameBytes.length === 0 ? emptyByteScratch : nameBytes;
    const peerBuf = new Uint8Array(8);
    setNumber(ext.x509CheckHost, 0, cert);
    setBytes(ext.x509CheckHost, 1, input);
    setNumber(ext.x509CheckHost, 2, nameBytes.length);
    setNumber(ext.x509CheckHost, 3, flags);
    setBytes(ext.x509CheckHost, 4, peerBuf);
    let status = 0;
    try {
      invoke(ext.x509CheckHost);
      status = resultNumber(ext.x509CheckHost);
    } finally {
      setNumber(ext.x509CheckHost, 1, 0);
      setNumber(ext.x509CheckHost, 4, 0);
    }
    const peerPtr = readPtr64(peerBuf, 0);
    if (status === 1) {
      if (peerPtr !== 0) {
        const matched = cStringAt(peerPtr);
        setNumber(ext.cryptoFree, 0, peerPtr);
        setNumber(ext.cryptoFree, 1, 0);
        setNumber(ext.cryptoFree, 2, 0);
        invoke(ext.cryptoFree);
        return matched;
      }
      return name;
    }
    if (peerPtr !== 0) {
      setNumber(ext.cryptoFree, 0, peerPtr);
      setNumber(ext.cryptoFree, 1, 0);
      setNumber(ext.cryptoFree, 2, 0);
      invoke(ext.cryptoFree);
    }
    return undefined;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509CheckEmail(
  ffi: OpenSSL,
  cert: number,
  email: string,
  flags: number,
): string | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const emailBytes = encodeUTF8(email);
    const input = emailBytes.length === 0 ? emptyByteScratch : emailBytes;
    setNumber(ext.x509CheckEmail, 0, cert);
    setBytes(ext.x509CheckEmail, 1, input);
    setNumber(ext.x509CheckEmail, 2, emailBytes.length);
    setNumber(ext.x509CheckEmail, 3, flags);
    let status = 0;
    try {
      invoke(ext.x509CheckEmail);
      status = resultNumber(ext.x509CheckEmail);
    } finally {
      setNumber(ext.x509CheckEmail, 1, 0);
    }
    return status === 1 ? email : undefined;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509CheckIP(
  ffi: OpenSSL,
  cert: number,
  ip: string,
  flags: number,
): string | undefined {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    const ipBytes = cstr(ip);
    setNumber(ext.x509CheckIpAsc, 0, cert);
    setBytes(ext.x509CheckIpAsc, 1, ipBytes);
    setNumber(ext.x509CheckIpAsc, 2, flags);
    let status = 0;
    try {
      invoke(ext.x509CheckIpAsc);
      status = resultNumber(ext.x509CheckIpAsc);
    } finally {
      setNumber(ext.x509CheckIpAsc, 1, 0);
    }
    return status === 1 ? ip : undefined;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509CheckIssued(
  ffi: OpenSSL,
  subjectCert: number,
  issuerCert: number,
): boolean {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    setNumber(ext.x509CheckIssued, 0, issuerCert);
    setNumber(ext.x509CheckIssued, 1, subjectCert);
    invoke(ext.x509CheckIssued);
    return resultNumber(ext.x509CheckIssued) === 0;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509CheckPrivateKey(
  ffi: OpenSSL,
  cert: number,
  pkey: number,
): boolean {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ext.x509CheckPrivateKey, 0, cert);
    setNumber(ext.x509CheckPrivateKey, 1, pkey);
    invoke(ext.x509CheckPrivateKey);
    const ok = resultNumber(ext.x509CheckPrivateKey) === 1;
    if (!ok) invoke(ffi.clearErrors);
    return ok;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function x509Verify(ffi: OpenSSL, cert: number, pkey: number): boolean {
  const ext = systemOpenSSLP3(ffi);
  const prevCtx = enterDefaultLibCtx(ffi);
  try {
    invoke(ffi.clearErrors);
    setNumber(ext.x509Verify, 0, cert);
    setNumber(ext.x509Verify, 1, pkey);
    invoke(ext.x509Verify);
    const ok = resultNumber(ext.x509Verify) === 1;
    if (!ok) invoke(ffi.clearErrors);
    return ok;
  } finally {
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

// ---------------------------------------------------------------------------
// Certificate (SPKAC)
// ---------------------------------------------------------------------------

export function spkacVerify(ffi: OpenSSL, b64Bytes: Uint8Array): boolean {
  const ext = systemOpenSSLP3(ffi);
  if (b64Bytes.length === 0) return false;
  const prevCtx = enterDefaultLibCtx(ffi);
  let spki = 0;
  let pkey = 0;
  try {
    invoke(ffi.clearErrors);
    setBytes(ext.netscapeSpkiB64Decode, 0, b64Bytes);
    setNumber(ext.netscapeSpkiB64Decode, 1, b64Bytes.length);
    try {
      invoke(ext.netscapeSpkiB64Decode);
      spki = resultNumber(ext.netscapeSpkiB64Decode);
    } finally {
      setNumber(ext.netscapeSpkiB64Decode, 0, 0);
    }
    if (spki === 0) {
      invoke(ffi.clearErrors);
      return false;
    }
    setNumber(ext.netscapeSpkiGetPubkey, 0, spki);
    invoke(ext.netscapeSpkiGetPubkey);
    pkey = resultNumber(ext.netscapeSpkiGetPubkey);
    if (pkey === 0) {
      invoke(ffi.clearErrors);
      return false;
    }
    setNumber(ext.netscapeSpkiVerify, 0, spki);
    setNumber(ext.netscapeSpkiVerify, 1, pkey);
    invoke(ext.netscapeSpkiVerify);
    const ok = resultNumber(ext.netscapeSpkiVerify) === 1;
    if (!ok) invoke(ffi.clearErrors);
    return ok;
  } finally {
    if (pkey !== 0) disposeAddress(ffi.pkeyFree, pkey);
    if (spki !== 0) disposeAddress(ext.netscapeSpkiFree, spki);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function spkacExportPublicKey(
  ffi: OpenSSL,
  b64Bytes: Uint8Array,
): Uint8Array | undefined {
  const ext = systemOpenSSLP3(ffi);
  if (b64Bytes.length === 0) return undefined;
  const prevCtx = enterDefaultLibCtx(ffi);
  let spki = 0;
  let pkey = 0;
  try {
    invoke(ffi.clearErrors);
    setBytes(ext.netscapeSpkiB64Decode, 0, b64Bytes);
    setNumber(ext.netscapeSpkiB64Decode, 1, b64Bytes.length);
    try {
      invoke(ext.netscapeSpkiB64Decode);
      spki = resultNumber(ext.netscapeSpkiB64Decode);
    } finally {
      setNumber(ext.netscapeSpkiB64Decode, 0, 0);
    }
    if (spki === 0) {
      invoke(ffi.clearErrors);
      return undefined;
    }
    setNumber(ext.netscapeSpkiGetPubkey, 0, spki);
    invoke(ext.netscapeSpkiGetPubkey);
    pkey = resultNumber(ext.netscapeSpkiGetPubkey);
    if (pkey === 0) {
      invoke(ffi.clearErrors);
      return undefined;
    }
    return exportPublicKeyPem(ffi, pkey, "spki");
  } finally {
    if (pkey !== 0) disposeAddress(ffi.pkeyFree, pkey);
    if (spki !== 0) disposeAddress(ext.netscapeSpkiFree, spki);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function spkacIsValid(ffi: OpenSSL, b64Bytes: Uint8Array): boolean {
  const ext = systemOpenSSLP3(ffi);
  if (b64Bytes.length === 0) return false;
  const prevCtx = enterDefaultLibCtx(ffi);
  let spki = 0;
  try {
    invoke(ffi.clearErrors);
    setBytes(ext.netscapeSpkiB64Decode, 0, b64Bytes);
    setNumber(ext.netscapeSpkiB64Decode, 1, b64Bytes.length);
    try {
      invoke(ext.netscapeSpkiB64Decode);
      spki = resultNumber(ext.netscapeSpkiB64Decode);
    } finally {
      setNumber(ext.netscapeSpkiB64Decode, 0, 0);
    }
    if (spki === 0) {
      invoke(ffi.clearErrors);
      return false;
    }
    return true;
  } finally {
    if (spki !== 0) disposeAddress(ext.netscapeSpkiFree, spki);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

// ---------------------------------------------------------------------------
// Raw EC public key import/export (for WebCrypto)
// ---------------------------------------------------------------------------

export function importEcRawPublicKey(
  ffi: OpenSSL,
  curveName: string,
  rawPoint: Uint8Array,
): number {
  const prevCtx = enterDefaultLibCtx(ffi);
  let ecKey = 0;
  let point = 0;
  try {
    invoke(ffi.clearErrors);
    const nid = resolveCurveNid(ffi, curveName);
    if (nid <= 0) return 0;
    setNumber(ffi.ecKeyNewByCurveName, 0, nid);
    invoke(ffi.ecKeyNewByCurveName);
    ecKey = resultNumber(ffi.ecKeyNewByCurveName);
    if (ecKey === 0) return 0;
    setNumber(ffi.ecKeySetAsn1Flag, 0, ecKey);
    setNumber(ffi.ecKeySetAsn1Flag, 1, 1); // OPENSSL_EC_NAMED_CURVE
    invoke(ffi.ecKeySetAsn1Flag);
    setNumber(ffi.ecKeyGet0Group, 0, ecKey);
    invoke(ffi.ecKeyGet0Group);
    const group = resultNumber(ffi.ecKeyGet0Group);
    if (group === 0) return 0;
    setNumber(ffi.ecPointNew, 0, group);
    invoke(ffi.ecPointNew);
    point = resultNumber(ffi.ecPointNew);
    if (point === 0) return 0;
    const input = rawPoint.length === 0 ? emptyByteScratch : rawPoint;
    setNumber(ffi.ecPointOct2point, 0, group);
    setNumber(ffi.ecPointOct2point, 1, point);
    setBytes(ffi.ecPointOct2point, 2, input);
    setNumber(ffi.ecPointOct2point, 3, rawPoint.length);
    setNumber(ffi.ecPointOct2point, 4, 0);
    let ok = 0;
    try {
      invoke(ffi.ecPointOct2point);
      ok = resultNumber(ffi.ecPointOct2point);
    } finally {
      setNumber(ffi.ecPointOct2point, 2, 0);
    }
    if (ok !== 1) return 0;
    setNumber(ffi.ecKeySetPublicKey, 0, ecKey);
    setNumber(ffi.ecKeySetPublicKey, 1, point);
    invoke(ffi.ecKeySetPublicKey);
    if (resultNumber(ffi.ecKeySetPublicKey) !== 1) return 0;
    invoke(ffi.pkeyNew);
    const pkey = resultNumber(ffi.pkeyNew);
    if (pkey === 0) return 0;
    setNumber(ffi.pkeySet1ECKey, 0, pkey);
    setNumber(ffi.pkeySet1ECKey, 1, ecKey);
    invoke(ffi.pkeySet1ECKey);
    if (resultNumber(ffi.pkeySet1ECKey) !== 1) {
      disposeAddress(ffi.pkeyFree, pkey);
      return 0;
    }
    return pkey;
  } finally {
    if (point !== 0) disposeAddress(ffi.ecPointFree, point);
    if (ecKey !== 0) disposeAddress(ffi.ecKeyFree, ecKey);
    leaveDefaultLibCtx(ffi, prevCtx);
  }
}

export function exportEcRawPublicKey(
  ffi: OpenSSL,
  pkey: number,
): Uint8Array | undefined {
  const curve = pkeyGetUtf8Param(ffi, pkey, "group");
  if (curve === undefined) return undefined;
  const coordSize = ecCurveCoordSize(curve);
  if (coordSize <= 0) return undefined;
  const x = pkeyGetBnBytes(ffi, pkey, "qx", coordSize);
  const y = pkeyGetBnBytes(ffi, pkey, "qy", coordSize);
  if (x === undefined || y === undefined) return undefined;
  const out = new Uint8Array(1 + coordSize * 2);
  out[0] = 4; // uncompressed EC point
  out.set(x, 1);
  out.set(y, 1 + coordSize);
  return out;
}
