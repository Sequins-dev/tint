type TintWebURL = URL;
type TintWebURLConstructor = typeof URL;
type TintWebURLSearchParams = URLSearchParams;
type TintWebURLSearchParamsConstructor = typeof URLSearchParams;

declare module "node:url" {
  export const URL: TintWebURLConstructor;
  export type URL = TintWebURL;
  export const URLSearchParams: TintWebURLSearchParamsConstructor;
  export type URLSearchParams = TintWebURLSearchParams;

  export interface FileURLOptions {
    windows?: boolean;
  }
  export interface URLFormatOptions {
    auth?: boolean;
    fragment?: boolean;
    search?: boolean;
    unicode?: boolean;
  }
  export interface LegacyURLFormat {
    protocol?: string | null;
    slashes?: boolean | null;
    auth?: string | null;
    host?: string | null;
    hostname?: string | null;
    port?: string | number | null;
    pathname?: string | null;
    search?: string | null;
    path?: string | null;
    hash?: string | null;
    href?: string | null;
    query?: string | Record<string, unknown> | null;
  }
  export class Url {
    protocol: string | null;
    slashes: boolean | null;
    auth: string | null;
    host: string | null;
    port: string | null;
    hostname: string | null;
    hash: string | null;
    search: string | null;
    query: string | Record<string, string | string[]> | null;
    pathname: string | null;
    path: string | null;
    href: string | null;
    parse(
      url: string,
      parseQueryString?: boolean,
      slashesDenoteHost?: boolean,
    ): this;
    format(): string;
    resolve(relative: string): string;
    resolveObject(relative: string | Url): Url;
  }
  export interface HttpOptions {
    protocol: string;
    hostname: string;
    hash: string;
    search: string;
    pathname: string;
    path: string;
    href: string;
    auth?: string;
    port?: number;
  }
  export function fileURLToPath(
    input: string | URL,
    options?: FileURLOptions,
  ): string;
  export function fileURLToPathBuffer(
    input: string | URL,
    options?: FileURLOptions,
  ): import("node:buffer").Buffer;
  export function pathToFileURL(input: string, options?: FileURLOptions): URL;
  export function urlToHttpOptions(input: URL): HttpOptions;
  export function domainToASCII(domain: string): string;
  export function domainToUnicode(domain: string): string;
  export function format(
    input: URL | string | LegacyURLFormat,
    options?: URLFormatOptions,
  ): string;
  export function parse(
    urlString: string,
    parseQueryString?: boolean,
    slashesDenoteHost?: boolean,
  ): Url;
  export function resolve(from: string, to: string): string;
  export function resolveObject(
    source: string | Url,
    relative: string | Url,
  ): Url;
  const url: {
    URL: typeof URL;
    URLSearchParams: typeof URLSearchParams;
    Url: typeof Url;
    fileURLToPath: typeof fileURLToPath;
    fileURLToPathBuffer: typeof fileURLToPathBuffer;
    pathToFileURL: typeof pathToFileURL;
    urlToHttpOptions: typeof urlToHttpOptions;
    domainToASCII: typeof domainToASCII;
    domainToUnicode: typeof domainToUnicode;
    format: typeof format;
    parse: typeof parse;
    resolve: typeof resolve;
    resolveObject: typeof resolveObject;
  };
  export default url;
}
