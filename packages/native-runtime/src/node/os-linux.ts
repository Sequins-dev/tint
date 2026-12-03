import {
  loadAveragesSnapshot,
  networkInterfaces,
  userInfo,
  arch,
  tmpdir,
} from "./os-linux-host.ts";

export { networkInterfaces, userInfo, arch, tmpdir };
export function loadavg(): number[] {
  const snapshot = loadAveragesSnapshot();
  return [snapshot.one, snapshot.five, snapshot.fifteen];
}
export const EOL = "\n";
export const devNull = "/dev/null";
export function machine(): string {
  return arch() === "arm64" ? "aarch64" : "x86_64";
}
export function platform(): string {
  return "linux";
}
export function type(): string {
  return "Linux";
}
export function endianness(): string {
  return "LE";
}

const os = {
  loadavg,
  networkInterfaces,
  userInfo,
  EOL,
  devNull,
  arch,
  machine,
  platform,
  type,
  endianness,
  tmpdir,
};
export { os as default };
