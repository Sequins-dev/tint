declare module "node:constants" {
  export const O_RDONLY: number;
  export const O_WRONLY: number;
  export const O_RDWR: number;
  export const O_CREAT: number;
  export const O_EXCL: number;
  export const O_TRUNC: number;
  export const O_APPEND: number;
  export const F_OK: number;
  export const R_OK: number;
  export const W_OK: number;
  export const X_OK: number;
  export const S_IFMT: number;
  export const S_IFREG: number;
  export const S_IFDIR: number;
  export const S_IFCHR: number;
  export const S_IFBLK: number;
  export const S_IFIFO: number;
  export const S_IFLNK: number;
  export const S_IFSOCK: number;
  export const ENOENT: number;
  export const EACCES: number;
  export const EEXIST: number;
  export const EINVAL: number;
  export const SIGINT: number;
  export const SIGTERM: number;
  export const SIGKILL: number;
  const constants: Record<string, number>;
  export default constants;
}

declare module "node:sys" {
  export * from "node:util";
  export { default } from "node:util";
}
