// The foreign declaration parser materializes each named Callback alias as a
// value-level registration function. Describe those values to the bootstrap
// TypeScript checker as well.
declare module "tint:c/openssl-tls" {
  export function TintTlsCallbacks_alpn(
    callback: TintTlsCallbacks_alpn,
  ): number;
  export function TintTlsCallbacks_sni(callback: TintTlsCallbacks_sni): number;
  export function TintTlsCallbacks_verify(
    callback: TintTlsCallbacks_verify,
  ): number;
  export function TintTlsCallbacks_session(
    callback: TintTlsCallbacks_session,
  ): number;
}
